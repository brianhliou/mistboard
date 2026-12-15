// Shared recovery for stale Vite chunks. A tab can keep an older entry bundle
// across a deploy, then discover that a lazily imported hashed chunk no longer
// exists. Reload once to fetch the current entry bundle and its chunk map; cap
// the attempt per entry bundle in sessionStorage so a genuinely missing asset
// cannot reload-loop, while a later deployment can still recover.
const CHUNK_RELOAD_FLAG = 'mistboard.chunkReloadAttempted';
// What the reloading page knew, read back by the page the reload lands on
// (takeChunkReloadReport): an event sent just before location.reload() is
// usually lost with the page, and analytics may not even have loaded yet.
const CHUNK_RELOAD_REPORT = 'mistboard.chunkReloadReport';
let reloadStorageBlocked = false;

export function isChunkLoadError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('Failed to fetch dynamically imported module') || // Chromium
    message.includes('error loading dynamically imported module') || // Firefox
    message.includes('Importing a module script failed') || // Safari
    message.includes('Unable to preload CSS for ') // Vite stylesheet dependency
  );
}

function chunkReloadState(): 'not_attempted' | 'already_attempted' | 'storage_unavailable' {
  try {
    return sessionStorage.getItem(CHUNK_RELOAD_FLAG) === entryBundlePath()
      ? 'already_attempted'
      : 'not_attempted';
  } catch {
    // Storage unavailable (private mode, etc.): treat as already tried so we
    // fall through to a stable error state instead of risking a reload loop.
    return 'storage_unavailable';
  }
}

function entryBundlePath(): string {
  // The entry's content hash changes on deploy even when this shared module
  // does not. Paths exclude query strings and fragments from stored values.
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  return new URL(entry?.src ?? import.meta.url).pathname;
}

// Only an explicit user retry resets the cap. A successful route mount can
// finish before optional imports (friends, locale, etc.) fail; clearing here
// after every mount used to re-arm recovery on each newly loaded document.
export function clearChunkReloadAttempt(): void {
  // A concurrent successful mount must not re-arm recovery before an already
  // requested reload actually leaves this document.
  if (reloadPending) return;
  try {
    sessionStorage.removeItem(CHUNK_RELOAD_FLAG);
    reloadStorageBlocked = false;
  } catch {
    // No-op when storage is unavailable.
  }
}

// Claims the single session-capped reload attempt: true exactly once per
// entry bundle (until an explicit retry clears the flag), false when the
// attempt was already spent or storage is unavailable.
function markChunkReloadAttempt(): boolean {
  if (reloadPending || chunkReloadState() !== 'not_attempted') return false;
  try {
    sessionStorage.setItem(CHUNK_RELOAD_FLAG, entryBundlePath());
    reloadStorageBlocked = false;
  } catch {
    reloadStorageBlocked = true;
    return false;
  }
  return true;
}

export function shouldReloadForChunkLoadError(err: unknown): boolean {
  return isChunkLoadError(err) && markChunkReloadAttempt();
}

// Only unrecovered failures reach reporting. These fields distinguish blocked
// storage from an exhausted retry without guessing from browser identity or
// dropping possible player errors. Never include an asset's query or fragment.
export function chunkLoadFailureContext(
  err: unknown,
): Record<string, string | number | boolean | null> {
  if (!isChunkLoadError(err)) return {};
  const message = err instanceof Error ? err.message : String(err);
  const asset = message.match(/https?:\/\/[^\s]+|\/assets\/[^\s]+/)?.[0];
  let assetPath: string | null = null;
  if (asset) {
    try {
      assetPath = new URL(asset, location.href).pathname;
    } catch {
      // Browser messages without a valid URL still carry the recovery state.
    }
  }
  return {
    asset_path: assetPath,
    asset_reload_state: reloadStorageBlocked ? 'storage_unavailable' : chunkReloadState(),
    asset_browser_online: navigator.onLine,
    asset_document_age_ms: Math.round(performance.now()),
    asset_document_visibility: document.visibilityState,
  };
}

// The text of the "Page failed to load" panel: the error's message, never its
// stack. A stack is a column of https://<host>/assets/<chunk>.js:2:906 frames,
// and a search renderer that hits a mount failure (a chunk that would not load
// once the reload was spent) reads each frame as a link: Google logged 95 404s
// on /assets/preload-helper-<hash>.js:2:906 (#1348). The whole error still goes
// to Error Tracking; a position left in a message is cut too.
export function mountFailureText(err: unknown): string {
  const message = err instanceof Error ? err.message || err.name : String(err);
  return message.replace(/(\.[cm]?js)(?::\d+){1,2}\b/g, '$1');
}

// A stylesheet preload that failed after the one reload was spent, while the
// server still serves that exact file, was blocked inside the browser (a
// scraper aborting stylesheet requests, an extension), not lost in a deploy:
// nothing on our side to fix. The probe is a plain fetch, which request
// blocking keyed on resource type lets through. Only same-origin CSS named in
// Vite's message is probed; anything else, or any doubt, resolves false and
// the failure reports as before.
const CSS_PRELOAD_PREFIX = 'Unable to preload CSS for ';

