/**
 * Run `run` on each item, with at most `limit` runs in progress at the same time.
 *
 * Runs start in item order, and each run starts in the same synchronous step that takes its
 * item. Thus the synchronous part of each run (the code before its first await) also runs in
 * item order, the same as in a one-at-a-time loop.
 *
 * `canStart` is called before each run starts. When it gives false, no more runs start.
 * When a run throws, no more runs start. The runs in progress complete, then the error of the
 * lowest item index is thrown: the same error that a one-at-a-time loop would throw.
 *
 * Returns the results by item index. An item whose run did not start has no result.
 */
export async function mapInOrder<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
  canStart: () => boolean | Promise<boolean> = () => true
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = new Array(items.length);
  const errors = new Map<number, unknown>();
  const iterator = items.entries();
  let next = 0;
  let stopped = false;

  const worker = async () => {
    while (!stopped && next < items.length) {
      if (!(await canStart())) {
        stopped = true;
        return;
      }
      if (stopped || next >= items.length) return;
      next += 1;
      const step = iterator.next();
      if (step.done) return;
      const [index, item] = step.value;
      try {
        results[index] = await run(item, index);
      } catch (error) {
        errors.set(index, error);
        stopped = true;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (errors.size > 0) throw errors.get(Math.min(...errors.keys()));
  return results;
}
