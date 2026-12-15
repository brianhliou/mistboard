import type { IncomingMessage, ServerResponse } from 'node:http';
import { GO_SPEC_ID } from '@mistboard/game';
import { currentAccountUser } from './account-session.js';
import { goEnabled } from './feature-flags.js';
import { ffqBanqiHttpTarget } from './ffq-banqi-http.js';
import { GO_ROOM_ID_PREFIX, goAdmits } from './go-access.js';
import { type HttpApiContext, writeJson } from './routes/lib.js';

// Go's HTTP boundary (#1231): its kill switch for every read that addresses a
// Go room by id, invoked BEFORE API route dispatch and before page meta, OG and
// static handling (the room-address parser is FFQ's, which is variant-blind).
// With MISTBOARD_GO_ENABLED on, Go is a public game and nothing here applies.
// With it off, only an admin reads a Go room, uncached and unindexed, and every
// refusal has the same body as an unknown id, so no status code says which.
export async function guardGoHttpRead(
  ctx: Pick<HttpApiContext, 'rooms'>,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (goEnabled()) return false;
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
  // Embeds and share cards exist to be read by strangers and are cached for
  // them, so with the switch off they are closed to admins as well.
  if (url.pathname === '/api/oembed' || url.pathname.startsWith('/og/')) return refuse();
  return goAdmits(await currentAccountUser(request)) ? false : refuse();
}
