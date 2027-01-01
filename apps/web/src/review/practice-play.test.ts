import type { PracticeGoal, PracticeTermination } from '@mistboard/game';
import { expect, test, vi } from 'vitest';
import {
  createPracticeSession,
  type PracticeConfig,
  type PracticeEval,
  type PracticeMover,
} from './practice-play.js';

// Thin assertion helpers so each check can carry the sentence explaining WHY it
// holds; vitest takes the message as expect()'s second argument.
const expectBe = (actual: unknown, expected: unknown, why?: string): void => {
  expect(actual, why).toBe(expected);
};
const expectNotBe = (actual: unknown, expected: unknown, why?: string): void => {
  expect(actual, why).not.toBe(expected);
};
const expectOk = (value: unknown, why?: string): void => {
  expect(value, why).toBeTruthy();
};

// A deliberately tiny fake game so the state machine is provable without a board
// or an engine. "Truth" is a move list; each move is a token. The fake engine
// reads its verdicts from a table keyed by the position's move list, so a test
// can script exactly what the engine says at every point.

type Truth = { moves: string[]; turn: 'learner' | 'defender' | null };

const key = (truth: Truth) => truth.moves.join(' ');

interface FakeGame {
  evals: Record<string, PracticeEval>;
  terminal?: Record<string, PracticeTermination>;
  /** Moves the learner is allowed to play, by position. Defaults to permissive. */
  legal?: Record<string, string[]>;
}

/** One ply as the runner announced it, for the sound/repaint hook's tests. */
type Ply = { move: string; parent: string; by: PracticeMover };

function harness(
  game: FakeGame,
  goal: PracticeGoal,
  start: Truth = { moves: [], turn: 'learner' },
  onMovePlayed?: (move: string, parentTruth: Truth, by: PracticeMover) => void,
  overrides: Partial<
    Pick<PracticeConfig<string, Truth>, 'evaluate' | 'minReplyDelayMs' | 'onEngineFailed'>
  > = {},
) {
  let evaluations = 0;
  const terminationAt = (truth: Truth): PracticeTermination =>
    game.terminal?.[key(truth)] ?? 'none';

  const session = createPracticeSession<string, Truth>({
    goal,
    learner: 'learner',
    initialTruth: start,
    isLegal: (truth, move) => {
      const allowed = game.legal?.[key(truth)];
      return allowed ? allowed.includes(move) : true;
    },
    applyMove: (truth, move) => {
      const moves = [...truth.moves, move];
      const next: Truth = {
        moves,
        turn: truth.turn === 'learner' ? 'defender' : 'learner',
      };
      if (terminationAt(next) !== 'none') next.turn = null;
      return next;
    },
    sideToMove: (truth) => truth.turn,
    termination: (truth) => terminationAt(truth),
    fromUci: (uci) => uci,
    moveLabel: (move) => move.toUpperCase(),
    evaluate: async (truth) => {
      evaluations += 1;
      const found = game.evals[key(truth)];
      expectOk(found, `test did not script an evaluation for position "${key(truth)}"`);
      return found;
    },
    onMovePlayed,
    ...overrides,
  });
  return { session, evaluations: () => evaluations };
}

const ev = (
  cp: number | null,
  bestUci: string | null,
  mate: number | null = null,
): PracticeEval => ({
  cp,
  mate,
  bestUci,
});

const WIN: PracticeGoal = { kind: 'win', centipawns: 600 };

test('start evaluates, then hands the learner the move', async () => {
  const { session } = harness({ evals: { '': ev(300, 'a1') } }, WIN);
  await session.start();
  const view = session.view();
  expectBe(view.phase, 'play');
  expectBe(view.awaitingMove, true);
  expectBe(view.movesPlayed, 0);
  expectOk(view.winPercent !== null && view.winPercent > 50);
});

test('a good move advances and the defender replies with the engine best move', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-320, 'd1'), // defender to move, its POV: learner still ~+320
        'L d1': ev(310, 'a2'),
      },
    },
    WIN,
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectBe(verdict, 'good');
  const view = session.view();
  expectBe(view.phase, 'play');
  expectBe(view.movesPlayed, 1);
  // The defender played the engine's best move, so the position advanced twice.
  expectBe(session.truth().moves.join(' '), 'L d1');
});

