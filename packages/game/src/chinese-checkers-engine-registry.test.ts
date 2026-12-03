import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyChineseCheckersMove,
  CC_ALPHABETA_ENGINE_ID,
  CC_ALPHABETA_PROGRESS_ENGINE_ID,
  CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_ENGINE_TABLE,
  CHINESE_CHECKERS_ENGINES,
  CHINESE_CHECKERS_HOLES,
  type ChineseCheckersBotLevel,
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

  it('levels 1 to 7 and analysis run cc-alphabeta; level 8 runs cc-alphabeta-progress', () => {
    for (const level of LEVELS)
      assert.equal(
        chineseCheckersEngines.forLevel(level).id,
        level === 8 ? CC_ALPHABETA_PROGRESS_ENGINE_ID : CC_ALPHABETA_ENGINE_ID,
      );
    assert.equal(chineseCheckersEngines.versionForLevel(8), 'cc-alphabeta-progress@1');
    assert.equal(chineseCheckersEngines.forAnalysis().id, CC_ALPHABETA_ENGINE_ID);
    assert.equal(chineseCheckersEngines.versionForLevel(4), 'cc-alphabeta@1');
  });

  it('golden: the registry move equals the direct bot call for every level, seed and fixture', async () => {
    let compared = 0;
    for (const [name, state] of Object.entries(STATES)) {
      for (const level of LEVELS) {
        for (const seed of [1, 7, 1232]) {
          // Explicit budgets for every level; the live call (no budget, the 2 s
          // backstop) for the levels whose own budget never reaches the backstop.
          const budgets: (number | undefined)[] = level <= 4 ? [3_000, undefined] : [3_000];
          for (const maxNodes of budgets) {
            const options = { level, seed, ...(maxNodes === undefined ? {} : { maxNodes }) };
            // Level 8 plays the progress evaluation; the rest the default (classic).
            const top = level === 8;
            const direct = chooseChineseCheckersMove(
              state,
              top ? { ...options, evaluation: CHINESE_CHECKERS_CHAIN_PROGRESS_EVAL } : options,
            );
            const routed = await chineseCheckersEngines.chooseMove(state, options);
            assert.ok(direct && routed);
            const where = `${name} L${level} seed ${seed} nodes ${maxNodes ?? 'live'}`;
            assert.equal(key(routed.move), key(direct.move), where);
            assert.equal(routed.notation, direct.notation, where);
            assert.deepEqual(
              stable(routed.info),
              stable({
                ...direct.info,
                engineId: top ? 'cc-alphabeta-progress' : 'cc-alphabeta',
                engineVersion: '1',
              }),
              where,
            );
            compared += 1;
          }
        }
      }
    }
    assert.equal(compared, 3 * 3 * (8 + 4));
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
    assert.equal(registry.forLevel(2).id, CC_ALPHABETA_ENGINE_ID);
    assert.equal(registry.versionForLevel(1), 'toy-forward@test');
    const one = await registry.chooseMove(MIDGAME, { level: 1, seed: 3 });
    assert.equal(one?.info.engineId, 'toy-forward');
    const two = await registry.chooseMove(MIDGAME, { level: 2, seed: 3, maxNodes: 2_000 });
    assert.equal(two?.info.engineId, CC_ALPHABETA_ENGINE_ID);
  });
});

describe('Chinese checkers analysis (cc-alphabeta evaluate)', () => {
  it('is deterministic for a node budget, whatever ran in between', async () => {
    for (const state of Object.values(STATES)) {
      const first = await chineseCheckersEngines.evaluate(state, { maxNodes: 20_000 });
      await chineseCheckersEngines.chooseMove(START, { level: 3, seed: 99, maxNodes: 2_000 });
      await chineseCheckersEngines.evaluate(MIDGAME, { maxNodes: 5_000 });
      const second = await chineseCheckersEngines.evaluate(state, { maxNodes: 20_000 });
      assert.ok(first && second);
      assert.deepEqual(second, first);
      assert.equal(first.engineId, CC_ALPHABETA_ENGINE_ID);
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
    const result = await chineseCheckersEngines.evaluate(MIDGAME, { maxNodes: 10_000 });
    const direct = chooseChineseCheckersMove(MIDGAME, {
      level: 8,
      seed: 12345,
      maxNodes: 10_000,
      config: { nodes: 10_000, maxDepth: 64, noise: 0, randomShare: 0 },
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
