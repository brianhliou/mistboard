// The finished-game review at /chinese-checkers/game/:id (#1232). The pure
// model and the tree adapter must step a recorded game from the start position
// through every ply to the final board; the mounted page must show that same
// board at each step; flag off, it reads nothing. The record carries no board
// per ply (it would grow with the square of the game), so the boards each step
// is checked against come from replaying the timeline through the room rules.
//
// Planted failure: a record whose timeline drops a move must be refused, not
// reviewed as a shorter game.

import { readFileSync } from 'node:fs';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  type ChineseCheckersRoomState,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
  randomChineseCheckersMove,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ChineseCheckersPostgameResponse,
  checkedChineseCheckersAnalysis,
  chineseCheckersAnalyseFromHereHref,
  chineseCheckersPostgameModel,
} from './chinese-checkers-postgame.js';
import { chineseCheckersReviewPosition } from './review/chinese-checkers-review.js';
import { makeChineseCheckersTreeAdapter } from './review/chinese-checkers-tree-adapter.js';
import type * as ceval from './review/engine/ceval.js';
import { computeGameAnalysis } from './review/game-analysis.js';
import { createGameTree } from './review/game-tree.js';

const ROOM = 'ccp_review';

/** The selector list of seat-disc-ink.css's red-and-blue family block: the
 *  block whose second seat wears the blue ink. */
function redBlueInkScope(): string {
  const css = readFileSync('src/seat-disc-ink.css', 'utf8');
  const block = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , body]) =>
    /--seat-second-ink:\s*var\(--ink-blue\)/.test(body ?? ''),
  );
  if (!block?.[1]) throw new Error('no red-and-blue ink block');
  return block[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
}

/** Every seat-disc ink class under `root`, sorted and deduplicated. */
function seatDiscInks(root: ParentNode): string[] {
  return [
    ...new Set(
      [...root.querySelectorAll('.seat-disc')].flatMap((disc) =>
        [...disc.classList].filter((name) => name.startsWith('seat-disc--')),
      ),
    ),
  ].sort();
}
const PLIES = 6;

/** Six moves (the last legal move each time), then Blue resigns. */
function fixture(): ChineseCheckersPostgameResponse {
  let state: ChineseCheckersRoomState = createChineseCheckersRoomState(
    ROOM,
    CHINESE_CHECKERS_DEFAULT_RULES,
  );
  const view = (s: ChineseCheckersRoomState) => getChineseCheckersPlayerView(s, 'red', true);
  const history: ChineseCheckersPostgameResponse['history']['truth'] = [{ ply: 0, at: 1_000 }];
  const timeline: ChineseCheckersPostgameResponse['timeline'] = [
    { type: 'room-created', at: 1_000 },
  ];
  for (let ply = 1; ply <= PLIES; ply += 1) {
    const color = state.status.type === 'playing' ? state.status.turn : 'red';
    const legal = getChineseCheckersLegalMoves(chineseCheckersKernelState(state));
    const move = legal[legal.length - 1]!;
    const next = applyChineseCheckersRoomMove(state, move);
    if (!next.ok) throw new Error(next.reason);
    state = next.state;
    const at = 1_000 + ply * 2_000;
    timeline.push({ type: 'move-played', at, color, move });
    history.push({ ply, at });
  }
  const finished: ChineseCheckersRoomState = {
    ...state,
    status: { type: 'finished', winner: 'red', reason: 'resignation' },
  } as ChineseCheckersRoomState;
  timeline.push({ type: 'seat-resigned', at: 20_000, color: 'blue' });
  return {
    game: {
      roomId: ROOM,
      variant: 'chinese-checkers',
      mode: 'pve',
      result: 'red-wins',
      termination: 'resignation',
      plyCount: PLIES,
      rated: false,
      initialMs: 300_000,
      incrementMs: 5_000,
      players: [
        { color: 'red', name: 'Alice' },
        { color: 'blue', name: 'Misty Level 3' },
      ],
    },
    view: view(finished),
    history: { truth: history },
    timeline,
  };
}

