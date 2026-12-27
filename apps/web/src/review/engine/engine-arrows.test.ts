import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pikafishUciToJieqiMove } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import type { CevalLine } from './ceval.js';
import {
  altArrowWidth,
  BEST_STYLE,
  bestMoveArrow,
  bestMoveArrowWithParser,
  bestMoveMarkerWithParser,
  betterMoveArrowsWithParser,
  candidateArrowsWithParser,
  ENGINE_ALT_INK,
  ENGINE_BEST_INK,
  ENGINE_POOR_INK,
  ENGINE_THREAT_INK,
  engineArrowsFromLines,
  engineArrowsFromLinesWithParser,
  engineMarkersFromLinesWithParser,
  mergePlayedPoorMoveArrows,
  mergePlayedPoorMoveMarkers,
  PLAYED_POOR_STYLE,
  playedPoorMoveArrow,
  playedPoorMoveMarker,
  playedPoorMoveOverlays,
  SHOW_PV1_REPLY_SEGMENT,
} from './engine-arrows.js';

function line(multipv: number, pvUci: string[], scoreCp = 30 - multipv * 10): CevalLine {
  return { multipv, depth: 18, scoreCp, mate: null, pvUci };
}

describe('engineArrowsFromLines', () => {
  it('draws near-equal lines at near-equal weight, PV1 last so it lands on top', () => {
    const arrows = engineArrowsFromLines([
      line(1, ['h3e3', 'h8e8'], 30),
      line(2, ['b3e3'], 25),
      line(3, ['b1c3'], 20),
    ]);
    const main = SHOW_PV1_REPLY_SEGMENT ? arrows.slice(1) : arrows;
    expect(main).toHaveLength(3);
    expect(main.map((a) => a.className)).toEqual([
      'xq-arrow--alt',
      'xq-arrow--alt',
      'xq-arrow--pv1',
    ]);
    // A few centipawns of gap costs almost nothing: all three stay near the top
    // of the ramp. This is the case rank-indexed styling got wrong.
    expect(main[0]?.width).toBe(11.2);
    expect(main[1]?.width).toBe(11.2);
    expect(main[2]).toMatchObject({ from: 'h3', to: 'e3', width: 14 });
    expect(main[0]).toMatchObject({ from: 'b1', to: 'c3' });
  });

  it('holds opacity constant so overlapping arrows cannot fake a third weight', () => {
    const arrows = engineArrowsFromLines([
      line(1, ['h3e3'], 40),
      line(2, ['b3e3'], -60),
      line(3, ['b1c3'], -140),
    ]);
    const alts = arrows.filter((a) => a.className === 'xq-arrow--alt');
    expect(alts).toHaveLength(2);
    expect(new Set(alts.map((a) => a.opacity))).toEqual(new Set([0.35]));
  });

  it('thins an alternate as it concedes more of the position', () => {
    const near = engineArrowsFromLines([line(1, ['h3e3'], 40), line(2, ['b3e3'], -20)]);
    const far = engineArrowsFromLines([line(1, ['h3e3'], 40), line(2, ['b3e3'], -150)]);
    const nearAlt = near.find((a) => a.className === 'xq-arrow--alt');
    const farAlt = far.find((a) => a.className === 'xq-arrow--alt');
    expect(nearAlt?.width).toBeGreaterThan(farAlt?.width ?? 0);
    expect(farAlt?.width).toBeGreaterThanOrEqual(2);
  });

  it('drops an alternate that concedes past the cutoff, leaving one arrow', () => {
    const arrows = engineArrowsFromLines([
      line(1, ['h3e3'], 500),
      line(2, ['b3e3'], -400),
      line(3, ['b1c3'], -900),
    ]);
    expect(arrows).toHaveLength(1);
    expect(arrows[0]?.className).toBe('xq-arrow--pv1');
  });

  it('drops an alternate that transiently outscores PV1 mid-search', () => {
    const arrows = engineArrowsFromLines([line(1, ['h3e3'], 10), line(2, ['b3e3'], 200)]);
    expect(arrows.map((a) => a.className)).toEqual(['xq-arrow--pv1']);
  });

  it('compares mate scores against centipawn scores on the same win% scale', () => {
    const arrows = engineArrowsFromLines([
      { multipv: 1, depth: 18, scoreCp: null, mate: 3, pvUci: ['h3e3'] },
      line(2, ['b3e3'], 50),
    ]);
    // Forced mate vs a half-pawn edge is far past the cutoff: only PV1 survives.
    expect(arrows.map((a) => a.className)).toEqual(['xq-arrow--pv1']);
  });

  it('adds a faint dashed PV1 reply segment when the line has one', () => {
    if (!SHOW_PV1_REPLY_SEGMENT) return;
    const arrows = engineArrowsFromLines([line(1, ['h3e3', 'h8e8'])]);
    expect(arrows[0]).toMatchObject({
      from: 'h8',
      to: 'e8',
      className: 'xq-arrow--pv1-reply',
      dashed: true,
    });
    expect(arrows.at(-1)).toMatchObject({ from: 'h3', to: 'e3' });
  });

  it('ignores unsorted input and puts the best line on top', () => {
    const arrows = engineArrowsFromLines([
      line(3, ['b1c3'], 30),
      line(1, ['h3e3'], 30),
      line(2, ['b3e3'], 30),
    ]);
    expect(arrows).toHaveLength(3);
    expect(arrows.at(-1)).toMatchObject({ className: 'xq-arrow--pv1', from: 'h3', to: 'e3' });
  });

  it('draws every near-equal line, so the count tracks the MultiPV setting', () => {
    // Five moves within a couple of centipawns is five playable moves. A rank cap
    // here would have shown three and implied the other two were unplayable.
    const arrows = engineArrowsFromLines([
      line(1, ['h3e3'], 30),
      line(2, ['b3e3'], 29),
      line(3, ['b1c3'], 28),
      line(4, ['a1a2'], 27),
      line(5, ['i1i2'], 26),
    ]);
    expect(arrows).toHaveLength(5);
    expect(arrows.filter((a) => a.className === 'xq-arrow--alt')).toHaveLength(4);
    expect(arrows.at(-1)).toMatchObject({ className: 'xq-arrow--pv1' });
  });

  it('still lets the cutoff thin a large MultiPV down to the playable moves', () => {
    const arrows = engineArrowsFromLines([
      line(1, ['h3e3'], 400),
      line(2, ['b3e3'], 380),
      line(3, ['b1c3'], -400),
      line(4, ['a1a2'], -600),
      line(5, ['i1i2'], -900),
    ]);
    // Only PV2 stays within the gap; the three losing lines are dropped.
    expect(arrows.map((a) => a.className)).toEqual(['xq-arrow--alt', 'xq-arrow--pv1']);
  });

  it('skips lines whose first PV move does not parse', () => {
    const arrows = engineArrowsFromLines([line(1, ['h3e3']), line(2, ['not-a-move'])]);
    expect(arrows.map((a) => a.className)).toEqual(['xq-arrow--pv1']);
  });

  it('returns no arrows when the best line itself does not parse', () => {
    expect(engineArrowsFromLines([line(1, ['not-a-move'])])).toEqual([]);
  });

  it('returns no arrows for no lines', () => {
    expect(engineArrowsFromLines([])).toEqual([]);
  });
});

