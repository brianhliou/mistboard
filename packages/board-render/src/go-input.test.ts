import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createGoState,
  GO_BOARD_SIZES,
  type GoBoardSize,
  type GoColor,
  type GoState,
  parseGoPosition,
  playGoMove,
} from '@mistboard/game';
import { goBoardGeometry, goPointSpacingPx } from './go-board.js';
import {
  classifyGoRepetition,
  createGoInputState,
  type GoInputContext,
  type GoInputEvent,
  type GoInputMode,
  type GoInputState,
  type GoInputStep,
  goConfirmDefault,
  goGroupAt,
  goInputStep,
  goPointFromClient,
  toggleGoDeadGroup,
} from './go-input.js';

// ---- fixtures ----

/** A position from { point: colour }, rows top to bottom as the kernel writes them. */
function position(
  size: GoBoardSize,
  stones: Record<number, GoColor>,
  turn: GoColor = 'black',
): GoState {
  const rows: string[] = [];
  for (let row = size - 1; row >= 0; row -= 1) {
    let text = '';
    let run = 0;
    for (let col = 0; col < size; col += 1) {
      const stone = stones[row * size + col];
      if (!stone) {
        run += 1;
        continue;
      }
      if (run) text += String(run);
      run = 0;
      text += stone === 'black' ? 'B' : 'W';
    }
    rows.push(run ? text + String(run) : text);
  }
  const parsed = parseGoPosition(`${rows.join('/')} ${turn === 'black' ? 'b' : 'w'} 0 0,0 7.5`);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.state;
}

function play(state: GoState, point: number | 'pass'): GoState {
  const result = playGoMove(state, point === 'pass' ? { type: 'pass' } : { type: 'place', point });
  if (!result.ok) throw new Error(`move ${point} rejected: ${result.reason}`);
  return result.state;
}

const p9 = (col: number, row: number) => row * 9 + col;

/** Black has just taken a ko at F5; White retaking at E5 is forbidden. */
function koState(): { game: GoState; retake: number } {
  const start = position(9, {
    [p9(4, 5)]: 'black',
    [p9(3, 4)]: 'black',
    [p9(4, 3)]: 'black',
    [p9(5, 5)]: 'white',
    [p9(4, 4)]: 'white',
    [p9(5, 3)]: 'white',
    [p9(6, 4)]: 'white',
  });
  return { game: play(start, p9(5, 4)), retake: p9(4, 4) };
}

/** White to move; A1 is surrounded by Black, so White there has no liberties. */
function suicideState(): { game: GoState; point: number } {
  return {
    game: position(9, { [p9(1, 0)]: 'black', [p9(0, 1)]: 'black' }, 'white'),
    point: p9(0, 0),
  };
}

// ---- pointer mapping ----

type ClientMapper = typeof goPointFromClient;
const RECT = { left: 17, top: -40, width: 358, height: 358 };

/** Points (per size and coordinate setting) that do not round-trip from their
 * on-screen position, with jitter just under half a gap in each direction. */
function roundTripFailures(map: ClientMapper): string[] {
  const failures: string[] = [];
  for (const size of GO_BOARD_SIZES) {
    for (const coordinates of [true, false]) {
      const geo = goBoardGeometry(size, coordinates);
      const scale = RECT.width / geo.edge;
      const jitter = geo.cell * 0.49;
      for (let point = 0; point < size * size; point += 1) {
        const vx = geo.x(point % size);
        const vy = geo.y(Math.floor(point / size));
        for (const [dx, dy] of [
          [0, 0],
          [jitter, jitter],
          [-jitter, jitter],
          [jitter, -jitter],
          [-jitter, -jitter],
        ] as const) {
          const got = map(
            size,
            RECT.left + (vx + dx) * scale,
            RECT.top + (vy + dy) * scale,
            RECT,
            coordinates,
          );
          if (got !== point) failures.push(`${size}/${coordinates}/${point}`);
        }
      }
    }
  }
  return failures;
}

test('every point on 9, 13 and 19 round-trips through pointer mapping', () => {
  assert.deepEqual(roundTripFailures(goPointFromClient), []);
});

