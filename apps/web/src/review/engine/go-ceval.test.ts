import {
  createGoState,
  formatGoMove,
  getGoLegalMoves,
  goPosition,
  parseGoMove,
  parseGoPosition,
} from '@mistboard/game';
import { describe, expect, it, vi } from 'vitest';
import { goAnalysisHref, goPlayablePosition } from '../go-review.js';
import { cevalEngineName, cevalSupportsInfinite } from './ceval.js';
import { formatGoEval } from './eval-format.js';
import { GoCeval, type GoCevalWorker } from './go-ceval.js';
import {
  analyseGoForCeval,
  GO_CEVAL_FIRST_PASS,
  GO_CEVAL_MAX_PLAYOUTS,
  GO_CEVAL_PLAYOUTS,
  goCevalLadder,
  goCevalPlan,
  goCevalState,
  goWinRateToCevalCp,
} from './go-ceval-core.js';

// The Go analysis engine (#1231): requests become kernel positions, the Go
// bot's own search answers in the panel's line shape, and the worker handle
// drops stale results.

const EMPTY_9 = createGoState({ size: 9 });

describe('goCevalState', () => {
  it('plays moves from the empty board or a position string', () => {
    const after = goCevalState({ movesUci: ['E5', 'C3'] });
    expect(after.turn).toBe('black');
    expect(goPosition(after)).toBe('9/9/9/9/4B4/9/2W6/9/9 b 0 0,0 7');
    const fromString = goCevalState({ initialFen: goPosition(after), movesUci: ['pass'] });
    expect(fromString.turn).toBe('white');
    expect(fromString.consecutivePasses).toBe(1);
  });

  it('resumes play after two passes, as the review tree does', () => {
    const counted = goCevalState({ movesUci: ['E5', 'pass', 'pass'] });
    expect(counted.phase).toBe('scoring');
    expect(goCevalState({ movesUci: ['E5', 'pass', 'pass', 'D4'] }).phase).toBe('play');
  });

  it('refuses an illegal move and a bad position', () => {
    expect(() => goCevalState({ movesUci: ['E5', 'E5'] })).toThrow(/Illegal Go move/);
    expect(() => goCevalState({ movesUci: ['Z9'] })).toThrow(/Invalid Go move/);
    expect(() => goCevalState({ initialFen: 'nonsense', movesUci: [] })).toThrow(
      /Invalid Go position/,
    );
  });
});

describe('goCevalLadder', () => {
  it('maps effort and depth onto playout budgets with a quick first pass', () => {
    expect(goCevalLadder({})).toEqual([GO_CEVAL_FIRST_PASS, GO_CEVAL_PLAYOUTS.standard]);
    expect(goCevalLadder({ effort: 'quick' })).toEqual([
      GO_CEVAL_FIRST_PASS,
      GO_CEVAL_PLAYOUTS.quick,
    ]);
    expect(goCevalLadder({ effort: 'infinite' })).toEqual([
      GO_CEVAL_FIRST_PASS,
      GO_CEVAL_PLAYOUTS.max,
    ]);
    expect(goCevalLadder({ maxDepth: 12 })).toEqual([GO_CEVAL_FIRST_PASS, GO_CEVAL_PLAYOUTS.quick]);
    expect(goCevalLadder({ maxDepth: 30 })).toEqual([GO_CEVAL_FIRST_PASS, GO_CEVAL_PLAYOUTS.max]);
    expect(() => goCevalLadder({ maxDepth: 0 })).toThrow();
  });
});

describe('analyseGoForCeval', () => {
  it('returns one legal best line from the side to move', () => {
    const update = analyseGoForCeval(EMPTY_9, 300, () => 0);
    expect(update.lines).toHaveLength(1);
    const [line] = update.lines;
    expect(line!.mate).toBeNull();
    expect(Math.abs(line!.scoreCp ?? 9999)).toBeLessThanOrEqual(1000);
    const best = parseGoMove(line!.pvUci[0]!, 9);
    expect(best).not.toBeNull();
    const legal = getGoLegalMoves(EMPTY_9).map((move) => formatGoMove(move, 9));
    expect(legal).toContain(line!.pvUci[0]);
    expect(update.nodes).toBeGreaterThan(0);
  });

  it('is the same answer on every visit', () => {
    const a = analyseGoForCeval(EMPTY_9, 300, () => 0);
    const b = analyseGoForCeval(EMPTY_9, 300, () => 0);
    expect(a.lines).toEqual(b.lines);
  });

  it('reports no lines once both players have passed', () => {
    const counted = goCevalState({ movesUci: ['E5', 'pass', 'pass'] });
    expect(analyseGoForCeval(counted, 300).lines).toEqual([]);
  });

  it('scores a win rate linearly from the side to move', () => {
    expect(goWinRateToCevalCp(0.5)).toBe(0);
    expect(goWinRateToCevalCp(1)).toBe(1000);
    expect(goWinRateToCevalCp(0)).toBe(-1000);
    expect(goWinRateToCevalCp(1.4)).toBe(1000);
  });
});

