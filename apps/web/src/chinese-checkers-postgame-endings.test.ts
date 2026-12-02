// Every way a Chinese checkers game can end must open on its review page
// (#1232). A real game won by filling the target (persisted termination
// `race`) showed "Postgame unavailable": the shared termination labels knew
// `race` only for Gomoku and Jungle and threw for any other variant. The
// earlier page test only had a resigned game.
//
// The record test replays that game's 133 moves (a trimmed copy of the served
// record, `review/fixtures/chinese-checkers-race-win.json`); it failed before
// `chinese-checkers` had a race label. The guard plays a game through the
// kernel to each ending the room can persist, maps the room's reason to the
// persisted termination with the server tenant's own table (read from its
// source, so a new ending there fails here until it is covered), and mounts
// the page for each.

import { readFileSync } from 'node:fs';
import {
  applyChineseCheckersMove,
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_BOT_LEVELS,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersMove,
  type ChineseCheckersRoomState,
  type ChineseCheckersRoomStatus,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersHomeHoles,
  chineseCheckersKernelState,
  chineseCheckersNeighbors,
  chooseChineseCheckersMove,
  createChineseCheckersRoomState,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
  randomChineseCheckersMove,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChineseCheckersPostgameResponse } from './chinese-checkers-postgame.js';
import raceWin from './review/fixtures/chinese-checkers-race-win.json';

const ROOM = 'ccp_endings';

type Player = (state: ChineseCheckersState) => ChineseCheckersMove | null;
type Finished = Extract<ChineseCheckersRoomStatus, { type: 'finished' }>;

/** The server tenant's room reason -> persisted termination table. */
function serverTerminations(): Record<string, string> {
  const source = readFileSync('../server/src/chinese-checkers-tenant.ts', 'utf8');
  const body = /const TERMINATIONS[^=]*=\s*\{([^}]*)\}/.exec(source)?.[1];
  if (!body) throw new Error('no TERMINATIONS table in the server tenant');
  return Object.fromEntries(
    [...body.matchAll(/'?([a-z-]+)'?:\s*'([a-z-]+)'/g)].map(([, reason, code]) => [reason, code]),
  );
}

/** A served record for a game of `moves` from the start, ending on `ending`
 *  when the moves themselves did not end it (a clock, a resignation). */
function record(
  moves: readonly ChineseCheckersMove[],
  options: { ending?: Finished; at?: (ply: number) => number; roomId?: string } = {},
): ChineseCheckersPostgameResponse {
  const roomId = options.roomId ?? ROOM;
  const at = options.at ?? ((ply: number) => 1_000 + ply * 1_000);
  let state: ChineseCheckersRoomState = createChineseCheckersRoomState(roomId);
  const view = (s: ChineseCheckersRoomState) => getChineseCheckersPlayerView(s, 'red', true);
  const history: ChineseCheckersPostgameResponse['history']['truth'] = [
    { ply: 0, at: at(0), view: view(state) },
  ];
  const timeline: ChineseCheckersPostgameResponse['timeline'] = [];
  moves.forEach((move, index) => {
    const color = state.status.type === 'playing' ? state.status.turn : 'red';
    const next = applyChineseCheckersRoomMove(state, move);
    if (!next.ok) throw new Error(`ply ${index + 1}: ${next.reason}`);
    state = next.state;
    timeline.push({ type: 'move-played', at: at(index + 1), color, move });
    history.push({ ply: index + 1, at: at(index + 1), view: view(state) });
  });
  if (options.ending) {
    if (state.status.type !== 'playing') throw new Error('the moves already ended the game');
    state = { ...state, status: options.ending };
    history[history.length - 1] = { ...history[history.length - 1]!, view: view(state) };
  }
  if (state.status.type !== 'finished') throw new Error('the game did not finish');
  const { winner, reason } = state.status;
  const termination = serverTerminations()[reason];
  if (!termination) throw new Error(`the server persists no termination for ${reason}`);
  return {
    game: {
      roomId,
      variant: 'chinese-checkers',
      mode: 'pve',
      result: winner === 'red' ? 'red-wins' : winner === 'blue' ? 'blue-wins' : 'draw',
      termination,
      plyCount: moves.length,
      rated: false,
      initialMs: 600_000,
      incrementMs: 5_000,
      players: [
        { color: 'red', name: 'Alice', kind: 'guest' },
        { color: 'blue', name: 'Bot Level 4', kind: 'engine' },
      ],
    },
    view: view(state),
    history: { truth: history },
    timeline,
  };
}

/** Plays from the start until the kernel ends the game, or `maxPlies` moves. */
function play(players: Record<ChineseCheckersSide, Player>, maxPlies = Infinity) {
  let state: ChineseCheckersState = chineseCheckersKernelState(
    createChineseCheckersRoomState(ROOM),
  );
  const moves: ChineseCheckersMove[] = [];
  let lastMover: ChineseCheckersSide | null = null;
  while (state.status.type === 'playing' && moves.length < maxPlies) {
    lastMover = state.turn;
    const move = players[state.turn](state);
    if (!move) throw new Error('no move in a playing game');
    const next = applyChineseCheckersMove(state, move);
    if (!next.ok) throw new Error(next.reason);
    state = next.state;
    moves.push(move);
  }
  return { moves, status: state.status, lastMover };
}