/** The fixture with a recorded clock on every ply, as the server's record
 *  carries one: both sides at `initialMs` less a second per ply. */
function withClocks(
  payload: ChineseCheckersPostgameResponse,
  initialMs: number,
  incrementMs: number,
): ChineseCheckersPostgameResponse {
  payload.history.truth = payload.history.truth.map((snapshot, ply) => ({
    ...snapshot,
    clock: {
      activeColor: null,
      initialMs,
      incrementMs,
      remainingMs: { red: initialMs - ply * 1_000, blue: initialMs - ply * 1_000 },
      runningSince: null,
    },
  }));
  return payload;
}

/** The board after each ply (0 is the start), replayed from the timeline
 *  through the room rules, independent of the review's tree adapter. */
function replayedBoards(payload: ChineseCheckersPostgameResponse) {
  let state = createChineseCheckersRoomState(ROOM, CHINESE_CHECKERS_DEFAULT_RULES);
  const boards = [state.board];
  for (const entry of payload.timeline) {
    if (entry.type !== 'move-played' || !entry.move) continue;
    const next = applyChineseCheckersRoomMove(state, entry.move);
    if (!next.ok) throw new Error(next.reason);
    state = next.state;
    boards.push(state.board);
  }
  return boards;
}

const occupied = (board: readonly unknown[]) =>
  board.flatMap((cell, hole) => (cell ? [String(hole)] : [])).sort();

