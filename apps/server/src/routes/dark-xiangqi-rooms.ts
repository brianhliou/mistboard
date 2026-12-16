import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  DARK_XIANGQI_SPEC_ID,
  defaultEngineTimeControl,
  isAllowedEngineTimeControl,
  type RoomTimeControl,
} from '@mistboard/game';
import type { DrainCreate } from '../deploy-gate.js';
import { reportEngineReservationFailure } from '../engine-reservation-refusal.js';
import {
  DARK_XIANGQI_DEFAULT_ENGINE_ID,
  isDarkXiangqiEngineClientId,
} from './../engines/registry.js';
import { gateGameSpecRequest } from './../game-spec-request-gate.js';
import type { UserAccount } from './../persistence.js';
import * as persistence from './../persistence.js';
import { lobbyOffersRated } from './../variant-tenant/registry.js';
import { gateRatedRoomRequest } from './../variant-tenant/rooms-route.js';
import { parseRoomTimeControl, writeJson } from './lib.js';

// The slice of server context this route needs; the registry entry binds the
// tenant's room factory in (dark-xiangqi-registration.ts).
export type DarkXiangqiCreateContext = {
  databaseRequired: boolean;
  refusesCreate(create?: DrainCreate): boolean;
  drainDeadlineMs(): number | null;
  reserveLiveEngineSeat(engineId: string, color: 'white' | 'black'): Promise<string | null>;
  releaseLiveEngineReservation(reservationId: string, reason: string): void;
  createDarkXiangqiRoom(
    timeControl?: RoomTimeControl,
    creatorPreference?: 'red' | 'black' | 'random',
    engine?: { engineId: string; seat: 'red' | 'black'; reservationId: string; botId?: string },
    rated?: boolean,
  ): Promise<
    | { ok: true; room: { id: string; gameSpecId: string; rated?: boolean } }
    | { ok: false; error: 'dark_xiangqi_disabled' | 'persistence_failure' | 'room_id_collision' }
  >;
};

export function requestsDarkXiangqi(body: Record<string, unknown>): boolean {
  return body.gameSpecId === DARK_XIANGQI_SPEC_ID;
}

