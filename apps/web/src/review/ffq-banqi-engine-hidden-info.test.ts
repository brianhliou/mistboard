// Hidden information (#1330): the browser MistyFFQ is fed the public Fanfanqi
// FEN only. Two deals that differ only under covered tiles must produce the
// same engine request, byte for byte, through the whole client path: the
// review presentation's FEN, MistyCeval, and every message posted to the
// engine worker.
import {
  applyFFQBanqiMove,
  createInitialFFQBanqiState,
  type FFQBanqiState,
  ffqBanqiStateToFen,
  getFFQBanqiPlayerView,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MistyCeval } from './engine/misty-ceval.js';
import { ffqBanqiAnalysisEngine, ffqBanqiReviewEngine } from './ffq-banqi-review.js';
import type { FFQBanqiReviewSnapshot } from './ffq-banqi-tree-adapter.js';

/** Records every message posted to the engine worker and answers like it. */
class RecordingWorker {
  static posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  private listeners = new Set<(event: MessageEvent) => void>();
  constructor(readonly url: string) {}
  addEventListener(_type: 'message', fn: (event: MessageEvent) => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_type: 'message', fn: (event: MessageEvent) => void) {
    this.listeners.delete(fn);
  }
  postMessage(msg: { type: string; id?: number }) {
    RecordingWorker.posted.push(structuredClone(msg));
    const reply = (data: unknown) =>
      queueMicrotask(() => {
        const event = { data } as MessageEvent;
        for (const fn of [...this.listeners]) fn(event);
        this.onmessage?.(event);
      });
    if (msg.type === 'init') reply({ type: 'ready' });
    else if (msg.type === 'analyze' || msg.type === 'step')
      reply({
        type: 'result',
        id: msg.id,
        json: JSON.stringify({ nodes: 1, depth: 1, done: true, lines: [] }),
      });
  }
  terminate() {}
}

/** The same deal with two covered pieces of different identity swapped: every
 *  public fact (occupancy, face-up pieces, the covered pool's counts) is equal. */
function twinDeals(): [FFQBanqiState, FFQBanqiState] {
  const a = createInitialFFQBanqiState('hidden-info', 1330);
  const covered = a.board.flatMap((piece, square) => (piece?.faceDown ? [square] : []));
  const first = covered[0]!;
  const other = covered.find(
    (square) =>
      a.board[square]!.role !== a.board[first]!.role ||
      a.board[square]!.color !== a.board[first]!.color,
  )!;
  const board = a.board.map((piece) => (piece ? { ...piece } : null));
  [board[first], board[other]] = [board[other]!, board[first]!];
  return [a, { ...a, board }];
}

/** A covered tile the twins did not swap: flipping it turns up the same piece
 *  in both, so the position after it is still publicly identical. */
function flipUnswapped(state: FFQBanqiState, twin: FFQBanqiState): number {
  return state.board.findIndex(
    (piece, square) =>
      piece?.faceDown &&
      piece.role === twin.board[square]!.role &&
      piece.color === twin.board[square]!.color,
  );
}

/** The identities under the covered tiles, in square order: what the public
 *  FEN must never carry (the dealt FEN's twelfth field spells out the same). */
function coveredDeal(state: FFQBanqiState): string {
  return state.board
    .flatMap((piece) => (piece?.faceDown ? [`${piece.color[0]}${piece.role}`] : []))
    .join(',');
}

async function engineMessages(fen: string): Promise<string> {
  RecordingWorker.posted = [];
  const engine = new MistyCeval('ffq-banqi');
  await engine.evaluate({ movesUci: [], initialFen: fen, multiPv: 3, effort: 'standard' });
  await engine.evaluate({ movesUci: [], initialFen: fen, multiPv: 3, effort: 'infinite' });
  engine.stop();
  return JSON.stringify(RecordingWorker.posted);
}

function reviewFrame(state: FFQBanqiState): FFQBanqiReviewSnapshot {
  // As the server builds each postgame frame (apps/server ffq-banqi-replay.ts).
  return {
    ply: state.ply,
    view: getFFQBanqiPlayerView(state, 'observer'),
    fen: ffqBanqiStateToFen(state),
    damage: { red: 0, black: 0 },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('MistyFFQ engine requests carry no hidden identity', () => {
  it('serializes the same worker traffic for two deals that differ under covered tiles', async () => {
    vi.stubGlobal('Worker', RecordingWorker);
    const [a, b] = twinDeals();
    const flip = flipUnswapped(a, b);
    const positions: Array<[FFQBanqiState, FFQBanqiState]> = [
      [a, b],
      [
        applyFFQBanqiMove(a, { from: flip, to: flip }),
        applyFFQBanqiMove(b, { from: flip, to: flip }),
      ],
    ];
    for (const [x, y] of positions) {
      // The twins really differ under the covered tiles.
      expect(coveredDeal(x)).not.toBe(coveredDeal(y));

      for (const [fenX, fenY] of [
        [ffqBanqiAnalysisEngine.fen(x), ffqBanqiAnalysisEngine.fen(y)],
        [ffqBanqiReviewEngine.fen(reviewFrame(x)), ffqBanqiReviewEngine.fen(reviewFrame(y))],
      ] as const) {
        expect(fenX.split(' ')).toHaveLength(11);
        expect(fenX).toContain('X');
        const traffic = await engineMessages(fenX);
        expect(traffic).toBe(await engineMessages(fenY));
        expect(traffic).toContain(fenX);
        // A public FEN has eleven fields; the dealt FEN's twelfth is the deal.
        for (const msg of JSON.parse(traffic) as Array<{ fen?: string }>)
          if (msg.fen !== undefined) expect(msg.fen.split(' ')).toHaveLength(11);
      }
    }
  });

  it('would catch a FEN that carries the deal reaching the engine', async () => {
    // Planted failure: a FEN with the deal appended, as the dealt FEN's twelfth
    // field does, makes the twins' traffic differ, so the comparison above bites.
    vi.stubGlobal('Worker', RecordingWorker);
    const [a, b] = twinDeals();
    const leaky = (state: FFQBanqiState) => `${ffqBanqiStateToFen(state)} ${coveredDeal(state)}`;
    expect(await engineMessages(leaky(a))).not.toBe(await engineMessages(leaky(b)));
  });
});