describe('Chinese checkers postgame model', () => {
  it('steps the recorded moves from the start position through every ply to the final board', () => {
    const payload = fixture();
    const boards = replayedBoards(payload);
    expect(boards).toHaveLength(PLIES + 1);
    expect(boards.at(-1)).toEqual(payload.view.board);
    const model = chineseCheckersPostgameModel(payload, ROOM);
    expect(model.moves).toHaveLength(PLIES);
    expect(model.moveTimes).toEqual(Array(PLIES).fill(2_000));
    expect(model.outcome).toEqual({ winner: 'Red' });
    expect(model.red?.name).toBe('Alice');
    expect(model.blue?.name).toBe('Misty Level 3');
    const adapter = makeChineseCheckersTreeAdapter(CHINESE_CHECKERS_DEFAULT_RULES);
    const tree = createGameTree(adapter, model.moves);
    const mainline = tree.mainlinePath();
    expect(mainline).toHaveLength(PLIES);
    for (let ply = 0; ply <= PLIES; ply += 1) {
      const node = tree.nodeAt(mainline.slice(0, ply))!;
      const shown = adapter.project(node.truth)[0]!.view;
      expect(shown.board, `ply ${ply}`).toEqual(boards[ply]);
    }
    expect(tree.nodeAt(mainline)!.truth.board).toEqual(payload.view.board);
    // Labels are the plain from-to hole names the export writes.
    expect(model.moves.map((move) => adapter.moveLabel(move, tree.root.truth))).toEqual(
      model.moves.map((move) => formatChineseCheckersMove(move)),
    );
    expect(adapter.moveLabel(model.moves[0]!, tree.root.truth)).toMatch(
      /^[a-q]\d{1,2}-[a-q]\d{1,2}$/,
    );
  });

  // The starting-corner deadline (#1232): the review replays under the rules
  // the game was played under, as served, never today's defaults.
  it('carries the served rules: stamped, unstamped as no deadline, and refuses bad ones', () => {
    expect(chineseCheckersPostgameModel(fixture(), ROOM).rules).toEqual(
      CHINESE_CHECKERS_DEFAULT_RULES,
    );
    const unstamped = fixture();
    const { homeDeadlineMove: _dropped, ...rest } = unstamped.view.rules;
    unstamped.view = { ...unstamped.view, rules: rest as typeof unstamped.view.rules };
    expect(chineseCheckersPostgameModel(unstamped, ROOM).rules.homeDeadlineMove).toBeNull();
    const bad = fixture();
    bad.view = { ...bad.view, rules: { ...bad.view.rules, homeDeadlineMove: 0 } };
    expect(() => chineseCheckersPostgameModel(bad, ROOM)).toThrow();
  });

  it('replays a game with no deadline through a move back into the corner after move 50', () => {
    const off = { ...CHINESE_CHECKERS_DEFAULT_RULES, homeDeadlineMove: null };
    const start = createChineseCheckersRoomState(ROOM, off).board;
    for (let seed = 1; seed < 40; seed += 1) {
      let state = createChineseCheckersRoomState(ROOM, off);
      const history: ChineseCheckersPostgameResponse['history']['truth'] = [{ ply: 0, at: 1_000 }];
      const timeline: ChineseCheckersPostgameResponse['timeline'] = [
        { type: 'room-created', at: 1_000 },
      ];
      let lateReentry = false;
      while (state.status.type === 'playing' && state.ply < 400 && !lateReentry) {
        const color = state.turn;
        const move = randomChineseCheckersMove(
          chineseCheckersKernelState(state),
          seed * 7919 + state.ply,
        );
        if (!move) break;
        const next = applyChineseCheckersRoomMove(state, move);
        if (!next.ok) throw new Error(next.reason);
        state = next.state;
        timeline.push({ type: 'move-played', at: 1_000 + state.ply * 2_000, color, move });
        history.push({ ply: state.ply, at: 1_000 + state.ply * 2_000 });
        lateReentry = state.ply > 101 && start[move.to] === color;
      }
      if (!lateReentry) continue;
      const payload = fixture();
      payload.game.plyCount = state.ply;
      payload.history = { truth: history };
      payload.timeline = [...timeline, { type: 'seat-resigned', at: 1_000_000, color: 'blue' }];
      payload.view = getChineseCheckersPlayerView(
        {
          ...state,
          status: { type: 'finished', winner: 'red', reason: 'resignation' },
        } as ChineseCheckersRoomState,
        'red',
        true,
      );
      const model = chineseCheckersPostgameModel(payload, ROOM);
      expect(model.rules.homeDeadlineMove).toBeNull();
      const adapter = makeChineseCheckersTreeAdapter(model.rules);
      const tree = createGameTree(adapter, model.moves);
      expect(tree.mainlinePath()).toHaveLength(model.moves.length);
      expect(tree.nodeAt(tree.mainlinePath())!.truth.board).toEqual(payload.view.board);
      // Planted: today's default refuses the last move from the same position.
      const before = tree.nodeAt(tree.mainlinePath().slice(0, -1))!.truth;
      const strict = makeChineseCheckersTreeAdapter(CHINESE_CHECKERS_DEFAULT_RULES);
      expect(
        strict.isLegal({ ...before, rules: CHINESE_CHECKERS_DEFAULT_RULES }, model.moves.at(-1)!),
      ).toBe(false);
      return;
    }
    throw new Error('no late re-entry found');
  });

  it('names a Blue win and reads the recorded clocks', () => {
    const payload = fixture();
    payload.game.result = 'blue-wins';
    payload.history.truth = payload.history.truth.map((snapshot, ply) => ({
      ...snapshot,
      clock: {
        remainingMs: { red: 300_000 - ply * 1_000, blue: 300_000 - ply * 500 },
        activeColor: null,
        lastUpdatedAt: snapshot.at,
      } as never,
    }));
    const model = chineseCheckersPostgameModel(payload, ROOM);
    expect(model.outcome).toEqual({ winner: 'Blue' });
    expect(model.moveClocks?.[PLIES]).toEqual({
      first: 300_000 - PLIES * 1_000,
      second: 300_000 - PLIES * 500,
    });
  });

  // A correspondence game (days per move) records a clock whose remaining time
  // is the day allowance; the review draws no clock for it, like every other
  // variant's review (review/move-clocks.ts). Planted failure: before the fix
  // the model handed the review 259,200,000 ms (three days) as a clock.
  it("draws no clock for a correspondence game, and keeps a timed game's", () => {
    const DAY = 86_400_000;
    const correspondence = withClocks(fixture(), 3 * DAY, 0);
    correspondence.game.initialMs = 3 * DAY;
    correspondence.game.incrementMs = 0;
    expect(chineseCheckersPostgameModel(correspondence, ROOM).moveClocks).toBeUndefined();
    // The record's own clock is enough when the game row has no time control.
    correspondence.game.initialMs = null;
    correspondence.game.incrementMs = null;
    expect(chineseCheckersPostgameModel(correspondence, ROOM).moveClocks).toBeUndefined();
    const timed = withClocks(fixture(), 300_000, 5_000);
    expect(chineseCheckersPostgameModel(timed, ROOM).moveClocks?.[0]).toEqual({
      first: 300_000,
      second: 300_000,
    });
  });

  it('takes a stored analysis only with one score per position', () => {
    const plies = Array.from({ length: PLIES + 1 }, (_, ply) => ({
      ply,
      cp: ply * 10,
      mate: null,
      best: null,
    }));
    // The page hands the checker what the shared fetch returns: the stored
    // series already turned into a GameAnalysis.
    const fetched = (series: { ply: number; cp: number | null; mate: null; best: null }[]) =>
      computeGameAnalysis({ engineId: 'cc-analysis@3', depth: 0, plies: series });
    expect(checkedChineseCheckersAnalysis(fetched(plies), PLIES).moves).toHaveLength(PLIES);
    expect(() => checkedChineseCheckersAnalysis(fetched(plies.slice(1)), PLIES)).toThrow(
      'analysis_incomplete',
    );
    expect(() =>
      checkedChineseCheckersAnalysis(
        fetched(plies.map((entry) => ({ ...entry, ply: entry.ply + 1 }))),
        PLIES,
      ),
    ).toThrow('analysis_incomplete');
    expect(() =>
      checkedChineseCheckersAnalysis(
        fetched(plies.map((entry) => ({ ...entry, cp: null as number | null }))),
        PLIES,
      ),
    ).toThrow('analysis_engine_unavailable');
  });

  it('refuses a record that is unfinished, mislabelled, or missing a move', () => {
    const dropped = fixture();
    dropped.timeline = dropped.timeline.filter((_entry, index) => index !== 2);
    expect(() => chineseCheckersPostgameModel(dropped, ROOM)).toThrow('mainline');
    expect(() => chineseCheckersPostgameModel(fixture(), 'ccp_other')).toThrow();
    const live = fixture();
    live.view = { ...live.view, status: { type: 'playing', turn: 'red' } } as never;
    expect(() => chineseCheckersPostgameModel(live, ROOM)).toThrow();
    const wrongBoard = fixture();
    wrongBoard.view = { ...wrongBoard.view, board: wrongBoard.view.board.slice(1) };
    expect(() => chineseCheckersPostgameModel(wrongBoard, ROOM)).toThrow('recording');
    const skipped = fixture();
    skipped.history.truth = skipped.history.truth.filter((snapshot) => snapshot.ply !== 3);
    expect(() => chineseCheckersPostgameModel(skipped, ROOM)).toThrow('recording');
  });
});

