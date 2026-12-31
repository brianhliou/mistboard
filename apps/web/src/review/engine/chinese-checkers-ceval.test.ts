import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  chineseCheckersEngines,
  chineseCheckersPosition,
  createChineseCheckersGame,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
} from '@mistboard/game';
import { describe, expect, it, vi } from 'vitest';
import { chineseCheckersCevalPosition } from '../chinese-checkers-review.js';
import { cevalEngineName, cevalSupportsInfinite } from './ceval.js';
import { ChineseCheckersCeval, type ChineseCheckersCevalWorker } from './chinese-checkers-ceval.js';
import {
  analyseChineseCheckersForCeval,
  CHINESE_CHECKERS_CEVAL_FIRST_PASS,
  CHINESE_CHECKERS_CEVAL_MAX_NODES,
  CHINESE_CHECKERS_CEVAL_NODES,
  chineseCheckersCevalFen,
  chineseCheckersCevalLadder,
  chineseCheckersCevalPlan,
  chineseCheckersCevalState,
} from './chinese-checkers-ceval-core.js';

// The Chinese checkers analysis engine (#1232): requests become kernel
// positions, the search answers in the panel's line shape, and the worker
// handle drops stale results.

const start = createChineseCheckersGame(CHINESE_CHECKERS_DEFAULT_RULES);
const firstMove = getChineseCheckersLegalMoves(start)[0]!;
const firstToken = formatChineseCheckersMove(firstMove);

describe('chineseCheckersCevalState', () => {
  it('plays moves through the kernel from the start or a position string', () => {
    const after = chineseCheckersCevalState({ movesUci: [firstToken] });
    expect(after.turn).toBe('blue');
    expect(after.ply).toBe(1);
    expect(after.board[firstMove.from]).toBeNull();
    expect(after.board[firstMove.to]).toBe('red');
    const fromString = chineseCheckersCevalState({
      initialFen: chineseCheckersPosition(after),
      movesUci: [],
    });
    expect(chineseCheckersPosition(fromString)).toBe(chineseCheckersPosition(after));
  });

  it('refuses an illegal move and a bad position', () => {
    expect(() => chineseCheckersCevalState({ movesUci: [firstToken, firstToken] })).toThrow(
      /Chinese checkers move/,
    );
    expect(() => chineseCheckersCevalState({ initialFen: 'nonsense', movesUci: [] })).toThrow(
      /Invalid Chinese checkers position/,
    );
  });
});

