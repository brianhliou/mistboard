import { isFairPlayMarked } from '../fair-play.js';
// Generic room-creation route factory for variant tenants.
//
// The per-variant `routes/<variant>-rooms.ts` handlers were ~73% identical
// boilerplate: the fail-closed game-spec + launch-flag gate, request parsing,
// the supported-surface gate (mode / rated / engine-id rejections), the
// PvE-engine seating, persistence + drain guards, room-factory result mapping,
// and the 201 envelope. This factory single-sources that logic; each route file
// keeps its exported names (`requests<Variant>`, `handle<Variant>Create`, the
// `<Variant>CreateContext` type, the PvE seat helper) and supplies a small
// config + a closure that maps the resolved inputs onto its concrete
// `create<Variant>Room` signature.
//
// Fail-closed invariant (see CLAUDE.md "Variant dispatch is fail-closed"): each
// instance binds exactly one gameSpecId and its own matcher. There is NO
// catch-all default; an unknown spec never resolves to a tenant here — the
// game-spec gate and the disjoint per-tenant matchers keep unknown ids out.
//
// NOT covered here (left as one-offs): live-engine-seat RESERVATION tenants
// (dark-xiangqi — it reserves a seat before the persistence
// gate, a different step order) and
// correspondence (days-per-move allowlist, account-required, mode-based
// matcher). Those keep their bespoke handlers.

import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import {
  defaultClockIncrementMs,
  defaultClockInitialMs,
  isAllowedEngineTimeControl,
  playableEngineTimeControl,
  type RoomTimeControl,
} from '@mistboard/game';
import { type DrainCreate, RESUMABLE_PVE_GAME_SPECS } from '../deploy-gate.js';
import { ratedEnabled } from '../feature-flags.js';
import { gateGameSpecRequest } from '../game-spec-request-gate.js';
import type { UserAccount } from '../persistence.js';
import * as persistence from '../persistence.js';
import { isAllowedRatedTimeControl, parseRoomTimeControl, writeJson } from '../routes/lib.js';
import { lobbyOffersRated } from './registry.js';

// The HTTP-context slice every tenant create handler reads. Each tenant's
// concrete `<Variant>CreateContext` (which also carries its bound
// `create<Variant>Room`) structurally satisfies this.
export type TenantRoomCreateBaseContext = {
  databaseRequired: boolean;
  refusesCreate(create?: DrainCreate): boolean;
  drainDeadlineMs(): number | null;
};

// The type-erased room-factory result the route maps onto HTTP. A tenant's
// concrete result (`{ ok: true; room: {...} } | { ok: false; error: '<x>_disabled' | ... }`)
// is assignable to this: the room's `rated` is optional and the error union
// widens to `string`.
export type TenantRoomCreateResult =
  | { ok: true; room: { id: string; gameSpecId: string; rated?: boolean } }
  | { ok: false; error: string };

// Inputs the route resolves from the request body. The tenant closure maps
// these onto its real `create<Variant>Room` signature (arg order/shape varies).
export type TenantRoomCreateParams<Pref extends string, Seat extends string> = {
  timeControl: RoomTimeControl | undefined;
  preferredColor: Pref | undefined;
  rated: boolean;
  engine: { engineId: string; seat: Seat; botId?: string } | undefined;
};

// The outcome of a create request's `rated` field: the flag to forward to the
// room factory, or the refusal to write.
export type RatedRoomGate =
  | { ok: true; rated: boolean }
  | { ok: false; status: number; error: string };

/**
 * Rated friend rooms, lichess-style: a PvP room may be rated wherever the
 * variant's lobby rates its seeks (`offered`, from registry lobbyOffersRated),
 * when the rated switch is on, the creator is signed in and the pace is a rated
 * one. Bot games never rate. The second seat's account requirement is enforced
 * where seats are handed out (seat-session.ts: 'rated requires account').
 *
 * Shared by the route factory below and the bespoke Fog Xiangqi route so the
 * two cannot disagree on what a rated request needs.
 */