test('evaluations are flipped into the learner POV', async () => {
  // After the learner moves it is the defender's turn, so the raw engine score
  // is from the DEFENDER's side. A +320 for the defender must read as losing
  // for the learner. Getting this backwards would grade every move inverted.
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(320, 'd1'), // defender to move and winning
      },
    },
    WIN,
  );
  await session.start();
  const before = session.view().winPercent!;
  await session.attempt('L');
  const after = session.view().winPercent!;
  expectOk(before > 50, 'learner started better');
  expectOk(after < 50, `learner POV should be losing after the flip, got ${after}`);
});

test('a mistake fails the attempt and does not let the defender move', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(600, 'a1'),
        L: ev(-100, 'd1'), // learner POV +100: threw most of the win away
      },
    },
    WIN,
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectOk(verdict === 'mistake' || verdict === 'blunder', `graded ${verdict}`);
  expectBe(session.view().phase, 'failed');
  expectBe(session.view().awaitingMove, false);
  expectBe(session.truth().moves.join(' '), 'L', 'defender must not reply to a failed move');
});

test('the played line is recorded for both sides, and take-back rewinds it', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-320, 'd1'),
        'L d1': ev(310, 'a2'),
      },
    },
    WIN,
  );
  await session.start();
  expectBe(session.view().moves.length, 0);
  await session.attempt('L');
  // Learner move then the engine's reply, in order.
  expect(session.view().moves).toEqual(['L', 'D1']);
});

test('line() holds every position played, start first, and rewinds on take-back', async () => {
  const { session } = harness(
    { evals: { '': ev(300, 'a1'), L: ev(-320, 'd1'), 'L d1': ev(310, 'a2') } },
    WIN,
  );
  await session.start();
  expect(session.line().map(key)).toEqual(['']);
  await session.attempt('L');
  // One position per move plus the start, so a stepper can show any of them.
  expect(session.line().map(key)).toEqual(['', 'L', 'L d1']);
  await session.reset();
  expect(session.line().map(key)).toEqual(['']);
});

test('a take-back rewinds the played line with the position', async () => {
  const { session } = harness({ evals: { '': ev(600, 'a1'), L: ev(-100, 'd1') } }, WIN);
  await session.start();
  await session.attempt('L');
  expect(session.view().moves).toEqual(['L']);
  session.retry();
  // The line must rewind with the board; a log kept separately from the frame
  // is exactly the thing that drifts out of step on undo.
  expect(session.view().moves).toEqual([]);
});

// The two ways win%-drop grading was wrong on one real line (#363). Both are
// regressions the drop thresholds alone CANNOT catch, in opposite directions,
// which is why failure is judged on result class instead.

test('a huge win% drop that keeps the win does not fail the learner', async () => {
  const { session } = harness(
    {
      evals: {
        // Learner has mate in 10; winPercent saturates any mate at 100.
        '': ev(null, 'a1', 10),
        // A slower move: out of the forced mate, still completely winning.
        // The raw drop is ~16 points, which the thresholds call a blunder.
        L: ev(-456, 'd1'),
        'L d1': ev(500, 'a2'),
      },
    },
    { kind: 'mate' },
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectBe(session.view().phase, 'play', 'a still-won position must not end the attempt');
  expectOk(!practiceFails(verdict), `graded ${verdict} for a move that kept the win`);
});

test('a tiny win% drop that gives up the win does fail the learner', async () => {
  const { session } = harness(
    {
      evals: {
        // Decisive, just over the line.
        '': ev(320, 'a1'),
        // Learner POV +280: under 3 win% points of drop, so every threshold
        // reads "good", but the position is no longer a won one.
        L: ev(-280, 'd1'),
      },
    },
    { kind: 'mate' },
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectBe(session.view().phase, 'failed');
  expectOk(practiceFails(verdict), `graded ${verdict} for a move that lost the win`);
});

test('retry stands the learner back at the position before the failed move', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(600, 'a1'),
        L: ev(-100, 'd1'),
      },
    },
    WIN,
  );
  await session.start();
  await session.attempt('L');
  expectBe(session.view().phase, 'failed');
  session.retry();
  const view = session.view();
  expectBe(view.phase, 'play');
  expectBe(view.movesPlayed, 0);
  expectBe(view.verdict, null);
  expectBe(session.truth().moves.length, 0);
});

test('an inaccuracy is survivable and play continues', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(600, 'a1'),
        L: ev(-560, 'd1'), // learner POV +560: a small slip, not a failure
        'L d1': ev(560, 'a2'),
      },
    },
    WIN,
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectBe(verdict, 'inaccuracy');
  expectBe(session.view().phase, 'play');
});

