import type { IncomingMessage, ServerResponse } from 'node:http';
import { GO_SPEC_ID, gameSpecForId } from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { ffqBanqiHttpTarget } from './ffq-banqi-http.js';
import { GO_ROOM_ID_PREFIX, goAdmits } from './go-access.js';
import { type HttpApiContext, writeJson } from './routes/lib.js';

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
