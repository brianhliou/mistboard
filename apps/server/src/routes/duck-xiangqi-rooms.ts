/**
 * Duck Xiangqi room-create route: PvP, plus PvE against the Fairy-Stockfish
 * ladder that runs on the patched duck binary (duck-xiangqi-fsf-engine.ts) and
 * Misty's own engine where it is installed (duck-xiangqi-misty-engine.ts).
 */

import { DUCK_XIANGQI_SPEC_ID, type RoomTimeControl } from '@mistboard/game';
import type { DrainCreate } from '../deploy-gate.js';
import {
  DUCK_XIANGQI_DEFAULT_ENGINE_ID,
  duckXiangqiEngineAvailable,
  isDuckXiangqiEngineClientId,
} from './../server-duck-xiangqi-engine.js';
import { createTenantRoomsRoute } from './../variant-tenant/rooms-route.js';

export type DuckXiangqiCreateContext = {
  databaseRequired: boolean;
  refusesCreate(create?: DrainCreate): boolean;
  drainDeadlineMs(): number | null;
  createDuckXiangqiRoom(
    timeControl?: RoomTimeControl,
    creatorPreference?: 'red' | 'black' | 'random',
    rated?: boolean,
    engine?: { engineId: string; seat: 'red' | 'black'; botId?: string },
  ): Promise<
    | { ok: true; room: { id: string; gameSpecId: string; rated: boolean } }
    | {
        ok: false;
        error: 'duck_xiangqi_disabled' | 'persistence_failure' | 'room_id_collision';
      }
  >;
};

const DUCK_XIANGQI_SEATS = ['red', 'black'] as const;

const duckXiangqiRoute = createTenantRoomsRoute<
  DuckXiangqiCreateContext,
  'red' | 'black' | 'random',
  'red' | 'black'
>({
  gameSpecId: DUCK_XIANGQI_SPEC_ID,
  errorPrefix: 'duck_xiangqi',
  hasDisabledFlag: true,
  preferredColors: ['red', 'black', 'random'],
  engine: {
    kind: 'seated',
    defaultEngineId: DUCK_XIANGQI_DEFAULT_ENGINE_ID,
    isEngineClientId: isDuckXiangqiEngineClientId,
    // Misty's level needs a binary and a net this box may lack.
    heldEngineError: (engineId) =>
      isDuckXiangqiEngineClientId(engineId) && !duckXiangqiEngineAvailable(engineId)
        ? 'duck_xiangqi_disabled'
        : undefined,
    seats: DUCK_XIANGQI_SEATS,
  },
  // Rated friend rooms follow the lobby (rooms-route.ts gateRatedRoomRequest):
  // PvP may be rated wherever Find opponent is; PvE never is.
  createRoom: (ctx, { timeControl, preferredColor, rated, engine }) =>
    ctx.createDuckXiangqiRoom(timeControl, preferredColor, rated, engine),
});

export const requestsDuckXiangqi = duckXiangqiRoute.matchesCreateRequest;
export const handleDuckXiangqiCreate = duckXiangqiRoute.handleCreate;
