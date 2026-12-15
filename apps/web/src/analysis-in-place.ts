// In-place navigation for the standalone /analysis boards.
//
// An import used to rewrite ?moves= / ?fen= and reload the page, which threw
// away the running engine and every other piece of page state. Instead the
// import pushes ONE history entry and re-seeds the board from the new URL in
// place; Back and Forward re-seed from whatever URL they land on, also without
// a reload. The page's own URL reader is the single seed path, so a pushed URL,
// a popped one and a fresh load all open the same board.

/** What a board mount hands back: enough to tear it down (the engine worker,
 *  page-wide listeners) before the next seed. */
export interface AnalysisMountHandle {
  destroy(): void;
}

let popAbort: AbortController | null = null;
let current: AnalysisMountHandle | null = null;

type Seeded = AnalysisMountHandle | null | undefined;

/**
 * Seed `root` from the current URL with `seed`, and return the navigate
 * function an import calls with its new URL. `seed` reads `window.location`
 * itself and receives that same navigate function to hand to the board.
 *
 * A seed may be async (the variant boards import their review stack on
 * demand). Seeds then run one after another: a re-seed waits for the one in
 * flight to finish mounting, so two boards never land in `root` together.
 * `ready` settles when the first seed has mounted. A synchronous seed mounts
 * before this returns.
 *
 * One analysis page lives in a document at a time, so a second install (the
 * picker swapping variants client-side, a test) replaces the first one's
 * popstate listener rather than stacking another.
 */
export function mountAnalysisInPlace(
  root: HTMLElement,
  seed: (navigate: (url: URL) => void) => Seeded | Promise<Seeded>,
): { navigate: (url: URL) => void; ready: Promise<void> } {
  popAbort?.abort();
  current?.destroy();
  current = null;
  const abort = new AbortController();
  popAbort = abort;
  let inFlight: Promise<void> | null = null;

  const settle = (handle: Seeded, heading: HTMLElement | null): void => {
    // A newer install owns the page now; this board is already stale.
    if (abort.signal.aborted) {
      handle?.destroy();
      return;
    }
    current = handle ?? null;
    if (heading && !root.querySelector('h1')) root.prepend(heading);
  };
  const run = (): Promise<void> | undefined => {
    // The route's visually hidden page heading sits outside the board mount;
    // keep it across the re-seed (the mount replaces root's children).
    const heading = root.querySelector<HTMLElement>(':scope > h1.visually-hidden');
    current?.destroy();
    current = null;
    const seeded = seed(navigate);
    if (seeded instanceof Promise) return seeded.then((handle) => settle(handle, heading));
    settle(seeded, heading);
    return undefined;
  };
  const reseed = (): Promise<void> => {
    const next = inFlight ? inFlight.then(run) : run();
    if (!next) return Promise.resolve();
    const tracked = next.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
    return tracked;
  };
  const navigate = (url: URL): void => {
    window.history.pushState(window.history.state, '', url.toString());
    void reseed();
  };
  window.addEventListener(
    'popstate',
    () => {
      if (!root.isConnected) {
        abort.abort();
        return;
      }
      void reseed();
    },
    { signal: abort.signal },
  );
  return { navigate, ready: reseed() };
}
