import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CC_BLOCKED_HOLE_GAME,
  CHINESE_CHECKERS_PRE_LADDER_LEVELS,
} from './chinese-checkers-bot.fixtures.js';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_BOT_LEVELS,
  CHINESE_CHECKERS_BOT_WIN_SCORE,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersBotLevel,
  type ChineseCheckersMove,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersBotMoves,
  chineseCheckersPosition,
  chineseCheckersTargetHoles,
  chooseChineseCheckersMove,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  parseChineseCheckersPosition,
  playChineseCheckersBotGame,
  randomChineseCheckersMove,
} from './index.js';

const RULE_SETS: Partial<ChineseCheckersRules>[] = [];
for (const piecesPerSide of [10, 15] as const) {
  for (const winRule of ['filled-target', 'all-pieces-home'] as const) {
    for (const mayEndInNeutralCorner of [false, true]) {
      for (const noMoveRule of ['loss', 'pass'] as const) {
        // Without the deadline, whose own tests are below: its random and
        // noisy playouts would otherwise end before the race.
        RULE_SETS.push({
          piecesPerSide,
          winRule,
          mayEndInNeutralCorner,
          noMoveRule,
          homeDeadlineMove: null,
        });
      }
    }
  }
}

const key = (m: ChineseCheckersMove) => `${m.from}-${m.to}`;

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal move ${key(move)}`);
  return result.state;
}

/** Positions from seeded playouts that mix uniform and forward-biased moves,
 * so the sample covers the opening crush, the middle and the race. */
function* seededPositions(
  rules: Partial<ChineseCheckersRules>,
  games: number,
  every: number,
): Generator<ChineseCheckersState> {
  for (let g = 0; g < games; g += 1) {
    let state = createChineseCheckersGame(rules);
    while (state.status.type === 'playing' && state.ply < 260) {
      if (state.ply % every === 0) yield state;
      const seed = 7919 * g + state.ply;
      const move =
        (g + state.ply) % 3 === 0
          ? randomChineseCheckersMove(state, seed)
          : // The pre-retune level 1 (shallow, noisy, partly random) keeps these
            // games long and varied; the shipped level 1 races home (#1232).
            chooseChineseCheckersMove(state, {
              level: 1,
              seed,
              config: CHINESE_CHECKERS_PRE_LADDER_LEVELS[1],
            })?.move;
      assert.ok(move);
      state = play(state, move);
    }
  }
}

function hole(q: number, r: number): number {
  const found = CHINESE_CHECKERS_HOLES.find((h) => h.q === q && h.r === r);
  assert.ok(found, `no hole at q=${q} r=${r}`);
  return found.id;
}

/** A parsed root with the given pieces; `[q, r]` pairs. */
function position(
  red: readonly (readonly [number, number])[],
  blue: readonly (readonly [number, number])[],
  turn: ChineseCheckersSide,
  rules: Partial<ChineseCheckersRules>,
): ChineseCheckersState {
  const board: (ChineseCheckersSide | null)[] = Array(CHINESE_CHECKERS_HOLE_COUNT).fill(null);
  for (const [q, r] of red) board[hole(q, r)] = 'red';
  for (const [q, r] of blue) board[hole(q, r)] = 'blue';
  const parsed = parseChineseCheckersPosition(chineseCheckersPosition({ board, turn }), rules);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error);
  return parsed.state;
}

// On the side-7 diamond Red's 10-piece target is r >= 3 (q from -3 to -r + 3).
// Nine of it filled, leaving (0, 3), the east end of the front row and the
// hole the planted cases are about.
const RED_TARGET_BUT_ONE: [number, number][] = [
  [-3, 6],
  [-3, 5],
  [-2, 5],
  [-3, 4],
  [-2, 4],
  [-1, 4],
  [-3, 3],
  [-2, 3],
  [-1, 3],
];
const TEN_FILLED: Partial<ChineseCheckersRules> = { piecesPerSide: 10, winRule: 'filled-target' };

describe('Chinese checkers bot: legality', () => {
  it('returns a kernel-legal move over 2,400 seeded positions under all 16 rule sets', () => {
    let checked = 0;
    RULE_SETS.forEach((rules, ruleIndex) => {
      let n = 0;
      for (const state of seededPositions(rules, 8, 7)) {
        if (n >= 150) break;
        const legal = new Set(getChineseCheckersLegalMoves(state).map(key));
        const level = (2 + ((n + ruleIndex) % 7)) as ChineseCheckersBotLevel;
        const seed = 31 * n + ruleIndex;
        const result = chooseChineseCheckersMove(state, { level, seed, maxNodes: 400 });
        assert.ok(result, `no move at ${chineseCheckersPosition(state)}`);
        assert.ok(
          legal.has(key(result.move)),
          `illegal ${key(result.move)} under ${JSON.stringify(rules)}`,
        );
        assert.equal(result.notation, formatChineseCheckersMove(result.move));
        const one = chooseChineseCheckersMove(state, { level: 1, seed });
        assert.ok(one && legal.has(key(one.move)));
        n += 1;
        checked += 1;
      }
      assert.equal(n, 150, `only ${n} positions under ${JSON.stringify(rules)}`);
    });
    assert.equal(checked, 2400);
  });

  it("generates exactly the kernel's move set", () => {
    for (const rules of RULE_SETS) {
      for (const state of seededPositions(rules, 2, 5)) {
        const kernel = getChineseCheckersLegalMoves(state).map(key).sort();
        const bot = chineseCheckersBotMoves(state).map(key).sort();
        assert.deepEqual(bot, kernel, chineseCheckersPosition(state));
      }
    }
  });

  it('returns null once the game is over', () => {
    const state = position(RED_TARGET_BUT_ONE.concat([[0, 2]]), [[1, 2]], 'red', TEN_FILLED);
    const won = play(state, { from: hole(0, 2), to: hole(0, 3) });
    assert.equal(won.status.type, 'finished');
    assert.equal(chooseChineseCheckersMove(won, { level: 8, seed: 1, maxNodes: 1000 }), null);
  });

  it('refuses a board other than the default diamond', () => {
    for (const board of [
      { board: 'star', diamondSide: 7 },
      { board: 'diamond', diamondSide: 8 },
    ] as const) {
      const state = createChineseCheckersGame(board);
      assert.throws(
        () => chooseChineseCheckersMove(state, { level: 4, seed: 1, maxNodes: 100 }),
        /only the default board/,
      );
      assert.throws(() => chineseCheckersBotMoves(state), /only the default board/);
      assert.throws(() => randomChineseCheckersMove(state, 1), /only the default board/);
    }
  });
});

describe('Chinese checkers bot: determinism', () => {
  it('gives the same move, nodes and score for the same seed and node budget', () => {
    let state = createChineseCheckersGame({ piecesPerSide: 15 });
    for (let ply = 0; ply < 24; ply += 1) {
      const level = (2 + (ply % 7)) as ChineseCheckersBotLevel;
      const options = { level, seed: 99 + ply, maxNodes: 20_000 };
      const first = chooseChineseCheckersMove(state, options);
      // A different search in between must not leak into the next one.
      chooseChineseCheckersMove(createChineseCheckersGame({ piecesPerSide: 10 }), {
        level: 8,
        seed: ply,
        maxNodes: 5_000,
      });
      const second = chooseChineseCheckersMove(state, options);
      assert.ok(first && second);
      assert.equal(key(second.move), key(first.move));
      assert.equal(second.info.nodes, first.info.nodes);
      assert.equal(second.info.score, first.info.score);
      assert.equal(second.info.depth, first.info.depth);
      state = play(state, first.move);
    }
  });

  it("searches the same with the analysis trace as without it, and the trace ends on the search's score", () => {
    let state = createChineseCheckersGame({ piecesPerSide: 10 });
    let partials = 0;
    for (let ply = 0; ply < 16; ply += 1) {
      const level = (1 + (ply % 8)) as ChineseCheckersBotLevel;
      const options = { level, seed: 7 + ply, maxNodes: 4_000 + 3_000 * ply };
      const plain = chooseChineseCheckersMove(state, options);
      const trace = { completed: [] as number[], partial: null as number | null };
      const traced = chooseChineseCheckersMove(state, { ...options, trace });
      assert.ok(plain && traced);
      assert.equal(key(traced.move), key(plain.move));
      assert.deepEqual({ ...traced.info, elapsedMs: 0 }, { ...plain.info, elapsedMs: 0 });
      // A searched move leaves one score per completed depth, and the reported
      // score is the last of them or the cut-short iteration's.
      if (plain.info.mode !== 'random') {
        assert.equal(trace.completed.length, plain.info.depth);
        assert.equal(trace.partial ?? trace.completed.at(-1), plain.info.score);
      }
      if (trace.partial !== null) partials += 1;
      state = play(state, plain.move);
    }
    assert.ok(partials > 0, 'no search was cut short mid-iteration');
  });

  it('stays deterministic past the transposition table generation wrap', () => {
    // 255 other searches between two identical ones bring the 8-bit stamp back
    // to the same value; without the clear on wrap the second search would
    // read the first one's entries and spend fewer nodes.
    const state = createChineseCheckersGame({ piecesPerSide: 10 });
    const other = createChineseCheckersGame({ piecesPerSide: 15 });
    const options = { level: 6 as const, seed: 5, maxNodes: 3_000 };
    const first = chooseChineseCheckersMove(state, options);
    for (let i = 0; i < 255; i += 1) {
      chooseChineseCheckersMove(other, { level: 2, seed: i, maxNodes: 50 });
    }
    const again = chooseChineseCheckersMove(state, options);
    assert.ok(first && again);
    assert.equal(key(again.move), key(first.move));
    assert.equal(again.info.nodes, first.info.nodes);
  });

  it('plays a full seeded game the same way twice', () => {
    const players = (seed: number) => ({
      red: (s: ChineseCheckersState) =>
        chooseChineseCheckersMove(s, { level: 5, seed, maxNodes: 2_000 })?.move ?? null,
      blue: (s: ChineseCheckersState) =>
        chooseChineseCheckersMove(s, { level: 3, seed: seed + 1 })?.move ?? null,
    });
    const start = createChineseCheckersGame({ piecesPerSide: 10 });
    const a = playChineseCheckersBotGame(start, players(17));
    const b = playChineseCheckersBotGame(start, players(17));
    assert.equal(a.status.type, 'finished');
    assert.deepEqual(a.moves, b.moves);
  });
});

describe('Chinese checkers bot: planted cases at level 8', () => {
  it('takes a win in one', () => {
    // The 10th Red piece steps into the last target hole. Blue stands beside
    // it so the race search is not what answers.
    const state = position(
      RED_TARGET_BUT_ONE.concat([[0, 2]]),
      [
        [1, 2],
        [0, 0],
        [2, -3],
      ],
      'red',
      TEN_FILLED,
    );
    const result = chooseChineseCheckersMove(state, { level: 8, seed: 3, maxNodes: 200_000 });
    assert.ok(result);
    assert.equal(result.info.mode, 'search');
    assert.equal(result.info.score, CHINESE_CHECKERS_BOT_WIN_SCORE - 1);
    const after = play(state, result.move);
    assert.deepEqual(after.status, { type: 'finished', winner: 'red', reason: 'home' });
  });

  it('finds a win in two and converts it', () => {
    // The 10th Red piece is two steps from the last hole with nothing to hop
    // over, so no single move wins; Blue cannot stop the second step.
    const state = position(
      RED_TARGET_BUT_ONE.concat([[0, 1]]),
      [
        [1, 2],
        [-1, -1],
        [2, -3],
      ],
      'red',
      TEN_FILLED,
    );
    for (const move of getChineseCheckersLegalMoves(state)) {
      assert.equal(play(state, move).status.type, 'playing', `${key(move)} should not win at once`);
    }
    const result = chooseChineseCheckersMove(state, { level: 8, seed: 3, maxNodes: 300_000 });
    assert.ok(result);
    assert.equal(result.info.mode, 'search');
    assert.equal(result.info.score, CHINESE_CHECKERS_BOT_WIN_SCORE - 3);
    const current = play(state, result.move);
    // Every Blue reply still loses to Red's next move.
    for (const reply of getChineseCheckersLegalMoves(current)) {
      const afterReply = play(current, reply);
      if (afterReply.status.type === 'finished') {
        // Blue filling the last hole completes Red's target for Red.
        assert.deepEqual(afterReply.status, { type: 'finished', winner: 'red', reason: 'home' });
        continue;
      }
      const finish = chooseChineseCheckersMove(afterReply, { level: 8, seed: 4, maxNodes: 50_000 });
      assert.ok(finish);
      assert.deepEqual(play(afterReply, finish.move).status, {
        type: 'finished',
        winner: 'red',
        reason: 'home',
      });
    }
  });

  it('finds the only move that does not lose', () => {
    // All pieces home: Blue has nine of ten in its target (r <= -3), the
    // tenth beside the empty (0, -3). Red must step into that hole to block;
    // every other move lets Blue win next.
    const rules: Partial<ChineseCheckersRules> = { piecesPerSide: 10, winRule: 'all-pieces-home' };
    const state = position(
      [
        [-1, -2],
        [-2, 0],
        [-3, 2],
        [1, 0],
      ],
      [
        [3, -6],
        [2, -5],
        [3, -5],
        [1, -4],
        [2, -4],
        [3, -4],
        [1, -3],
        [2, -3],
        [3, -3],
        [0, -2],
      ],
      'red',
      rules,
    );
    const block = { from: hole(-1, -2), to: hole(0, -3) };
    const blueWin = { from: hole(0, -2), to: hole(0, -3) };
    for (const move of getChineseCheckersLegalMoves(state)) {
      if (key(move) === key(block)) continue;
      const after = play(state, move);
      assert.deepEqual(play(after, blueWin).status, {
        type: 'finished',
        winner: 'blue',
        reason: 'home',
      });
    }
    const result = chooseChineseCheckersMove(state, { level: 8, seed: 3, maxNodes: 200_000 });
    assert.ok(result);
    assert.equal(result.info.mode, 'search');
    assert.equal(key(result.move), key(block));
    assert.ok(result.info.score > -CHINESE_CHECKERS_BOT_WIN_SCORE + 1000);
  });
});

/** Steps between two holes on an empty board. */
function hexDistance(a: number, b: number): number {
  const x = CHINESE_CHECKERS_HOLES[a]!;
  const y = CHINESE_CHECKERS_HOLES[b]!;
  return Math.max(Math.abs(x.q - y.q), Math.abs(x.r - y.r), Math.abs(x.s - y.s));
}

describe('Chinese checkers bot: last marble outside the target', () => {
  // Prod game ccp_1c58bad6 (CC_BLOCKED_HOLE_GAME): level 4 walked its last
  // marble away from the one open hole, which Blue held, and shuffled, then
  // lost the race once Blue left. Every level plays the site's evaluation on
  // its own node budget, so each case is what the site would play.
  const levels = [1, 2, 3, 4, 5, 6, 7] as const;
  // Level 7 spends a second a move on its million nodes, so it gets 12 seeds
  // (60 took over a minute); its noise is 5, and before the guard all 60 seeds
  // played the same move out of the target.
  const seedsOf = (level: ChineseCheckersBotLevel) => (level === 7 ? 12 : 60);
  const rules: Partial<ChineseCheckersRules> = { homeDeadlineMove: 50 };
  const target = new Set(chineseCheckersTargetHoles('red', 10));
  const parse = (fixture: { text: string; ply: number }) => {
    const parsed = parseChineseCheckersPosition(fixture.text, rules, fixture.ply);
    assert.ok(parsed.ok, parsed.ok ? '' : parsed.error);
    return parsed.state;
  };
  const botMove = (state: ChineseCheckersState, level: ChineseCheckersBotLevel, seed: number) => {
    const result = chooseChineseCheckersMove(state, {
      level,
      seed: (seed * 7919 + state.ply) >>> 0,
      maxNodes: CHINESE_CHECKERS_BOT_LEVELS[level].nodes,
      evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
    });
    assert.ok(result);
    return result.move;
  };

  it('waits beside a hole the opponent holds: no marble leaves the target, the straggler never steps away', () => {
    const state = parse(CC_BLOCKED_HOLE_GAME.blocked);
    const straggler = state.board.findIndex((p, id) => p === 'red' && !target.has(id));
    const before = hexDistance(straggler, CC_BLOCKED_HOLE_GAME.hole);
    const bad: string[] = [];
    for (const level of levels) {
      for (let seed = 1; seed <= seedsOf(level); seed += 1) {
        const move = botMove(state, level, seed);
        const leaves = target.has(move.from) && !target.has(move.to);
        const away =
          move.from === straggler && hexDistance(move.to, CC_BLOCKED_HOLE_GAME.hole) > before;
        if (leaves || away) bad.push(`L${level} seed ${seed}: ${key(move)}`);
      }
    }
    assert.deepEqual(bad, []);
  });

  it("wins the race once the hole opens, against the game's own Blue replies", () => {
    const start = parse(CC_BLOCKED_HOLE_GAME.open);
    const lost: string[] = [];
    for (const level of levels) {
      for (let seed = 1; seed <= seedsOf(level); seed += 1) {
        let state = start;
        const line: string[] = [];
        for (const reply of [...CC_BLOCKED_HOLE_GAME.blueReplies, null]) {
          const move = botMove(state, level, seed);
          line.push(key(move));
          state = play(state, move);
          if (state.status.type !== 'playing' || reply === null) break;
          // Red standing on a hole Blue's recorded reply needs is itself a miss.
          const answered = applyChineseCheckersMove(state, reply);
          if (!answered.ok) break;
          state = answered.state;
        }
        const won =
          state.status.type === 'finished' && state.status.winner === 'red' && state.ply <= 79;
        if (!won) lost.push(`L${level} seed ${seed}: ${line.join(' ')}`);
      }
    }
    assert.deepEqual(lost, []);
  });
});

describe('Chinese checkers bot: planted bad evaluator', () => {
  it('a sign-flipped evaluator loses a short match to the real one', () => {
    // If this ever passes with the mutant holding its own, the evaluation is
    // not what decides the bot's play and every level test above is hollow.
    let realScore = 0;
    let mutantWins = 0;
    const games = 4;
    for (let g = 0; g < games; g += 1) {
      const seed = 100 + g;
      const real = (s: ChineseCheckersState) =>
        chooseChineseCheckersMove(s, { level: 4, seed, maxNodes: 1_500 })?.move ?? null;
      const mutant = (s: ChineseCheckersState) =>
        chooseChineseCheckersMove(s, {
          level: 4,
          seed: seed + 1,
          maxNodes: 1_500,
          plantedMutant: 'negated-eval',
        })?.move ?? null;
      const realRed = g % 2 === 0;
      const end = playChineseCheckersBotGame(
        createChineseCheckersGame({ piecesPerSide: 10 }),
        realRed ? { red: real, blue: mutant } : { red: mutant, blue: real },
      );
      assert.equal(end.status.type, 'finished');
      const winner = end.status.type === 'finished' ? end.status.winner : null;
      if (winner === null) realScore += 0.5;
      else if ((winner === 'red') === realRed) realScore += 1;
      else mutantWins += 1;
    }
    assert.equal(mutantWins, 0);
    assert.ok(realScore >= games - 0.5, `real scored ${realScore} of ${games}`);
  });
});