test('round-trip check catches rows counted from the top and floored lookups', () => {
  // Planted: row index taken from the top of the drawing.
  const fromTop: ClientMapper = (size, x, y, rect, coordinates) => {
    const point = goPointFromClient(size, x, y, rect, coordinates);
    if (point === null) return null;
    return (size - 1 - Math.floor(point / size)) * size + (point % size);
  };
  assert.ok(roundTripFailures(fromTop).length > 0);
  // Planted: floor instead of round, so the left/top half of each catchment misses.
  const floored: ClientMapper = (size, x, y, rect, coordinates = true) => {
    const geo = goBoardGeometry(size, coordinates);
    const vx = ((x - rect.left) / rect.width) * geo.edge;
    const vy = ((y - rect.top) / rect.height) * geo.edge;
    const col = Math.floor((vx - geo.pad) / geo.cell);
    const fromTopRow = Math.floor((vy - geo.pad) / geo.cell);
    if (col < 0 || col >= size || fromTopRow < 0 || fromTopRow >= size) return null;
    return (size - 1 - fromTopRow) * size + col;
  };
  assert.ok(roundTripFailures(floored).length > 0);
});

test('a tap on the coordinate margin maps to no point', () => {
  assert.equal(goPointFromClient(9, RECT.left + 2, RECT.top + 2, RECT), null);
});

test('spacing at 390px and the confirm default per size', () => {
  const spacing = GO_BOARD_SIZES.map((size) => Math.round(goPointSpacingPx(size, 390) * 10) / 10);
  assert.deepEqual(spacing, [38.5, 27.6, 19.4]);
  assert.deepEqual(
    GO_BOARD_SIZES.map((size) => goConfirmDefault(size, 358)),
    [false, true, true],
  );
  // The phone frame: 41px apart on a 9x9 board 390px wide; larger boards keep
  // the full margin for their two-digit labels.
  assert.equal(Math.round(goPointSpacingPx(9, 390, true, true) * 10) / 10, 41.1);
  assert.equal(goPointSpacingPx(19, 390, true, true), goPointSpacingPx(19, 390));
  // On a desktop-sized board every size plays on the first tap.
  assert.deepEqual(
    GO_BOARD_SIZES.map((size) => goConfirmDefault(size, 720)),
    [false, false, false],
  );
});

// ---- input state machine ----

type Stepper = (state: GoInputState, event: GoInputEvent, ctx: GoInputContext) => GoInputStep;

function run(step: Stepper, mode: GoInputMode, ctx: GoInputContext, events: GoInputEvent[]) {
  let state = createGoInputState(mode);
  const effects: (string | null)[] = [];
  for (const event of events) {
    const out = step(state, event, ctx);
    state = out.state;
    effects.push(
      out.effect
        ? out.effect.type === 'set-dead'
          ? `set-dead:${out.effect.dead.join(',')}`
          : `${out.effect.type}:${out.effect.point}`
        : null,
    );
  }
  return { state, effects };
}

const tap = (point: number | null): GoInputEvent => ({ type: 'tap', point });

/** What is wrong with a stepper's confirm mode, as readable lines. */
function confirmProblems(step: Stepper): string[] {
  const problems: string[] = [];
  const ctx: GoInputContext = { game: createGoState({ size: 9 }), canAct: true };
  const a = p9(2, 2);
  const b = p9(6, 6);
  const first = run(step, 'confirm', ctx, [tap(a)]);
  if (first.effects[0] !== null) problems.push('first tap played');
  if (first.state.ghost !== a) problems.push('first tap left no ghost');
  const moved = run(step, 'confirm', ctx, [tap(a), tap(b)]);
  if (moved.effects[1] !== null || moved.state.ghost !== b)
    problems.push('tap elsewhere did not move the ghost');
  const second = run(step, 'confirm', ctx, [tap(a), tap(b), tap(b)]);
  if (second.effects[2] !== `play:${b}`) problems.push('second tap on the ghost did not play it');
  if (second.state.ghost !== null) problems.push('ghost kept after playing');
  const control = run(step, 'confirm', ctx, [tap(a), { type: 'confirm' }]);
  if (control.effects[1] !== `play:${a}`) problems.push('confirm control did not play the ghost');
  const empty = run(step, 'confirm', ctx, [{ type: 'confirm' }]);
  if (empty.effects[0] !== null) problems.push('confirm with no ghost did something');
  const cancel = run(step, 'confirm', ctx, [tap(a), { type: 'cancel' }, { type: 'confirm' }]);
  if (cancel.state.ghost !== null || cancel.effects[2] !== null)
    problems.push('cancel kept the ghost');
  const occupied = { game: play(ctx.game, b), canAct: true };
  const onStone = run(step, 'confirm', occupied, [tap(a), tap(b)]);
  if (onStone.state.ghost !== a || onStone.effects[1] !== null)
    problems.push('tap on a stone moved or dropped the ghost');
  return problems;
}

