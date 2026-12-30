import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DARK_CHESS_SPEC_ID,
  defaultEngineTimeControl,
  type GameSpecId,
  isAllowedEngineTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './../account-session.js';
import { BANQI_PLAYABLE_ENGINES, banqiEngineAvailable } from '../banqi-engine.js';
import { isBotSpecPlayable, parsePublicBotId } from './../bot-profile-policy.js';
import {
  MISTY_DUCK_PLAYABLE_ENGINES,
  mistyDuckEngineAvailable,
} from '../duck-xiangqi-misty-engine.js';
import { playableLiveEngines } from './../engine-registry.js';
import { reportEngineReservationFailure } from '../engine-reservation-refusal.js';
import { isFairPlayMarked } from '../fair-play.js';
import { ratedEnabled } from './../feature-flags.js';
import { isFFQBanqiRequest } from './../ffq-banqi-access.js';
import { firstPartyBotEngineFor, firstPartyBotForId } from './../first-party-bots.js';
import { gateGameSpecRequest } from './../game-spec-request-gate.js';
import { InternalEngineClientError } from './../internal-engine-client.js';
import { INTERNAL_BANQI_ENGINE_ID } from '../internal-engine-test.js';
import { JUNGLE_PLAYABLE_MISTY_TIERS } from '../jungle-engine.js';
import { JUNGLE_FLIP_PLAYABLE_ENGINES, jungleFlipEngineAvailable } from '../jungle-flip-engine.js';
import { liveGameIdentityForRequest } from '../live-game-admission.js';
import { findLiveBotGame, unjoinedBotRoom } from '../my-live-games.js';
import * as persistence from './../persistence.js';
import { createWithPairing } from './../room-pairing.js';
import { isJunglePlayableEngineClientId } from '../server-jungle-engine.js';
import { registeredVariantTenants } from './../variant-tenant/registry.js';
import { handleCorrespondenceCreate, requestsCorrespondence } from './correspondence-rooms.js';
import {
  type HttpApiContext,
  isAllowedRatedTimeControl,
  parseRoomTimeControl,
  parseVariantId,
  readJsonBody,
  requireMethod,
  writeJson,
} from './lib.js';

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === '/api/rooms') {
    if (!requireMethod(request, response, 'POST')) return true;
    const rawBody = await readJsonBody(request);
    // Claim either FFQ selector before bot resolution or another tenant.
    // A missing registration must retain the fallback gate's rejection.
    if (isFFQBanqiRequest(rawBody)) {
      const account = await currentAccountUser(request);
      const gate = gateGameSpecRequest(rawBody, account);
      const registration = registeredVariantTenants().find(
        (entry) => entry.gameSpecId === 'ffq-banqi',
      );
      if (gate.type === 'reject') {
        writeJson(response, gate.httpStatus, { error: gate.error });
        return true;
      }
      if (await refusesSecondBotGame(ctx, request, response, rawBody, account)) return true;
      if (registration) {
        // A PvP room made here is a friend link (#1229); a bot room drops it.
        await createWithPairing('friend-link', () =>
          registration.http.handleCreate(ctx, request, response, rawBody, account),
        );
        return true;
      }
    }
    const body = await resolveBotRoomRequest(response, rawBody);
    if (!body) return true;
    // A correspondence friend invite (#1059), any eligible spec, guest or
    // account: claimed before the tenant matchers, which claim on gameSpecId
    // alone and would open a live room.
    if (requestsCorrespondence(body)) {
      const registration = registeredVariantTenants().find(
        (entry) => entry.gameSpecId === body.gameSpecId,
      );
      await createWithPairing('correspondence-friend-link', () =>
        handleCorrespondenceCreate(
          { ...ctx, createCorrespondenceRoom: registration?.createCorrespondenceRoom },
          response,
          body,
        ),
      );
      return true;
    }
    // One live bot game at a time (#1459), for every variant: checked here,
    // after correspondence (never counted) and before any tenant or the chess
    // path, so no create route can skip it.
    if (await refusesSecondBotGame(ctx, request, response, body)) return true;
    // Variant tenants claim their create requests via the registry; each
    // tenant's handler owns its flag/rated/engine gates and error strings.
    // A registry miss falls through to the chess path below. The requester's
    // account is resolved here, once, for any rated request, so a tenant cannot
    // forget it and turn every rated friend room into a 401.
    for (const registration of registeredVariantTenants()) {
      if (registration.http.matchesCreateRequest(body)) {
        const accountUser = body.rated === true ? await currentAccountUser(request) : null;
        await createWithPairing('friend-link', () =>
          registration.http.handleCreate(ctx, request, response, body, accountUser),
        );
        return true;
      }
    }
    const gameSpecGate = gateGameSpecRequest({
      gameSpecId: body.gameSpecId,
      variant: body.variant,
    });
    if (gameSpecGate.type === 'reject') {
      writeJson(response, gameSpecGate.httpStatus, { error: gameSpecGate.error });
      return true;
    }
    const mode = parseRoomMode(body);
    const variant = parseVariantId(typeof body.variant === 'string' ? body.variant : null);
    const engineId = mode === 'pve' ? parsePlayablePveEngineId(body.engineId) : null;
    // preferredColor: caller's requested side. Three explicit values
    // ('white' | 'black' | 'random') OR omitted entirely:
    //   - 'white' / 'black' → deterministic. PvE pre-seats engine on the
    //     opposite side; PvP stores creatorPreference so first arrival
    //     gets the requested color and second arrival gets the other.
    //   - 'random' → coinflip. PvE picks engine seat at creation; PvP
    //     uses randomSeating on connect.
    //   - omitted → backward-compat. Legacy first-come-first-served:
    //     creator (first arrival) gets white, invitee gets black. PvE
    //     falls through to the legacy engineColor body field (still
    //     accepted for smoke scripts/bots), then seats the HUMAN as the
    //     first mover — matching resolveFirstMoverHumanSeat, which every
    //     tenant route uses. An omitted side means "nobody asked", and
    //     nobody asking should not cost the player the opening move.
    // Distinguishing omitted from explicit 'random' is load-bearing for
    // the documented backward-compat contract.
    const preferredColor: 'white' | 'black' | 'random' | undefined =
      body.preferredColor === 'white' ||
      body.preferredColor === 'black' ||
      body.preferredColor === 'random'
        ? body.preferredColor
        : undefined;
    let engineColor: 'white' | 'black';
    if (mode === 'pve') {
      if (preferredColor === 'white') engineColor = 'black';
      else if (preferredColor === 'black') engineColor = 'white';
      else if (preferredColor === 'random')
        engineColor = randomBytes(1)[0]! < 128 ? 'white' : 'black';
      else if (body.engineColor === 'white') engineColor = 'white';
      else if (body.engineColor === 'black') engineColor = 'black';
      else engineColor = 'black';
    } else {
      engineColor = 'black';
    }
    const pvpRandomSeating = mode === 'pvp' && preferredColor === 'random';
    const pvpCreatorPreference: 'white' | 'black' | undefined =
      mode === 'pvp' && (preferredColor === 'white' || preferredColor === 'black')
        ? preferredColor
        : undefined;
    const timeControl =
      body.timeControl === undefined ? undefined : parseRoomTimeControl(body.timeControl);
    if (!mode) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'invalid_mode' }));
      return true;
    }
    // Engine games are never rated. Explicit rated requests are account-gated
    // before room creation so guests cannot accidentally start a casual room
    // that looked rated in the setup UI.
    const accountUser = mode === 'pve' ? null : await currentAccountUser(request);
    if (body.rated === true && mode === 'pve') {
      response.writeHead(501, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'rated_unsupported_surface' }));
      return true;
    }
    if (body.rated === true && !ratedEnabled()) {
      response.writeHead(403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'rated_disabled' }));
      return true;
    }
    if (body.rated === true && !accountUser) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'rated_requires_account' }));
      return true;
    }
    // A stats-excluded account creates a rated room like any signed-in account
    // (2026-11-26); the seat gate refuses a second excluded account.
    if (body.rated === true && isFairPlayMarked(accountUser)) {
      writeJson(response, 403, { error: 'rated_account_marked' });
      return true;
    }
    const rated =
      mode === 'pve'
        ? false
        : ratedEnabled() &&
          body.rated !== false &&
          accountUser !== null &&
          !isFairPlayMarked(accountUser);
    if (body.timeControl !== undefined && !timeControl) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'invalid_time_control' }));
      return true;
    }
    if (mode === 'pve' && body.engineId !== undefined && !engineId) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'invalid_engine' }));
      return true;
    }
    // A custom pace (#1375) is open to casual Fog Chess friend games, inside the
    // room clock range parseRoomTimeControl already enforced. Rated stays on the
    // rated presets, checked next; a bot game is held to 5+5 or 10+5 below
    // (#1431). (Xiangqi variants are delegated above, so this only sees dark-chess.)
    if (rated && timeControl && !isAllowedRatedTimeControl(timeControl)) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'rated_time_control_unsupported' }));
      return true;
    }
    // An engine that cannot honor a pace must not be handed one. Fog Chess Misty
    // loses on time at 3+2 and worse at 1+1 (#283), and a Fog bot holds an
    // engine seat for the whole game, so PvE there takes only 5+5 or 10+5
    // (#1431): no custom pace, no Classical, by the shared policy the picker
    // narrows to. Same
    // defense-in-depth as the off-menu check above: the UI mirrors this, it does
    // not enforce it. (Tenant variants delegate before this point; their create
    // handler, variant-tenant/rooms-route.ts, makes the same check per bot.)
    //
    // An OMITTED time control resolves to the bot default (10+5) rather than
    // falling through to the room factory's default clock, which is the house
    // 3+2 — the very pace the floor exists to refuse. Callers that name no pace
    // (the prod engine smokes, bot clients) would otherwise bypass the floor
    // entirely. An EXPLICIT pace below the floor is still refused, because the
    // caller asked for something the engine cannot play.
    const createdGameSpecId: GameSpecId = DARK_CHESS_SPEC_ID;
    if (
      mode === 'pve' &&
      timeControl &&
      !isAllowedEngineTimeControl(createdGameSpecId, timeControl, engineId)
    ) {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'engine_time_control_unsupported' }));
      return true;
    }
    const engineDefault = mode === 'pve' ? defaultEngineTimeControl(createdGameSpecId) : null;
    const effectiveTimeControl =
      timeControl ??
      (engineDefault
        ? { initialMs: engineDefault.initialMs, incrementMs: engineDefault.incrementMs }
        : null);
    if (ctx.databaseRequired && !persistence.isInitialized()) {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'persistence_disabled' }));
      return true;
    }
    if (ctx.refusesCreate({ nonResumablePve: mode === 'pve' })) {
      response.writeHead(503, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'server_draining', restartAt: ctx.drainDeadlineMs() }));
      return true;
    }
    const selectedEngineId = engineId ?? ctx.pveBuiltinEngineClientId;
    const selectedBotId = mode === 'pve' && typeof body.botId === 'string' ? body.botId : null;
    let engineReservationId: string | null = null;
    try {
      if (mode === 'pve') {
        engineReservationId = await ctx.reserveLiveEngineSeat(selectedEngineId, engineColor);
      }
      // A PvP room made here is a friend link (#1229); createRoom drops it on PvE.
      const room = await createWithPairing('friend-link', () =>
        ctx.createRoom(mode, variant, selectedEngineId, effectiveTimeControl ?? undefined, rated, {
          engineColor,
          ...(engineReservationId ? { engineReservationId } : {}),
          ...(selectedBotId ? { botId: selectedBotId } : {}),
          ...(pvpRandomSeating ? { randomSeating: true } : {}),
          ...(pvpCreatorPreference ? { creatorPreference: pvpCreatorPreference } : {}),
        }),
      );
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          roomId: room.id,
          url: `/room/${encodeURIComponent(room.id)}`,
          mode: room.mode,
          gameSpecId: room.gameSpecId,
          region: room.region ?? 'global',
        }),
      );
      return true;
    } catch (err) {
      if (engineReservationId) {
        ctx.releaseLiveEngineReservation(engineReservationId, 'room-create-failed');
      }
      if (err instanceof InternalEngineClientError) {
        // One log line per refusal; a full worker logs `live_engine_busy` (#1431).
        const error = reportEngineReservationFailure(err, {
          gameSpecId: variant,
          engineId: selectedEngineId,
          color: engineColor,
        });
        writeJson(response, 503, { error });
        return true;
      }
      throw err;
    }
  }

  const abandonMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/abandon$/);
  if (abandonMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    const roomId = decodeURIComponent(abandonMatch[1]!);
    const body = await readJsonBody(request);
    const seatToken = typeof body.seatToken === 'string' ? body.seatToken : '';
    if (!seatToken) {
      writeJson(response, 400, { error: 'missing_seat_token' });
      return true;
    }
    const result = await ctx.abandonRoom(roomId, seatToken);
    if (result.ok) {
      writeJson(response, 200, { ok: true });
      return true;
    }
    const statusByError = { not_found: 404, unauthorized: 401, already_terminal: 409 } as const;
    writeJson(response, statusByError[result.error], { error: result.error });
    return true;
  }

  return false;
}