test('reaching the goal ends the exercise in success', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-700, 'd1'), // learner POV +700, past the 600 threshold
      },
    },
    WIN,
  );
  await session.start();
  await session.attempt('L');
  expectBe(session.view().phase, 'success');
});

test('delivering mate succeeds even when the eval swing looks catastrophic', async () => {
  // The curve reads a mate as an enormous jump; a naive grader could call the
  // mating move a blunder from the defender-POV score. A real result wins.
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-9000, null),
      },
      terminal: { L: 'learner-wins' },
    },
    { kind: 'mate' },
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectBe(verdict, 'good');
  expectBe(session.view().phase, 'success');
});

test('an exercise that opens on the defender move plays it before handing over', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(200, 'd0'),
        d0: ev(300, 'a1'),
      },
    },
    WIN,
    { moves: [], turn: 'defender' },
  );
  await session.start();
  expectBe(session.truth().moves.join(' '), 'd0');
  expectBe(session.view().phase, 'play');
});

test('a defender with no engine move ends the run rather than inventing one', async () => {
  // Playing a random legal reply would silently swap the exercise for a
  // different one and grade the learner against it.
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-300, null),
      },
    },
    WIN,
  );
  await session.start();
  await session.attempt('L');
  expectBe(session.view().phase, 'defeat');
  expectBe(session.truth().moves.join(' '), 'L');
});

test('an illegal move, or a move out of turn, is rejected without consuming the attempt', async () => {
  const { session } = harness({ evals: { '': ev(300, 'a1') }, legal: { '': ['L'] } }, WIN);
  await session.start();
  expectBe(await session.attempt('nope'), 'invalid');
  expectBe(session.view().movesPlayed, 0);
  expectBe(session.view().phase, 'play');
});

test('hints escalate from the origin square to the whole move, and reset on a move', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1b2'),
        L: ev(-320, 'd1'),
        'L d1': ev(310, 'a2b3'),
      },
    },
    WIN,
  );
  await session.start();
  expectBe(session.view().hint, null);
  session.hint();
  expect(session.view().hint).toEqual({ level: 'origin', uci: 'a1b2' });
  session.hint();
  expect(session.view().hint).toEqual({ level: 'move', uci: 'a1b2' });
  session.hint();
  expect(session.view().hint, 'clamped at full reveal').toEqual({ level: 'move', uci: 'a1b2' });

  await session.attempt('L');
  expectBe(session.view().hint, null, 'a new position starts with no hint shown');
});

test('reset returns to the start position and re-runs the opening evaluation', async () => {
  const { session, evaluations } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        L: ev(-320, 'd1'),
        'L d1': ev(310, 'a2'),
      },
    },
    WIN,
  );
  await session.start();
  await session.attempt('L');
  const before = evaluations();
  await session.reset();
  expectBe(session.truth().moves.length, 0);
  expectBe(session.view().movesPlayed, 0);
  expectBe(session.view().phase, 'play');
  expectOk(evaluations() > before, 'reset re-evaluates the start position');
});

test('a draw goal is failed by drifting out of the level band', async () => {
  const { session } = harness(
    {
      evals: {
        '': ev(0, 'a1'),
        L: ev(400, 'd1'), // learner POV -400: the draw is gone
      },
    },
    { kind: 'draw' },
  );
  await session.start();
  const verdict = await session.attempt('L');
  expectOk(practiceFails(verdict), `expected a failing grade, got ${verdict}`);
  expectNotBe(session.view().phase, 'play');
});

function practiceFails(verdict: string): boolean {
  return verdict === 'mistake' || verdict === 'blunder';
}

test('every ply is announced once, with the position it was played from', async () => {
  const plies: Ply[] = [];
  const { session } = harness(
    {
      // Side-to-move POV, as a real engine reports: +700 when the learner is on
      // the move, -700 when the defender is (both mean "the learner is winning").
      evals: {
        '': ev(700, 'd'),
        a: ev(-700, 'd'),
        'a d': ev(700, 'x'),
      },
    },
    { kind: 'mate' },
    { moves: [], turn: 'learner' },
    (move, parentTruth, by) => plies.push({ move, parent: key(parentTruth), by }),
  );
  await session.start();
  await session.attempt('a');

  // The learner's move and the engine's reply are each announced exactly once,
  // in play order. The view layer sounds and repaints off this, so a missing or
  // doubled call is a missing or doubled click.
  expectBe(plies.length, 2, 'one announcement per ply, learner then defender');
  expectBe(plies[0]?.by, 'learner');
  expectBe(plies[1]?.by, 'defender');

  // And each carries the position the move was played FROM, not the one it
  // produced. A sound classifier reads the captured piece off that square, so
  // handing it the successor position silently mutes every capture.
  expectBe(plies[0]?.parent, '', "the learner's move was played from the start");
  expectBe(plies[1]?.parent, 'a', "the reply was played from after the learner's move");
});

