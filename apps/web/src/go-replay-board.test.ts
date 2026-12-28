import { createGoState } from '@mistboard/game';
import { beforeEach, describe, expect, it } from 'vitest';
import { writeDisplayPreference } from './display-preferences.js';
import { goStoredEngineLines, mountGoReplayBoard, replayGoLine } from './go-replay-board.js';
import { parseGoDeadTag } from './review/go-tree-adapter.js';

// 9x9 points are row-major from the bottom left: A1 = 0, B1 = 1, A2 = 9, E5 = 40.
const A1 = 0;
const B1 = 1;
const E5 = 40;

// Black A2, White A1, Black B1 takes A1; White E5, then both pass. The dead
// tag marks E5, so every empty point scores for Black.
const MOVES = ['A2', 'A1', 'B1', 'E5', 'pass', 'pass'];

function mount(dead = 'E5') {
  const host = document.createElement('div');
  const root = createGoState({ size: 9 });
  const line = replayGoLine(root, MOVES);
  const plies: number[] = [];
  const handle = mountGoReplayBoard(
    host,
    line,
    { onPlyChange: (ply) => plies.push(ply) },
    { glyphs: { 4: '??' } },
    parseGoDeadTag(dead, 9),
  );
  const stone = (point: number) => host.querySelector(`[data-go-stone="${point}"]`);
  return { host, line, handle, plies, stone };
}

function memoryStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
}

beforeEach(memoryStorage);

describe('Go replay board', () => {
  it('replays the whole line and records each capture by ply', () => {
    const { line } = mount();
    expect(line.played).toHaveLength(6);
    expect(line.states).toHaveLength(7);
    expect(line.captured[2]).toEqual([]);
    expect(line.captured[3]).toEqual([A1]);
    expect(line.states.at(-1)!.phase).not.toBe('play');
  });

  it('stops at the last legal move', () => {
    const line = replayGoLine(createGoState({ size: 9 }), ['A2', 'A2', 'B1']);
    expect(line.played).toHaveLength(1);
  });

  it('steps through a capture: the taken stone leaves the board on that ply', () => {
    const { handle, stone, host, plies } = mount();
    expect(plies).toEqual([0]);
    expect(host.querySelectorAll('.go-stone')).toHaveLength(0);
    handle.jumpToPly(2);
    expect(stone(A1)?.classList.contains('go-stone--white')).toBe(true);
    handle.jumpToPly(3);
    expect(stone(A1)).toBeNull();
    expect(stone(B1)?.classList.contains('go-stone--black')).toBe(true);
    expect(host.querySelector('.go-last')).not.toBeNull();
    handle.jumpToPly(2);
    expect(stone(A1)).not.toBeNull();
  });

  it('shows a pass with no last-move mark and lists it as a pass', () => {
    const { handle, host } = mount();
    handle.jumpToPly(5);
    expect(host.querySelector('.go-last')).toBeNull();
    expect(host.querySelector('.go-territory')).toBeNull();
    expect(handle.moveEntries().map((entry) => entry.label)).toEqual(MOVES.map((m) => m));
    expect(handle.moveEntries()[3]).toMatchObject({ suffix: '??' });
  });

  it('draws the final position scored, with the dead stone crossed and its area counted', () => {
    const { handle, host, stone } = mount();
    handle.jumpToPly(6);
    expect(stone(E5)?.classList.contains('go-dead')).toBe(true);
    expect(host.querySelector(`[data-go-dead="${E5}"]`)).not.toBeNull();
    expect(host.querySelector(`[data-go-territory="${E5}"]`)?.classList).toContain(
      'go-territory--black',
    );
    expect(host.querySelectorAll('.go-territory--white')).toHaveLength(0);
  });

  it('ignores a dead tag that does not fit the position', () => {
    const { handle, host } = mount('J9');
    handle.jumpToPly(6);
    expect(host.querySelectorAll('.go-dead')).toHaveLength(0);
  });

  it('badges the glyph on its stone, not on a pass', () => {
    const { handle, host } = mount();
    handle.jumpToPly(4);
    expect(host.querySelector('[data-go-glyph]')?.getAttribute('data-go-glyph')).toBe(String(E5));
    handle.jumpToPly(5);
    expect(host.querySelector('[data-go-glyph]')).toBeNull();
  });

  it('numbers the sheet from Black', () => {
    const { handle } = mount();
    expect(handle.moveNumbering?.()).toEqual({ firstMover: 'a', firstNumber: 1 });
  });

  it('draws A to J without I and 1 to 9 under the Coordinates setting, repainting as it changes', () => {
    const { host, handle, plies } = mount();
    const labels = () => [...host.querySelectorAll('.go-coordinate')].map((el) => el.textContent);
    writeDisplayPreference('boardCoordinates', false);
    expect(labels()).toEqual([]);
    writeDisplayPreference('boardCoordinates', true);
    expect(labels()).toHaveLength(18);
    expect(new Set(labels())).toEqual(
      new Set([
        'A',
        'B',
        'C',
        'D',
        'E',
        'F',
        'G',
        'H',
        'J',
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
      ]),
    );
    // A repaint is not a step: the ply hook heard only the mount.
    expect(plies).toEqual([0]);
    handle.destroy();
    writeDisplayPreference('boardCoordinates', false);
    expect(host.childElementCount).toBe(0);
  });
});

