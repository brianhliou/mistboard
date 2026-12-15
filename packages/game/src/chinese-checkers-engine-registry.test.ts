import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type ChineseCheckersEnginePlayer,
  playChineseCheckersEngineGame,
} from './chinese-checkers-engine.js';
import {
  applyChineseCheckersMove,
  CC_ALPHABETA_ENGINE_ID,
  CC_ALPHABETA_PROGRESS_ENGINE_ID,
  CHINESE_CHECKERS_BOT_LEVELS,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_ENGINE_TABLE,
  CHINESE_CHECKERS_ENGINES,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersBotLevel,
  type ChineseCheckersBotLevelConfig,
  type ChineseCheckersEngine,
  type ChineseCheckersMove,
  type ChineseCheckersState,
  ccAlphaBetaEngine,
  chineseCheckersEngines,
  chooseChineseCheckersMove,
  createChineseCheckersEngineRegistry,
  createChineseCheckersGame,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
} from './index.js';

const LEVELS: readonly ChineseCheckersBotLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];
const key = (m: ChineseCheckersMove) => `${m.from}-${m.to}`;

type LevelTable = Readonly<Record<ChineseCheckersBotLevel, ChineseCheckersBotLevelConfig>>;
type EngineTable = Readonly<Record<ChineseCheckersBotLevel, string>>;

const levelEngines = (): EngineTable => ({ ...CHINESE_CHECKERS_ENGINE_TABLE.levels });

/** The evaluations in the order they strengthen a search of the same budget. */
const ENGINE_STRENGTH: Readonly<Record<string, number>> = {
  [CC_ALPHABETA_ENGINE_ID]: 0,
  [CC_ALPHABETA_PROGRESS_ENGINE_ID]: 1,
};

/**
 * Where the ladder stops climbing by search budget (#1232): each level from 2
 * to 7 searches at least as many nodes, at least as deep, on an evaluation at
 * least as strong, with no more noise and no more random moves than the one
 * below, and differs from it somewhere. Level 8 is held equal to level 7 until
 * a trained bot takes it.
 */
function ladderOrderProblems(levels: LevelTable, engines: EngineTable): string[] {
  const problems: string[] = [];
  for (const level of [2, 3, 4, 5, 6, 7] as const) {
    const below = (level - 1) as ChineseCheckersBotLevel;
    const lo = levels[below];
    const hi = levels[level];
    const loEngine = ENGINE_STRENGTH[engines[below]];
    const hiEngine = ENGINE_STRENGTH[engines[level]];
    assert.ok(loEngine !== undefined && hiEngine !== undefined, `L${level} engine unranked`);
    const atLeast =
      hi.nodes >= lo.nodes &&
      hi.maxDepth >= lo.maxDepth &&
      hiEngine >= loEngine &&
      hi.noise <= lo.noise &&
      hi.randomShare <= lo.randomShare;
    const differs =
      hi.nodes !== lo.nodes ||
      hi.maxDepth !== lo.maxDepth ||
      hiEngine !== loEngine ||
      hi.noise !== lo.noise ||
      hi.randomShare !== lo.randomShare;
    if (!atLeast || !differs) problems.push(`L${level} below L${below}`);
  }
  if (JSON.stringify(levels[8]) !== JSON.stringify(levels[7]) || engines[8] !== engines[7])
    problems.push('L8 differs from L7');
  return problems;
}

/** Level 1's deepest search (#1232): one move ahead, its weakness from noise. */
const LEVEL_ONE_MAX_DEPTH = 1;

/** Level 1 is a one-move-deep search with heavy noise and no injected random
 * moves, the way the site's other first levels are built. */
function levelOneProblems(config: ChineseCheckersBotLevelConfig): string[] {
  const problems: string[] = [];
  if (config.randomShare !== 0) problems.push(`L1 random share ${config.randomShare}`);
  if (config.maxDepth > LEVEL_ONE_MAX_DEPTH) problems.push(`L1 depth ${config.maxDepth}`);
  if (config.noise < 100) problems.push(`L1 noise ${config.noise}`);
  return problems;
}

function play(state: ChineseCheckersState, move: ChineseCheckersMove): ChineseCheckersState {
  const result = applyChineseCheckersMove(state, move);
  assert.ok(result.ok, `illegal move ${key(move)}`);
  return result.state;
}

/** Plays seeded level-4/level-5 moves from the start until `stop` says so. */
function playUntil(stop: (state: ChineseCheckersState) => boolean): ChineseCheckersState {
  let state = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
  while (state.status.type === 'playing' && !stop(state)) {
    const level = state.turn === 'red' ? 5 : 4;
    const result = chooseChineseCheckersMove(state, { level, seed: state.ply, maxNodes: 4_000 });
    assert.ok(result);
    state = play(state, result.move);
  }
  assert.equal(state.status.type, 'playing');
  return state;
}