/**
 * Refuses a timed bot game while the requester already has one unfinished
 * (#1459): 409 `bot_game_in_progress` with the game in progress, the same
 * entry the Game in progress card shows, so the client can link to it.
 *
 * Exempt: requests that are not PvE (friend rooms, correspondence, which is
 * claimed before this), the admin-only internal Banqi engine canary
 * (`internalEngineTest`), and a request with no identity at all (no account,
 * no browser id: the release smokes and engine probes). Engine matches and
 * EvE never come through this route; they run in the worker. A PvP game in
 * progress does not block a bot game.
 */
export async function refusesSecondBotGame(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  body: Record<string, unknown>,
  account?: Awaited<ReturnType<typeof currentAccountUser>>,
): Promise<boolean> {
  const pve = body.mode === 'pve' || (body.mode === undefined && body.botId !== undefined);
  if (!pve || isInternalBanqiCanaryRequest(body)) return false;
  const user = account === undefined ? await currentAccountUser(request) : account;
  // Operating and test accounts (stats-excluded) may run several boards at
  // once to test them (decided 2026-12-20).
  if (persistence.isStatsExcluded(user)) return false;
  const identity = liveGameIdentityForRequest(request, user);
  const keys = [
    identity.userId ? `u:${identity.userId}` : null,
    identity.deviceId ? `d:${identity.deviceId}` : null,
  ].filter((key): key is string => key !== null);
  const now = Date.now();
  const game = findLiveBotGame(ctx, identity, now) ?? pendingBotRoomFor(ctx, keys, now);
  if (game) {
    writeJson(response, 409, {
      error: 'bot_game_in_progress',
      roomId: game.roomId,
      url: game.url,
      game,
    });
    return true;
  }
  rememberCreatedBotRoom(response, keys);
  return false;
}

