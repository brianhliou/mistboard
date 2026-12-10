// Random self-play core behind the committed variant-postgame fixtures
// (fixtures/variant-postgame/<gameSpecId>.jsonl). The CLI that writes them is
// generate-variant-fixtures.ts; variant-postgame-fixtures.test.ts regenerates
// each one from the seed in its room id and fails when a kernel change has
// moved it, so the drift lands on the commit that caused it (#401).
//
// For each tenant we drive random *legal* self-play using the tenant's OWN
// rules (createSetup / createInitialState / applyMove) plus a per-variant legal
// move enumerator from @mistboard/game, and emit a minimal tenant event log
// (room-created + move-played, natural termination).
//
// Deterministic: same seed -> byte-identical output. No network, no DB.

import {
  canonicalGoRoomMove,
  chineseCheckersKernelState,
  chooseChineseCheckersMove,
  createBanqiDeal,
  createJieqiDeal,
  createJungleFlipDeal,
  GOMOKU_DEALT_OPENINGS,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  getAtomicXiangqiLegalMoves,
  getBanqiLegalMoves,
  getChineseCheckersLegalMoves,
  getCrazyhouseXiangqiLegalMoves,
  getDuckXiangqiLegalTurns,
  getFortressXiangqiLegalMoves,
  getGoLegalPoints,
  getGomokuLegalMoves,
  getJieqiLegalMoves,
  getJungleFlipLegalMoves,
  getJungleLegalMoves,
  getStandardXiangqiLegalMoves,
  getLegalMoves as getXiangqiLegalMoves,
} from '@mistboard/game';
import { atomicXiangqiTenant } from './atomic-xiangqi-tenant.js';
import { banqiTenant } from './banqi-tenant.js';
import { chineseCheckersTenant } from './chinese-checkers-tenant.js';
import { crazyhouseXiangqiTenant } from './crazyhouse-xiangqi-tenant.js';
import { darkXiangqiTenant } from './dark-xiangqi-tenant.js';
import { duckXiangqiTenant } from './duck-xiangqi-tenant.js';
import { fortressXiangqiTenant } from './fortress-xiangqi-tenant.js';
import { goTenant } from './go-tenant.js';
import { gomokuTenant } from './gomoku-tenant.js';
import { jieqiTenant } from './jieqi-tenant.js';
import { jungleFlipTenant } from './jungle-flip-tenant.js';
import { jungleTenant } from './jungle-tenant.js';
import { xiangqiTenant } from './xiangqi-tenant.js';

// This is a cross-variant harness: each tenant has its own concrete
// Color/Move/State types, so it drives them through `any`.
// biome-ignore lint/suspicious/noExplicitAny: cross-variant harness, see above.
type AnyTenant = any;
// biome-ignore lint/suspicious/noExplicitAny: variant state is opaque to the harness.
type AnyState = any;
// biome-ignore lint/suspicious/noExplicitAny: variant move is opaque to the harness.
type AnyMove = any;

type Enumerate = (state: AnyState) => AnyMove[];

export type VariantSpec = {
  tenant: AnyTenant;
  enumerate: Enumerate;
  // Deterministic per-game setup from the harness's seeded RNG. Required for
  // tenants whose rules.createSetup mints a server-secret deal with a crypto RNG
  // (jieqi/banqi/jungle-flip): calling the deal builder with our
  // seeded RNG instead keeps the committed fixtures reproducible. Fixed setups
  // can call createSetup directly; omit only for tenants without createSetup.
  makeSetup?: (rng: () => number) => unknown;
  // The seat that logs `move`, when it is not the side to move: Go's scoring
  // actions are taken by either seat and carry it in `by`.
  actor?: (state: AnyState, move: AnyMove) => unknown;
};

// A point every neighbour of which is the mover's own stone: filling it is the
// one move random Go play must skip, or games never end in two passes.
function isOwnEye(state: GoRoomState, point: number, color: GoColor): boolean {
  const { size, board } = state.go;
  const col = point % size;
  const neighbours = [point - size, point + size];
  if (col > 0) neighbours.push(point - 1);
  if (col < size - 1) neighbours.push(point + 1);
  return neighbours.every((q) => q < 0 || q >= board.length || board[q] === color);
}