describe('chineseCheckersCevalFen (the starting-corner deadline and the win rule)', () => {
  it('reads the ply, the deadline and the win rule the review sends, and keeps a bare position string', () => {
    const position = chineseCheckersPosition(start);
    expect(chineseCheckersCevalFen(`${position} 98 50 all-pieces-home`)).toEqual({
      position,
      ply: 98,
      rules: { homeDeadlineMove: 50, winRule: 'all-pieces-home' },
    });
    expect(chineseCheckersCevalFen(`${position} 7 - filled-target`)).toEqual({
      position,
      ply: 7,
      rules: { homeDeadlineMove: null, winRule: 'filled-target' },
    });
    expect(chineseCheckersCevalFen(position)).toEqual({ position, ply: 0, rules: {} });
    expect(() => chineseCheckersCevalFen(`${position} x 50 all-pieces-home`)).toThrow();
    expect(() => chineseCheckersCevalFen(`${position} 9 0 all-pieces-home`)).toThrow();
    expect(() => chineseCheckersCevalFen(`${position} 9`)).toThrow();
    // The win rule is part of the tail: none, or one the kernel does not know,
    // is refused rather than searched under another rule.
    expect(() => chineseCheckersCevalFen(`${position} 9 50`)).toThrow();
    expect(() => chineseCheckersCevalFen(`${position} 9 50 most-pieces-home`)).toThrow();
  });

  it('builds the engine position at that ply under that deadline and win rule', () => {
    const position = chineseCheckersPosition(start);
    const late = chineseCheckersCevalState({
      initialFen: `${position} 98 50 all-pieces-home`,
      movesUci: [],
    });
    expect(late.ply).toBe(98);
    expect(late.rules.homeDeadlineMove).toBe(50);
    expect(late.rules.winRule).toBe('all-pieces-home');
    const off = chineseCheckersCevalState({
      initialFen: `${position} 98 - filled-target`,
      movesUci: [],
    });
    expect(off.rules.homeDeadlineMove).toBeNull();
    expect(off.rules.winRule).toBe('filled-target');
  });

  it("gets the game's stamped win rule from the review's engine position", () => {
    // Red fills Blue's corner around Blue's own pieces at ply 5: a win under
    // filled-target, play on under all-pieces-home.
    const line = '8-12 43-34 1-17 34-29 12-43'.split(' ').map((m) => {
      const [from, to] = m.split('-').map(Number) as [number, number];
      return { from, to };
    });
    for (const winRule of ['filled-target', 'all-pieces-home'] as const) {
      let room = createChineseCheckersRoomState('t', {
        ...CHINESE_CHECKERS_DEFAULT_RULES,
        winRule,
      });
      // The position before the last move, so the engine plays it itself.
      for (const move of line.slice(0, -1)) {
        const next = applyChineseCheckersRoomMove(room, move);
        if (!next.ok) throw new Error(next.reason);
        room = next.state;
      }
      const fen = chineseCheckersCevalPosition(room);
      expect(fen.endsWith(` 4 50 ${winRule}`)).toBe(true);
      const last = formatChineseCheckersMove(line.at(-1)!);
      const after = chineseCheckersCevalState({ initialFen: fen, movesUci: [last] });
      expect(after.rules.winRule).toBe(winRule);
      expect(after.status.type).toBe(winRule === 'filled-target' ? 'finished' : 'playing');
    }
  });
});

describe('chineseCheckersCevalLadder', () => {
  it('maps effort and depth onto node budgets with a quick first pass', () => {
    expect(chineseCheckersCevalLadder({})).toEqual([
      CHINESE_CHECKERS_CEVAL_FIRST_PASS,
      CHINESE_CHECKERS_CEVAL_NODES.standard,
    ]);
    expect(chineseCheckersCevalLadder({ effort: 'infinite' }).at(-1)).toBe(
      CHINESE_CHECKERS_CEVAL_NODES.max,
    );
    expect(chineseCheckersCevalLadder({ maxDepth: 12 }).at(-1)).toBe(
      CHINESE_CHECKERS_CEVAL_NODES.quick,
    );
    expect(() => chineseCheckersCevalLadder({ maxDepth: 0 })).toThrow();
  });

  it('reads a search time as its effort band (#1285)', () => {
    expect(chineseCheckersCevalLadder({ searchMs: 2_000 }).at(-1)).toBe(
      CHINESE_CHECKERS_CEVAL_NODES.quick,
    );
    expect(chineseCheckersCevalLadder({ searchMs: 30_000 }).at(-1)).toBe(
      CHINESE_CHECKERS_CEVAL_NODES.max,
    );
  });
});