describe('Chinese checkers finished-game page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    window.history.replaceState(null, '', `/chinese-checkers/game/${ROOM}`);
    document.body.innerHTML = '<div id="app"></div>';
  });
  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.doUnmock('./review/engine/ceval.js');
    document.body.replaceChildren();
  });

  async function mount(payload: unknown, analysis?: unknown) {
    vi.resetModules();
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      // The stored analysis: served when the test gives one, else a miss.
      if (/\/analysis(\/|$)/.test(String(input)))
        return analysis ? Response.json(analysis) : new Response(null, { status: 204 });
      const ours = String(input).startsWith('/api/chinese-checkers/games/');
      return new Response(JSON.stringify(ours ? payload : {}), {
        status: ours ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { currentLocale } = await import('./i18n/locale.js');
    const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
    await ensureLocaleCatalog(currentLocale());
    const { webVariantTenants } = await import('./variant-tenant/registry.js');
    const tenant = webVariantTenants().find(
      (entry) => entry.gameRouteBase === '/chinese-checkers/game',
    )!;
    const root = document.querySelector<HTMLDivElement>('#app')!;
    await tenant.mountPostgame!(root, ROOM);
    await vi.advanceTimersByTimeAsync(0);
    return { root, fetchSpy };
  }

  const arrowKey = (name: string) =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  const shownHoles = (root: HTMLElement) =>
    [...root.querySelectorAll('.cc-piece[data-piece-hole]')]
      .map((piece) => piece.getAttribute('data-piece-hole')!)
      .sort();

  it('shows the final board, steps back and forward through the record, and offers JSON', async () => {
    const payload = fixture();
    const boards = replayedBoards(payload);
    const { root } = await mount(payload);
    expect(root.querySelector('.cc-live-board svg.cc-board')).not.toBeNull();
    expect(shownHoles(root)).toEqual(occupied(payload.view.board));
    arrowKey('Home');
    expect(shownHoles(root)).toEqual(occupied(boards[0]!));
    expect(root.querySelector('.cc-last-path')).toBeNull();
    for (let ply = 1; ply <= PLIES; ply += 1) {
      arrowKey('ArrowRight');
      expect(shownHoles(root), `ply ${ply}`).toEqual(occupied(boards[ply]!));
      expect(root.querySelector('.cc-last-path')).not.toBeNull();
    }
    arrowKey('ArrowLeft');
    expect(shownHoles(root)).toEqual(occupied(boards[PLIES - 1]!));
    expect(root.textContent).toContain('Alice');
    expect(root.textContent).toContain('Red');
    const download = root.querySelector<HTMLAnchorElement>('a[download]');
    expect(download?.getAttribute('href')).toContain(`/api/games/${ROOM}/export.json`);
    expect(root.querySelectorAll('a[download]')).toHaveLength(1);
  });

  // The second seat is Blue, never the Black the review's slot names suggest
  // (#1232): every seat disc is red or blue, every move-time bar and swatch is
  // red or blue, no total says "Black", and the chrome sits under the
  // red-and-blue ink block of seat-disc-ink.css. Planted failure: without the
  // review's seat mapping the second seat's bars are '--black' and its total
  // reads "Black", and the old jungle stamp is not a Chinese checkers scope.
  it('paints the second seat Blue on every seat disc, strip and move-time bar', async () => {
    const { root } = await mount(fixture());
    expect(seatDiscInks(root)).toEqual(['seat-disc--blue', 'seat-disc--red']);
    const barInks = new Set(
      [...root.querySelectorAll('.review-move-times__bar, .review-move-times__swatch')].flatMap(
        (bar) =>
          [...bar.classList].filter((name) =>
            /^review-move-times__bar--(red|black|white|blue)$/.test(name),
          ),
      ),
    );
    expect([...barInks].sort()).toEqual([
      'review-move-times__bar--blue',
      'review-move-times__bar--red',
    ]);
    expect(root.textContent).not.toMatch(/Black/);
    expect(root.textContent).toContain('Blue');
    const scope = redBlueInkScope();
    for (const disc of root.querySelectorAll('.seat-disc')) {
      expect(disc.closest(scope)).not.toBeNull();
    }
  });

  // The shared review template, as Gomoku's page has it (#1232, playtest round
  // 4: the page had no spectator chat). Planted 2026-12-02: with
  // `spectatorChat: false` back in the page's buildReviewMeta call, the chat
  // check fails.
  it('mounts the shared review columns, tabs and spectator chat', async () => {
    const { root, fetchSpy } = await mount(fixture());
    expect(root.querySelector('.review-shell__center .cc-live-board')).not.toBeNull();
    expect(root.querySelector('.review-shell__right .move-tree')).not.toBeNull();
    expect(root.querySelector('.review-shell__right .review-controls')).not.toBeNull();
    expect(root.querySelector('.review-share a[download$=".json"]')).not.toBeNull();
    expect(root.querySelector('.review-spectator-chat')).not.toBeNull();
    expect(root.querySelector('.review-info-sheet')).not.toBeNull();
    expect(
      fetchSpy.mock.calls.some(([input]) => String(input).startsWith(`/api/chat/game/${ROOM}`)),
    ).toBe(true);
    expect(root.querySelector('.review-seat--bottom')?.textContent).toContain('Alice');
  });

  it('shows no seat clock on a correspondence game and the clocks on a timed one', async () => {
    const DAY = 86_400_000;
    const correspondence = withClocks(fixture(), 3 * DAY, 0);
    correspondence.game.initialMs = 3 * DAY;
    correspondence.game.incrementMs = 0;
    const corrRoot = (await mount(correspondence)).root;
    expect(corrRoot.querySelectorAll('.review-seat__clock')).toHaveLength(0);
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '<div id="app"></div>';
    const timedRoot = (await mount(withClocks(fixture(), 300_000, 5_000))).root;
    const shown = [...timedRoot.querySelectorAll('.review-seat__clock')].map(
      (el) => el.textContent,
    );
    expect(shown).toHaveLength(2);
    expect(shown.every((text) => /^\d+:\d\d/.test(text ?? ''))).toBe(true);
  });

  it('draws the board in the game page look named in the address', async () => {
    const plain = (await mount(fixture())).root.querySelector('svg.cc-board')?.outerHTML;
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(
      null,
      '',
      `/chinese-checkers/game/${ROOM}?ccboard=classic&ccmarbles=shaded`,
    );
    const looked = (await mount(fixture())).root.querySelector('svg.cc-board')?.outerHTML;
    expect(plain).toBeTruthy();
    expect(looked).toBeTruthy();
    expect(looked).not.toEqual(plain);
  });

  // The stored analysis (#1232): one score per position, Red's point of view,
  // and the search's best move from each, a legal move other than the one played
  // (the fixture plays each side's last legal move; the best is its first).
  // Red's first move throws the game away (0 to -400, a blunder on the fitted
  // curve), Blue's replies keep the score, and a mate keeps the move list's
  // mate text in view. Successor of the "no grades" check: with the old
  // `gradeMoves: false` back in the presentation, the glyph, summary and arrow
  // checks fail.
  function storedAnalysis() {
    let state = createChineseCheckersRoomState(ROOM, CHINESE_CHECKERS_DEFAULT_RULES);
    const bests: string[] = [];
    for (const entry of fixture().timeline) {
      if (entry.type !== 'move-played' || !entry.move) continue;
      const [first] = getChineseCheckersLegalMoves(chineseCheckersKernelState(state));
      bests.push(formatChineseCheckersMove(first!));
      const next = applyChineseCheckersRoomMove(state, entry.move);
      if (!next.ok) throw new Error(next.reason);
      state = next.state;
    }
    const scores: { cp: number | null; mate: number | null }[] = [
      { cp: 0, mate: null },
      { cp: -400, mate: null },
      { cp: -400, mate: null },
      { cp: -420, mate: null },
      { cp: -430, mate: null },
      { cp: null, mate: -3 },
      { cp: null, mate: -3 },
    ];
    return {
      engineId: 'cc-analysis@3+cc-alphabeta-progress@1+n400000',
      depth: 0,
      plies: scores.map((score, ply) => ({ ply, ...score, best: bests[ply] ?? null })),
      bests,
    };
  }

  it('shows the stored analysis as a graph, a score and a grade per move, and draws the better move', async () => {
    const { bests, ...stored } = storedAnalysis();
    const { root, fetchSpy } = await mount(fixture(), stored);
    expect(
      fetchSpy.mock.calls.some(
        ([input]) => String(input) === `/api/chinese-checkers/games/${ROOM}/analysis`,
      ),
    ).toBe(true);
    const curve = root.querySelector('.advantage-chart__line');
    expect(curve).not.toBeNull();
    expect(curve!.getAttribute('points')?.split(' ')).toHaveLength(PLIES + 1);
    expect(curve!.getAttribute('points')).not.toMatch(/NaN|Infinity/);
    // The graded move also gets the search's better line as a variation, which
    // carries cells of its own; the per-move checks read the game as played.
    expect(root.querySelectorAll('.move-tree .move-tree__variation').length).toBeGreaterThan(0);
    const played = (selector: string) =>
      [...root.querySelectorAll(`.move-tree ${selector}`)].filter(
        (el) => !el.closest('.move-tree__variation'),
      );
    const evals = played('.review-move-list__eval').map((el) => el.textContent ?? '');
    expect(evals).toHaveLength(PLIES);
    expect(evals.every((text) => text.trim().length > 0)).toBe(true);
    expect(evals.some((text) => text.includes('#') || /M/.test(text))).toBe(true);
    // One grade: Red's first move, a blunder. Every other move held its side's chance.
    const glyphs = played('.review-move-list__suffix')
      .map((el) => (el.textContent ?? '').trim())
      .filter(Boolean);
    expect(glyphs).toEqual(['??']);
    expect(root.querySelector('.analysis-summary__player')).not.toBeNull();
    expect(root.querySelector('.xiangqi-review__analyse')).toBeNull();
    // The better move is drawn on the position the blunder was played from, and
    // nowhere the next move was fine.
    const bestArrows = () => [...root.querySelectorAll('.cc-arrows .xq-arrow--best')];
    arrowKey('Home');
    expect(bestArrows()).toHaveLength(1);
    expect(bests[0]).toBeTruthy();
    // The better line hangs from the start as a variation, so the first step
    // forward opens the variation picker (lichess) and the second takes the
    // game's own move.
    arrowKey('ArrowRight');
    arrowKey('ArrowRight');
    expect(shownHoles(root)).toEqual(occupied(replayedBoards(fixture())[1]!));
    expect(bestArrows()).toHaveLength(0);
  });

  it('runs the browser engine on a finished game only once the reader turns it on', async () => {
    // The analysis board's remembered choice does not start it here.
    vi.stubGlobal('localStorage', {
      getItem: (key: string) =>
        key === 'mistboard.review.chinesecheckers.localEngine' ? 'on' : null,
      setItem: () => {},
      removeItem: () => {},
    });
    const evaluate = vi.fn(async (_request: ceval.CevalRequest) => ({
      depth: 6,
      seldepth: 6,
      nodes: 20_000,
      nps: 1_000_000,
      lines: [{ multipv: 1, depth: 6, scoreCp: 40, mate: null, pvUci: ['m4-k8'] }],
    }));
    // doMock, not a spy: mount() resets the modules, so a spy would sit on a stale copy.
    vi.doMock('./review/engine/ceval.js', async (importActual) => ({
      ...(await importActual<typeof ceval>()),
      cevalSupported: () => true,
      createCeval: () => ({
        variant: 'chinesecheckers',
        preload: async () => {},
        evaluate,
        stop: vi.fn(),
        dispose: vi.fn(),
      }),
    }));
    const { root } = await mount(fixture());
    const power = await vi.waitFor(() => {
      const el = root.querySelector<HTMLButtonElement>('.engine-panel__switch');
      expect(el).not.toBeNull();
      return el!;
    });
    arrowKey('Home');
    expect(evaluate).not.toHaveBeenCalled();
    power.click();
    await vi.waitFor(() => expect(evaluate).toHaveBeenCalled());
    // The start of this game, under the rules it was played by.
    const { homeDeadlineMove, winRule } = CHINESE_CHECKERS_DEFAULT_RULES;
    expect(evaluate.mock.lastCall![0].initialFen).toMatch(
      new RegExp(` 0 ${homeDeadlineMove} ${winRule}$`),
    );
  });

  it('"Analyse from here" carries the record, or the position once off it', () => {
    const model = chineseCheckersPostgameModel(fixture(), ROOM);
    const adapter = makeChineseCheckersTreeAdapter(model.rules);
    const recorded = adapter.applyMove(adapter.initialTruth(), model.moves[0]!);
    expect(chineseCheckersAnalyseFromHereHref(recorded, model)).toBe(
      `/analysis/chinese-checkers?moves=${formatChineseCheckersMove(model.moves[0]!)}`,
    );
    // Another first move, as an engine line played out reaches: same ply, not the record.
    const other = getChineseCheckersLegalMoves(
      chineseCheckersKernelState(adapter.initialTruth()),
    ).find(
      (move) => formatChineseCheckersMove(move) !== formatChineseCheckersMove(model.moves[0]!),
    )!;
    const off = adapter.applyMove(adapter.initialTruth(), other);
    const url = new URL(chineseCheckersAnalyseFromHereHref(off, model), 'https://example.test');
    expect(url.searchParams.get('moves')).toBeNull();
    expect(url.searchParams.get('fen')).toBe(chineseCheckersReviewPosition(off));
  });

  it('offers a request on a miss', async () => {
    const { root } = await mount(fixture());
    await vi.waitFor(() => expect(root.querySelector('.xiangqi-review__analyse')).not.toBeNull());
    // The only curve is the signed-out example's, never one of this game.
    expect(
      [...root.querySelectorAll('.advantage-chart__line')].filter(
        (line) => !line.closest('.review-example-analysis'),
      ),
    ).toEqual([]);
  });

  // A finished game becomes a study chapter (#1232): the review menu's "Add to
  // study", then "New study", posts a private Chinese checkers study whose mainline
  // is the record, from the start position (no hand-set root).
  it('turns the game into a Chinese checkers study from the review menu', async () => {
    const { root, fetchSpy } = await mount(fixture());
    const item = [...root.querySelectorAll<HTMLButtonElement>('.move-nav-menu__item')].find(
      (button) => button.textContent?.trim() === 'Add to study',
    );
    expect(item).toBeDefined();
    item!.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[data-add-to-study]')!;
    dialog.querySelector<HTMLButtonElement>('.add-to-study__row--new')!.click();
    await vi.advanceTimersByTimeAsync(0);
    const post = fetchSpy.mock.calls.find(([input]) => String(input) === '/api/studies');
    expect(post).toBeDefined();
    const body = JSON.parse(String(((post as unknown[])[1] as RequestInit).body)) as {
      visibility: string;
      chapter: {
        variant: string;
        root: { version: number; rootFen?: string; root: { children: unknown[] } };
      };
    };
    expect(body.visibility).toBe('private');
    expect(body.chapter.variant).toBe('chinese-checkers');
    expect(body.chapter.root.version).toBe(1);
    expect(body.chapter.root.rootFen).toBeUndefined();
    type Node = { uci?: string; children: Node[] };
    let plies = 0;
    for (let node = body.chapter.root.root.children[0] as Node | undefined; node; ) {
      expect(node.uci).toMatch(/^[a-m]\d+-[a-m]\d+$/);
      plies += 1;
      node = node.children[0];
    }
    expect(plies).toBe(PLIES);
    // The stub answers 404, so the dialog says the save failed instead of leaving.
    expect(dialog.querySelector('.add-to-study__message')!.textContent).toContain('Could not save');
    dialog.close();
  });

  it('flag off: reads nothing and shows no board', async () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    const { root, fetchSpy } = await mount(fixture());
    expect(
      fetchSpy.mock.calls.filter(([input]) => String(input).startsWith('/api/chinese-checkers/')),
    ).toEqual([]);
    expect(root.querySelector('.cc-board')).toBeNull();
  });
});