describe('bestMoveArrow', () => {
  it('builds a single best-move arrow from a whole-game analysis best move', () => {
    expect(bestMoveArrow('h3e3')).toEqual([
      {
        from: 'h3',
        to: 'e3',
        opacity: 0.55,
        width: 14,
        head: 'large',
        className: 'xq-arrow--best',
      },
    ]);
  });

  it('is empty for a missing or unparseable move', () => {
    expect(bestMoveArrow(null)).toEqual([]);
    expect(bestMoveArrow('zz99')).toEqual([]);
  });
});

describe('variant-specific engine move parsers', () => {
  it('maps PikaJieQi zero-indexed ranks into board arrows', () => {
    expect(
      engineArrowsFromLinesWithParser(
        [line(1, ['e3e4']), line(2, ['b0c2'])],
        pikafishUciToJieqiMove,
      ),
    ).toEqual([
      expect.objectContaining({ from: 'b1', to: 'c3', className: 'xq-arrow--alt' }),
      expect.objectContaining({ from: 'e4', to: 'e5', className: 'xq-arrow--pv1' }),
    ]);
    expect(bestMoveArrowWithParser('e3e4', pikafishUciToJieqiMove)).toEqual([
      {
        from: 'e4',
        to: 'e5',
        opacity: 0.55,
        width: 14,
        head: 'large',
        className: 'xq-arrow--best',
      },
    ]);
  });

  it('uses a point marker for a same-square flip and an arrow for travel', () => {
    const parse = (uci: string) => {
      const match = /^([a-d][1-4])([a-d][1-4])$/.exec(uci);
      return match ? { from: match[1] as `a${number}`, to: match[2] as `a${number}` } : null;
    };
    const lines = [line(1, ['a1a1']), line(2, ['a2a3'])];

    expect(engineArrowsFromLinesWithParser(lines, parse)).toEqual([
      expect.objectContaining({ from: 'a2', to: 'a3', className: 'xq-arrow--alt' }),
    ]);
    expect(engineMarkersFromLinesWithParser(lines, parse)).toEqual([
      expect.objectContaining({
        square: 'a1',
        kind: 'circle',
        className: 'engine-marker--pv1',
      }),
    ]);
    expect(bestMoveMarkerWithParser('a1a1', parse)).toEqual([
      expect.objectContaining({
        square: 'a1',
        kind: 'circle',
        className: 'engine-marker--best',
      }),
    ]);
    expect(
      bestMoveMarkerWithParser('drop', (uci) => (uci === 'drop' ? { to: 'a4' } : null)),
    ).toEqual([expect.objectContaining({ square: 'a4', className: 'engine-marker--best' })]);
  });
});

