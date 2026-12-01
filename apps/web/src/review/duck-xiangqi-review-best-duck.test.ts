// The stored best turn's duck point is drawn as the duck itself at half weight
// inside the blue ring, so the review hint reads "the duck goes here".

import { describe, expect, it } from 'vitest';
import type { XiangqiBoardMarker } from '../xiangqi-board.js';
import { bestDuckGhostSvg } from './duck-xiangqi-review.js';

describe('bestDuckGhostSvg', () => {
  it('draws a half-weight duck on the best-move ring', () => {
    const markers: XiangqiBoardMarker[] = [
      { square: 'c3', kind: 'circle', className: 'engine-marker--best' },
    ];
    const svg = bestDuckGhostSvg(markers, 'red', 'intersection');
    expect(svg.match(/dkx-duck-ghost-token/g)).toHaveLength(1);
    expect(svg).toContain('opacity:0.45');
  });

  it('draws nothing for user shapes, glyphs or a turn with no duck point', () => {
    const markers: XiangqiBoardMarker[] = [
      { square: 'c3', kind: 'circle', className: 'xq-shape--green' },
      { square: 'e5', kind: 'glyph', text: '??', className: 'xq-marker--blunder' },
    ];
    expect(bestDuckGhostSvg(markers, 'red', 'intersection')).toBe('');
    expect(bestDuckGhostSvg([], 'red', 'intersection')).toBe('');
  });
});