export function gateRatedRoomRequest(args: {
  requested: unknown;
  mode: 'pvp' | 'pve' | null;
  offered: boolean;
  accountUser: UserAccount | null;
  timeControl: RoomTimeControl | undefined;
  unsupportedSurfaceError: string;
}): RatedRoomGate {
  if (args.requested !== true) return { ok: true, rated: false };
  if (args.mode !== 'pvp' || !args.offered) {
    return { ok: false, status: 501, error: args.unsupportedSurfaceError };
  }
  if (!ratedEnabled()) return { ok: false, status: 403, error: 'rated_disabled' };
  if (!args.accountUser) return { ok: false, status: 401, error: 'rated_requires_account' };
  if (isFairPlayMarked(args.accountUser)) {
    return { ok: false, status: 403, error: 'rated_account_marked' };
  }
  // Fail CLOSED on a missing time control too: a rated room needs a real clock.
  if (!args.timeControl || !isAllowedRatedTimeControl(args.timeControl)) {
    return { ok: false, status: 400, error: 'rated_time_control_unsupported' };
  }
  return { ok: true, rated: true };
}

// Engine policy for the PvE branch.
export type TenantEnginePolicy<Seat extends string> =
  // PvP-only: no engine branch. `rejectEngineId` mirrors the tenants that fold
  // `body.engineId !== undefined` into their unsupported-surface gate.
  | { kind: 'none'; rejectEngineId: boolean }
  // The server seats the bots itself, always, and the client never asks for
  // one. Mahjong: a table needs four players, so every room is bot-seated and
  // 'pvp' vs 'pve' is not a choice anybody makes. Both modes are accepted and
  // mean the same room, because a player clicking "play the computer" and a
  // player following a bare create link should not get different answers.
  // `engineId` is the bot it seats, for the clocks that bot can play.
  | { kind: 'always-seated'; engineId: string }
  // Server-owned engine seated opposite the human. `seats` is
  // [firstMover, secondMover]; the human keeps the first-mover seat by default.
  | {
      kind: 'seated';
      defaultEngineId: string;
      isEngineClientId(engineId: string): boolean;
      // A known engine held off by its own launch flag answers 404 `<x>_disabled`
      // instead of `invalid_engine`, the same signal a disabled variant gives, so the
      // release smoke skips a held bot and still fails one whose binary is missing.
      heldEngineError?(engineId: string): `${string}_disabled` | undefined;
      seats: readonly [Seat, Seat];
    };

export type TenantRoomsRouteConfig<
  Ctx extends TenantRoomCreateBaseContext,
  Pref extends string,
  Seat extends string,
> = {
  gameSpecId: string;
  // snake_case wire prefix: `${errorPrefix}_disabled | _not_integrated | _unsupported_surface`.
  errorPrefix: string;
  // Whether the game-spec gate can report `${errorPrefix}_disabled` (a launch
  // flag). Mini Xiangqi has no flag, so it never runs the disabled branch.
  hasDisabledFlag: boolean;
  // A playtest open to some accounts while its flag is off (Three Kingdoms
  // banqi: admins, #684). With the flag off the gate reports
  // `${errorPrefix}_disabled`; this hook decides whether THIS requester is
  // let through anyway. Absent, the flag alone decides. The caller must hand
  // handleCreate the resolved account (null = guest, which it should refuse).
  admits?(accountUser: UserAccount | null): boolean;
  // Accepted preferredColor values (validation set); the parsed value forwards
  // to the factory as-is.
  preferredColors: readonly Pref[];
  engine: TenantEnginePolicy<Seat>;
  // No rated policy here on purpose: whether a room may be rated is derived
  // from the tenant's lobby (lobbyOffersRated) plus the engine policy (an
  // 'always-seated' table is never rated), so a route cannot disagree with Find
  // opponent about which variants rate.
  // Bind the tenant's concrete `create<Variant>Room` off the per-call context.
  createRoom(ctx: Ctx, params: TenantRoomCreateParams<Pref, Seat>): Promise<TenantRoomCreateResult>;
  // Optional matcher override; defaults to `body.gameSpecId === gameSpecId`.
  matchesCreateRequest?(body: Record<string, unknown>): boolean;
};

export type TenantRoomsRoute<Ctx extends TenantRoomCreateBaseContext> = {
  matchesCreateRequest(body: Record<string, unknown>): boolean;
  handleCreate(
    ctx: Ctx,
    response: ServerResponse,
    body: Record<string, unknown>,
    accountUser?: UserAccount | null,
  ): Promise<void>;
};

