// Leaf URL helper: /room/:id (or bare /room in dev) to a room id. Kept free of
// imports so the variant-tenant registry's dynamic-import closures can't form
// module cycles through it.
export function roomIdFromPath(pathname: string): string | null {
  const normalized = pathname.replace(/\/+$/, '');
  if (normalized === '/room') return 'dev-room';
  const match = normalized.match(/^\/room\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

const PLAY_PAGE_PATH = /^(?:\/zh-han[st])?\/play\/[a-z0-9-]+$/;

/** The play page being shown (/play/<game>, with its language), else null. */
export function playPagePath(location: Pick<Location, 'pathname'>): string | null {
  const path = location.pathname.replace(/\/+$/, '');
  return PLAY_PAGE_PATH.test(path) ? path : null;
}

/** The room a play page has open: /play/<game>?room=<id>, else null. */
export function playPageRoomId(location: Pick<Location, 'pathname' | 'search'>): string | null {
  if (!playPagePath(location)) return null;
  return new URLSearchParams(location.search).get('room');
}

/** Where the next game against the computer opens: on a play page it stays on
 *  the page (/play/<game>?room=<id>), everywhere else it is the room itself. */
export function nextRoomHref(url: string, location: Location = window.location): string {
  const page = playPagePath(location);
  if (!page) return url;
  const id = roomIdFromPath(new URL(url, location.origin).pathname);
  return id ? `${page}?room=${encodeURIComponent(id)}` : url;
}