const bot =
  (seed: number): Player =>
  (state) =>
    chooseChineseCheckersMove(state, {
      level: 4,
      seed: seed + state.ply,
      maxNodes: CHINESE_CHECKERS_BOT_LEVELS[4].nodes,
    })?.move ?? null;
const random =
  (seed: number): Player =>
  (state) =>
    randomChineseCheckersMove(state, seed);

/** Plays any move that hands the opponent the game, else a random one: the
 *  side that fills its own home's last hole loses on its own move. */
const giveaway =
  (seed: number): Player =>
  (state) =>
    getChineseCheckersLegalMoves(state).find((move) => {
      const next = applyChineseCheckersMove(state, move);
      return (
        next.ok &&
        next.state.status.type === 'finished' &&
        next.state.status.winner !== null &&
        next.state.status.winner !== state.turn
      );
    }) ?? randomChineseCheckersMove(state, seed);

/** Moves its last-moved piece back where it came from, else its first move:
 *  two of these repeat the start position. */
const shuffler = (): Player => {
  let last: ChineseCheckersMove | null = null;
  return (state) => {
    const legal = getChineseCheckersLegalMoves(state);
    const back = last && legal.find((move) => move.from === last!.to && move.to === last!.from);
    last = back ?? legal[0] ?? null;
    return last;
  };
};

const hexDistance = (a: number, b: number) => {
  const x = CHINESE_CHECKERS_HOLES[a]!;
  const y = CHINESE_CHECKERS_HOLES[b]!;
  return (Math.abs(x.q - y.q) + Math.abs(x.r - y.r) + Math.abs(x.s - y.s)) / 2;
};

/** One-move lookahead on a board score; a move that ends the game by leaving
 *  the opponent no move always wins the comparison. */
const greedy =
  (score: (board: ChineseCheckersState['board']) => number): Player =>
  (state) => {
    let best: ChineseCheckersMove | null = null;
    let bestValue = -Infinity;
    for (const move of getChineseCheckersLegalMoves(state)) {
      const next = applyChineseCheckersMove(state, move);
      if (!next.ok) continue;
      const value =
        next.state.status.type === 'finished' && next.state.status.reason === 'no-moves'
          ? Infinity
          : score(next.state.board);
      if (value > bestValue) {
        bestValue = value;
        best = move;
      }
    }
    return best;
  };

/** Red keeps its pieces home (one shuffles out and back) while Blue builds a
 *  wall in front of Red's home until Red has no move. The wall is every hole
 *  Red could reach from a full home, blocked step by step. */
function trapGame() {
  const home = chineseCheckersHomeHoles('red', 15);
  const homeSet = new Set(home);
  const wall = new Set<number>();
  for (let round = 0; round < 20; round += 1) {
    const board: ChineseCheckersState['board'] = Array(121).fill(null);
    for (const hole of home) (board as (ChineseCheckersSide | null)[])[hole] = 'red';
    for (const hole of wall) (board as (ChineseCheckersSide | null)[])[hole] = 'blue';
    const start = chineseCheckersKernelState(createChineseCheckersRoomState(ROOM));
    const reach = getChineseCheckersLegalMoves({ ...start, board, repetitions: {} }).map(
      (move) => move.to,
    );
    if (reach.length === 0) break;
    const steps = reach.filter((to) => chineseCheckersNeighbors(to).some((n) => homeSet.has(n)));
    for (const to of steps.length > 0 ? steps : reach) wall.add(to);
  }
  const wallHoles = [...wall];
  const red = greedy((board) => {
    let score = 0;
    board.forEach((piece, hole) => {
      if (piece !== 'red') return;
      score += homeSet.has(hole) ? 100 : -Math.min(...home.map((h) => hexDistance(hole, h)));
    });
    return score;
  });
  const blue = greedy((board) => {
    const open = wallHoles.filter((hole) => board[hole] !== 'blue');
    let score = (wallHoles.length - open.length) * 1000;
    board.forEach((piece, hole) => {
      if (piece === 'blue' && !wall.has(hole) && open.length > 0)
        score -= Math.min(...open.map((w) => hexDistance(hole, w)));
    });
    return score;
  });
  return play({ red, blue });
}

