// Design spike: two alternative looks for the Fog chess captured-pieces row,
// chosen by `?captured=a` or `?captured=b` so they can be compared live. With no
// flag the row keeps its current look (one tile per role, a count badge, and a
// light disc behind black pieces on the dark theme).
//
//   a: no discs; repeats of a role overlap as a small stack (no count badge).
//   b: one quiet tray behind the whole row; repeats show a muted "×2".
//
// The choice is kept in sessionStorage so a route that rewrites its own URL
// (the watch page adds `&game=`) keeps the look; `?captured=off` clears it.

export type CapturedLook = 'current' | 'a' | 'b';

const STORAGE_KEY = 'mistboard:captured-look';

export function parseCapturedLook(value: string | null | undefined): CapturedLook | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'a' || normalized === 'b') return normalized;
  if (normalized === 'off' || normalized === 'current' || normalized === '') return 'current';
  return null;
}

type LookStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function resolveCapturedLook(search: string, storage: LookStorage | null): CapturedLook {
  const fromQuery = parseCapturedLook(new URLSearchParams(search).get('captured'));
  if (fromQuery !== null) {
    try {
      if (fromQuery === 'current') storage?.removeItem(STORAGE_KEY);
      else storage?.setItem(STORAGE_KEY, fromQuery);
    } catch {
      // Storage can throw in private modes; the query alone still decides.
    }
    return fromQuery;
  }
  try {
    const stored = parseCapturedLook(storage?.getItem(STORAGE_KEY));
    return stored ?? 'current';
  } catch {
    return 'current';
  }
}

export function currentCapturedLook(): CapturedLook {
  if (typeof window === 'undefined') return 'current';
  let storage: LookStorage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return resolveCapturedLook(window.location.search, storage);
}
