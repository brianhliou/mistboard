import {
  applyJieqiMove,
  createInitialJieqiState,
  createJieqiChasePosition,
  getJieqiPlayerView,
  type JieqiAdjudicationRule,
  type JieqiBoard,
  type JieqiColor,
  type JieqiGameState,
  type JieqiMove,
  type JieqiPlayerView,
  jieqiRepetitionPositionKey,
} from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  jieqiRepetitionWarning,
  placeRepetitionLabel,
  repetitionConfirmationPosition,
} from './jieqi-repetition-warning.js';

const parse = (line: string): JieqiMove[] =>
  line.split(' ').map((token) => {
    const [from, to] = token.split('-');
    return { from, to } as JieqiMove;
  });
const piece = (color: JieqiColor, role: 'general' | 'chariot' | 'horse', faceDown = false) => ({
  color,
  role,
  faceDown,
});
const chaseBoard: JieqiBoard = {
  d1: piece('red', 'general'),
  e10: piece('black', 'general'),
  b2: piece('red', 'chariot'),
  b4: piece('black', 'horse'),
  h8: piece('black', 'horse'),
};
const chaseCycle = 'b4-a6 b2-a2 a6-b4 a2-b2';
const checkBoard: JieqiBoard = {
  d1: piece('red', 'general'),
  e10: piece('black', 'general'),
  e8: piece('red', 'chariot'),
};
const checkCycle = 'e10-f10 e8-f8 f10-e10 f8-e8';

function initial(
  board: JieqiBoard,
  turn: JieqiColor,
  rule: JieqiAdjudicationRule = 'jqe-v1',
): JieqiGameState {
  const base = createInitialJieqiState('warning', undefined, {
    repetition: true,
    adjudicationRule: rule,
  });
  const key = jieqiRepetitionPositionKey(board, turn, rule);
  return {
    ...base,
    board,
    status: { type: 'playing', turn },
    positionCounts: { [key]: 1 },
    repetitionLog: [{ key, chase: createJieqiChasePosition(board) }],
  };
}
function play(
  board: JieqiBoard,
  cycle: string,
  plies: number,
  turn: JieqiColor = 'black',
  rule: JieqiAdjudicationRule = 'jqe-v1',
) {
  let state = initial(board, turn, rule);
  const history: JieqiPlayerView[] = [getJieqiPlayerView(state, 'red')];
  const moves = parse(`${cycle} ${cycle}`);
  for (const move of moves.slice(0, plies)) {
    const next = applyJieqiMove(state, move);
    expect(next, `${move.from}-${move.to} is legal`).not.toBe(state);
    state = next;
    history.push(getJieqiPlayerView(state, 'red'));
  }
  return { state, history, view: getJieqiPlayerView(state, 'red') };
}