describe("candidateArrowsWithParser (a chance ply's ranked set)", () => {
  // The real jieqi ply-27 reveal: three alternatives, the best ~2-3 win points clear.
  const RANKED = [
    { uci: 'e1d0', win: 69.79 },
    { uci: 'e1f2', win: 67.46 },
    { uci: 'e1d2', win: 66.59 },
  ];

  it('draws one arrow per alternative, best last (on top) in the best-move style', () => {
    const arrows = candidateArrowsWithParser(RANKED, pikafishUciToJieqiMove);
    expect(arrows.map((a) => `${a.from}-${a.to}`)).toEqual(['e2-d3', 'e2-f3', 'e2-d1']);
    const best = arrows.at(-1)!;
    expect(best).toMatchObject({ className: 'xq-arrow--best', width: 14, opacity: 0.55 });
  });

  it('weights alternates by the win% they concede, not by rank', () => {
    const arrows = candidateArrowsWithParser(RANKED, pikafishUciToJieqiMove);
    const [third, second] = arrows;
    expect(second).toMatchObject({ className: 'xq-arrow--alt', opacity: 0.35 });
    expect(third).toMatchObject({ className: 'xq-arrow--alt', opacity: 0.35 });
    expect(second!.width!).toBeGreaterThanOrEqual(third!.width!);
    expect(second!.width!).toBeLessThan(14);
  });

  it('drops an alternate that concedes past the cutoff, and skips moves without travel', () => {
    const arrows = candidateArrowsWithParser(
      [
        { uci: 'e1d0', win: 70 },
        { uci: 'e1f2', win: 40 },
      ],
      pikafishUciToJieqiMove,
    );
    expect(arrows).toHaveLength(1);
    expect(
      candidateArrowsWithParser([{ uci: 'b2b2', win: 60 }], (uci) => ({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
      })),
    ).toEqual([]);
  });

  it('betterMoveArrowsWithParser picks the single-move or the ranked-set drawing', () => {
    expect(
      betterMoveArrowsWithParser({ kind: 'move', uci: 'h3e3' }, (uci) => ({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
      })),
    ).toEqual([expect.objectContaining({ from: 'h3', to: 'e3', className: 'xq-arrow--best' })]);
    expect(
      betterMoveArrowsWithParser({ kind: 'candidates', moves: RANKED }, pikafishUciToJieqiMove),
    ).toHaveLength(3);
    expect(betterMoveArrowsWithParser(null, pikafishUciToJieqiMove)).toEqual([]);
  });
});

