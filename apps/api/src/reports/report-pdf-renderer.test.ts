import { describe, expect, it } from "vitest";
import { buildReportPrintHtml, createReportPdfRenderer, type ReportPdfLauncher } from "./report-pdf.js";

interface FakeBrowserState {
  launches: number;
  pagesCreated: number;
  closes: number;
  contents: string[];
  pdfCalls: number;
}

interface FakeLauncherOptions {
  failFirstLaunch?: boolean;
  failFirstPdf?: boolean;
}

function createFakeLauncher(options: FakeLauncherOptions = {}): { launcher: ReportPdfLauncher; state: FakeBrowserState } {
  const state: FakeBrowserState = { launches: 0, pagesCreated: 0, closes: 0, contents: [], pdfCalls: 0 };
  const launcher: ReportPdfLauncher = {
    async launch() {
      state.launches += 1;
      if (options.failFirstLaunch && state.launches === 1) {
        throw new Error("chromium launch failed");
      }
      return {
        async newPage() {
          state.pagesCreated += 1;
          return {
            async setContent(html: string) {
              state.contents.push(html);
            },
            async emulateMedia() {
              // no-op: the option payload is not what this test observes
            },
            async pdf() {
              state.pdfCalls += 1;
              if (options.failFirstPdf && state.pdfCalls === 1) {
                throw new Error("page is gone");
              }
              return Buffer.from(`pdf-${state.pdfCalls}`);
            }
          };
        },
        async close() {
          state.closes += 1;
        }
      };
    }
  };
  return { launcher, state };
}

const reportInput = {
  title: "跨境电商运营日报",
  subtitle: "业务日期 2026-12-05",
  markdown: "## 概览\n\n- 活跃 SKU：12",
  version: 3,
  coverageStatus: "complete",
  generatedAt: "2026-12-05T00:30:00.000Z",
  generatedByName: "Administrator"
};

describe("report PDF browser reuse", () => {
  it("launches Chromium once for two consecutive renders and reuses the page", async () => {
    const { launcher, state } = createFakeLauncher();
    const handle = createReportPdfRenderer(launcher);

    const first = await handle.render(reportInput);
    const second = await handle.render({ ...reportInput, version: 4 });

    expect(state.launches).toBe(1);
    expect(state.pagesCreated).toBe(1);
    expect(state.pdfCalls).toBe(2);
    expect(first.toString("utf8")).toBe("pdf-1");
    expect(second.toString("utf8")).toBe("pdf-2");
    expect(state.contents[1]).toContain("v4");
  });

  it("closes the shared browser on request and relaunches on the next render", async () => {
    const { launcher, state } = createFakeLauncher();
    const handle = createReportPdfRenderer(launcher);

    await handle.render(reportInput);
    await handle.close();
    expect(state.closes).toBe(1);

    await handle.render(reportInput);
    expect(state.launches).toBe(2);
    expect(state.closes).toBe(1);
  });

  it("does not launch a browser when close() runs before the first render", async () => {
    const { launcher, state } = createFakeLauncher();
    const handle = createReportPdfRenderer(launcher);

    await handle.close();
    expect(state.launches).toBe(0);
    expect(state.closes).toBe(0);
  });

  it("retries the launch after a failed first launch instead of caching the rejection", async () => {
    const { launcher, state } = createFakeLauncher({ failFirstLaunch: true });
    const handle = createReportPdfRenderer(launcher);

    await expect(handle.render(reportInput)).rejects.toThrow("chromium launch failed");
    const recovered = await handle.render(reportInput);

    expect(recovered.toString("utf8")).toBe("pdf-1");
    expect(state.launches).toBe(2);
  });

  it("reuses the browser but replaces the page after a failed render", async () => {
    const { launcher, state } = createFakeLauncher({ failFirstPdf: true });
    const handle = createReportPdfRenderer(launcher);

    await expect(handle.render(reportInput)).rejects.toThrow("page is gone");
    await handle.render(reportInput);

    expect(state.launches).toBe(1);
    expect(state.pagesCreated).toBe(2);
    expect(state.pdfCalls).toBe(2);
  });
});

describe("report PDF markdown table cells", () => {
  it("keeps an escaped pipe inside one cell and strips the escaping backslash", () => {
    const html = buildReportPrintHtml({
      ...reportInput,
      markdown: [
        "| SKU | 标题 |",
        "| --- | --- |",
        String.raw`| NORTH-1 | ACME \| Pro \*2\* |`
      ].join("\n")
    });

    expect(html).toContain("<td>NORTH-1</td>");
    expect(html).toContain("<td>ACME | Pro *2*</td>");
    expect(html).not.toContain("\\|");
  });
});