describe('public Jieqi repetition warning', () => {
  for (const [board, cycle, reason] of [
    [chaseBoard, chaseCycle, 'perpetual-chase'],
    [checkBoard, checkCycle, 'perpetual-check'],
  ] as const) {
    it(`matches the kernel's ${reason} loss`, () => {
      const { state, history, view } = play(board, cycle, 7);
      const before = JSON.stringify({ state, history, view });
      const warning = jieqiRepetitionWarning('jqe-v1', history, view, 'red');
      expect(warning.losingMoves).toEqual([{ loser: 'red', reason, move: parse(cycle)[3] }]);
      expect(jieqiRepetitionWarning('jqe-v1', history, view, 'black').losingMoves).toEqual([]);
      for (const move of view.legalMoves) {
        const next = applyJieqiMove(state, move);
        const marked = warning.losingMoves.some(
          (loss) => loss.move.from === move.from && loss.move.to === move.to,
        );
        expect(marked).toBe(
          next.status.type === 'finished' &&
            next.status.winner === 'black' &&
            ['chasing', 'perpetual-chase'].includes(next.status.reason),
        );
      }
      expect(JSON.stringify({ state, history, view })).toBe(before);
    });
  }
  it('marks a Black checking loss with the correct colour', () => {
    const board: JieqiBoard = {
      f10: piece('black', 'general'),
      e1: piece('red', 'general'),
      e3: piece('black', 'chariot'),
    };
    const { history, state } = play(board, 'e1-d1 e3-d3 d1-e1 d3-e3', 7, 'red');
    const view = getJieqiPlayerView(state, 'black');
    expect(jieqiRepetitionWarning('jqe-v1', history, view, 'black').losingMoves).toEqual([
      { loser: 'black', reason: 'perpetual-check', move: { from: 'd3', to: 'e3' } },
    ]);
  });
  it('does not warn about the first occurrence, legacy games, incomplete history or a finished game', () => {
    const { history, view } = play(chaseBoard, chaseCycle, 3);
    expect(jieqiRepetitionWarning('jqe-v1', history, view, 'red')).toEqual({
      losingMoves: [],
    });
    const twice = play(chaseBoard, chaseCycle, 7);
    for (const rule of [undefined, 'future-rule'])
      expect(jieqiRepetitionWarning(rule, twice.history, twice.view, 'red')).toEqual({
        losingMoves: [],
      });
    expect(jieqiRepetitionWarning('jqe-v1', [], twice.view, 'red').losingMoves).toEqual([]);
    expect(jieqiRepetitionWarning('jqe-v1', history, twice.view, 'red').losingMoves).toEqual([]);
    const ended = play(chaseBoard, chaseCycle, 8);
    expect(jieqiRepetitionWarning('jqe-v1', ended.history, ended.view, 'red')).toEqual({
      losingMoves: [],
    });
  });
  it('quiet repetitions draw without a warning', () => {
    const { history, view } = play(
      { d1: piece('red', 'general'), f10: piece('black', 'general') },
      'f10-f9 d1-d2 f9-f10 d2-d1',
      7,
    );
    expect(jieqiRepetitionWarning('jqe-v1', history, view, 'red')).toEqual({
      losingMoves: [],
    });
  });
  it('an intermittent check does not become a perpetual-check or chase warning', () => {
    // The complete unequal interval includes Red's quiet e8-e7 move. Looking
    // only at its last short cycle would incorrectly name Red as a checker.
    const line = 'e10-f10 e8-e7 f10-f9 e7-e8 f9-f10 e8-f8 f10-e10 f8-e8';
    const { history, view } = play(checkBoard, line, 8);
    expect(jieqiRepetitionWarning('jqe-v1', history, view, 'black')).toEqual({
      losingMoves: [],
    });
  });
  it('resets on real captures and reveals, and never predicts an unknown reveal', () => {
    for (const capture of [false, true]) {
      const board: JieqiBoard = {
        ...chaseBoard,
        c1: { color: 'red', role: 'elephant', faceDown: true },
        ...(capture ? { a3: piece('black', 'horse') } : {}),
      };
      const { history, state, view } = play(board, chaseCycle, 7);
      expect(
        jieqiRepetitionWarning('jqe-v1', history, view, 'red').losingMoves.some(
          ({ move }) => move.from === 'c1',
        ),
      ).toBe(false);
      const next = applyJieqiMove(state, { from: 'c1', to: 'a3' });
      expect(next).not.toBe(state);
      const after = getJieqiPlayerView(next, 'black');
      expect(jieqiRepetitionWarning('jqe-v1', [...history, after], after, 'black')).toEqual({
        losingMoves: [],
      });
    }
  });
  it('swapping two hidden identities changes neither complete output nor physical chase responsibility', () => {
    const board: JieqiBoard = {
      ...chaseBoard,
      c1: piece('red', 'horse', true),
      g1: piece('red', 'chariot', true),
    };
    const { history, view } = play(board, chaseCycle, 7);
    // Even an accidentally truth-bearing input is masked before retention or keys.
    const withHidden = history.map((frame) => ({
      ...frame,
      board: { ...frame.board, c1: board.c1!, g1: board.g1! },
    }));
    const swapped = withHidden.map((frame) => ({
      ...frame,
      board: { ...frame.board, c1: board.g1!, g1: board.c1! },
    }));
    const first = jieqiRepetitionWarning(
      'jqe-v1',
      withHidden,
      { ...view, board: withHidden.at(-1)!.board },
      'red',
    );
    const second = jieqiRepetitionWarning(
      'jqe-v1',
      swapped,
      { ...view, board: swapped.at(-1)!.board },
      'red',
    );
    expect(first.losingMoves).toHaveLength(1);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(repetitionConfirmationPosition({ ...view, board: withHidden.at(-1)!.board })).toBe(
      repetitionConfirmationPosition({ ...view, board: swapped.at(-1)!.board }),
    );
  });
});

