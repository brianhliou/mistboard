import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { GO_SPEC_ID, gameSpecForId } from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { ffqBanqiHttpTarget } from './ffq-banqi-http.js';
import { GO_ROOM_ID_PREFIX, goAdmits } from './go-access.js';
import { type HttpApiContext, writeJson } from './routes/lib.js';
import { serveNotFoundShell, setRobotsMeta } from './server-static-pages.js';

type ReadContext = Pick<HttpApiContext, 'rooms'>;

// Go's HTTP boundary (#1231), the FFQ shape: invoked BEFORE API route dispatch
// and before page meta, OG and static handling, for every read that addresses a
// Go room by id (the room-address parser is FFQ's, which is variant-blind).
// Without it a signed-out visitor got the oEmbed (title naming both players and
// the result), the OG card, the room page's share meta, and status codes that
// told a real finished Go room from a made-up id (events 403, export 501,
// crosstable 200). Every refusal has the same body as an unknown id.
export async function guardGoHttpRead(
  ctx: ReadContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  const target = ffqBanqiHttpTarget(url);
  if (!target) return false;
  const { roomId } = target;
  // Every Go room is minted with the reserved prefix; the live lookup is a Map
  // read, so other variants' requests never pay a database query here.
  const isGo =
    roomId.startsWith(GO_ROOM_ID_PREFIX) || ctx.rooms?.get(roomId)?.gameSpecId === GO_SPEC_ID;
  if (!isGo) return false;

  // An admitted read must not land in a shared cache a guest is later served.
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('x-robots-tag', 'noindex');
  const refuse = () => {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  };
  // Share cards and embeds exist to be read by strangers (scrapers, other
  // sites), so while Go has no public surface they are closed to everyone,
  // admins included.
  const card = url.pathname.startsWith('/og/') || url.pathname === '/api/oembed';
  if (card && gameSpecForId(GO_SPEC_ID).publicSurface === 'hidden') return refuse();
  if (!goAdmits(await currentAccountUser(request))) return refuse();
  return false;
}

/** The marker an admitted /rules/go response carries; the client mounts the
 *  Go rules page only under it (apps/web/src/go-rules-route.ts). */
export const GO_RULES_PAGE_META = '<meta name="mistboard-go-rules" content="admitted">';

/**
 * /rules/go, the admin-only Go rules page (#1231). It is outside the article
 * registry (no ARTICLE_META entry, no prerender, sitemap or index link), and
 * this route keeps it that way for a request: an admitted account gets the
 * app shell with the marker above, uncached and noindex; everyone else,
 * and every locale prefix (the page is English only), gets the site's
 * not-found shell with nothing about Go in it.
 */
export async function serveGoRulesPage(params: {
  request: IncomingMessage;
  response: ServerResponse;
  staticDir: string;
  langPrefix: string | undefined;
}): Promise<void> {
  const { request, response, staticDir } = params;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('x-robots-tag', 'noindex');
  if (params.langPrefix || !goAdmits(await currentAccountUser(request))) {
    await serveNotFoundShell({ response, staticDir });
    return;
  }
  let html = await fs.readFile(resolve(staticDir, 'index.html'), 'utf-8');
  html = setRobotsMeta(html, 'noindex, nofollow').replace(
    '</head>',
    `${GO_RULES_PAGE_META}</head>`,
  );
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
}
