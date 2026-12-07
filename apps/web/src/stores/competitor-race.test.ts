import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { CompetitorPoolItem } from "@amazon-monitor/shared";
import { competitorApi } from "../api-competitors";
import { insightEventApi } from "../api-insight-events";
import { useCompetitorStore } from "./competitor";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function competitor(asin: string): CompetitorPoolItem {
  return { asin } as CompetitorPoolItem;
}

/**
 * Switching folders re-issues the pool request. Two switches in quick
 * succession left two requests in flight and the late (stale) one used to win,
 * rendering the previous folder's competitors under the new folder and writing a
 * TTL cache entry stamped with the *new* filters but holding the *old* list —
 * so the next 15 s of cache hits answered the new folder with the old rows.
 */
describe("competitor pool request race", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    vi.spyOn(competitorApi, "competitorFolders").mockResolvedValue([]);
    vi.spyOn(insightEventApi, "fetchAsinWatchStates").mockResolvedValue([]);
  });

  it("drops a superseded folder response and does not poison the TTL cache", async () => {
    const folderOne = deferred<CompetitorPoolItem[]>();
    const folderTwo = deferred<CompetitorPoolItem[]>();
    const competitors = vi
      .spyOn(competitorApi, "competitors")
      .mockImplementationOnce(() => folderOne.promise)
      .mockImplementationOnce(() => folderTwo.promise);
    const store = useCompetitorStore();

    store.selectedCompetitorKeywordId = 1;
    const firstLoad = store.loadCompetitors(true);
    store.selectedCompetitorKeywordId = 2;
    const secondLoad = store.loadCompetitors(true);

    expect(competitors).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ keywordId: 1 })
    );
    expect(competitors).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ keywordId: 2 })
    );

    const rowsForFolderTwo = [competitor("B0FOLDER2")];
    folderTwo.resolve(rowsForFolderTwo);
    await secondLoad;
    expect(store.competitors).toEqual(rowsForFolderTwo);

    // The stale response for folder 1 must not repaint the pool.
    folderOne.resolve([competitor("B0FOLDER1")]);
    await firstLoad;
    expect(store.competitors).toEqual(rowsForFolderTwo);

    // And the cache entry written for folder 2 must still answer folder 2 with
    // folder 2's rows: a fresh (non-forced) load is served from the cache.
    const callsBeforeCacheHit = competitors.mock.calls.length;
    await store.loadCompetitors();
    expect(store.competitors).toEqual(rowsForFolderTwo);
    expect(competitors).toHaveBeenCalledTimes(callsBeforeCacheHit);
  });
});