test('a run driven with no ply observer behaves identically', async () => {
  // The hook is optional on purpose: the state machine stays drivable by a test
  // (or any caller) with nothing attached.
  const { session } = harness(
    { evals: { '': ev(700, 'd'), a: ev(-700, 'd'), 'a d': ev(700, 'x') } },
    { kind: 'mate' },
  );
  await session.start();
  await session.attempt('a');
  expectBe(session.view().phase, 'play');
  expectBe(session.view().moves.length, 2);
});

// Tablebase grading: an exact result on both sides of the learner's move
// outranks the win% curve. Exact results are side-to-move POV, like the score.
const tb = (
  cp: number | null,
  bestUci: string | null,
  result: 'win' | 'draw' | 'loss',
): PracticeEval => ({ cp, mate: null, bestUci, exact: { result } });

test('tablebase: a move that keeps the win passes even when the curve drops', async () => {
  // +900 to +150 is a blunder by the curve, but the table says still won.
  const { session } = harness(
    {
      evals: {
        '': tb(900, 'a1', 'win'),
        L: tb(-150, 'd1', 'loss'), // defender to move, lost for the defender
        'L d1': tb(160, 'a2', 'win'),
      },
    },
    WIN,
  );
  await session.start();
  expectBe(await session.attempt('L'), 'good');
  const view = session.view();
  expectBe(view.phase, 'play');
  expectBe(view.graded, 'tablebase');
  expectBe(view.tablebase, 'keepsWin');
});

test('tablebase: throwing a win into a draw fails, even when the engine still likes it', async () => {
  const { session } = harness(
    {
      evals: {
        '': tb(900, 'a1', 'win'),
        L: tb(-850, 'd1', 'draw'), // engine still thinks the learner is winning
      },
    },
    WIN,
  );
  await session.start();
  expectBe(await session.attempt('L'), 'mistake');
  const view = session.view();
  expectBe(view.phase, 'failed');
  expectBe(view.tablebase, 'throwsWin');
  session.retry();
  expectBe(session.view().tablebase, null, 'retry clears the last grade');
  expectBe(session.view().graded, null);
});

test('tablebase: a losing move from a drawn position is a blunder', async () => {
  const DRAW: PracticeGoal = { kind: 'draw' };
  const { session } = harness(
    {
      evals: {
        '': tb(0, 'a1', 'draw'),
        L: tb(30, 'd1', 'win'), // the defender now wins
      },
    },
    DRAW,
  );
  await session.start();
  expectBe(await session.attempt('L'), 'blunder');
  expectBe(session.view().phase, 'failed');
  expectBe(session.view().tablebase, 'loses');
});

test('tablebase: holding the draw passes', async () => {
  const DRAW: PracticeGoal = { kind: 'draw', moves: 5 };
  const { session } = harness(
    {
      evals: {
        '': tb(-300, 'a1', 'draw'),
        L: tb(500, 'd1', 'draw'), // the curve says lost; the table says drawn
        'L d1': tb(-480, 'a2', 'draw'),
      },
    },
    DRAW,
  );
  await session.start();
  expectBe(await session.attempt('L'), 'good');
  expectBe(session.view().tablebase, 'holdsDraw');
  expectBe(session.view().phase, 'play');
});

test('tablebase: an exact result on one side only grades by the engine', async () => {
  // The position after the move has no exact answer (an outage, say). That must
  // never be read as a draw: the engine grades, as it always did.
  const { session } = harness(
    {
      evals: {
        '': tb(900, 'a1', 'win'),
        L: ev(-880, 'd1'),
        'L d1': ev(890, 'a2'),
      },
    },
    WIN,
  );
  await session.start();
  expectBe(await session.attempt('L'), 'good');
  const view = session.view();
  expectBe(view.graded, 'engine');
  expectBe(view.tablebase, null);
});