describe('analyseChineseCheckersForCeval', () => {
  it('returns one legal best line from the side to move', async () => {
    const update = await analyseChineseCheckersForCeval(start, 5_000);
    expect(update.lines).toHaveLength(1);
    const [line] = update.lines;
    expect(line!.pvUci.length).toBeGreaterThan(0);
    const legal = new Set(
      getChineseCheckersLegalMoves(start).map((m) => formatChineseCheckersMove(m)),
    );
    expect(legal.has(line!.pvUci[0]!)).toBe(true);
    expect(line!.scoreCp === null).toBe(line!.mate !== null);
    expect(update.nodes).toBeGreaterThan(0);
  });

  it.each([
    ['search', -0],
    ['search', -0.4],
    ['race', -0],
  ])('hands the panel no negative zero for a level %s score of %d', async (mode, score) => {
    const level = {
      engineId: 'cc-alphabeta-progress',
      engineVersion: 'test',
      score,
      bestMove: firstMove,
      line: [firstMove],
      depth: 4,
      nodes: 100,
      mode,
    };
    // In a race the other side is searched too; it scores 0, so the balance is `score`.
    const spy = vi
      .spyOn(chineseCheckersEngines, 'evaluate')
      .mockResolvedValueOnce(level)
      .mockResolvedValueOnce({ ...level, score: 0 });
    try {
      const update = await analyseChineseCheckersForCeval(start, 5_000);
      const scoreCp = update.lines[0]!.scoreCp;
      expect(scoreCp).toBe(0);
      expect(Object.is(scoreCp, -0)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('reports no lines once the game is over', async () => {
    const over = {
      ...start,
      status: { type: 'finished', winner: null, reason: 'ply-cap' },
    } as const;
    expect((await analyseChineseCheckersForCeval(over, 5_000)).lines).toEqual([]);
  });
});

class FakeWorker implements ChineseCheckersCevalWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: { id: number; ladder: number[] }[] = [];
  terminated = false;
  postMessage(message: { id: number; ladder: number[] }): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  send(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

const line = (cp: number) => ({
  depth: 4,
  seldepth: 4,
  nodes: 1,
  nps: 1,
  lines: [{ multipv: 1, depth: 4, scoreCp: cp, mate: null, pvUci: [firstToken] }],
});

describe('ChineseCheckersCeval', () => {
  it('streams updates, resolves on done and ignores a stale id', async () => {
    const worker = new FakeWorker();
    const handle = new ChineseCheckersCeval(() => worker);
    const onUpdate = vi.fn();
    const pending = handle.evaluate({ movesUci: [], onUpdate });
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1));
    const { id, ladder } = worker.posted[0]!;
    expect(ladder).toEqual(chineseCheckersCevalLadder({}));
    worker.send({ type: 'update', id: id + 99, update: line(-500) });
    worker.send({ type: 'update', id, update: line(10) });
    worker.send({ type: 'done', id, update: line(20) });
    await expect(pending).resolves.toEqual(line(20));
    expect(onUpdate.mock.calls.map(([u]) => u.lines[0].scoreCp)).toEqual([10, 20]);
  });

  it('terminates a running search for a new position and rejects on a worker error', async () => {
    const workers: FakeWorker[] = [];
    const handle = new ChineseCheckersCeval(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    void handle.evaluate({ movesUci: [] });
    await vi.waitFor(() => expect(workers[0]?.posted).toHaveLength(1));
    const second = handle.evaluate({ movesUci: [firstToken] });
    expect(workers[0]!.terminated).toBe(true);
    await vi.waitFor(() => expect(workers[1]?.posted).toHaveLength(1));
    workers[1]!.send({ type: 'error', id: workers[1]!.posted[0]!.id, error: 'boom' });
    await expect(second).rejects.toThrow('boom');
    expect(workers[1]!.terminated).toBe(true);
  });

  it('sends the search time (or unlimited) as a timed plan, not a fixed node band', async () => {
    // The fixed band stopped a 5 second search at 400k nodes, about half a second.
    const worker = new FakeWorker();
    const handle = new ChineseCheckersCeval(() => worker);
    void handle.evaluate({ movesUci: [], searchMs: 5_000 });
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1));
    const timed = worker.posted[0] as unknown as { plan: unknown; ladder?: unknown };
    expect(timed.ladder).toBeUndefined();
    expect(timed.plan).toEqual({
      first: CHINESE_CHECKERS_CEVAL_FIRST_PASS,
      start: CHINESE_CHECKERS_CEVAL_NODES.quick,
      searchMs: 5_000,
      cap: CHINESE_CHECKERS_CEVAL_MAX_NODES,
    });
    expect(chineseCheckersCevalPlan({ effort: 'infinite' })?.searchMs).toBeNull();
    expect(chineseCheckersCevalPlan({ maxDepth: 18 })).toBeNull();
    expect(cevalEngineName('chinesecheckers')).toBe('MistyChineseCheckers');
    expect(cevalSupportsInfinite('chinesecheckers')).toBe(true);
    expect(cevalSupportsInfinite('gomoku')).toBe(false);
  });
});