// The bot room each identity created last, for PENDING_BOT_ROOM_MS or until a
// player joins it (#1459). Rooms live in this process's memory, so this does
// too.
const PENDING_BOT_ROOM_MS = 2 * 60_000;
const pendingBotRooms = new Map<string, { roomId: string; at: number }>();

function pendingBotRoomFor(ctx: HttpApiContext, keys: readonly string[], now: number) {
  for (const key of keys) {
    const pending = pendingBotRooms.get(key);
    if (!pending) continue;
    const game =
      now - pending.at <= PENDING_BOT_ROOM_MS ? unjoinedBotRoom(ctx, pending.roomId) : null;
    if (game) return game;
    pendingBotRooms.delete(key);
  }
  return null;
}

/** Records the room id a 201 create answer names, under each identity key. */
function rememberCreatedBotRoom(response: ServerResponse, keys: readonly string[]): void {
  if (keys.length === 0) return;
  const end = response.end.bind(response) as (...args: unknown[]) => ServerResponse;
  response.end = ((...args: unknown[]) => {
    const [chunk] = args;
    if (response.statusCode === 201 && (typeof chunk === 'string' || Buffer.isBuffer(chunk))) {
      try {
        const roomId = (JSON.parse(String(chunk)) as { roomId?: unknown }).roomId;
        if (typeof roomId === 'string') {
          const at = Date.now();
          if (pendingBotRooms.size > 10_000) {
            for (const [key, entry] of pendingBotRooms) {
              if (at - entry.at > PENDING_BOT_ROOM_MS) pendingBotRooms.delete(key);
            }
          }
          for (const key of keys) pendingBotRooms.set(key, { roomId, at });
        }
      } catch {
        // Not a JSON create answer: nothing to remember.
      }
    }
    return end(...args);
  }) as ServerResponse['end'];
}