function directProblems(step: Stepper): string[] {
  const problems: string[] = [];
  const ctx: GoInputContext = { game: createGoState({ size: 9 }), canAct: true };
  const a = p9(4, 4);
  const one = run(step, 'direct', ctx, [tap(a)]);
  if (one.effects[0] !== `play:${a}`) problems.push('tap did not play');
  if (one.state.ghost !== null) problems.push('direct mode left a ghost');
  const waiting = run(step, 'direct', { ...ctx, canAct: false }, [tap(a)]);
  if (waiting.effects[0] !== null) problems.push("played on the opponent's turn");
  const stone = run(step, 'direct', { game: play(ctx.game, a), canAct: true }, [tap(a)]);
  if (stone.effects[0] !== null) problems.push('tap on a stone did something');
  const margin = run(step, 'direct', ctx, [tap(null)]);
  if (margin.effects[0] !== null) problems.push('tap off the board did something');
  return problems;
}

test('confirm mode: ghost, move, play on second tap or control, cancel', () => {
  assert.deepEqual(confirmProblems(goInputStep), []);
});

test('direct mode: one tap plays, nothing else does', () => {
  assert.deepEqual(directProblems(goInputStep), []);
});

test('mode checks catch a machine that ignores the mode or the ghost', () => {
  // Planted: confirm mode treated as direct.
  const alwaysDirect: Stepper = (state, event, ctx) =>
    goInputStep({ ...state, mode: 'direct' }, event, ctx);
  assert.ok(confirmProblems(alwaysDirect).includes('first tap played'));
  // Planted: direct mode treated as confirm.
  const alwaysConfirm: Stepper = (state, event, ctx) =>
    goInputStep({ ...state, mode: 'confirm' }, event, ctx);
  assert.ok(directProblems(alwaysConfirm).includes('tap did not play'));
  // Planted: a tap elsewhere plays the old ghost instead of moving it.
  const sticky: Stepper = (state, event, ctx) =>
    event.type === 'tap' && state.ghost !== null && event.point !== state.ghost
      ? goInputStep(state, { type: 'confirm' }, ctx)
      : goInputStep(state, event, ctx);
  assert.ok(confirmProblems(sticky).includes('tap elsewhere did not move the ghost'));
});

test('a ko retake is refused and marked ko in both modes', () => {
  const { game, retake } = koState();
  assert.equal(classifyGoRepetition(game, retake), 'ko');
  for (const mode of ['direct', 'confirm'] as const) {
    const out = run(goInputStep, mode, { game, canAct: true }, [tap(retake)]);
    assert.deepEqual(out.effects, [`rejected:${retake}`], mode);
    assert.deepEqual(out.state.forbidden, { point: retake, reason: 'ko' }, mode);
    assert.equal(out.state.ghost, null, mode);
  }
  // The mark clears on the next interaction.
  const after = run(goInputStep, 'confirm', { game, canAct: true }, [tap(retake), tap(p9(0, 8))]);
  assert.equal(after.state.forbidden, null);
  assert.equal(after.state.ghost, p9(0, 8));
});

test('a confirmed ghost that turned illegal is refused, not played', () => {
  const { game, retake } = koState();
  const stale: GoInputState = { mode: 'confirm', ghost: retake, forbidden: null };
  const out = goInputStep(stale, { type: 'confirm' }, { game, canAct: true });
  assert.deepEqual(out.effect, { type: 'rejected', point: retake, reason: 'ko' });
});

test('suicide is refused with its own reason', () => {
  const { game, point } = suicideState();
  const out = run(goInputStep, 'direct', { game, canAct: true }, [tap(point)]);
  assert.deepEqual(out.state.forbidden, { point, reason: 'suicide' });
});

test('repetition classifier falls back to superko off the simple-ko shape', () => {
  const { game, retake } = koState();
  // After two moves elsewhere the retake is legal again; the classifier is
  // only asked about a rejected point, but off the shape it must not say ko.
  const later = play(play(game, p9(0, 8)), p9(8, 0));
  assert.equal(classifyGoRepetition(later, retake), 'superko');
  // After a pass the last move is not a capture.
  assert.equal(classifyGoRepetition(play(game, 'pass'), retake), 'superko');
  // Blind spot, named: no triple-ko fixture; a real superko cycle is only
  // checked through this fallback, not through a recorded game.
});

// ---- dead marking ----

/**
 * Black chain C3-D3-D4 with a diagonal black stone at E5 and a white stone
 * touching it at E4. A tap on C3 must mark exactly the chain.
 */
function deadBoard(): {
  board: (GoColor | null)[];
  chain: number[];
  diagonal: number;
  white: number;
} {
  const board: (GoColor | null)[] = Array(81).fill(null);
  const chain = [p9(2, 2), p9(3, 2), p9(3, 3)];
  for (const q of chain) board[q] = 'black';
  board[p9(4, 4)] = 'black';
  board[p9(4, 3)] = 'white';
  return { board, chain: [...chain].sort((a, b) => a - b), diagonal: p9(4, 4), white: p9(4, 3) };
}