describe('rank legibility (#1277)', () => {
  it('keeps the top alternate at 12/15 of the best shaft, as on Lichess', () => {
    expect(altArrowWidth(0) / BEST_STYLE.width).toBeCloseTo(12 / 15, 5);
    // The thinnest alternate before the cutoff keeps the same 2/15 floor.
    expect(altArrowWidth(0.199) / BEST_STYLE.width).toBeCloseTo(2 / 15, 1);
    // Monotone: conceding more never draws a heavier arrow.
    const widths = [0, 0.05, 0.1, 0.15, 0.19].map(altArrowWidth);
    expect([...widths].sort((a, b) => b - a)).toEqual(widths);
  });

  // WCAG contrast of an arrow composited at its opacity over the tan board.
  const TAN_BOARD = '#f5dca8';
  const channels = (hex: string) =>
    [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = (rgb: number[]) =>
    0.2126 * linear(rgb[0] ?? 0) + 0.7152 * linear(rgb[1] ?? 0) + 0.0722 * linear(rgb[2] ?? 0);
  const contrastOnBoard = (ink: string, opacity: number) => {
    const bg = channels(TAN_BOARD);
    const fg = channels(ink).map((c, i) => opacity * c + (1 - opacity) * (bg[i] ?? 0));
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
  };
  const bestOutInksAlternates = (bestInk: string, opacity: number = BEST_STYLE.opacity) =>
    contrastOnBoard(bestInk, opacity) / contrastOnBoard(ENGINE_ALT_INK, 0.35) >= 1.2;

  it('inks the best move clearly heavier than the grey alternates on the board', () => {
    expect(bestOutInksAlternates(ENGINE_BEST_INK)).toBe(true);
    // Planted failures: the old #2b6cb8 at its 0.4 composited lighter than the grey,
    // the backwards ranking this guards against; the green at 0.4 is too light too.
    expect(bestOutInksAlternates('#2b6cb8', 0.4)).toBe(false);
    expect(bestOutInksAlternates(ENGINE_BEST_INK, 0.4)).toBe(false);
  });

  it('keeps the board stylesheet on the same two inks', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, '../../live-xiangqi.css'), 'utf8');
    const rule = (selector: string) =>
      css.match(
        new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`),
      )?.[1] ?? '';
    const best = rule('.xq-arrow--pv1,\n.xq-arrow--best');
    expect(best).toContain(`fill: ${ENGINE_BEST_INK};`);
    expect(best).toContain(`stroke: ${ENGINE_BEST_INK};`);
    const alt = rule('.xq-arrow--alt');
    expect(alt).toContain(`fill: ${ENGINE_ALT_INK};`);
    expect(rule('.xq-marker.engine-marker--best')).toContain(`stroke: ${ENGINE_BEST_INK};`);
    // Threat mode (#1284): the class wins over the inline colour, so it must
    // carry the same ink.
    const threat = rule('.xq-arrow--threat');
    expect(threat).toContain(`fill: ${ENGINE_THREAT_INK};`);
    expect(threat).toContain(`stroke: ${ENGINE_THREAT_INK};`);
    // Played poor-move arrows and rings match the verdict badge palette.
    const glyphCss = readFileSync(resolve(here, '../../board-glyph-marker.css'), 'utf8');
    const studyCss = readFileSync(
      resolve(here, '../../variant-tenant/board-annotations.css'),
      'utf8',
    );
    for (const judgment of ['inaccuracy', 'mistake', 'blunder'] as const) {
      const ink = ENGINE_POOR_INK[judgment];
      const arrowRule = rule(`.xq-arrow--played-${judgment}`);
      expect(arrowRule).toContain(`fill: ${ink};`);
      expect(arrowRule).toContain(`stroke: ${ink};`);
      expect(rule(`.xq-marker.engine-marker--played-${judgment}`)).toContain(`stroke: ${ink};`);
      // A study chapter's faulted move wears the same ink and fade.
      const study = studyCss.match(
        new RegExp(`\\.xq-arrow--draw\\.xq-shape--played-${judgment} \\{([^}]*)\\}`),
      )?.[1];
      expect(study).toContain(`fill: ${ink};`);
      expect(study).toContain(`stroke: ${ink};`);
      expect(study).toContain(`opacity: ${PLAYED_POOR_STYLE.opacity};`);
      expect(glyphCss).toContain(`.xq-marker--${judgment} .xq-marker__disc {\n  fill: ${ink};\n}`);
    }
  });
});

describe('played poor-move arrows and markers', () => {
  it.each([
    ['inaccuracy', '#c29100'],
    ['mistake', '#eb7500'],
    ['blunder', '#e5222c'],
  ] as const)(
    'styles %s travel moves with softer opacity and thinner shaft than BEST_STYLE',
    (judgment, color) => {
      expect(playedPoorMoveArrow({ from: 'b3', to: 'e3' }, judgment)).toEqual([
        {
          from: 'b3',
          to: 'e3',
          ...PLAYED_POOR_STYLE,
          color,
          className: `xq-arrow--played-${judgment}`,
        },
      ]);
      expect(PLAYED_POOR_STYLE.opacity).toBe(0.35);
      expect(PLAYED_POOR_STYLE.width).toBe(11);
      expect(PLAYED_POOR_STYLE.width).toBeLessThan(BEST_STYLE.width);
      expect(PLAYED_POOR_STYLE.head).toBe('large');
    },
  );

  it('renders a circle marker instead of a zero-length arrow for flips and drops', () => {
    const flip = playedPoorMoveOverlays({ from: 'a1', to: 'a1' }, 'mistake');
    expect(flip.arrows).toEqual([]);
    expect(flip.markers).toEqual([
      expect.objectContaining({
        square: 'a1',
        kind: 'circle',
        color: ENGINE_POOR_INK.mistake,
        className: 'engine-marker--played-mistake',
      }),
    ]);

    const drop = playedPoorMoveOverlays({ to: 'e5' }, 'blunder');
    expect(drop.arrows).toEqual([]);
    expect(drop.markers).toEqual([
      expect.objectContaining({
        square: 'e5',
        kind: 'circle',
        color: ENGINE_POOR_INK.blunder,
        className: 'engine-marker--played-blunder',
      }),
    ]);
    expect(playedPoorMoveArrow(null, 'blunder')).toEqual([]);
    expect(playedPoorMoveMarker({ from: 'b3', to: 'e3' }, null)).toEqual([]);
  });

  it('merges poor-move arrows BEFORE best/MultiPV arrows and suppresses duplicates with best/pv1', () => {
    const poor = playedPoorMoveArrow({ from: 'b3', to: 'e3' }, 'blunder');
    const best = bestMoveArrow('h3e3');
    const merged = mergePlayedPoorMoveArrows(poor, best);
    expect(merged.map((a) => a.className)).toEqual(['xq-arrow--played-blunder', 'xq-arrow--best']);

    // Duplicate of drawn best move (e.g., same piece move in Duck Xiangqi or PV1 == played): suppressed.
    expect(
      mergePlayedPoorMoveArrows(
        playedPoorMoveArrow({ from: 'h3', to: 'e3' }, 'blunder'),
        bestMoveArrow('h3e3'),
      ).map((a) => a.className),
    ).toEqual(['xq-arrow--best']);

    const livePv = engineArrowsFromLines([line(1, ['h3e3'], 40), line(2, ['b3e3'], 10)]);
    // Played inaccuracy matches PV2 (alt): keeps verdict arrow, drops colliding grey alt, PV1 on top.
    const mergedLive = mergePlayedPoorMoveArrows(
      playedPoorMoveArrow({ from: 'b3', to: 'e3' }, 'inaccuracy'),
      livePv,
    );
    expect(mergedLive.map((a) => `${a.from}-${a.to}:${a.className}`)).toEqual([
      'b3-e3:xq-arrow--played-inaccuracy',
      'h3-e3:xq-arrow--pv1',
    ]);
  });

  it('merges poor-move markers underneath engine markers and skips duplicate squares', () => {
    const poor = playedPoorMoveMarker({ to: 'a1' }, 'mistake');
    const bestOther = bestMoveMarkerWithParser('b2b2', (uci) => ({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
    }));
    expect(
      mergePlayedPoorMoveMarkers(poor, bestOther).map((m) => `${m.square}:${m.className}`),
    ).toEqual(['a1:engine-marker--played-mistake', 'b2:engine-marker--best']);

    const bestSame = bestMoveMarkerWithParser('a1a1', (uci) => ({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
    }));
    expect(
      mergePlayedPoorMoveMarkers(poor, bestSame).map((m) => `${m.square}:${m.className}`),
    ).toEqual(['a1:engine-marker--best']);
  });
});
