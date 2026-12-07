/**
 * Guard for "last response wins" list fetches.
 *
 * Report-style tabs (products / inventory / profit / listing-health / ads) all
 * refetch a list whenever the global date or an in-view filter changes. Two
 * requests can be in flight at once — the user clicks a second date while the
 * first fetch is still running, or `saveSetting()` triggers its own refetch
 * while a refresh is pending. Whichever HTTP response arrives last used to win,
 * which means an *older* response could overwrite the state the user is
 * currently looking at (wrong date's rows, or a saved value that never
 * appears), and its `finally` cleared the loading flag while the newer request
 * was still running.
 *
 * The pattern is the same one already used by `reviewVoc` / `reviewDocuments` /
 * `useProductPriceHistoryWindow`: take a token before awaiting, and only commit
 * state when the token is still the newest one.
 *
 * ```ts
 * const token = sequence.begin();
 * const rows = await api.list(date);
 * if (!sequence.isCurrent(token)) return; // a newer fetch superseded this one
 * this.rows = rows;
 * ```
 */
export interface ResponseSequence {
  /** Claim the newest token. Any older token becomes stale. */
  begin(): number;
  /** True while `token` is still the newest token handed out. */
  isCurrent(token: number): boolean;
}

export function createResponseSequence(): ResponseSequence {
  let latest = 0;
  return {
    begin(): number {
      latest += 1;
      return latest;
    },
    isCurrent(token: number): boolean {
      return token === latest;
    }
  };
}
