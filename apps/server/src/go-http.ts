import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { GO_SPEC_ID, gameSpecForId } from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { ffqBanqiHttpTarget } from './ffq-banqi-http.js';
import { GO_ROOM_ID_PREFIX, goAdmits } from './go-access.js';
import { type HttpApiContext, writeJson } from './routes/lib.js';
import { serveNotFoundShell, setRobotsMeta } from './server-static-pages.js';

type ReadContext = Pick<HttpApiContext, 'rooms'> & {
  /** The web build the card's art is read from (server-http.ts passes it). */
  staticDir?: string;
};

const GO_CARD_ROUTE = /^\/og\/game\/([^/]+)\.png$/;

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
  const hidden = gameSpecForId(GO_SPEC_ID).publicSurface === 'hidden';
  // Embeds exist to be read by strangers (other sites), so while Go has no
  // public surface the oEmbed is closed to everyone, admins included, and no
  // page carries share meta pointing at a card (og-game-tenant.ts).
  if (url.pathname === '/api/oembed' && hidden) return refuse();
  const admitted = goAdmits(await currentAccountUser(request));
  if (!admitted) return refuse();
  // The share card itself is drawn for an admitted reader, as the review page
  // is: served here, so the variant's hidden-surface flag does not redirect it
  // to the default image, and sent no-store so no shared cache keeps it.
  const card = GO_CARD_ROUTE.exec(url.pathname);
  if (card && hidden) {
    // ?lang=zh-hans|zh-hant draws the result line and name in that script, as
    // the article cards take it; English is the absent parameter, and any
    // other value is a 400 rather than the nearest language. Read only after
    // admission, so a refused caller learns nothing from the status.
    // (og-image.ts ARTICLE_OG_LANGS, spelled out so this module does not load
    // the raster stack for every Go read.)
    const asked = url.searchParams.get('lang');
    const lang = asked === 'zh-hans' || asked === 'zh-hant' ? asked : null;
    if (asked !== null && !lang) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('lang must be zh-hans or zh-hant');
      return true;
    }
    // Imported here: og-game-tenant pulls the card renderer and raster stack.
    const { serveTenantGameOgImage } = await import('./og-game-tenant.js');
    await serveTenantGameOgImage(decodeURIComponent(card[1]!), response, undefined, ctx.staticDir, {
      admitted: true,
      ...(lang ? { lang } : {}),
    });
    return true;
  }
  if (url.pathname.startsWith('/og/') && hidden) return refuse();
  return false;
}

/** The marker an admitted /rules/go response carries; the client mounts the
 *  Go rules page only under it (apps/web/src/go-rules-route.ts). */
export const GO_RULES_PAGE_META = '<meta name="mistboard-go-rules" content="admitted">';

/**
 * /rules/go, the admin-only Go rules page (#1231). It is outside the article
 * registry (no ARTICLE_META entry, no prerender, sitemap or index link), and
 * this route keeps it that way for a request: an admitted account gets the
 * app shell with the marker above, uncached and noindex, on the English,
 * zh-hans and zh-hant paths; everyone else, and any other locale prefix, gets
 * the site's not-found shell with nothing about Go in it.
 */
export async function serveGoRulesPage(params: {
  request: IncomingMessage;
  response: ServerResponse;
  staticDir: string;
  langPrefix: string | undefined;
}): Promise<void> {
  const { request, response, staticDir, langPrefix } = params;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('x-robots-tag', 'noindex');
  const served = !langPrefix || langPrefix === 'zh-hans' || langPrefix === 'zh-hant';
  if (!served || !goAdmits(await currentAccountUser(request))) {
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
