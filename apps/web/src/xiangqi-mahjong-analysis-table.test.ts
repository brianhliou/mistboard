// @vitest-environment happy-dom

import { existsSync, readFileSync } from 'node:fs';
import { type XmjHandState, type XmjTile, xmjAnalysisDeal } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { mountXmjAnalysisTable } from './xiangqi-mahjong-analysis-table.js';

// Front first: east (the dealer) is dealt KAAEE, west kaae, and the wall
// begins red chariot, black chariot.
const FIXED: XmjTile[] = [
  'rK',
  'rA',
  'rA',
  'rE',
  'rE',
  'bK',
  'bA',
  'bA',
  'bE',
  'rR',
  'bR',
  'rR',
  'bR',
  'rH',
  'bH',
  'rH',
  'bH',
  'rC',
  'bC',
  'rC',
  'bC',
  'rP',
  'rP',
  'rP',
  'rP',
  'rP',
  'bP',
  'bP',
  'bP',
  'bP',
  'bP',
  'bE',
];

const rack = (host: HTMLElement, seat: 'east' | 'west') =>
  host.querySelector(`.xmj-seat[data-xmj-seat="${seat}"]`) as HTMLElement;
const faceUp = (el: HTMLElement) =>
  el.querySelectorAll('.xmj-concealed .xmj-tile:not(.xmj-tile--back)').length;
const backs = (el: HTMLElement) => el.querySelectorAll('.xmj-tile--back').length;
const buttons = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('[data-xmj-tile]')].map((b) => b.dataset.xmjTile);

describe('xiangqi mahjong analysis table', () => {
  it('shows a dealt hand face up for both seats and plays a discard and a draw from the wall', () => {
    const root = xmjAnalysisDeal(FIXED, 0, 3) as XmjHandState;
    const host = document.createElement('div');
    const played: string[] = [];
    const table = mountXmjAnalysisTable(host, root, {
      onMove: (move) => played.push(move.action),
    });

    // Both racks face up; east, at the foot, is the dealer to discard.
    expect(faceUp(rack(host, 'east'))).toBe(5);
    expect(faceUp(rack(host, 'west'))).toBe(4);
    expect(backs(host)).toBe(0);
    expect(host.dataset.xmjActing).toBe('east');
    expect(buttons(rack(host, 'east')).sort()).toEqual(['rA', 'rA', 'rE', 'rE', 'rK']);
    expect(buttons(rack(host, 'west'))).toEqual([]);

    // East throws an elephant. West has no claim on it, so the window settles
    // and west draws the wall's first tile, a red chariot, set apart as drawn.
    (rack(host, 'east').querySelector('[data-xmj-tile="rE"]') as HTMLElement).click();
    let state = table.state();
    expect(played).toEqual(['discard']);
    expect(state.discards[0]).toEqual(['rE']);
    expect(state.wall).toHaveLength(22);
    expect(state.hands[1]).toEqual(['rR', 'bK', 'bA', 'bA', 'bE']);
    expect(host.dataset.xmjActing).toBe('west');
    expect(faceUp(rack(host, 'west'))).toBe(5);
    expect(rack(host, 'west').querySelector('.xmj-tile--drawn')).not.toBeNull();
    // The top rack now takes the taps and the foot rack none.
    expect(buttons(rack(host, 'west')).sort()).toEqual(['bA', 'bA', 'bE', 'bK', 'rR']);
    expect(buttons(rack(host, 'east'))).toEqual([]);

    // West throws the chariot straight back from the drawn slot; east draws
    // the next wall tile, a black chariot.
    (rack(host, 'west').querySelector('.xmj-tile--drawn') as HTMLElement).click();
    state = table.state();
    expect(played).toEqual(['discard', 'discard']);
    expect(state.drawnDiscards[1]).toEqual([true]);
    expect(state.wall).toHaveLength(21);
    expect(state.hands[0]).toContain('bR');
    expect(host.dataset.xmjActing).toBe('east');

    // Navigating back to the root re-renders it.
    table.show(root);
    expect(faceUp(rack(host, 'east'))).toBe(5);
    table.destroy();
    expect(host.innerHTML).toBe('');
  });

  it('puts the top seat at the foot when asked, and ignores taps on a tile not to act', () => {
    const root = xmjAnalysisDeal(FIXED, 0, 3) as XmjHandState;
    const host = document.createElement('div');
    const table = mountXmjAnalysisTable(host, root, { bottom: 'west' });
    expect(host.querySelector('.xmj-seat--self')?.getAttribute('data-xmj-seat')).toBe('west');
    expect(buttons(rack(host, 'east')).sort()).toEqual(['rA', 'rA', 'rE', 'rE', 'rK']);
    (rack(host, 'west').querySelector('.xmj-tile') as HTMLElement).click();
    expect(table.state()).toBe(root);
    // The board's flip moves the foot seat on the next show.
    table.show(root, 'east');
    expect(host.querySelector('.xmj-seat--self')?.getAttribute('data-xmj-seat')).toBe('east');
  });

  // One reader plays both seats of one hand (#1300): no "Your turn", no hand
  // count, and a claim names the seat that discarded and the seat that may take.
  it('speaks to the reader as both seats', () => {
    const front: XmjTile[] = ['rK', 'rR', 'rH', 'rC', 'rP', 'bK', 'rP', 'rP', 'bA'];
    const rest = FIXED.slice();
    for (const tile of front) rest.splice(rest.indexOf(tile), 1);
    const root = xmjAnalysisDeal([...front, ...rest], 0, 3) as XmjHandState;
    const host = document.createElement('div');
    mountXmjAnalysisTable(host, root);
    const text = () => host.textContent ?? '';
    expect(text()).not.toMatch(/Your turn|Hand \d+ of/);
    (rack(host, 'east').querySelector('[data-xmj-tile="rP"]') as HTMLElement).click();
    expect(host.dataset.xmjActing).toBe('west');
    expect(text()).toMatch(/East discarded .*West can claim it\./i);
    expect(text()).not.toMatch(/Your turn|Hand \d+ of|your discards/i);
  });
});

describe('the analysis table brings its own stylesheet', () => {
  // The live room imports xiangqi-mahjong.css, and /analysis never loads the
  // live room: without this import the table drew as bare, page-wide tiles.
  it('imports the table stylesheet', () => {
    const path = [
      'src/xiangqi-mahjong-analysis-table.ts',
      'apps/web/src/xiangqi-mahjong-analysis-table.ts',
    ].find((p) => existsSync(p));
    expect(readFileSync(path as string, 'utf8')).toMatch(/^import '\.\/xiangqi-mahjong\.css';$/m);
  });
});