const rank = (id: number) => CHINESE_CHECKERS_HOLES[id]!.r;
const isRace = (state: ChineseCheckersState) => {
  let redMin = 99;
  let blueMax = -99;
  state.board.forEach((side, id) => {
    if (side === 'red') redMin = Math.min(redMin, rank(id));
    if (side === 'blue') blueMax = Math.max(blueMax, rank(id));
  });
  return redMin > blueMax;
};

const START = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
const MIDGAME = playUntil((s) => s.ply >= 30);
const RACE = playUntil(isRace);
const STATES = { start: START, midgame: MIDGAME, race: RACE } as const;

/** Everything but the wall time, which varies run to run. */
const stable = <T extends { readonly elapsedMs: number }>(info: T): T => ({
  ...info,
  elapsedMs: 0,
});

/** The toy engine: the kernel's first legal move toward its target, else its first move. */
const toyForward: ChineseCheckersEngine = {
  id: 'toy-forward',
  version: 'test',
  chooseMove(state, options) {
    const legal = getChineseCheckersLegalMoves(state);
    if (legal.length === 0) return null;
    const ahead = (m: ChineseCheckersMove) =>
      state.turn === 'red' ? rank(m.to) > rank(m.from) : rank(m.to) < rank(m.from);
    const move = legal.find(ahead) ?? legal[0]!;
    return {
      move,
      notation: formatChineseCheckersMove(move),
      info: {
        engineId: 'toy-forward',
        engineVersion: 'test',
        level: options.level,
        mode: 'forward',
        depth: 0,
        nodes: 0,
        score: null,
        elapsedMs: 0,
      },
    };
  },
};

