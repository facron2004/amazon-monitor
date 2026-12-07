import { describe, expect, it } from "vitest";
import { dateLocationSearch, readDateFromLocation, readTabFromLocation, tabLocationSearch } from "./app-view-location";

describe("app view location", () => {
  it("restores a known view from the query or hash", () => {
    expect(readTabFromLocation({ hash: "", search: "?view=keywords" })).toBe("keywords");
    expect(readTabFromLocation({ hash: "#view=reports", search: "" })).toBe("reports");
    expect(readTabFromLocation({ hash: "", search: "?view=missing" })).toBe("overview");
  });

  it("writes the current view without dropping other query params", () => {
    expect(tabLocationSearch("inventory", "?date=2026-07-28")).toBe("?date=2026-07-28&view=inventory");
    expect(tabLocationSearch("overview", "?view=inventory&date=2026-07-28")).toBe("?date=2026-07-28");
  });

  it("round-trips a valid business date without accepting malformed dates", () => {
    expect(readDateFromLocation({ hash: "", search: "?view=keywords&date=2026-12-07" })).toBe("2026-12-07");
    expect(readDateFromLocation({ hash: "", search: "?date=2026-02-31" })).toBeNull();
    expect(dateLocationSearch("2026-12-07", "?view=keywords")).toBe("?view=keywords&date=2026-12-07");
    expect(dateLocationSearch("", "?view=keywords&date=2026-12-07")).toBe("?view=keywords");
  });
});
