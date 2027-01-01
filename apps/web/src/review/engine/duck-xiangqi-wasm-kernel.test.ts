// @vitest-environment node
// The vendored MistyDuck wasm against the site's own rules kernel, which stays
// the authority: the same legal turns in every position tried, a best turn the
// kernel accepts, and a score that belongs to the side to move.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiTurn,
  duckXiangqiFen,
  getDuckXiangqiLegalTurns,
  isDuckXiangqiLegalTurn,
} from '@mistboard/game';
import { beforeAll, describe, expect, it } from 'vitest';
import { duckXiangqiTurnKey, parseDuckXiangqiTurnToken } from '../duck-xiangqi-tree-adapter.js';
import { parseDuckUpdate } from './duck-xiangqi-ceval.js';

type Engine = {
  search(
    fen: string,
    moves: string,
    movetimeMs: number,
    maxNodes: number,
    maxDepth: number,
    onIteration: (json: string) => void,
  ): string;
};

let engine: Engine;
let legalTurns: (fen: string, moves: string) => string;

beforeAll(async () => {
  const dir = new URL('../../../public/engine/misty-duck-xiangqi/', import.meta.url);
  const glue = await import(/* @vite-ignore */ new URL('duck_xiangqi_wasm.js', dir).href);
  glue.initSync({
    module: readFileSync(fileURLToPath(new URL('duck_xiangqi_wasm_bg.wasm', dir))),
  });
  engine = new glue.DuckEngine(4);
  legalTurns = glue.legalTurns;
});

/** A small seeded generator, so a failure names a game that can be replayed. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function facing(state: DuckXiangqiGameState): boolean {
  const generals = Object.entries(state.board)
    .filter(([, piece]) => piece?.role === 'general')
    .map(([square]) => square);
  const [a, b] = generals;
  if (!a || !b || a[0] !== b[0]) return false;
  const [low, high] = [Number(a.slice(1)), Number(b.slice(1))].sort((x, y) => x - y) as [
    number,
    number,
  ];
  for (let rank = low + 1; rank < high; rank += 1) {
    const square = `${a[0]}${rank}`;
    if (state.board[square as keyof typeof state.board] || state.duck === square) return false;
  }
  return true;
}

type Position = { state: DuckXiangqiGameState; keys: string[] };

/** Positions out of random games. A general is taken quickly in random play, so
 *  a capture of one is avoided while anything else is legal. */
function spread(): Position[] {
  const out: Position[] = [{ state: createInitialDuckXiangqiState('spread'), keys: [] }];
  for (let game = 0; game < 40; game += 1) {
    const next = random(game + 1);
    let state = createInitialDuckXiangqiState('spread');
    const keys: string[] = [];
    for (let ply = 0; ply < 60 && state.status.type === 'playing'; ply += 1) {
      const turns = getDuckXiangqiLegalTurns(state);
      const quiet = turns.filter((turn) => turn.duckTo !== null);
      const pool = quiet.length ? quiet : turns;
      const turn = pool[Math.floor(next() * pool.length)] as DuckXiangqiTurn;
      state = applyDuckXiangqiTurn(state, turn);
      keys.push(duckXiangqiTurnKey(turn));
      const sampled = ply === (game % 6) * 9 + 5;
      if (state.status.type === 'playing' && (sampled || facing(state)))
        out.push({ state, keys: [...keys] });
    }
  }
  return out;
}

const positions = spread();
const facingPositions = positions.filter(({ state }) => facing(state));
const sorted = (turns: string[]): string => [...turns].sort().join(' ');

describe('MistyDuck wasm and the Duck Xiangqi kernel', () => {
  it('starts from the same 2,554 turns', () => {
    expect(getDuckXiangqiLegalTurns(createInitialDuckXiangqiState('start'))).toHaveLength(2554);
    expect(legalTurns('', '').split(' ')).toHaveLength(2554);
  });

  it('agrees on every legal turn, by moves and by position string', () => {
    expect(positions.length).toBeGreaterThan(30);
    for (const { state, keys } of positions) {
      const kernel = sorted(getDuckXiangqiLegalTurns(state).map(duckXiangqiTurnKey));
      expect(sorted(legalTurns('', keys.join(' ')).split(' ')), keys.join(' ')).toBe(kernel);
      const fen = duckXiangqiFen(state);
      expect(sorted(legalTurns(fen, '').split(' ')), fen).toBe(kernel);
    }
  });

  it('plays a turn the kernel accepts, and a line it can replay', () => {
    for (const { state, keys } of positions) {
      const line = parseDuckUpdate(engine.search('', keys.join(' '), 0, 0, 3, () => {})).lines[0];
      expect(line, keys.join(' ')).toBeDefined();
      let at = state;
      for (const token of line!.pvUci) {
        const turn = parseDuckXiangqiTurnToken(token);
        expect(turn && isDuckXiangqiLegalTurn(at, turn), `${keys.join(' ')} | ${token}`).toBe(true);
        at = applyDuckXiangqiTurn(at, turn!);
      }
    }
  });

  it('takes the general down an open file when the generals face', () => {
    expect(facingPositions.length).toBeGreaterThan(3);
    for (const { keys } of facingPositions) {
      const line = parseDuckUpdate(engine.search('', keys.join(' '), 0, 0, 2, () => {})).lines[0];
      expect(line?.mate, keys.join(' ')).toBe(1);
      expect(line?.pvUci[0], keys.join(' ')).not.toContain('@');
    }
  });

  it('scores for the side to move', () => {
    // Red is a chariot up: the same board, once with each side to move.
    const board = '1nbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR';
    const cp = (side: 'w' | 'b'): number =>
      parseDuckUpdate(engine.search(`${board} ${side} - - 0 1 -`, '', 0, 0, 5, () => {})).lines[0]!
        .scoreCp!;
    expect(cp('w')).toBeGreaterThan(200);
    expect(cp('b')).toBeLessThan(-200);
  });

  it('ships no net, in the wasm or beside it', () => {
    const dir = fileURLToPath(
      new URL('../../../public/engine/misty-duck-xiangqi/', import.meta.url),
    );
    const files = readdirSync(dir).sort();
    expect(files.filter((file) => !/\.(?:js|ts|wasm|md|txt)$/.test(file))).toEqual([]);
    // With a net compiled in, the wasm was 523 KB.
    const wasm = readFileSync(`${dir}duck_xiangqi_wasm_bg.wasm`);
    expect(wasm.length).toBeLessThan(300_000);
  });

  it('gives a finished game no turns and no line', () => {
    const { keys } = facingPositions[0]!;
    const capture = parseDuckUpdate(engine.search('', keys.join(' '), 0, 0, 2, () => {})).lines[0]!
      .pvUci[0]!;
    const over = [...keys, capture].join(' ');
    expect(legalTurns('', over)).toBe('');
    expect(parseDuckUpdate(engine.search('', over, 0, 0, 2, () => {})).lines).toEqual([]);
  });
});