describe('formatGoEval', () => {
  it("names the side ahead and its chance, from Black's point of view", () => {
    expect(formatGoEval(0)).toBe('B 50%');
    expect(formatGoEval(600)).toBe('B 80%');
    expect(formatGoEval(-600)).toBe('W 80%');
    expect(formatGoEval(null)).toBe('');
    expect(formatGoEval(null, 3)).toBe('B 100%');
    expect(formatGoEval(null, -3)).toBe('W 100%');
  });
});

describe('analyse from here', () => {
  it('opens a counted position ready to play on, at the same stones', () => {
    const counted = goCevalState({ movesUci: ['E5', 'pass', 'pass'] });
    const playable = goPlayablePosition(counted);
    expect(playable.phase).toBe('play');
    expect(playable.consecutivePasses).toBe(0);
    expect(playable.board).toEqual(counted.board);
    const href = new URL(goAnalysisHref(counted), 'https://mistboard.com');
    expect(href.pathname).toBe('/analysis/go');
    const fen = href.searchParams.get('fen')!;
    const parsed = parseGoPosition(fen);
    expect(parsed.ok && parsed.state.phase).toBe('play');
  });
});

class FakeWorker implements GoCevalWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: { id: number; ladder: number[]; movesUci: string[] }[] = [];
  terminated = false;
  postMessage(message: { id: number; ladder: number[]; movesUci: string[] }): void {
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
  depth: 1,
  seldepth: 1,
  nodes: 1,
  nps: 1,
  lines: [{ multipv: 1, depth: 1, scoreCp: cp, mate: null, pvUci: ['E5'] }],
});

describe('GoCeval', () => {
  it('streams updates, resolves on done and ignores a stale id', async () => {
    const worker = new FakeWorker();
    const handle = new GoCeval(() => worker);
    const onUpdate = vi.fn();
    const pending = handle.evaluate({ movesUci: ['E5'], onUpdate });
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1));
    const { id, ladder, movesUci } = worker.posted[0]!;
    expect(ladder).toEqual(goCevalLadder({}));
    expect(movesUci).toEqual(['E5']);
    worker.send({ type: 'update', id: id + 99, update: line(-500) });
    worker.send({ type: 'update', id, update: line(10) });
    worker.send({ type: 'done', id, update: line(20) });
    await expect(pending).resolves.toEqual(line(20));
    expect(onUpdate.mock.calls.map(([u]) => u.lines[0].scoreCp)).toEqual([10, 20]);
  });

  it('sends the search time (or unlimited) as a timed plan, not a fixed playout band', async () => {
    const worker = new FakeWorker();
    const handle = new GoCeval(() => worker);
    void handle.evaluate({ movesUci: ['E5'], searchMs: 5_000 });
    await vi.waitFor(() => expect(worker.posted).toHaveLength(1));
    const timed = worker.posted[0] as unknown as { plan: unknown; ladder?: unknown };
    expect(timed.ladder).toBeUndefined();
    expect(timed.plan).toEqual({
      first: GO_CEVAL_FIRST_PASS,
      start: GO_CEVAL_PLAYOUTS.quick,
      searchMs: 5_000,
      cap: GO_CEVAL_MAX_PLAYOUTS,
    });
    expect(goCevalPlan({ effort: 'infinite' })?.searchMs).toBeNull();
    expect(goCevalPlan({ maxDepth: 18 })).toBeNull();
    expect(goCevalPlan({ effort: 'deep' })).toBeNull();
    expect(cevalEngineName('go')).toBe('MistyGo');
    expect(cevalSupportsInfinite('go')).toBe(true);
  });

  it('terminates a running search for a new position and rejects on a worker error', async () => {
    const workers: FakeWorker[] = [];
    const handle = new GoCeval(() => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    });
    void handle.evaluate({ movesUci: [] });
    await vi.waitFor(() => expect(workers[0]?.posted).toHaveLength(1));
    const second = handle.evaluate({ movesUci: ['E5'] });
    expect(workers[0]!.terminated).toBe(true);
    await vi.waitFor(() => expect(workers[1]?.posted).toHaveLength(1));
    workers[1]!.send({ type: 'error', id: workers[1]!.posted[0]!.id, error: 'boom' });
    await expect(second).rejects.toThrow('boom');
    expect(workers[1]!.terminated).toBe(true);
  });
});