// Random Go: any legal stone but an own eye; a pass once none is left, which
// the room stamps with its dead-stone estimate when it ends play; then both
// seats accept the count, the side to move first.
function goFixtureMoves(state: GoRoomState): GoRoomMove[] {
  const { go } = state;
  if (go.phase === 'scoring') {
    const accepted = state.scoring?.accepted;
    const by: GoColor = accepted?.[go.turn] ? (go.turn === 'black' ? 'white' : 'black') : go.turn;
    return [{ type: 'accept', by }];
  }
  const stones = getGoLegalPoints(go).filter((point) => !isOwnEye(state, point, go.turn));
  if (stones.length > 0) return stones.map((point) => ({ type: 'place', point }));
  const pass = canonicalGoRoomMove(state, { type: 'pass' }, go.turn);
  return pass ? [pass] : [];
}

// A tenant is driven entirely through its own rules; the only per-variant wiring
// is the legal-move enumerator (the tenant contract only exposes isLegalMove).
// Perfect-info tenants use the "Open" enumerator; fog tenants use the base one
// (both operate on the canonical truth state the server owns).
export const VARIANTS: VariantSpec[] = [
  { tenant: jungleTenant, enumerate: (s) => getJungleLegalMoves(s) },
  {
    tenant: jungleFlipTenant,
    enumerate: (s) => getJungleFlipLegalMoves(s),
    makeSetup: (rng) => createJungleFlipDeal(rng),
  },
  {
    tenant: jieqiTenant,
    enumerate: (s) => getJieqiLegalMoves(s),
    makeSetup: (rng) => createJieqiDeal(rng),
  },
  {
    tenant: banqiTenant,
    enumerate: (s) => getBanqiLegalMoves(s),
    makeSetup: (rng) => createBanqiDeal(rng),
  },
  { tenant: fortressXiangqiTenant, enumerate: (s) => getFortressXiangqiLegalMoves(s) },
  // A duck turn is the cross product of ~44 piece moves and ~80 duck squares, so
  // the enumerator returns thousands of turns per ply. That is the shape the
  // harness's uniform pick wants: a duck placement is half the decision, and
  // picking the piece move first would bias the fixture toward tidy duck play.
  { tenant: duckXiangqiTenant, enumerate: (s) => getDuckXiangqiLegalTurns(s) },
  { tenant: atomicXiangqiTenant, enumerate: (s) => getAtomicXiangqiLegalMoves(s) },
  {
    tenant: xiangqiTenant,
    enumerate: (s) => getStandardXiangqiLegalMoves(s),
    makeSetup: () => xiangqiTenant.rules.createSetup!(),
  },
  { tenant: darkXiangqiTenant, enumerate: (s) => getXiangqiLegalMoves(s) },
  // Board moves and drops together: a drop is a move like any other.
  { tenant: crazyhouseXiangqiTenant, enumerate: (s) => getCrazyhouseXiangqiLegalMoves(s) },
  {
    tenant: gomokuTenant,
    enumerate: (s) => getGomokuLegalMoves(s),
    // Persist only the public opening, not its screening metadata. Hydration
    // must replay this exact deal rather than call the tenant's crypto RNG.
    makeSetup: (rng) => {
      const { stones, turn } =
        GOMOKU_DEALT_OPENINGS[Math.floor(rng() * GOMOKU_DEALT_OPENINGS.length)]!;
      return { stones, turn };
    },
  },
  // Admin-only until it ships (#1231); the seeder keeps it off public lists the
  // way the room does (seed-variant-fixtures.ts).
  {
    tenant: goTenant,
    enumerate: (s) => goFixtureMoves(s),
    makeSetup: () => goTenant.rules.createSetup!(),
    actor: (s, move) => move.by ?? s.status.turn,
  },
  // Uniform random play never gets ten pieces home: every seed tried ran to
  // the kernel's ply cap as a draw. The enumerator returns one bot move
  // instead, from a fixed search pinned here rather than read from the level
  // table (a retune of the ladder must not move this fixture), node-limited
  // with no clock and seeded from the ply, so the game is deterministic and
  // ends with a side home.
  {
    tenant: chineseCheckersTenant,
    enumerate: (s) => {
      const state = chineseCheckersKernelState(s);
      const pick = chooseChineseCheckersMove(state, {
        level: 1,
        config: { nodes: 800, maxDepth: 64, noise: 5, randomShare: 0 },
        seed: state.ply,
        maxNodes: 800,
      });
      return pick ? [pick.move] : getChineseCheckersLegalMoves(state);
    },
    // The setup is the fixed rules stamp a new room carries (the move 50 home
    // deadline), with no randomness, so the fixture plays under today's rules.
    makeSetup: () => chineseCheckersTenant.rules.createSetup!(),
  },
];

