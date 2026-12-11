import type { IncomingMessage, ServerResponse } from 'node:http';
import { BANQI_SPEC_ID, banqiTruthView } from '@mistboard/game';
import type { BanqiEvent } from './banqi-runtime.js';
import { banqiTenant } from './banqi-tenant.js';
import { banqiEnabled } from './feature-flags.js';
import { finalizedTenantGame } from './finalized-tenant-game.js';
import * as persistence from './persistence.js';
import { writeJson } from './routes/lib.js';

export type BanqiFinalRevealPersistence = {
  getGameSummary(roomId: string): ReturnType<typeof persistence.getGameSummary>;
  loadRoomEvents(roomId: string): Promise<BanqiEvent[] | null>;
};

const liveStore: BanqiFinalRevealPersistence = {
  getGameSummary: (roomId) => persistence.getGameSummary(roomId),
  loadRoomEvents: (roomId) => persistence.loadRoomEvents<BanqiEvent>(roomId),
};

/** The deal is disclosed only through finalizedTenantGame's gate: a completed
 * summary and its authoritative event history must agree. */
export async function finalizedBanqiForReveal(
  roomId: string,
  store: BanqiFinalRevealPersistence = liveStore,
) {
  const finalized = await finalizedTenantGame(banqiTenant, BANQI_SPEC_ID, roomId, store);
  return finalized ? { roomId, finalizedAt: finalized.finalizedAt, state: finalized.state } : null;
}

export function createBanqiFinalRevealRoutes(
  deps: {
    store?: BanqiFinalRevealPersistence;
    enabled?(): boolean;
    persistenceReady?(): boolean;
  } = {},
) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    const match = /^\/api\/banqi\/games\/([^/]+)\/reveal$/.exec(pathname);
    if (!match) return false;
    response.setHeader('Cache-Control', 'no-store');
    const notFound = () => {
      if (request.method === 'HEAD') response.writeHead(404).end();
      else writeJson(response, 404, { error: 'not_found' });
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      writeJson(response, 405, { error: 'method_not_allowed' });
      return true;
    }
    if (
      !(deps.enabled ?? banqiEnabled)() ||
      !(deps.persistenceReady ?? persistence.isInitialized)()
    ) {
      notFound();
      return true;
    }
    let roomId: string;
    try {
      roomId = decodeURIComponent(match[1]!);
    } catch {
      notFound();
      return true;
    }
    const finalized = await finalizedBanqiForReveal(roomId, deps.store);
    if (!finalized) {
      notFound();
      return true;
    }
    // HEAD is readiness only. The default room flow never downloads identities
    // merely to decide whether its menu item may be enabled.
    if (request.method === 'HEAD') response.writeHead(204).end();
    else
      writeJson(response, 200, {
        roomId: finalized.roomId,
        finalizedAt: finalized.finalizedAt,
        view: banqiTruthView(finalized.state),
      });
    return true;
  };
}
