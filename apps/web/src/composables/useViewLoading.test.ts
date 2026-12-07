import { describe, expect, it } from "vitest";
import { useViewLoading } from "./useViewLoading";
import { tabs } from "../constants/tabs";

/**
 * The topbar status label and the global refresh/collect buttons read `loading`
 * (via `UseViewLoading`). It used to be a hand-written `a || b || …` chain that
 * silently missed `tasksLoading` / `sopsLoading`: on the Tasks / SOP tab the
 * button stayed clickable (so `loadAll` could be re-triggered) and the status
 * read "就绪" instead of "刷新中".
 */
describe("view loading aggregate", () => {
  it("reports loading while the Tasks view is loading", () => {
    const { views, loading } = useViewLoading();
    expect(loading.value).toBe(false);

    views.tasks.value = true;
    expect(loading.value).toBe(true);

    views.tasks.value = false;
    expect(loading.value).toBe(false);
  });

  it("reports loading while the SOP library is loading", () => {
    const { views, loading } = useViewLoading();
    views.sops.value = true;
    expect(loading.value).toBe(true);
  });

  it("covers every tab in the navigation", () => {
    const { views } = useViewLoading();
    // Exhaustive by construction: a new `TabKey` fails the type check until it
    // gets a flag, and this assertion fails if one is forgotten at runtime.
    expect(Object.keys(views).sort()).toEqual(tabs.map((tab) => tab.key).sort());
  });

  it("includes the global collection flag", () => {
    const { collecting, loading } = useViewLoading();
    collecting.value = true;
    expect(loading.value).toBe(true);
  });

  it("resets every flag at once", () => {
    const { views, collecting, loading, reset } = useViewLoading();
    views.tasks.value = true;
    views.overview.value = true;
    collecting.value = true;

    reset();
    expect(views.tasks.value).toBe(false);
    expect(views.overview.value).toBe(false);
    // `reset` is about view flags — the collection flag has its own lifecycle.
    expect(collecting.value).toBe(true);
    expect(loading.value).toBe(true);
  });
});