export const DEFAULT_BASE_SEED = 7;
export const DEFAULT_PLY_CAP = 400;

// Deterministic committed fixtures: a fixed base epoch keeps startedAt/endedAt
// sane in the postgame UI without depending on wall-clock at generation time.
const BASE_AT = Date.UTC(2026, 0, 1, 0, 0, 0);
const MOVE_INTERVAL_MS = 3000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type PlayResult = {
  events: unknown[];
  plies: number;
  status: string;
  finished: boolean;
};

// The fixture's room id carries its seed (`<prefix>sample_0108`), so a committed
// file names the game it should be.
export function fixtureRoomId(spec: VariantSpec, seed: number): string {
  return `${spec.tenant.roomIdPrefix}sample_${String(seed).padStart(4, '0')}`;
}

export function playRandomGame(spec: VariantSpec, seed: number, plyCap: number): PlayResult {
  const { tenant, enumerate } = spec;
  const rng = mulberry32(seed);
  const roomId = fixtureRoomId(spec, seed);

  // A tenant with hidden setup MUST supply a seeded makeSetup, otherwise its
  // rules.createSetup would mint a crypto-random deal and the fixture would not
  // be reproducible. Fail loudly rather than emit a non-deterministic fixture.
  if (tenant.rules.createSetup && !spec.makeSetup) {
    throw new Error(`${tenant.gameSpecId}: tenant has createSetup but no seeded makeSetup`);
  }
  const setup = spec.makeSetup ? spec.makeSetup(rng) : undefined;
  let state: AnyState = tenant.rules.createInitialState(roomId, setup);

  const events: unknown[] = [
    {
      type: 'room-created',
      at: BASE_AT,
      roomId,
      gameSpecId: tenant.gameSpecId,
      ...(setup === undefined ? {} : { setup }),
    },
  ];

  let plies = 0;
  while (state.status.type === 'playing') {
    if (plies >= plyCap) break;
    const legals = enumerate(state);
    if (legals.length === 0) break; // defensive: rules should have marked terminal
    const move = legals[Math.floor(rng() * legals.length)];
    const color = spec.actor ? spec.actor(state, move) : state.status.turn;
    state = tenant.rules.applyMove(state, move);
    plies += 1;
    events.push({
      type: 'move-played',
      at: BASE_AT + plies * MOVE_INTERVAL_MS,
      roomId,
      color,
      move,
    });
  }

  const finished = state.status.type === 'finished';
  const status = finished
    ? `${state.status.winner ?? 'draw'} / ${state.status.reason}`
    : `unfinished (${state.status.type})`;
  return { events, plies, status, finished };
}

// Try successive seeds until we land a naturally-terminating game (random play
// almost always terminates; this just skips the rare ply-cap truncation so the
// fixture is a clean finished game the postgame page can render).
export function findFinishedGame(
  spec: VariantSpec,
  baseSeed: number,
  plyCap: number,
): { result: PlayResult; seed: number } {
  for (let attempt = 0; attempt < 60; attempt++) {
    const seed = baseSeed + attempt * 101;
    const result = playRandomGame(spec, seed, plyCap);
    if (result.finished && result.plies >= 2) return { result, seed };
  }
  // Fall back to the base seed's game even if truncated, so every variant emits.
  return { result: playRandomGame(spec, baseSeed, plyCap), seed: baseSeed };
}

export function fixtureJsonl(events: readonly unknown[]): string {
  return `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;
}
