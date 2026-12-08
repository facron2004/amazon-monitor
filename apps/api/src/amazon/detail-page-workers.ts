import type { BrowserContext, CDPSession, Frame, Page } from "playwright";
import { throwIfAborted } from "./abort.js";
import { installResourceBlocker } from "./browser.js";
import { runLimitedConcurrency } from "./concurrency.js";
import { detailConcurrency } from "./config.js";
import { sharedDetailRequestPacer } from "./request-pacer.js";

type ReadDetailPage = <T>(url: string, read: (page: Page) => Promise<T>) => Promise<T>;

interface DetailTab {
  page: Page;
  origin: string | null;
  session?: CDPSession;
}

export async function runDetailPageWorkers<T, R>(
  context: BrowserContext,
  items: T[],
  signal: AbortSignal | undefined,
  worker: (item: T, readPage: ReadDetailPage) => Promise<R>
): Promise<R[]> {
  const concurrency = detailConcurrency();
  const tabs = new Map<number, DetailTab>();
  let started = 0;
  let finished = false;

  function ensureActive(): void {
    throwIfAborted(signal);
    if (finished) throw new Error("Detail page batch finished");
  }

  async function closeTab(lane: number): Promise<void> {
    const tab = tabs.get(lane);
    if (!tab) return;
    tabs.delete(lane);
    await tab.page.close().catch(() => undefined);
  }

  async function readPage<Result>(lane: number, url: string, read: (page: Page) => Promise<Result>): Promise<Result> {
    ensureActive();

    const origin = getOrigin(url);
    let tab = tabs.get(lane);
    if (tab && (tab.origin !== origin || tab.page.isClosed())) {
      await closeTab(lane);
      tab = undefined;
    }

    ensureActive();
    const isNew = tab === undefined;
    tab ??= { page: await context.newPage(), origin };
    tabs.set(lane, tab);
    const canRecycle = items.length > concurrency && origin !== null;
    let sameOrigin = true;
    let keepTab = false;
    const watchFrame = (frame: Frame) => {
      if (typeof tab.page.mainFrame === "function" && frame !== tab.page.mainFrame()) return;
      const frameUrl = frame.url();
      if (!frameUrl.startsWith("about:") && getOrigin(frameUrl) !== origin) sameOrigin = false;
    };

    try {
      ensureActive();
      if (isNew) await installResourceBlocker(tab.page);
      if (canRecycle) tab.page.on("framenavigated", watchFrame);
      await sharedDetailRequestPacer().waitForSlot(signal);
      ensureActive();
      const result = await read(tab.page);
      if (canRecycle && sameOrigin && started < items.length && !finished && !signal?.aborted) {
        // Leaving the product document first lets unload handlers finish before clearing storage.
        const reset = await resetDetailTab(context, tab).then(() => true, () => false);
        keepTab = reset && sameOrigin && !finished && !signal?.aborted;
      }
      throwIfAborted(signal);
      return result;
    } finally {
      if (canRecycle) tab.page.off("framenavigated", watchFrame);
      if (!keepTab) await closeTab(lane);
    }
  }

  try {
    return await runLimitedConcurrency(items, concurrency, (item, _index, lane) => {
      started += 1;
      return worker(item, (url, read) => readPage(lane, url, read));
    });
  } finally {
    finished = true;
    await Promise.all([...tabs.keys()].map(closeTab));
  }
}

async function resetDetailTab(context: BrowserContext, tab: DetailTab): Promise<void> {
  const url = await tab.page.evaluate(() => URL.createObjectURL(new Blob(["<!doctype html>"], { type: "text/html" })));
  await tab.page.goto(url, { waitUntil: "commit", timeout: 2000 });
  await tab.page.evaluate(() => {
    sessionStorage.clear();
    window.name = "";
    URL.revokeObjectURL(location.href);
  });
  tab.session ??= await context.newCDPSession(tab.page);
  await tab.session.send("Page.resetNavigationHistory");
}

function getOrigin(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin.startsWith("http") ? origin : null;
  } catch {
    return null;
  }
}
