import type { IncomingMessage, ServerResponse } from 'node:http';
import { maybeGameSpecForId } from '@mistboard/game/game-specs';
import { currentAccountUser } from '../account-session.js';
import { liveGameIdentityForRequest } from '../live-game-admission.js';
import { loadBotResults } from '../persistence-bot-results.js';
import { requireMethod, requirePersistence, writeJson } from './lib.js';

// GET /api/me/bot-results?gameSpecId=xiangqi: the caller's own recent results
// against each bot of one game, totals only. Signed in, the account's; otherwise
// those of the device named in x-mistboard-device-id, the id its games were
// recorded under. No device and no account is an empty answer, not an error.
export const BOT_RESULTS_PATH = '/api/me/bot-results';

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  if (pathname !== BOT_RESULTS_PATH) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  const spec = maybeGameSpecForId(parsedUrl.searchParams.get('gameSpecId') ?? '');
  if (!spec) {
    writeJson(response, 400, { error: 'invalid_game' });
    return true;
  }
  if (!requirePersistence(response)) return true;
  const { userId, deviceId } = liveGameIdentityForRequest(
    request,
    await currentAccountUser(request),
  );
  const player = userId ? { userId } : deviceId ? { deviceId } : null;
  const results = player ? await loadBotResults(player, spec.id) : [];
  writeJson(response, 200, { results }, { 'cache-control': 'private, no-store' });
  return true;
}