describe("a Go chapter's stored engine lines (#1231)", () => {
  // Black E5, White D5, Black C3, White pass: three judged moves.
  const line = replayGoLine(createGoState({ size: 9 }), ['E5', 'D5', 'C3', 'pass']);
  const judged = (ply: number) => ({
    ply,
    mover: 'red' as const,
    judgment: 'mistake' as const,
    accuracy: 0,
  });
  const plyEval = (ply: number, pv: string[]) => ({
    ply,
    cp: 0,
    mate: null,
    best: pv[0] ?? null,
    pv,
  });

  it('rings a point, rings nothing for a pass, skips the move played and keeps 12 moves', () => {
    const long = ['G7', 'C7', 'G3', 'C3', 'D7', 'F3', 'F7', 'D3', 'E7', 'E3', 'B5', 'H5', 'B4'];
    const { lines, bestPoints, playedPoints } = goStoredEngineLines(
      {
        moves: [judged(2), judged(3), judged(4)],
        evals: [
          plyEval(0, ['E5']),
          plyEval(1, ['pass', 'G7']),
          plyEval(2, ['C3', 'D4']),
          plyEval(3, long),
          plyEval(4, []),
        ],
      },
      line,
    );
    // D5 (ply 2): KataGo would pass, so the line has no point to ring.
    expect(lines[2]?.moves).toEqual(['pass', 'G7']);
    // C3 (ply 3) was KataGo's own move: no alternative.
    expect(lines[3]).toBeUndefined();
    // The pass (ply 4): G7 ringed on the position before it, the line cut to 12.
    expect(lines[4]?.moves).toEqual(long.slice(0, 12));
    expect(bestPoints).toEqual({ 3: 60 });
    // And the pass itself has no point to set against it.
    expect(playedPoints).toEqual({});
  });

  it('rings the point played, faded, under the better point and on that position only', () => {
    const stored = { moves: [judged(2)], evals: [plyEval(1, ['G7'])] };
    const { bestPoints, playedPoints } = goStoredEngineLines(stored, line);
    expect(playedPoints[1]?.judgment).toBe('mistake');
    // The author's own mark is the one the sheet shows, so it sets the colour.
    expect(goStoredEngineLines(stored, line, { 2: '?!' }).playedPoints[1]?.judgment).toBe(
      'inaccuracy',
    );
    const host = document.createElement('div');
    const handle = mountGoReplayBoard(
      host,
      line,
      { onPlyChange: () => {} },
      { bestPoints, playedPoints },
    );
    const rings = () =>
      [...host.querySelectorAll('.go-ring')].map((el) => [
        el.getAttribute('class'),
        Number(el.getAttribute('data-go-ring')),
      ]);
    expect(rings()).toEqual([]);
    handle.jumpToPly(1);
    // D5 = 39, G7 = 60.
    expect(rings()).toEqual([
      ['go-ring go-ring--played', 39],
      ['go-ring go-ring--best', 60],
    ]);
    handle.jumpToPly(2);
    expect(rings()).toEqual([]);
    handle.destroy();
  });
});
