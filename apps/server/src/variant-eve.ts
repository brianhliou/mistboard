// Engine-vs-engine (EvE) game loop for tenant variants, driven by a per-variant
// adapter.
//
// This is the loop that rates a bot ladder: `engine:enqueue-tournament` queues
// pairings, the engine worker plays each one through `playVariantEngineGame`,
// and `engine:elo-report` / `engine:bot-rating-import` turn the results into
// the published bot ratings. It used to exist for standard xiangqi only
// (xiangqi-engine-game.ts, now a thin wrapper), which is why the fortress and
// duck ladders shipped hand-interpolated and unmeasured: nothing could play them
// against each other. A new variant becomes rateable by registering an adapter
// in variant-eve-registry.ts, and variant-eve-registry.test.ts fails the build
// for any tenant that offers an engine ladder without one.
//
// The adapter is the five things the loop cannot know about a variant: how to
// replay its events (the tenant), how to enumerate legal moves, how a move
// round-trips to the engine's UCI dialect, how to ask the engine, and the
// selection rules the LIVE path applies around the search. The last one is the
// important one: a rating is only meaningful if the rated bot is the bot a
// player is offered, so the immediate-loss guard (xiangqi, fortress) and the
// take-the-win scan (duck) run here exactly as they do in the live room.

import { applyTenantEvent, replayTenantEvents } from './variant-tenant/runtime.js';
import type {
  TenantGameStateLike,
  TenantRoomEvent,
  VariantTenant,
} from './variant-tenant/tenant.js';

export type VariantEveTier = {
  id: string;
  movetimeMs: number;
};

export type VariantEveAdapter<
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string,
> = {
  /** `games.variant` for the EvE rows, and the first-party bot map key. */
  gameSpecId: Spec;
  /** Seat colours, first mover first. eve_games names the first-mover slot white_engine_id. */
  colors: readonly [C, C];
  // biome-ignore lint/suspicious/noExplicitAny: the loop never reads Kind or View.
  tenant: VariantTenant<any, C, M, State, any, Spec>;
  /** Resolve an engine id to its playing tier; null for engines this variant cannot play. */
  tierFor(engineId: string | undefined): VariantEveTier | null;
  /**
   * The EvE-only uniformly-random mover, the 0-Elo anchor. Never player-facing.
   * An adapter without one plays games for data only: nothing can rate it
   * (no anchor, so no rating_policy is ever stamped on its jobs).
   */
  randomEngineId?: string;
  /**
   * For an engine that is a standalone binary the image may or may not carry
   * (railpack fetches banqi-engine and jungle-engine behind build flags): the
   * worker capability a task of this variant requires, and the probe that says
   * whether this box has the binary. A worker without it never claims the task,
   * so a missing binary leaves the game queued instead of failing it.
   */
  requiredCapability?: string;
  available?(): boolean;
  legalMoves(state: State): readonly M[];
  moveToUci(move: M): string;
  legalMoveForUci(legalMoves: readonly M[], uci: string): M | null;
  /**
   * Server-secret per-game setup (a jieqi deal), stamped on the room-created event
   * the way the live runtime does. Seeded from the pairing's opening seed, so the two
   * colour orders of a pairing play the same deal.
   */
  createSetup?(seed: bigint): unknown;
  /**
   * Ask the engine for a move given the UCI history from the start position. `context`
   * carries the game's events and the mover, for variants whose engine input is not a
   * move list (jieqi: a redacted FEN built from the events, as the mover sees it).
   */
  search(
    engineId: string,
    history: string[],
    opts: { movetimeMs: number },
    context: { events: readonly unknown[]; color: string },
  ): Promise<{ best: string | null }>;
  /**
   * Live-path selection that runs BEFORE the search and replaces it when it
   * returns a move (duck: capture the general on offer without searching).
   */
  beforeSearch?(state: State, legalMoves: readonly M[], color: C): M | null;
  /**
   * Live-path selection that runs AFTER the search on the validated move
   * (xiangqi, fortress: swap a move that hangs mate-in-one for one that does not).
   */
  guard?(state: State, chosen: M, legalMoves: readonly M[]): M;
};

// biome-ignore lint/suspicious/noExplicitAny: registry slot; call sites narrow through the adapter's own methods.
export type AnyVariantEveAdapter = VariantEveAdapter<any, any, any, any>;

export type VariantEveMoveRequest<M> = {
  engineId: string;
  history: string[];
  legalMoves: readonly M[];
  tier: VariantEveTier;
  events: readonly unknown[];
  color: string;
};

