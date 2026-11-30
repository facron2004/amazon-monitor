export async function runLimitedConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number, lane: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function runNext(lane: number): Promise<void> {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await worker(items[index], index, lane);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, (_, lane) => runNext(lane)));
  return results;
}