describe('Chinese checkers engine registry', () => {
  it('the race fixture is a race and the others are not', () => {
    assert.ok(isRace(RACE));
    assert.ok(!isRace(MIDGAME) && !isRace(START));
    assert.equal(
      chooseChineseCheckersMove(RACE, { level: 8, seed: 1, maxNodes: 500 })?.info.mode,
      'race',
    );
  });

  it('every level and the analysis run cc-alphabeta-progress', () => {
    for (const level of LEVELS) {
      assert.equal(chineseCheckersEngines.forLevel(level).id, CC_ALPHABETA_PROGRESS_ENGINE_ID);
      assert.equal(chineseCheckersEngines.versionForLevel(level), 'cc-alphabeta-progress@1');
    }
    // The review grades the bots' moves, so it reads them with the engine that
    // chose them: cc-alphabeta scored 32.3% against it at 200k nodes.
    assert.equal(chineseCheckersEngines.forAnalysis().id, CC_ALPHABETA_PROGRESS_ENGINE_ID);
  });

  it('levels climb by search budget, and level 8 is level 7 until a trained bot takes it', () => {
    assert.deepEqual(ladderOrderProblems(CHINESE_CHECKERS_BOT_LEVELS, levelEngines()), []);
    // The table the 2026-12-03 ladder runs measured; a change needs new runs.
    assert.deepEqual(CHINESE_CHECKERS_BOT_LEVELS, {
      1: { nodes: 2_000, maxDepth: 1, noise: 150, randomShare: 0 },
      2: { nodes: 2_000, maxDepth: 1, noise: 70, randomShare: 0 },
      3: { nodes: 2_000, maxDepth: 1, noise: 22, randomShare: 0 },
      4: { nodes: 2_000, maxDepth: 2, noise: 15, randomShare: 0 },
      5: { nodes: 2_000, maxDepth: 3, noise: 5, randomShare: 0 },
      6: { nodes: 12_000, maxDepth: 64, noise: 5, randomShare: 0 },
      7: { nodes: 1_000_000, maxDepth: 64, noise: 5, randomShare: 0 },
      8: { nodes: 1_000_000, maxDepth: 64, noise: 5, randomShare: 0 },
    });
    assert.equal(CHINESE_CHECKERS_ENGINE_TABLE.levels[7], CC_ALPHABETA_PROGRESS_ENGINE_ID);
    // Planted: two levels swapped, a level given more noise than the one below,
    // and level 8 parted from level 7 are each caught.
    const swapped = {
      ...CHINESE_CHECKERS_BOT_LEVELS,
      5: CHINESE_CHECKERS_BOT_LEVELS[6],
      6: CHINESE_CHECKERS_BOT_LEVELS[5],
    };
    assert.match(ladderOrderProblems(swapped, levelEngines()).join('\n'), /L6 below L5/);
    const noisy = {
      ...CHINESE_CHECKERS_BOT_LEVELS,
      4: { ...CHINESE_CHECKERS_BOT_LEVELS[4], noise: CHINESE_CHECKERS_BOT_LEVELS[3].noise + 1 },
    };
    assert.match(ladderOrderProblems(noisy, levelEngines()).join('\n'), /L4 below L3/);
    const weakerEngine = { ...levelEngines(), 7: CC_ALPHABETA_ENGINE_ID };
    assert.match(
      ladderOrderProblems(CHINESE_CHECKERS_BOT_LEVELS, weakerEngine).join('\n'),
      /L7 below L6|L8 differs from L7/,
    );
    const parted = {
      ...CHINESE_CHECKERS_BOT_LEVELS,
      8: { ...CHINESE_CHECKERS_BOT_LEVELS[8], noise: 0 },
    };
    assert.match(ladderOrderProblems(parted, levelEngines()).join('\n'), /L8 differs from L7/);
  });

  it('level 1 is one move deep, noisy, and plays no random moves', () => {
    assert.deepEqual(levelOneProblems(CHINESE_CHECKERS_BOT_LEVELS[1]), []);
    // Planted: the pre-ladder level 1's random share, a deeper search, and a
    // quiet one are each caught.
    const one = CHINESE_CHECKERS_BOT_LEVELS[1];
    assert.match(levelOneProblems({ ...one, randomShare: 0.4 }).join('\n'), /random share/);
    assert.match(levelOneProblems({ ...one, maxDepth: 2 }).join('\n'), /depth 2/);
    assert.match(levelOneProblems({ ...one, noise: 5 }).join('\n'), /noise 5/);
  });

  it('two level 1 bots finish a seeded game inside the ply cap', async () => {
    for (const seed of [1, 1232]) {
      const player =
        (salt: number): ChineseCheckersEnginePlayer =>
        async (state) =>
          (
            await chineseCheckersEngines.chooseMove(state, {
              level: 1,
              seed: (seed ^ salt ^ Math.imul(state.ply + 1, 0x27d4eb2f)) >>> 0,
              maxNodes: CHINESE_CHECKERS_BOT_LEVELS[1].nodes,
            })
          )?.move ?? null;
      const end = await playChineseCheckersEngineGame(START, {
        red: player(0x51),
        blue: player(0xa3),
      });
      assert.equal(end.status.type, 'finished');
      assert.ok(end.status.type === 'finished' && end.status.winner !== null, `seed ${seed} drew`);
      assert.ok(end.ply < CHINESE_CHECKERS_DEFAULT_RULES.maxPlies, `seed ${seed} hit the cap`);
    }
  });

  it('golden: the registry move equals the direct bot call for every level, seed and fixture', async () => {
    let compared = 0;
    for (const [name, state] of Object.entries(STATES)) {
      for (const level of LEVELS) {
        for (const seed of [1, 7, 1232]) {
          // Explicit budgets for every level; the live call (no budget, the 2 s
          // backstop) for the levels whose own budget never reaches the backstop.
          const budgets: (number | undefined)[] = level <= 3 ? [3_000, undefined] : [3_000];
          for (const maxNodes of budgets) {
            const options = { level, seed, ...(maxNodes === undefined ? {} : { maxNodes }) };
            // Every level plays the progress evaluation.
            const direct = chooseChineseCheckersMove(state, {
              ...options,
              evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
            });
            const routed = await chineseCheckersEngines.chooseMove(state, options);
            assert.ok(direct && routed);
            const where = `${name} L${level} seed ${seed} nodes ${maxNodes ?? 'live'}`;
            assert.equal(key(routed.move), key(direct.move), where);
            assert.equal(routed.notation, direct.notation, where);
            assert.deepEqual(
              stable(routed.info),
              stable({ ...direct.info, engineId: 'cc-alphabeta-progress', engineVersion: '1' }),
              where,
            );
            compared += 1;
          }
        }
      }
    }
    assert.equal(compared, 3 * 3 * (8 + 3));
  });

  it('an unknown engine id or level throws, with no fallback', async () => {
    assert.throws(
      () => chineseCheckersEngines.engine('cc-nope'),
      /Unknown Chinese checkers engine cc-nope/,
    );
    assert.throws(() => chineseCheckersEngines.forLevel(9), /Unknown Chinese checkers bot level 9/);
    await assert.rejects(
      chineseCheckersEngines.chooseMove(START, { level: 0 as ChineseCheckersBotLevel, seed: 1 }),
      /Unknown Chinese checkers bot level 0/,
    );
    assert.throws(
      () =>
        createChineseCheckersEngineRegistry(CHINESE_CHECKERS_ENGINES, {
          ...CHINESE_CHECKERS_ENGINE_TABLE,
          levels: { ...CHINESE_CHECKERS_ENGINE_TABLE.levels, 3: 'cc-nope' },
        }),
      /Unknown Chinese checkers engine cc-nope/,
    );
    assert.throws(
      () =>
        createChineseCheckersEngineRegistry([...CHINESE_CHECKERS_ENGINES, toyForward], {
          ...CHINESE_CHECKERS_ENGINE_TABLE,
          analysis: 'toy-forward',
        }),
      /has no evaluate/,
    );
    assert.throws(
      () =>
        createChineseCheckersEngineRegistry(
          [ccAlphaBetaEngine, ccAlphaBetaEngine],
          CHINESE_CHECKERS_ENGINE_TABLE,
        ),
      /Duplicate/,
    );
  });

  it('a level switches to another engine by changing its table entry only', async () => {
    const registry = createChineseCheckersEngineRegistry(
      [...CHINESE_CHECKERS_ENGINES, toyForward],
      {
        ...CHINESE_CHECKERS_ENGINE_TABLE,
        levels: { ...CHINESE_CHECKERS_ENGINE_TABLE.levels, 1: 'toy-forward' },
      },
    );
    assert.equal(registry.forLevel(1).id, 'toy-forward');
    assert.equal(registry.forLevel(2).id, CC_ALPHABETA_PROGRESS_ENGINE_ID);
    assert.equal(registry.versionForLevel(1), 'toy-forward@test');
    const one = await registry.chooseMove(MIDGAME, { level: 1, seed: 3 });
    assert.equal(one?.info.engineId, 'toy-forward');
    const two = await registry.chooseMove(MIDGAME, { level: 2, seed: 3, maxNodes: 2_000 });
    assert.equal(two?.info.engineId, CC_ALPHABETA_PROGRESS_ENGINE_ID);
  });
});

