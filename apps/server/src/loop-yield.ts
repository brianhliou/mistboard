// A long walk of synchronous work in the live web process (rendering every page
// of a sitemap section, #1379) holds the event loop for as long as it runs, and
// every live game's moves, clocks and bot turns wait behind it. An `async`
// render that never awaits I/O does not help: awaiting it only queues a
// microtask, which runs before the loop gets back to anything else.

/** How long one slice of a sitemap rebuild may hold the loop. */
export const SITEMAP_SLICE_MS = 20;

/** Returns a check to await once per unit of work: it hands the loop back with
 *  a setImmediate whenever `sliceMs` of work has passed since the last hand-back,
 *  and costs one clock read otherwise. */
export function sliceYielder(
  sliceMs: number,
  now: () => number = () => performance.now(),
): () => Promise<void> {
  let since = now();
  return async () => {
    if (now() - since < sliceMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    since = now();
  };
}

/** Runs each job only after the one queued before it has settled, so several
 *  slow rebuilds never share the loop at once. A failure does not stop the chain. */
export function serialQueue(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}
