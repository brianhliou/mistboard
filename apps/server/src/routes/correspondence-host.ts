import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from './../account-session.js';
import { clientIpForAnalytics } from './../analytics-server.js';
import * as persistence from './../persistence.js';
import {
  defaultHostReadDeps,
  HOST_PATH,
  type HostDeps,
  hostChallengeResult,
  hostGameStartedRecorder,
  hostInfoResult,
} from './correspondence-host-core.js';
import { acceptSeekResult, createSeekResult } from './correspondence-seeks.js';
import { type HttpApiContext, readJsonBody, requirePersistence, writeJson } from './lib.js';

export {
  anonymousHostStandingPreview,
  defaultHostReadDeps,
  HOST_DAYS_PER_MOVE,
  HOST_MAX_ACTIVE_GAMES,
  HOST_MAX_GAMES_PER_PLAYER,
  HOST_MAX_GAMES_PER_VARIANT,
  HOST_PATH,
  HOST_STANDING_SEEK_PREFIX,
  HOST_STANDING_SEEK_SPECS,
  type HostCounts,
  type HostDeps,
  type HostReadDeps,
  hostChallengeResult,
  hostInfoResult,
  hostSpecIds,
  hostStandingSeekId,
  hostStandingSpecIds,
  listHostStandingSeeks,
  parseHostStandingSeekId,
  type StandingHostPreview,
  type StandingHostSeek,
  viewHostStandingSeekResult,
} from './correspondence-host-core.js';

function defaultHostDeps(ctx: HttpApiContext, request: IncomingMessage): HostDeps {
  return {
    ...defaultHostReadDeps(),
    post: (host, body) =>
      createSeekResult(ctx, host, body, 'board', {
        skipOpenSeekCap: true,
        skipChallengeEmail: true,
        skipFirstMoveOwed: true,
      }),
    accept: (player, seekId) => acceptSeekResult(ctx, player, seekId, { hostGame: true }),
    cancel: async (host, seekId) => {
      await persistence.closeCorrespondenceSeek(seekId, 'cancelled', host.id);
    },
    started: hostGameStartedRecorder(() => clientIpForAnalytics(request), 'host_card'),
  };
}

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname !== HOST_PATH) return false;
  const method = request.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }
  if (!requirePersistence(response)) return true;
  const user = await currentAccountUser(request);
  const deps = defaultHostDeps(ctx, request);
  const result =
    method === 'GET'
      ? await hostInfoResult(user, deps)
      : await hostChallengeResult(user, user ? await readJsonBody(request) : {}, deps);
  writeJson(response, result.status, result.body);
  return true;
}
