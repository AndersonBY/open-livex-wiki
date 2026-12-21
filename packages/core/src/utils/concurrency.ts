export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const total = items.length;
  if (total === 0) {
    return [];
  }
  const results = new Array<R>(total);
  const workerCount = Math.max(1, Math.min(concurrency, total));
  let nextIndex = 0;
  let aborted = false;

  async function runWorker(): Promise<void> {
    while (!aborted) {
      const idx = nextIndex;
      if (idx >= total) {
        return;
      }
      nextIndex += 1;
      try {
        results[idx] = await mapper(items[idx]!, idx);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