/** Returns the engine's move as UCI, or null when it has none. Injectable for tests. */
export type VariantEveMoveProvider<M> = (
  request: VariantEveMoveRequest<M>,
) => Promise<string | null>;

export type VariantEveGameResult<C extends string, M, Spec extends string> = {
  events: TenantRoomEvent<C, M, Spec>[];
  plyCount: number;
  result: `${C}-wins` | 'draw' | null;
  status: 'completed' | 'aborted';
  termination: string;
  totalThinkTimeMs: number;
};

export type VariantEveGameInput<C extends string, M, Spec extends string> = {
  firstEngineId: string;
  secondEngineId: string;
  maxPlies: number;
  moveProvider?: VariantEveMoveProvider<M>;
  onEvent?: (event: TenantRoomEvent<C, M, Spec>, seq: number) => Promise<void>;
  openingPolicy?: Record<string, unknown>;
  roomId: string;
  /**
   * The game's own seed (eve_games.seed). It deals the hidden setup when the
   * opening policy names no seed, so every game of a ladder gets its own deal.
   */
  seed?: string;
  startedAt?: number;
  /** Uniform random source for the random mover; injectable for deterministic tests. */
  rng?: () => number;
};

export async function playVariantEngineGame<
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string,
>(
  adapter: VariantEveAdapter<C, M, State, Spec>,
  input: VariantEveGameInput<C, M, Spec>,
): Promise<VariantEveGameResult<C, M, Spec>> {
  const [first, second] = adapter.colors;
  const firstTier = requiredTier(adapter, input.firstEngineId);
  const secondTier = requiredTier(adapter, input.secondEngineId);
  const startedAt = input.startedAt ?? Date.now();
  const moveProvider = input.moveProvider ?? defaultMoveProvider(adapter);
  const rng = input.rng ?? Math.random;
  type Event = TenantRoomEvent<C, M, Spec>;
  const setup = adapter.createSetup?.(seedFrom(input.openingPolicy?.seed ?? input.seed));
  const events: Event[] = [
    {
      type: 'room-created',
      at: startedAt,
      roomId: input.roomId,
      gameSpecId: adapter.gameSpecId,
      ...(setup !== undefined ? { setup } : {}),
    },
    {
      type: 'seat-assigned',
      at: startedAt,
      roomId: input.roomId,
      clientId: input.firstEngineId,
      seat: first,
    },
    {
      type: 'seat-assigned',
      at: startedAt,
      roomId: input.roomId,
      clientId: input.secondEngineId,
      seat: second,
    },
  ];
  const history: string[] = [];
  let totalThinkTimeMs = 0;
  for (let seq = 0; seq < events.length; seq++) {
    await input.onEvent?.(events[seq]!, seq);
  }

  // The projection is carried forward one event at a time. Replaying the whole
  // log every ply made a game O(n²) move applications, which blocked the worker's
  // event loop for ~0.4 s a ply late in long jieqi and fortress games (#476).
  let projection = replayTenantEvents(adapter.tenant, events);
  const replay = () => projection.state as State;
  const push = async (event: Event) => {
    events.push(event);
    projection = applyTenantEvent(adapter.tenant, projection, event);
    await input.onEvent?.(event, events.length - 1);
  };

  // Forced random opening: a paired seed gives both colour orders of a pairing
  // the same prefix, so the engines are compared on the same positions.
  const openingPlies = randomOpeningPlies(input.openingPolicy);
  let openingSeed = seedFrom(input.openingPolicy?.seed);
  while (history.length < Math.min(openingPlies, input.maxPlies)) {
    const state = replay();
    if (state.status.type !== 'playing') break;
    const legalMoves = adapter.legalMoves(state);
    if (legalMoves.length === 0) break;
    const move = legalMoves[Number(openingSeed % BigInt(legalMoves.length))]!;
    openingSeed = nextSeed(openingSeed);
    history.push(adapter.moveToUci(move));
    await push({
      type: 'move-played',
      at: startedAt + history.length,
      roomId: input.roomId,
      color: state.status.turn,
      move,
    });
  }

  const finished = (
    status: Extract<TenantGameStateLike<C>['status'], { type: 'finished' }>,
  ): VariantEveGameResult<C, M, Spec> => ({
    events,
    plyCount: history.length,
    result: status.winner === null ? 'draw' : `${status.winner}-wins`,
    status: 'completed',
    termination: status.reason,
    totalThinkTimeMs,
  });

  while (history.length < input.maxPlies) {
    const state = replay();
    if (state.status.type === 'finished') return finished(state.status);
    if (state.status.type !== 'playing') {
      return aborted(events, history.length, 'invalid-game-state', totalThinkTimeMs);
    }

    const color = state.status.turn;
    const legalMoves = adapter.legalMoves(state);
    if (legalMoves.length === 0) {
      return aborted(events, history.length, 'no-legal-moves', totalThinkTimeMs);
    }
    const engineId = color === first ? input.firstEngineId : input.secondEngineId;
    const tier = color === first ? firstTier : secondTier;
    const isRandom = adapter.randomEngineId !== undefined && engineId === adapter.randomEngineId;

    let move: M | null = null;
    const thinkStartedAt = Date.now();
    if (isRandom) {
      // The floor is uniformly random and nothing else: no guard, no win scan.
      move = legalMoves[Math.min(legalMoves.length - 1, Math.floor(rng() * legalMoves.length))]!;
    } else {
      move = adapter.beforeSearch?.(state, legalMoves, color) ?? null;
      if (move === null) {
        const uci = await moveProvider({
          engineId,
          history: [...history],
          legalMoves,
          tier,
          events: [...events],
          color,
        });
        move = uci === null ? null : adapter.legalMoveForUci(legalMoves, uci);
        if (move !== null && adapter.guard) move = adapter.guard(state, move, legalMoves);
      }
    }
    totalThinkTimeMs += Math.max(0, Date.now() - thinkStartedAt);
    if (move === null) {
      return aborted(events, history.length, 'engine-failure', totalThinkTimeMs);
    }
    history.push(adapter.moveToUci(move));
    await push({
      type: 'move-played',
      at: startedAt + Math.max(1, totalThinkTimeMs),
      roomId: input.roomId,
      color,
      move,
    });
  }

  // The ply cap stopped the loop (or the forced opening filled it). A game the
  // last allowed ply finished keeps its own result: a mate or a rules draw on
  // that ply is not a cap. A game still playing is closed by the server-authored
  // tournament-cap draw, persisted through onEvent before the result returns, so
  // the stored log replays to a finished game and its game page can load
  // (#1109). The row's termination stays 'truncated'.
  const state = replay();
  if (state.status.type === 'finished') return finished(state.status);
  if (state.status.type === 'playing' && adapter.tenant.rules.finishTournamentCap) {
    const lastAt = events[events.length - 1]!.at;
    await push({
      type: 'game-tournament-capped',
      at: Math.max(lastAt, startedAt + Math.max(1, totalThinkTimeMs)),
      roomId: input.roomId,
    });
  }
  return {
    events,
    plyCount: history.length,
    result: 'draw',
    status: 'completed',
    termination: 'truncated',
    totalThinkTimeMs,
  };
}