// Exactly the shape the Banqi route sends down its admin-only canary path
// (banqi-rooms.ts handleBanqiCreate), so the exemption cannot be borrowed by a
// request some other route would treat as an ordinary bot game.
function isInternalBanqiCanaryRequest(body: Record<string, unknown>): boolean {
  return (
    body.gameSpecId === 'banqi' &&
    body.engineId === INTERNAL_BANQI_ENGINE_ID &&
    body.internalEngineTest === true
  );
}

export async function resolveBotRoomRequest(
  response: ServerResponse,
  body: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  if (body.botId === undefined) return body;
  const requestedBotId = parsePublicBotId(body.botId);
  if (!requestedBotId) {
    writeJson(response, 400, { error: 'invalid_bot_id' });
    return null;
  }
  if (!persistence.isInitialized()) {
    writeJson(response, 503, { error: 'persistence_disabled' });
    return null;
  }
  if (body.mode !== undefined && body.mode !== 'pve') {
    writeJson(response, 400, { error: 'bot_requires_pve' });
    return null;
  }
  // Pre-consolidation bot ids keep working: canonicalize before the DB lookup
  // (the merged profile is the public row; legacy rows are unlisted).
  const botId = firstPartyBotForId(requestedBotId)?.id ?? requestedBotId;
  const bot = await persistence.getPublicBotForPlay(botId);
  if (!bot) {
    writeJson(response, 404, { error: 'bot_not_found' });
    return null;
  }
  // A multi-variant bot accepts any of its supported specs; omitted picks the
  // bot's default. The per-spec engine comes from the first-party profile;
  // single-variant (community) bots keep their stored engine.
  const gameSpecId = body.gameSpecId === undefined ? bot.play.gameSpecId : body.gameSpecId;
  if (
    typeof gameSpecId !== 'string' ||
    !(gameSpecId === bot.play.gameSpecId || bot.supportedGameSpecIds.includes(gameSpecId))
  ) {
    writeJson(response, 400, { error: 'bot_game_spec_conflict' });
    return null;
  }
  if (!isBotSpecPlayable(gameSpecId)) {
    writeJson(response, 404, { error: 'bot_not_found' });
    return null;
  }
  let engineId =
    firstPartyBotEngineFor(botId, gameSpecId) ??
    (gameSpecId === bot.play.gameSpecId ? bot.play.engineId : null);
  if (!engineId) {
    writeJson(response, 400, { error: 'bot_game_spec_conflict' });
    return null;
  }
  if (body.engineId !== undefined) {
    // Only Misty's numbered levels accept a tier override, in the games below.
    // Match the playable table exactly: historical aliases, random anchors,
    // unknown ids and other variants' engines must never fall back to L7.
    const tiers =
      botId !== 'misty'
        ? []
        : gameSpecId === 'banqi'
          ? BANQI_PLAYABLE_ENGINES
          : gameSpecId === 'jungle-flip'
            ? JUNGLE_FLIP_PLAYABLE_ENGINES
            : gameSpecId === 'jungle'
              ? JUNGLE_PLAYABLE_MISTY_TIERS
              : gameSpecId === 'duck-xiangqi'
                ? MISTY_DUCK_PLAYABLE_ENGINES
                : [];
    const tier = tiers.find((candidate) => candidate.id === body.engineId);
    if (!tier) {
      writeJson(response, 400, { error: 'bot_engine_conflict' });
      return null;
    }
    const available =
      gameSpecId === 'banqi'
        ? banqiEngineAvailable(tier.id)
        : gameSpecId === 'jungle-flip'
          ? jungleFlipEngineAvailable(tier.id)
          : gameSpecId === 'duck-xiangqi'
            ? mistyDuckEngineAvailable(tier.id)
            : gameSpecId === 'jungle' && isJunglePlayableEngineClientId(tier.id);
    if (!available) {
      writeJson(response, 400, { error: 'invalid_engine' });
      return null;
    }
    engineId = tier.id;
  }
  // The caller may pick any pace the target surface allows (the tenant/chess
  // time-control gates downstream stay authoritative); omitted resolves to
  // shared policy, NOT to the bot's stored clock.
  //
  // bot_profiles.play_initial_ms/play_increment_ms is DB state that predates
  // both the engine pin and the per-variant defaults, and every row still reads
  // the house 3+2. It is also the wrong SHAPE: one pace per BOT, where the
  // right pace belongs to the VARIANT — fairy-stockfish-level-N serves xiangqi
  // (10+5) and fortress-xiangqi (3+2), which one column cannot express. So the
  // profile is not the authority on what pace to start, and migrating the rows
  // would only re-create this drift the next time a default moves.
  //
  // defaultEngineTimeControl is the one bot pace (10+5 unless a variant names its own), which
  // also clears the fog engines' increment floor (#283). An EXPLICIT request
  // below that floor still falls through to the create gate and is refused
  // there.
  const resolved = defaultEngineTimeControl(gameSpecId);
  let timeControl = { initialMs: resolved.initialMs, incrementMs: resolved.incrementMs };
  if (body.timeControl !== undefined) {
    const requested = parseRoomTimeControl(body.timeControl);
    if (!requested) {
      writeJson(response, 400, { error: 'bot_time_control_conflict' });
      return null;
    }
    timeControl = requested;
  }
  return {
    ...body,
    botId,
    mode: 'pve',
    gameSpecId,
    engineId,
    timeControl,
    // preferredColor is deliberately NOT defaulted here: `...body` carries an
    // explicit request through, and an absent one stays absent so the seat
    // resolvers seat the human as the first mover. bot.play.preferredColor is a
    // hardcoded 'random' advertised on the profile, and reading it here is what
    // used to coin-flip every one-click bot start.
    rated: body.rated ?? false,
    ...(gameSpecId === 'dark-chess' ? { variant: 'dark-chess' } : {}),
  };
}

function parseRoomMode(body: Record<string, unknown>): 'pvp' | 'pve' | null {
  if (body.mode === 'pvp' || body.mode === 'pve') return body.mode;
  return null;
}

function parsePlayablePveEngineId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return playableLiveEngines().some((engine) => engine.id === value) ? value : null;
}