test("the reply waits out the pause, counted from the learner's move rather than added to the search", async () => {
  vi.useFakeTimers();
  try {
    const evals: Record<string, PracticeEval> = {
      '': ev(300, 'a1'),
      L: ev(-320, 'd1'),
      'L d1': ev(310, 'a2'),
    };
    const plies: { by: string; at: number }[] = [];
    const { session } = harness(
      { evals },
      WIN,
      undefined,
      (_move, _parent, by) => plies.push({ by, at: Date.now() }),
      {
        minReplyDelayMs: 400,
        // A 100ms search: shorter than the pause, so the reply must still wait.
        evaluate: (truth) =>
          new Promise((resolve) => setTimeout(() => resolve(evals[key(truth)]!), 100)),
      },
    );
    const started = session.start();
    await vi.advanceTimersByTimeAsync(300);
    await started;

    const attempt = session.attempt('L');
    await vi.advanceTimersByTimeAsync(399);
    expectBe(plies.map((p) => p.by).join(), 'learner', 'no reply before the pause is out');
    await vi.advanceTimersByTimeAsync(1);
    expectBe(plies.map((p) => p.by).join(), 'learner,defender');
    expectBe(plies[1]!.at - plies[0]!.at, 400, 'the search counts toward the pause');
    await vi.advanceTimersByTimeAsync(300);
    await attempt;
    expectBe(session.view().phase, 'play');
  } finally {
    vi.useRealTimers();
  }
});

test('a slow search still leaves the right move standing before the reply', async () => {
  vi.useFakeTimers();
  try {
    const evals: Record<string, PracticeEval> = {
      '': ev(300, 'a1'),
      L: ev(-320, 'd1'),
      'L d1': ev(310, 'a2'),
    };
    const plies: { by: string; at: number }[] = [];
    const { session } = harness(
      { evals },
      WIN,
      undefined,
      (_move, _parent, by) => plies.push({ by, at: Date.now() }),
      {
        minReplyDelayMs: 400,
        evaluate: (truth) =>
          new Promise((resolve) => setTimeout(() => resolve(evals[key(truth)]!), 1000)),
      },
    );
    const started = session.start();
    await vi.advanceTimersByTimeAsync(1000);
    await started;
    const attempt = session.attempt('L');
    await vi.advanceTimersByTimeAsync(1100);
    expectBe(session.view().passed, 1, 'graded right, and standing');
    expectBe(plies.length, 1, 'not answered yet');
    await vi.advanceTimersByTimeAsync(2000);
    await attempt;
    expectBe(plies[1]!.at - plies[0]!.at, 1250, 'the search, then a moment for the mark');
  } finally {
    vi.useRealTimers();
  }
});

test('the learner moves while the tablebase answer is still on its way, and is graded when it lands', async () => {
  let land: (exact: { result: 'win' | 'draw' | 'loss' } | null) => void = () => {};
  const later = new Promise<{ result: 'win' | 'draw' | 'loss' } | null>((resolve) => {
    land = resolve;
  });
  const plies: string[] = [];
  const { session } = harness(
    {
      evals: {
        '': tb(300, 'a1', 'win'),
        L: tb(-320, 'd1', 'loss'),
        // The position after the reply: the engine is in, the table is not.
        'L d1': { ...ev(310, 'a2'), exactLater: later },
        // The engine still likes this move; the table says it throws the win.
        'L d1 M': tb(-300, 'd2', 'draw'),
      },
    },
    WIN,
    undefined,
    (move, _parent, by) => plies.push(`${by}:${move}`),
  );
  await session.start();
  await session.attempt('L');
  expectBe(session.view().phase, 'play', 'the board is handed over before the table answers');

  let settled = false;
  const second = session.attempt('M').then((verdict) => {
    settled = true;
    return verdict;
  });
  expectBe(plies.at(-1), 'learner:M', 'the move is accepted at once');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expectBe(settled, false, 'the grade waits for the answer it reads');

  land({ result: 'win' });
  expectBe(await second, 'mistake');
  expectBe(session.view().phase, 'failed');
  expectBe(session.view().tablebase, 'throwsWin');
});