function requiredTier<
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string,
>(adapter: VariantEveAdapter<C, M, State, Spec>, engineId: string): VariantEveTier {
  if (adapter.randomEngineId !== undefined && engineId === adapter.randomEngineId) {
    return { id: engineId, movetimeMs: 0 };
  }
  const tier = adapter.tierFor(engineId);
  if (!tier) throw new Error(`engine ${engineId} is not a ${adapter.gameSpecId} engine profile`);
  return tier;
}

function defaultMoveProvider<
  C extends string,
  M,
  State extends TenantGameStateLike<C>,
  Spec extends string,
>(adapter: VariantEveAdapter<C, M, State, Spec>): VariantEveMoveProvider<M> {
  return async (request) => {
    const { best } = await adapter.search(
      request.engineId,
      request.history,
      { movetimeMs: request.tier.movetimeMs },
      { events: request.events, color: request.color },
    );
    return best;
  };
}

function aborted<C extends string, M, Spec extends string>(
  events: TenantRoomEvent<C, M, Spec>[],
  plyCount: number,
  termination: string,
  totalThinkTimeMs: number,
): VariantEveGameResult<C, M, Spec> {
  return { events, plyCount, result: null, status: 'aborted', termination, totalThinkTimeMs };
}

function randomOpeningPlies(policy: Record<string, unknown> | undefined): number {
  if (policy?.kind !== 'random_first_n_plies') return 0;
  const n = policy.n;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

export function seedFrom(value: unknown): bigint {
  if (typeof value === 'string') {
    try {
      return BigInt(value);
    } catch {
      let hash = 1469598103934665603n;
      for (const char of value) hash = (hash ^ BigInt(char.codePointAt(0)!)) * 1099511628211n;
      return hash & ((1n << 63n) - 1n);
    }
  }
  return 1n;
}

function nextSeed(seed: bigint): bigint {
  return (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 63n) - 1n);
}