describe('jqe-v2: the warning after a continued third occurrence', () => {
  // The chariot is about to start the cycle, so the other side completes it.
  const cases = [
    [
      'perpetual-check',
      { ...checkBoard, e10: undefined, f10: piece('black', 'general') },
      'e8-f8 f10-e10 f8-e8 e10-f10',
    ],
    [
      'perpetual-chase',
      { ...chaseBoard, b4: undefined, a6: piece('black', 'horse') },
      'b2-a2 a6-b4 a2-b2 b4-a6',
    ],
  ] as const;
  const boardOf = (board: JieqiBoard): JieqiBoard =>
    Object.fromEntries(Object.entries(board).filter(([, at]) => at)) as JieqiBoard;

  for (const [reason, board, cycle] of cases) {
    it(`${reason}: names the losing move and matches the kernel on every legal move`, () => {
      // Two full cycles, then every ply up to the offender's choice.
      for (let plies = 0; plies <= 8; plies++) {
        const { state, history, view } = play(boardOf(board), cycle, plies, 'red', 'jqe-v2');
        expect(state.status.type).toBe('playing');
        const turn = view.status.type === 'playing' ? view.status.turn : 'red';
        const seatView = getJieqiPlayerView(state, turn);
        const warning = jieqiRepetitionWarning('jqe-v2', history, seatView, turn);
        const lost = seatView.legalMoves.filter((move) => {
          const { status } = applyJieqiMove(state, move);
          return (
            status.type === 'finished' &&
            status.winner !== turn &&
            ['chasing', 'perpetual-chase'].includes(status.reason)
          );
        });
        expect(warning.losingMoves.map(({ move }) => move)).toEqual(lost);
        expect(lost).toEqual(plies === 8 ? [parse(cycle)[0]] : []);
        if (plies === 8) expect(warning.losingMoves[0]).toMatchObject({ loser: 'red', reason });
      }
    });
  }

  it('agrees with the kernel through seeded shuffles, before and after a continued third', () => {
    let seed = 1229;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    let warned = 0;
    let warnedAfterThird = 0;
    for (let game = 0; game < 16; game++) {
      // Half the games start from a third occurrence the kernel played past.
      const [, board, cycle] = cases[game % 2]!;
      const line = play(boardOf(board), cycle, game % 4 < 2 ? 0 : 8, 'red', 'jqe-v2');
      let { state } = line;
      const { history } = line;
      while (state.status.type === 'playing') {
        const { turn } = state.status;
        const view = getJieqiPlayerView(state, turn);
        const next = view.legalMoves.map((move) => ({ move, state: applyJieqiMove(state, move) }));
        const lost = next.filter(
          ({ state: { status } }) =>
            status.type === 'finished' &&
            status.winner !== turn &&
            ['chasing', 'perpetual-chase'].includes(status.reason),
        );
        const warning = jieqiRepetitionWarning('jqe-v2', history, view, turn);
        expect(warning.losingMoves.map(({ move }) => move)).toEqual(lost.map(({ move }) => move));
        warned += lost.length;
        const third = Object.values(state.positionCounts!).some((count) => count >= 3);
        if (third) warnedAfterThird += lost.length;
        // Mostly step back into positions already seen, never into an ending.
        const open = next.filter(({ state: to }) => to.status.type === 'playing');
        const repeats = (to: JieqiGameState) => to.positionCounts![to.repetitionLog!.at(-1)!.key]!;
        const again = open.filter(({ state: to }) => repeats(to) > 1);
        const pool = again.length && random() < 0.85 ? again : open.length ? open : next;
        state = pool[Math.floor(random() * pool.length)]!.state;
        history.push(getJieqiPlayerView(state, 'red'));
      }
    }
    expect(warnedAfterThird).toBeGreaterThan(0);
    expect(warned).toBeGreaterThan(warnedAfterThird);
  });

  it('judges the last three when the position has already come up more often', () => {
    // Red's checking position first comes up twice with a quiet step between, then
    // twice more by checks alone. Its fourth occurrence closes a perpetual check.
    const line =
      'e8-f8 f10-e10 f8-g8 e10-f10 g8-f8 f10-e10 f8-e8 e10-f10 e8-f8 f10-e10 f8-e8 e10-f10';
    const start = initial(boardOf(cases[0][1]), 'red', 'jqe-v2');
    // No counts: the kernel would have stopped this line at its quiet third.
    let state: JieqiGameState = { ...start, positionCounts: undefined };
    const history = [getJieqiPlayerView(state, 'red')];
    for (const move of parse(line)) {
      state = applyJieqiMove(state, move);
      history.push(getJieqiPlayerView(state, 'red'));
    }
    expect(jieqiRepetitionWarning('jqe-v2', history, history.at(-1)!, 'red').losingMoves).toEqual([
      { loser: 'red', reason: 'perpetual-check', move: { from: 'e8', to: 'f8' } },
    ]);
  });

  it('jqe-v1 never reaches that choice: the game is already over', () => {
    for (const [, board, cycle] of cases)
      expect(play(boardOf(board), cycle, 8, 'red', 'jqe-v1').state.status.type).toBe('finished');
  });
});