/** A promise settled by hand, for an engine that answers when the test says. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

test('the first move is accepted while the engine is still loading', async () => {
  const opening = deferred<PracticeEval>();
  const evals: Record<string, PracticeEval> = { L: ev(-320, 'd1'), 'L d1': ev(310, 'a2') };
  const { session } = harness({ evals: {} }, WIN, undefined, undefined, {
    evaluate: async (truth) =>
      truth.moves.length === 0 ? opening.promise : evals[truth.moves.join(' ')]!,
  });
  const started = session.start();
  expect(session.view().phase, 'the board opens before the engine has answered').toBe('play');
  expect(session.view().awaitingMove).toBe(true);
  expect(session.view().hintAvailable, 'there is no hint to give yet').toBe(false);

  const graded = session.attempt('L');
  expect(session.truth().moves, 'the move is on the board at once').toEqual(['L']);
  opening.resolve(ev(300, 'L'));
  await started;
  expect(await graded).toBe('good');
  expect(session.truth().moves, 'and the defender answered it').toEqual(['L', 'd1']);
});

test('an engine failure keeps the move and resumes from it', async () => {
  let down = true;
  let failures = 0;
  const evals: Record<string, PracticeEval> = {
    '': ev(300, 'L'),
    L: ev(-320, 'd1'),
    'L d1': ev(310, 'a2'),
  };
  const { session } = harness({ evals: {} }, WIN, undefined, undefined, {
    evaluate: async (truth) => {
      if (down) throw new Error('net did not load');
      return evals[truth.moves.join(' ')]!;
    },
    onEngineFailed: () => {
      failures += 1;
    },
  });
  void session.start();
  const graded = session.attempt('L');
  await vi.waitFor(() => expect(session.view().engineFailed).toBe(true));
  expect(failures).toBe(1);
  expect(session.truth().moves, 'the move already played stays').toEqual(['L']);

  down = false;
  session.resumeEngine();
  expect(await graded).toBe('good');
  expect(session.view().engineFailed).toBe(false);
  expect(session.truth().moves).toEqual(['L', 'd1']);
});

test('an answer from before a restart does not reach the new run', async () => {
  const answers = [deferred<PracticeEval>(), deferred<PracticeEval>()];
  let asked = 0;
  const { session } = harness({ evals: {} }, WIN, undefined, undefined, {
    evaluate: () => answers[asked++]!.promise,
  });
  void session.start();
  const stale = session.attempt('L');
  const restarted = session.reset();
  expect(session.truth().moves).toEqual([]);
  answers[0]!.resolve(ev(-900, 'zz'));
  expect(await stale).toBe('invalid');
  expect(session.view().hintAvailable, 'the old evaluation was dropped').toBe(false);
  answers[1]!.resolve(ev(300, 'a1'));
  await restarted;
  expect(session.view().hintAvailable).toBe(true);
});

test('showing the solution plays both sides to the goal, and is not a solve', async () => {
  const plies: Ply[] = [];
  const { session } = harness(
    {
      evals: {
        '': ev(300, 'a1'),
        a1: ev(-900, 'd1'),
        'a1 d1': ev(900, 'a2'),
        'a1 d1 a2': ev(null, null),
      },
      terminal: { 'a1 d1 a2': 'learner-wins' },
    },
    { kind: 'mate' },
    undefined,
    (move, parent, by) => plies.push({ move, parent: key(parent), by }),
  );
  await session.start();
  const showing = session.showSolution();
  expectBe(session.view().phase, 'solution');
  expectBe(session.view().awaitingMove, false);
  await showing;
  const view = session.view();
  expectBe(view.phase, 'shown');
  expectBe(view.solutionReached, true);
  expectBe(view.moves.join(' '), 'A1 D1 A2');
  // None of them was the learner's, so none is marked right.
  expectBe(view.passed, 0);
  expectOk(plies.every((ply) => ply.by === 'solution'));
  expectBe(await session.attempt('L'), 'invalid');
});

test('a solution the engine cannot finish says so', async () => {
  const { session } = harness(
    { evals: { '': ev(300, 'a1'), a1: ev(-300, null) } },
    { kind: 'mate' },
  );
  await session.start();
  await session.showSolution();
  expectBe(session.view().phase, 'shown');
  expectBe(session.view().solutionReached, false);
});

test('restarting stops a solution that is still playing', async () => {
  const answer = deferred<PracticeEval>();
  const { session } = harness({ evals: {} }, { kind: 'mate' }, undefined, undefined, {
    evaluate: (truth) =>
      truth.moves.length === 0 ? Promise.resolve(ev(300, 'a1')) : answer.promise,
  });
  await session.start();
  const showing = session.showSolution();
  await session.reset();
  answer.resolve(ev(-300, 'd1'));
  await showing;
  expectBe(session.view().phase, 'play');
  expectBe(session.view().moves.length, 0);
});