type GroupFn = typeof goGroupAt;

function groupProblems(groupAt: GroupFn): string[] {
  const { board, chain, white } = deadBoard();
  const problems: string[] = [];
  const got = groupAt(board, 9, chain[0]!);
  if (JSON.stringify(got) !== JSON.stringify(chain))
    problems.push(`chain read as ${got.join(',')}`);
  if (JSON.stringify(groupAt(board, 9, white)) !== JSON.stringify([white]))
    problems.push('white stone bled');
  if (groupAt(board, 9, p9(8, 8)).length !== 0) problems.push('empty point has a group');
  // Edge wrap: I1 and A2 are adjacent in the flat array, never on the board.
  const edge: (GoColor | null)[] = Array(81).fill(null);
  edge[p9(8, 0)] = 'black';
  edge[p9(0, 1)] = 'black';
  if (groupAt(edge, 9, p9(8, 0)).length !== 1) problems.push('group wrapped around the edge');
  return problems;
}

test('a dead-mark tap expands to the whole 4-connected group, nothing else', () => {
  assert.deepEqual(groupProblems(goGroupAt), []);
});

test('group check catches diagonal links, colour bleed and edge wrap', () => {
  // Planted group readers share this flood; they differ in neighbours and colour.
  const flood = (
    board: readonly (GoColor | null)[],
    point: number,
    steps: (p: number) => number[],
    sameColour: boolean,
  ) => {
    if (!board[point]) return [];
    const seen = new Set([point]);
    const stack = [point];
    while (stack.length) {
      const p = stack.pop()!;
      for (const q of steps(p)) {
        if (q < 0 || q >= board.length || seen.has(q) || !board[q]) continue;
        if (sameColour && board[q] !== board[point]) continue;
        seen.add(q);
        stack.push(q);
      }
    }
    return [...seen].sort((a, b) => a - b);
  };
  const four = (size: number) => (p: number) => [p - size, p + size, p - 1, p + 1];
  // Planted: eight neighbours.
  const eight: GroupFn = (board, size, point) =>
    flood(
      board,
      point,
      (p) => [...four(size)(p), p - size - 1, p - size + 1, p + size - 1, p + size + 1],
      true,
    );
  assert.ok(groupProblems(eight).some((line) => line.startsWith('chain read as')));
  // Planted: any stone joins, whatever its colour.
  const anyColour: GroupFn = (board, size, point) => flood(board, point, four(size), false);
  assert.ok(groupProblems(anyColour).some((line) => line.startsWith('chain read as')));
  // Planted: no edge check on left/right neighbours.
  const wrapping: GroupFn = (board, size, point) => flood(board, point, four(size), true);
  assert.ok(groupProblems(wrapping).includes('group wrapped around the edge'));
});

test('toggling dead marks a whole group, and a second tap revives it', () => {
  const { board, chain, diagonal } = deadBoard();
  const killed = toggleGoDeadGroup(board, 9, [], chain[1]!);
  assert.deepEqual(killed, chain);
  const both = toggleGoDeadGroup(board, 9, killed, diagonal);
  assert.deepEqual(
    both,
    [...chain, diagonal].sort((a, b) => a - b),
  );
  assert.deepEqual(toggleGoDeadGroup(board, 9, both, chain[2]!), [diagonal]);
  assert.deepEqual(toggleGoDeadGroup(board, 9, both, p9(8, 8)), both);
});

test('in scoring a tap on a stone toggles its group; empty points and finished games do nothing', () => {
  let game = position(9, { [p9(2, 2)]: 'black', [p9(3, 2)]: 'black', [p9(6, 6)]: 'white' });
  game = play(play(game, 'pass'), 'pass');
  assert.equal(game.phase, 'scoring');
  for (const mode of ['direct', 'confirm'] as const) {
    const killed = run(goInputStep, mode, { game, canAct: true }, [tap(p9(3, 2))]);
    assert.deepEqual(killed.effects, [`set-dead:${p9(2, 2)},${p9(3, 2)}`], mode);
    const revived = run(goInputStep, mode, { game, canAct: true, dead: [p9(2, 2), p9(3, 2)] }, [
      tap(p9(2, 2)),
    ]);
    assert.deepEqual(revived.effects, ['set-dead:'], mode);
    const empty = run(goInputStep, mode, { game, canAct: true }, [tap(p9(0, 0))]);
    assert.deepEqual(empty.effects, [null], mode);
  }
  const finished: GoState = { ...game, phase: 'finished' };
  assert.deepEqual(
    run(goInputStep, 'direct', { game: finished, canAct: true }, [tap(p9(2, 2))]).effects,
    [null],
  );
});