// The first-mover seat helper shared by every seated-engine tenant: the human
// keeps the first-mover seat by default, takes the second only when explicitly
// chosen, and coin-flips on 'random'. The engine takes the opposite seat.
export function resolveFirstMoverHumanSeat<Seat extends string>(
  preferred: string | undefined,
  seats: readonly [Seat, Seat],
  randomByte: number = randomBytes(1)[0]!,
): Seat {
  const [first, second] = seats;
  if (preferred === second) return second;
  if (preferred === 'random') return randomByte < 128 ? first : second;
  return first;
}

export function createTenantRoomsRoute<
  Ctx extends TenantRoomCreateBaseContext,
  Pref extends string = string,
  Seat extends string = string,
>(config: TenantRoomsRouteConfig<Ctx, Pref, Seat>): TenantRoomsRoute<Ctx> {
  const notIntegratedError = `${config.errorPrefix}_not_integrated`;
  const disabledError = `${config.errorPrefix}_disabled`;
  const unsupportedSurfaceError = `${config.errorPrefix}_unsupported_surface`;
  const acceptedColors = config.preferredColors as readonly string[];
  // Read per request, not at construction: route modules load before the
  // registrations that own the lobby capability.
  const ratedOffered = (): boolean =>
    config.engine.kind !== 'always-seated' && lobbyOffersRated(config.gameSpecId);

  const matchesCreateRequest =
    config.matchesCreateRequest ??
    ((body: Record<string, unknown>): boolean => body.gameSpecId === config.gameSpecId);

  function parseMode(body: Record<string, unknown>): 'pvp' | 'pve' | null {
    if (body.mode === 'pvp' || body.mode === 'pve') return body.mode;
    return null;
  }

  function parsePreferred(value: unknown): Pref | undefined {
    return typeof value === 'string' && acceptedColors.includes(value)
      ? (value as Pref)
      : undefined;
  }

  async function handleCreate(
    ctx: Ctx,
    response: ServerResponse,
    body: Record<string, unknown>,
    accountUser: UserAccount | null = null,
  ): Promise<void> {
    // 1. Fail-closed game-spec + launch-flag gate.
    const gate = gateGameSpecRequest({ gameSpecId: body.gameSpecId, variant: body.variant });
    if (body.gameSpecId !== config.gameSpecId) {
      if (gate.type === 'reject') {
        writeJson(response, gate.httpStatus, { error: gate.error });
        return;
      }
      writeJson(response, 501, { error: notIntegratedError });
      return;
    }
    if (
      config.hasDisabledFlag &&
      gate.type === 'reject' &&
      gate.error === disabledError &&
      !(config.admits?.(accountUser) ?? false)
    ) {
      writeJson(response, gate.httpStatus, { error: gate.error });
      return;
    }
    // A retired spec keeps its tenant (finished games replay, live ones finish)
    // but takes no new room: the gate's 410, before any seat or clock work.
    if (gate.type === 'reject' && gate.error === 'retired_game_spec') {
      writeJson(response, gate.httpStatus, { error: gate.error });
      return;
    }

    const mode = parseMode(body);
    const preferredColor = parsePreferred(body.preferredColor);
    // Omitting timeControl used to yield a room with NO clock at all
    // (createTenantRuntimeRoom only emits `clock-started` when one is supplied).
    // A clockless room past move 1 with both players gone is reachable by no
    // reaper -- nothing can flag it, the pregame window has passed, and the
    // leaver-forfeit needs exactly one seat absent -- so it sat in `playing`
    // until the process restarted. Defaulting rather than rejecting keeps the
    // long-standing "omit for a casual room" API shape working; it just gets the
    // same default clock the legacy stack already applies. Engine self-play is
    // untimed by design and runs headless in the worker, never through here.
    const parsedTimeControl =
      body.timeControl === undefined ? undefined : parseRoomTimeControl(body.timeControl);
    let timeControl =
      body.timeControl === undefined
        ? { initialMs: defaultClockInitialMs, incrementMs: defaultClockIncrementMs }
        : parsedTimeControl;
    const invalidTimeControl = body.timeControl !== undefined && !parsedTimeControl;

    // Supported-surface gate. Returns true when it has written a response.
    const runSurfaceGate = (): boolean => {
      const modeOk =
        config.engine.kind === 'none'
          ? mode === 'pvp'
          : config.engine.kind === 'always-seated'
            ? true
            : mode !== null;
      if (!modeOk) {
        writeJson(response, 501, { error: unsupportedSurfaceError });
        return true;
      }
      // An engine id is ACCEPTED and ignored where the server picks the seats
      // itself. The picker offers exactly one option for such a variant, so the
      // only id a client can send is the one it would have got anyway;
      // rejecting it instead made the Start button fail.
      if (
        config.engine.kind === 'none' &&
        config.engine.rejectEngineId &&
        body.engineId !== undefined
      ) {
        writeJson(response, 501, { error: unsupportedSurfaceError });
        return true;
      }
      return false;
    };

    // A malformed pace is a 400 before any surface question.
    if (invalidTimeControl) {
      writeJson(response, 400, { error: 'invalid_time_control' });
      return;
    }
    if (runSurfaceGate()) return;

    const ratedGate = gateRatedRoomRequest({
      requested: body.rated,
      mode,
      offered: ratedOffered(),
      accountUser,
      timeControl: timeControl ?? undefined,
      unsupportedSurfaceError,
    });
    if (!ratedGate.ok) {
      writeJson(response, ratedGate.status, { error: ratedGate.error });
      return;
    }
    const { rated } = ratedGate;

    if (ctx.databaseRequired && !persistence.isInitialized()) {
      writeJson(response, 503, { error: 'persistence_disabled' });
      return;
    }
    // PvE on a resumable spec is let through a pending drain (#559 step 2):
    // the restart pauses it and the new build resumes it, bot and all.
    const resumablePve =
      mode === 'pve' &&
      config.engine.kind === 'seated' &&
      RESUMABLE_PVE_GAME_SPECS.has(config.gameSpecId);
    if (ctx.refusesCreate({ resumablePve, nonResumablePve: mode === 'pve' && !resumablePve })) {
      writeJson(response, 503, { error: 'server_draining', restartAt: ctx.drainDeadlineMs() });
      return;
    }

    // A bot game opens only at a clock its bot can play out (#1484), refused as
    // the Fog floor is. The picker offers no such clock, so this meets a
    // hand-made request or an old page. A request that named no clock is moved to
    // the nearest one instead. Returns true when it has refused.
    const runEngineClockGate = (engineId: string): boolean => {
      if (!timeControl || isAllowedEngineTimeControl(config.gameSpecId, timeControl, engineId)) {
        return false;
      }
      if (body.timeControl === undefined) {
        timeControl = playableEngineTimeControl(config.gameSpecId, timeControl, engineId);
        return false;
      }
      writeJson(response, 400, { error: 'engine_time_control_unsupported' });
      return true;
    };
    if (config.engine.kind === 'always-seated' && runEngineClockGate(config.engine.engineId)) {
      return;
    }

    // PvE: seat the server-owned engine opposite the human.
    let engine: { engineId: string; seat: Seat; botId?: string } | undefined;
    if (config.engine.kind === 'seated' && mode === 'pve') {
      const enginePolicy = config.engine;
      const engineId =
        typeof body.engineId === 'string' && body.engineId.length > 0
          ? body.engineId
          : enginePolicy.defaultEngineId;
      const heldError = enginePolicy.heldEngineError?.(engineId);
      if (heldError) {
        writeJson(response, 404, { error: heldError });
        return;
      }
      if (!enginePolicy.isEngineClientId(engineId)) {
        writeJson(response, 400, { error: 'invalid_engine' });
        return;
      }
      if (runEngineClockGate(engineId)) return;
      const botId = typeof body.botId === 'string' ? body.botId : undefined;
      const [first, second] = enginePolicy.seats;
      const humanSeat = resolveFirstMoverHumanSeat(preferredColor, enginePolicy.seats);
      engine = {
        engineId,
        seat: humanSeat === first ? second : first,
        ...(botId ? { botId } : {}),
      };
    }

    const created = await config.createRoom(ctx, {
      timeControl: timeControl ?? undefined,
      preferredColor,
      rated,
      engine,
    });
    if (!created.ok) {
      const status =
        created.error === disabledError ? 404 : created.error === 'persistence_failure' ? 503 : 500;
      writeJson(response, status, { error: created.error });
      return;
    }
    writeJson(response, 201, {
      roomId: created.room.id,
      url: `/room/${encodeURIComponent(created.room.id)}`,
      mode,
      gameSpecId: created.room.gameSpecId,
      // What the room actually is, not what was asked for.
      rated: created.room.rated === true,
      region: 'global',
      ...(timeControl ? { timeControl } : {}),
    });
  }

  return { matchesCreateRequest, handleCreate };
}