describe('repetition point label placement', () => {
  const board = { left: 10, top: 20, width: 390, height: 440 };
  const label = { width: 128, height: 22 };
  const selected = { left: 180, top: 100, width: 40, height: 40 };

  it.each([
    [10, 20],
    [360, 20],
    [10, 420],
    [360, 420],
  ])('clamps inside the board at edge point (%i, %i)', (left, top) => {
    const placed = placeRepetitionLabel(
      { left, top, width: 40, height: 40 },
      board,
      label,
      selected,
      [],
    );
    expect(placed.left).toBeGreaterThanOrEqual(board.left + 4);
    expect(placed.top).toBeGreaterThanOrEqual(board.top + 4);
    expect(placed.left + label.width).toBeLessThanOrEqual(board.left + board.width - 4);
    expect(placed.top + label.height).toBeLessThanOrEqual(board.top + board.height - 4);
  });

  it('sits on the side away from the selected piece', () => {
    const placed = placeRepetitionLabel(
      { left: 180, top: 200, width: 40, height: 40 },
      board,
      label,
      selected,
      [],
    );
    expect(placed).toEqual({ left: 136, top: 244 });
  });

  it('prefers another outward side when a sibling legal destination is in the way', () => {
    const point = { left: 180, top: 200, width: 40, height: 40 };
    const sibling = { left: 180, top: 244, width: 40, height: 40 };
    const placed = placeRepetitionLabel(point, board, label, selected, [sibling]);
    expect(placed.top).toBeGreaterThanOrEqual(point.top + point.height);
    expect(
      placed.left + label.width <= sibling.left || placed.left >= sibling.left + sibling.width,
    ).toBe(true);
  });
});
