// DNS hints for the game socket host, written into the route-preload manifest
// (prerender-articles.mjs) and rendered by the server into the room shell
// (server-static-pages.ts, routePreloadLinksForPath).
//
// In production the room socket dials VITE_MISTBOARD_WS_URL
// (wss://socket.mistboard.com), a DNS-only Railway name that is not the page's
// origin, so the browser resolves it only when the socket opens, 3 to 4 s into
// a cold room load. From Chinese resolvers that lookup took a median of about
// 630 ms in a Globalping read on 2026-12-12. A dns-prefetch in
// the room HTML starts the lookup when the head is parsed, so it is done by the
// time the socket opens. Only dns-prefetch, not preconnect: a preconnected
// HTTP socket is not reused by a WebSocket handshake, and an idle preconnect is
// closed long before the socket dials; a lab A/B of preconnect showed no change
// in socket open time.
//
// The origin comes from the same VITE_MISTBOARD_WS_URL the client bundle is
// built with, so the hint always names the host the room actually dials.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The http(s) origin to dns-prefetch for a configured socket URL, as a list:
 * empty when nothing is configured (the socket uses the page's own origin, which
 * is already resolved), when the value does not parse, is not a ws/wss/http/https
 * URL, or points at a loopback host (a dev pair).
 *
 * @param {string | undefined | null} socketUrl
 * @returns {string[]}
 */
export function socketDnsPrefetchOrigins(socketUrl) {
  if (typeof socketUrl !== 'string' || socketUrl.trim() === '') return [];
  let url;
  try {
    url = new URL(socketUrl.trim());
  } catch {
    return [];
  }
  const scheme = { 'wss:': 'https:', 'https:': 'https:', 'ws:': 'http:', 'http:': 'http:' }[
    url.protocol
  ];
  if (!scheme || !url.hostname || LOOPBACK_HOSTS.has(url.hostname)) return [];
  return [`${scheme}//${url.host}`];
}