describe('Chinese checkers review page, every ending', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    document.body.innerHTML = '<div id="app"></div>';
  });
  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  async function mount(payload: ChineseCheckersPostgameResponse) {
    const roomId = payload.game.roomId;
    window.history.replaceState(null, '', `/chinese-checkers/game/${roomId}`);
    vi.resetModules();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const ours = String(input).startsWith('/api/chinese-checkers/games/');
        return new Response(JSON.stringify(ours ? payload : {}), {
          status: ours ? 200 : 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const { currentLocale } = await import('./i18n/locale.js');
    const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
    await ensureLocaleCatalog(currentLocale());
    const { mountChineseCheckersPostgame, chineseCheckersPostgameModel } = await import(
      './chinese-checkers-postgame.js'
    );
    const { reviewOutcomeLine } = await import('./review/game-review-meta.js');
    // The pieces the page runs, outside its catch, so a failure names itself.
    const model = chineseCheckersPostgameModel(payload, roomId);
    const summary = reviewOutcomeLine(model.outcome, payload.game.termination, 'chinese-checkers');
    const root = document.querySelector<HTMLDivElement>('#app')!;
    await mountChineseCheckersPostgame(root, roomId);
    await vi.advanceTimersByTimeAsync(0);
    return { root, model, summary };
  }

  function expectReviewed(root: HTMLElement, plies: number) {
    expect(root.textContent).not.toContain('Postgame unavailable');
    expect(root.querySelector('.review-shell__center .cc-live-board svg.cc-board')).not.toBeNull();
    // One button per move in the move list.
    expect(
      root.querySelectorAll('.review-shell__right .move-tree button.move-tree__move'),
    ).toHaveLength(plies);
  }

  it('opens the recorded 133-move game Red won by filling its target', async () => {
    const moves = raceWin.moves.map(([from, to]) => ({ from: from!, to: to! }));
    const payload = record(moves, {
      roomId: raceWin.game.roomId,
      at: (ply) => 1_796_208_606_042 + (ply === 0 ? 0 : raceWin.moves[ply - 1]![2]!),
    });
    // The rebuild lands where the served record did.
    expect(payload.view.status).toEqual(raceWin.finalStatus);
    expect(
      payload.view.board.flatMap((piece, hole) => (piece ? [`${hole}:${piece}`] : [])),
    ).toEqual(raceWin.finalBoard);
    expect(payload.game.termination).toBe(raceWin.game.termination);
    // The game block as served (names, times, engine) in place of the stub.
    payload.game = {
      ...payload.game,
      ...raceWin.game,
      variant: 'chinese-checkers',
    } as ChineseCheckersPostgameResponse['game'];
    const { root, model, summary } = await mount(payload);
    expect(model.moves).toHaveLength(133);
    expect(summary).toMatch(/Red/);
    expect(summary).toMatch(/target filled/i);
    expectReviewed(root, 133);
  });

  const endings: Array<{
    name: string;
    reason: string;
    game: () => { moves: ChineseCheckersMove[]; ending?: Finished };
    winner: ChineseCheckersSide | null;
    label: RegExp;
    lastMover?: ChineseCheckersSide;
  }> = [
    {
      name: 'Red fills its target on its own move',
      reason: 'home',
      winner: 'red',
      lastMover: 'red',
      label: /target filled/i,
      game: () => play({ red: bot(2), blue: random(2) }),
    },
    {
      name: 'Blue fills its target on its own move',
      reason: 'home',
      winner: 'blue',
      lastMover: 'blue',
      label: /target filled/i,
      game: () => play({ red: random(1), blue: bot(1) }),
    },
    {
      name: "Blue wins on Red's move (Red fills the last hole of its own home)",
      reason: 'home',
      winner: 'blue',
      lastMover: 'red',
      label: /target filled/i,
      game: () => play({ red: giveaway(1), blue: bot(1) }),
    },
    {
      name: 'Red is left with no move',
      reason: 'no-moves',
      winner: 'blue',
      lastMover: 'blue',
      label: /no legal moves/i,
      game: trapGame,
    },
    {
      name: 'the start position stands a third time',
      reason: 'repetition',
      winner: null,
      label: /repetition/i,
      game: () => play({ red: shuffler(), blue: shuffler() }),
    },
    {
      name: 'the ply cap is reached',
      reason: 'ply-cap',
      winner: null,
      label: /draw/i,
      game: () => play({ red: random(1), blue: random(100) }),
    },
    ...(
      [
        ['resignation', 'red', /resignation/i],
        ['timeout', 'red', /timeout/i],
        ['abandonment', 'blue', /abandon/i],
        ['agreement', null, /draw/i],
      ] as const
    ).map(([reason, winner, label]) => ({
      name: `a ${reason} after twelve moves`,
      reason,
      winner,
      label,
      game: () => ({
        ...play({ red: random(3), blue: random(4) }, 12),
        ending: { type: 'finished', winner, reason } as Finished,
      }),
    })),
  ];

  it('covers every ending the server tenant persists', () => {
    expect([...new Set(endings.map((ending) => ending.reason))].sort()).toEqual(
      Object.keys(serverTerminations()).sort(),
    );
  });

  it.each(endings)('opens a game where $name', async (ending) => {
    const game = ending.game();
    const payload = record(game.moves, { ending: game.ending });
    const status = payload.view.status as Finished;
    expect(status.reason).toBe(ending.reason);
    expect(status.winner).toBe(ending.winner);
    if (ending.lastMover && 'lastMover' in game) expect(game.lastMover).toBe(ending.lastMover);
    const { root, model, summary } = await mount(payload);
    expect(model.moves).toHaveLength(game.moves.length);
    expect(summary).toMatch(ending.label);
    if (ending.winner) expect(summary).toContain(ending.winner === 'red' ? 'Red' : 'Blue');
    expectReviewed(root, game.moves.length);
  });
});