export async function handleDarkXiangqiCreate(
  ctx: DarkXiangqiCreateContext,
  response: ServerResponse,
  body: Record<string, unknown>,
  accountUser: UserAccount | null = null,
): Promise<void> {
  const gameSpecGate = gateGameSpecRequest({
    gameSpecId: body.gameSpecId,
    variant: body.variant,
  });
  if (body.gameSpecId !== DARK_XIANGQI_SPEC_ID) {
    if (gameSpecGate.type === 'reject') {
      writeJson(response, gameSpecGate.httpStatus, { error: gameSpecGate.error });
      return;
    }
    writeJson(response, 501, { error: 'dark_xiangqi_not_integrated' });
    return;
  }
  if (gameSpecGate.type === 'reject' && gameSpecGate.error === 'dark_xiangqi_disabled') {
    writeJson(response, gameSpecGate.httpStatus, { error: gameSpecGate.error });
    return;
  }
  const mode = parseDarkXiangqiRoomMode(body);
  const preferredColor = parseDarkXiangqiPreferredColor(body.preferredColor);
  const timeControl =
    body.timeControl === undefined ? undefined : parseRoomTimeControl(body.timeControl);
  if (body.timeControl !== undefined && !timeControl) {
    writeJson(response, 400, { error: 'invalid_time_control' });
    return;
  }
  if (mode === null || (mode === 'pvp' && body.engineId !== undefined)) {
    writeJson(response, 501, { error: 'dark_xiangqi_unsupported_surface' });
    return;
  }
  // Rated friend rooms follow the lobby, exactly as on the factory-built routes.
  const ratedGate = gateRatedRoomRequest({
    requested: body.rated,
    mode,
    offered: lobbyOffersRated(DARK_XIANGQI_SPEC_ID),
    accountUser,
    timeControl: timeControl ?? undefined,
    unsupportedSurfaceError: 'dark_xiangqi_unsupported_surface',
  });
  if (!ratedGate.ok) {
    writeJson(response, ratedGate.status, { error: ratedGate.error });
    return;
  }
  const { rated } = ratedGate;
  // A custom pace (#1375) is open to casual Fog Xiangqi friend games, inside the
  // room clock range parseRoomTimeControl already enforced, as in routes/rooms.ts
  // for Fog Chess. Rated stays on the rated presets (the gate above). A bot game
  // takes only 5+5 or 10+5 (#1431): the engine needs a 5s increment (#283), and
  // it holds a seat for the whole game, so no custom pace and no Classical.
  // Checked before the seat reservation below, so a rejected request never holds one.
  // Human games are untouched: the floor belongs to the engine, not the variant.
  // An omitted pace resolves to the bot default (10+5) rather than the room
  // factory's default clock, so a caller that names no pace cannot bypass this
  // (see routes/rooms.ts for the same resolution on the fog chess side).
  if (
    mode === 'pve' &&
    timeControl &&
    !isAllowedEngineTimeControl(DARK_XIANGQI_SPEC_ID, timeControl)
  ) {
    writeJson(response, 400, { error: 'engine_time_control_unsupported' });
    return;
  }
  const engineDefault = mode === 'pve' ? defaultEngineTimeControl(DARK_XIANGQI_SPEC_ID) : null;
  const effectiveTimeControl =
    timeControl ??
    (engineDefault
      ? { initialMs: engineDefault.initialMs, incrementMs: engineDefault.incrementMs }
      : null);
  // Both refusals come before the seat reservation: a seat taken by a request
  // that then 503s sits leaked on the worker until its 10-minute expiry (four
  // of them filled every seat on 2026-10-01 during a release drain).
  if (ctx.databaseRequired && !persistence.isInitialized()) {
    writeJson(response, 503, { error: 'persistence_disabled' });
    return;
  }
  if (ctx.refusesCreate({ nonResumablePve: mode === 'pve' })) {
    writeJson(response, 503, { error: 'server_draining', restartAt: ctx.drainDeadlineMs() });
    return;
  }
  const botId = typeof body.botId === 'string' ? body.botId : undefined;
  let engine:
    | { engineId: string; seat: 'red' | 'black'; reservationId: string; botId?: string }
    | undefined;
  if (mode === 'pve') {
    const engineId =
      typeof body.engineId === 'string' && body.engineId.length > 0
        ? body.engineId
        : DARK_XIANGQI_DEFAULT_ENGINE_ID;
    if (!isDarkXiangqiEngineClientId(engineId)) {
      writeJson(response, 400, { error: 'invalid_engine' });
      return;
    }
    const humanColor = darkXiangqiPveHumanColor(preferredColor);
    const engineSeat: 'red' | 'black' = humanColor === 'red' ? 'black' : 'red';
    const engineColor = engineSeat === 'red' ? 'white' : 'black';
    let reservationId: string | null = null;
    let reservationError: unknown = null;
    try {
      reservationId = await ctx.reserveLiveEngineSeat(engineId, engineColor);
    } catch (err) {
      reservationError = err;
    }
    if (!reservationId) {
      // A full worker answers engine_busy, which the web setup retries, and logs
      // `live_engine_busy`, as on the Fog Chess route (#1431). It used to be
      // swallowed into engine_unavailable with no log line.
      const error = reportEngineReservationFailure(reservationError, {
        gameSpecId: DARK_XIANGQI_SPEC_ID,
        engineId,
        color: engineColor,
      });
      writeJson(response, 503, { error });
      return;
    }
    engine = { engineId, seat: engineSeat, reservationId, ...(botId ? { botId } : {}) };
  }

  let created: Awaited<ReturnType<DarkXiangqiCreateContext['createDarkXiangqiRoom']>>;
  try {
    created = await ctx.createDarkXiangqiRoom(
      effectiveTimeControl ?? undefined,
      preferredColor,
      engine,
      rated,
    );
  } catch (err) {
    if (engine) ctx.releaseLiveEngineReservation(engine.reservationId, 'room-create-failed');
    throw err;
  }
  if (!created.ok) {
    if (engine) ctx.releaseLiveEngineReservation(engine.reservationId, 'room-create-failed');
    const status =
      created.error === 'dark_xiangqi_disabled'
        ? 404
        : created.error === 'persistence_failure'
          ? 503
          : 500;
    writeJson(response, status, { error: created.error });
    return;
  }
  writeJson(response, 201, {
    roomId: created.room.id,
    url: `/room/${encodeURIComponent(created.room.id)}`,
    mode,
    gameSpecId: created.room.gameSpecId,
    rated: created.room.rated === true,
    region: 'global',
    // The EFFECTIVE pace, so a caller that named none learns what the pin gave
    // it rather than reading back silence and assuming the house default.
    ...(effectiveTimeControl ? { timeControl: effectiveTimeControl } : {}),
  });
}

function parseDarkXiangqiRoomMode(body: Record<string, unknown>): 'pvp' | 'pve' | null {
  if (body.mode === 'pvp' || body.mode === 'pve') return body.mode;
  return null;
}

function parseDarkXiangqiPreferredColor(value: unknown): 'red' | 'black' | 'random' | undefined {
  if (value === 'red' || value === 'black' || value === 'random') return value;
  return undefined;
}

export function darkXiangqiPveHumanColor(
  preferredColor: 'red' | 'black' | 'random' | undefined,
  randomByte = randomBytes(1)[0]!,
): 'red' | 'black' {
  if (preferredColor === 'black') return 'black';
  if (preferredColor === 'random') return randomByte < 128 ? 'red' : 'black';
  return 'red';
}