export async function stylesheetServedDespiteFailure(
  err: unknown,
  fetchAsset: typeof fetch = (input, init) => fetch(input, init),
): Promise<boolean> {
  const message = err instanceof Error ? err.message : String(err);
  const start = message.indexOf(CSS_PRELOAD_PREFIX);
  if (start < 0) return false;
  const raw = message.slice(start + CSS_PRELOAD_PREFIX.length).split(/\s/)[0] ?? '';
  let url: URL;
  try {
    url = new URL(raw, location.href);
  } catch {
    return false;
  }
  if (url.origin !== location.origin || !url.pathname.endsWith('.css')) return false;
  try {
    const response = await fetchAsset(url.href, {
      method: 'HEAD',
      cache: 'no-store',
      credentials: 'omit',
    });
    return response.ok && (response.headers.get('content-type') ?? '').includes('text/css');
  } catch {
    return false;
  }
}

// True from the moment this page commits to a stale-chunk reload until the
// page unloads. Vite's import() resolves to undefined once the global handler
// below prevents the preload error, so every caller that destructures the
// module (`const { mountLanding } = await import(...)`) throws a TypeError in
// the gap before the reload lands. Those throws are a side effect of the
// recovery, not a defect: callers and error tracking check this and stay quiet.
let reloadPending = false;

export function chunkReloadPending(): boolean {
  return reloadPending;
}

export function reloadForChunkLoadError(err: unknown): boolean {
  if (!shouldReloadForChunkLoadError(err)) return false;
  reloadPending = true;
  noteChunkReload('mount', err);
  location.reload();
  return true;
}

// Global stale-chunk recovery for lazy loads that happen AFTER bootstrap (the
// /watch page swapping games in a long-lived tab across a deploy, for example),
// where no per-mount guard wraps the dynamic import. Vite emits
// `vite:preloadError` on window whenever a dynamic-import chunk or one of its
// preloaded deps fails to load, so the event itself is the stale-chunk signal;
// no message sniffing is needed. Shares the per-mount guards' one-shot
// session cap, so the two layers can never combine into a reload loop. Once the
// one-shot is spent the event is left alone and Vite rethrows to the import()
// caller (e.g. mountOrReport's error panel). While the one-shot is in flight,
// import() resolves to undefined (see chunkReloadPending). Returns an uninstaller (for tests;
// the app installs once for the page lifetime).
export function installGlobalChunkLoadRecovery(
  reload: () => void = () => location.reload(),
): () => void {
  const onPreloadError = (event: Event): void => {
    if (reloadPending) {
      event.preventDefault();
      return;
    }
    if (!markChunkReloadAttempt()) return;
    reloadPending = true;
    event.preventDefault();
    noteChunkReload('preload_error', (event as Event & { payload?: unknown }).payload);
    reload();
  };
  window.addEventListener('vite:preloadError', onPreloadError);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    reloadPending = false;
  };
}

type ChunkReloadNote = {
  trigger: 'mount' | 'preload_error';
  assetPath: string | null;
  documentAgeMs: number;
  at: number;
  entry: string;
};

function assetPathFromError(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err ?? '');
  const asset = message.match(/https?:\/\/[^\s]+|\/assets\/[^\s]+/)?.[0];
  if (!asset) return null;
  try {
    return new URL(asset, location.href).pathname;
  } catch {
    return null;
  }
}

function noteChunkReload(trigger: ChunkReloadNote['trigger'], err: unknown): void {
  const note: ChunkReloadNote = {
    trigger,
    assetPath: assetPathFromError(err),
    documentAgeMs: Math.round(performance.now()),
    at: Date.now(),
    entry: entryBundlePath(),
  };
  try {
    sessionStorage.setItem(CHUNK_RELOAD_REPORT, JSON.stringify(note));
  } catch {
    // Unreported, as before: the reload itself still happens.
  }
}

// The stale-chunk reload that brought this page here, once, as the properties
// of a stale_chunk_reload event; null when this page was not one. newEntry says
// whether the reload fetched a different entry bundle (a deploy recovered)
// rather than the same stale one.
export function takeChunkReloadReport(): Record<string, string | number | boolean | null> | null {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(CHUNK_RELOAD_REPORT);
    sessionStorage.removeItem(CHUNK_RELOAD_REPORT);
  } catch {
    return null;
  }
  if (!raw) return null;
  let note: Partial<ChunkReloadNote>;
  try {
    note = JSON.parse(raw) as Partial<ChunkReloadNote>;
  } catch {
    return null;
  }
  return {
    trigger: note.trigger === 'preload_error' ? 'preload_error' : 'mount',
    asset_path: typeof note.assetPath === 'string' ? note.assetPath : null,
    stale_document_age_ms: typeof note.documentAgeMs === 'number' ? note.documentAgeMs : null,
    reload_ms: typeof note.at === 'number' ? Math.max(0, Date.now() - note.at) : null,
    new_entry: typeof note.entry === 'string' ? note.entry !== entryBundlePath() : null,
  };
}