describe('Chinese checkers analysis (cc-alphabeta-progress evaluate)', () => {
  it('is deterministic for a node budget, whatever ran in between', async () => {
    for (const state of Object.values(STATES)) {
      const first = await chineseCheckersEngines.evaluate(state, { maxNodes: 20_000 });
      await chineseCheckersEngines.chooseMove(START, { level: 3, seed: 99, maxNodes: 2_000 });
      await chineseCheckersEngines.evaluate(MIDGAME, { maxNodes: 5_000 });
      const second = await chineseCheckersEngines.evaluate(state, { maxNodes: 20_000 });
      assert.ok(first && second);
      assert.deepEqual(second, first);
      assert.equal(first.engineId, CC_ALPHABETA_PROGRESS_ENGINE_ID);
      assert.ok(first.nodes <= 20_000);
    }
  });

  it('returns a legal best move and a line that starts with it', async () => {
    for (const [name, state] of Object.entries(STATES)) {
      const result = await chineseCheckersEngines.evaluate(state, { maxNodes: 30_000 });
      assert.ok(result, name);
      const legal = new Set(getChineseCheckersLegalMoves(state).map(key));
      assert.ok(legal.has(key(result.bestMove)), name);
      assert.ok(result.line.length >= 1 && result.line.length <= Math.max(1, result.depth), name);
      assert.equal(key(result.line[0]!), key(result.bestMove), name);
      assert.ok(Number.isFinite(result.score) && result.depth >= 1, name);
      if (result.mode === 'race') {
        // A race line is the mover's own moves, the opponent passing.
        assert.equal(name, 'race');
        continue;
      }
      // Otherwise the line alternates sides and every move is legal in turn.
      let at = state;
      for (const move of result.line) {
        assert.ok(new Set(getChineseCheckersLegalMoves(at).map(key)).has(key(move)), name);
        at = play(at, move);
      }
      assert.ok(
        result.line.length >= 2,
        `${name}: a ${result.depth}-ply search gave a 1-move line`,
      );
    }
  });

  it('uses no level noise: its move is the noise-free level-8 search on the same budget', async () => {
    // Before the home-exit guard, a play-only rule, is on (own move 16 with
    // the move 50 rule): from there play may swap the search's move for one
    // that leaves the corner, and analysis keeps the search's.
    const position = playUntil((s) => s.ply >= 20);
    const result = await chineseCheckersEngines.evaluate(position, { maxNodes: 10_000 });
    const direct = chooseChineseCheckersMove(position, {
      level: 8,
      seed: 12345,
      maxNodes: 10_000,
      config: { nodes: 10_000, maxDepth: 64, noise: 0, randomShare: 0 },
      evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
    });
    assert.ok(result && direct);
    assert.equal(key(result.bestMove), key(direct.move));
    assert.equal(result.score, direct.info.score);
  });

  it('returns null once the game is over', async () => {
    const finished: ChineseCheckersState = {
      ...START,
      status: { type: 'finished', winner: 'red', reason: 'home' },
    } as ChineseCheckersState;
    assert.equal(await chineseCheckersEngines.evaluate(finished, { maxNodes: 1_000 }), null);
  });
});
