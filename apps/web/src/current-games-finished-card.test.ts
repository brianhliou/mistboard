// The /games "Just finished" card: a Xiangqi Mahjong card draws both final
// hands (never the misty tile), the board box takes its board's own ratio so
// it runs edge to edge, each seat row ends in its score, and the result words
// and finish time move to the card's title and accessible name.
import { readFileSync } from 'node:fs';
import { XIANGQI_MAHJONG_SPEC_ID, XMJ_SEATS, type XmjTile } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFinishedTile } from './current-games.js';
import { type XmjFinalView, xmjFinalHandsSvg } from './current-games-xmj-card.js';
import type { FeaturedGame, GameParticipant } from './game-display.js';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import * as localeModule from './i18n/locale.js';

function participant(color: GameParticipant['color'], displayName: string): GameParticipant {
  return { color, displayName, subjectType: 'user', subjectId: null, visibility: 'public' };
}

function finishedGame(overrides: Partial<FeaturedGame>): FeaturedGame {
  return {
    roomId: 'finished-room',
    variant: 'xiangqi',
    result: 'red-wins',
    termination: 'checkmate',
    plyCount: 2,
    whiteName: null,
    blackName: null,
    corpusId: null,
    endedAt: '2026-10-09T12:00:00.000Z',
    ...overrides,
  };
}

const XMJ_GAME = finishedGame({
  roomId: 'xmj_942676f6',
  variant: XIANGQI_MAHJONG_SPEC_ID,
  result: 'east-wins',
  termination: 'timeout',
  participants: [participant('east', 'Misty'), participant('west', 'rebirthfox333')],
});

function board(tile: HTMLElement): HTMLElement {
  const el = tile.querySelector<HTMLElement>(':scope > .current-game-board');
  if (!el) throw new Error('no board box');
  return el;
}

describe('buildFinishedTile', () => {
  it('gives a Xiangqi Mahjong card a hands tile, not the misty one, at any move count', () => {
    for (const plyCount of [0, 2, 194]) {
      const tile = buildFinishedTile({ ...XMJ_GAME, plyCount });
      expect(tile.dataset.tileKind).toBe('hands');
      expect(tile.querySelector('.current-game-fog')).toBeNull();
      expect(board(tile).classList.contains('is-loading')).toBe(true);
    }
  });

  it('keeps the misty tile for a concealed variant with no public final view', () => {
    const tile = buildFinishedTile(finishedGame({ variant: 'no-such-variant' }));
    expect(tile.dataset.tileKind).toBe('fog');
    expect(tile.querySelector('.current-game-fog')).not.toBeNull();
  });

  it("sizes every board box to the board's own ratio, whatever its shape", () => {
    const aspect = (variant: string) =>
      Number(
        board(buildFinishedTile(finishedGame({ variant }))).style.getPropertyValue(
          '--finished-board-aspect',
        ),
      );
    expect(aspect('xiangqi')).toBeCloseTo(552 / 612, 3);
    expect(aspect('jungle')).toBeCloseTo(336 / 432, 3);
    expect(aspect('banqi')).toBeCloseTo(568 / 312, 3);
    // FFQ banqi's 4x8 board draws as the same strip; it was 0.5 before mount.
    expect(aspect('ffq-banqi')).toBeCloseTo(568 / 312, 3);
    expect(aspect('chess')).toBe(1);
    expect(aspect('fog')).toBe(1);
  });

  it('is a seat, the board and a seat, and nothing else', () => {
    const tile = buildFinishedTile(finishedGame({}));
    expect([...tile.children].map((el) => el.className)).toEqual([
      'current-game-finished-seat',
      'current-game-board is-loading',
      'current-game-finished-seat',
    ]);
  });

  // Cards of a grid row are stretched to one height, and the board box is
  // exactly the board: full card width, its own ratio, never grown. The spare
  // height goes to its auto block margins, plain card background above and
  // below. A box grown to its row (2026-10-30 to 11-29) pulled a square chess
  // board to a xiangqi board's shape, and chessground's 8px floor left a band
  // beside it. happy-dom has no layout, so this pins the rules.
  it("stretches cards to their row and keeps each board box at its board's ratio, centred", () => {
    const css = readFileSync('src/current-games.css', 'utf8');
    const rule = (selector: string) =>
      css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ??
      '';
    expect(rule('.current-games-finished-grid')).toMatch(/align-items:\s*stretch/);
    const board = rule('.current-game-finished .current-game-board');
    expect(board).toMatch(/flex:\s*none/);
    expect(board).toMatch(/width:\s*100%/);
    expect(board).toMatch(/margin-block:\s*auto/);
    expect(board).toMatch(/aspect-ratio:\s*var\(--finished-board-aspect/);
    expect(board).not.toMatch(/(?:flex|flex-grow):\s*[1-9]/);
    expect(rule('.current-game-finished-seat')).not.toMatch(/flex:\s*1/);
    const chess = rule('.current-game-finished .current-game-board cg-container');
    expect(chess).toMatch(/width:\s*100%\s*!important/);
    expect(chess).toMatch(/height:\s*100%\s*!important/);
  });

  it('keeps a banqi card one cell, the same size as the rest', () => {
    expect(
      buildFinishedTile(finishedGame({ variant: 'banqi' })).classList.contains('is-wide'),
    ).toBe(false);
  });

  it('keeps the result, how it ended and the finish time in the title and the label', () => {
    const tile = buildFinishedTile(XMJ_GAME);
    expect(tile.title).toMatch(/^Misty vs rebirthfox333 · East wins · .+ · .+$/);
    const label = tile.getAttribute('aria-label') ?? '';
    expect(label).toMatch(/^Open Misty vs rebirthfox333, East wins, /);
    // Nothing on the card face says it any more.
    expect(tile.querySelector('time, .current-game-finished-line')).toBeNull();
    expect(tile.textContent).not.toContain('East wins');
  });

  it('ends each seat row in its score: 1 and 0, ½ each for a draw, none without a result', () => {
    const scores = (game: FeaturedGame) =>
      Object.fromEntries(
        [
          ...buildFinishedTile(game).querySelectorAll<HTMLElement>('.current-game-finished-seat'),
        ].map((row) => [
          row.dataset.color,
          row.lastElementChild?.classList.contains('current-game-finished-score')
            ? row.lastElementChild.textContent
            : null,
        ]),
      );
    expect(scores(finishedGame({ result: 'red-wins' }))).toEqual({ red: '1', black: '0' });
    expect(scores(finishedGame({ result: 'black-wins' }))).toEqual({ red: '0', black: '1' });
    expect(scores(finishedGame({ result: 'draw' }))).toEqual({ red: '½', black: '½' });
    expect(scores(XMJ_GAME)).toEqual({ east: '1', west: '0' });
    // No recorded result (an abandoned or failed game) and a winner that is
    // neither seat score nothing, rather than a draw or a loss for both.
    expect(scores(finishedGame({ result: '', termination: 'abandoned' }))).toEqual({
      red: null,
      black: null,
    });
    expect(scores(finishedGame({ variant: 'banqi', result: 'white-wins' }))).toEqual({
      red: null,
      black: null,
    });
    const score = buildFinishedTile(finishedGame({})).querySelector('.current-game-finished-score');
    expect(score?.getAttribute('aria-hidden')).toBe('true');
  });

  it('never calls a game with no recorded result a draw', () => {
    const tile = buildFinishedTile(finishedGame({ result: '', termination: 'abandoned' }));
    expect(tile.title).not.toMatch(/Draw/);
    expect(tile.getAttribute('aria-label')).not.toMatch(/Draw/);
  });

  it("marks the winner's and loser's names, and neither on a draw", () => {
    const outcomes = (game: FeaturedGame) =>
      Object.fromEntries(
        [
          ...buildFinishedTile(game).querySelectorAll<HTMLElement>('.current-game-finished-seat'),
        ].map((row) => [row.dataset.color, row.dataset.outcome ?? null]),
      );
    expect(outcomes(XMJ_GAME)).toEqual({ east: 'won', west: 'lost' });
    expect(outcomes(finishedGame({ result: 'black-wins' }))).toEqual({
      red: 'lost',
      black: 'won',
    });
    expect(outcomes(finishedGame({ result: 'draw' }))).toEqual({ red: null, black: null });
    expect(outcomes(finishedGame({ variant: 'banqi', result: 'white-wins' }))).toEqual({
      red: null,
      black: null,
    });
  });
});

describe.each([
  { locale: 'en', east: 'East wins', west: 'West wins', draw: 'Draw' },
  { locale: 'zh-Hans', east: '东家获胜', west: '西家获胜', draw: '和棋' },
  { locale: 'zh-Hant', east: '東家獲勝', west: '西家獲勝', draw: '和棋' },
] as const)('finished Xiangqi Mahjong results in $locale', (copy) => {
  beforeEach(async () => {
    await ensureLocaleCatalog(copy.locale);
    vi.spyOn(localeModule, 'currentLocale').mockReturnValue(copy.locale);
  });

  afterEach(() => vi.restoreAllMocks());

  it.each(XMJ_SEATS)('names the winning %s seat instead of its player', (seat) => {
    const tile = buildFinishedTile({ ...XMJ_GAME, result: `${seat}-wins` });
    const result = tile.title.split(' · ')[1];
    expect(result).toBe(copy[seat]);
    expect(result).not.toContain('Misty');
    expect(result).not.toContain('rebirthfox333');
  });

  it('says a draw without naming a seat or player', () => {
    const tile = buildFinishedTile({ ...XMJ_GAME, result: 'draw' });
    expect(tile.title.split(' · ')[1]).toBe(copy.draw);
  });
});

describe('xmjFinalHandsSvg', () => {
  const view: XmjFinalView = {
    hands: { east: ['rR', 'rP', 'bP', 'bP'], west: ['rH', 'rH', 'bP', 'bP', 'bP'] },
    melds: { east: [], west: [{ kind: 'triplet', tiles: ['bC', 'bC', 'bC'], claimed: 'bC' }] },
    scores: { east: 3, west: 6 },
  };

  function seatTiles(svg: string, cls: string, seat: string): number {
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const group = doc.querySelector(`g.${cls}[data-seat="${seat}"]`);
    if (!group) return 0;
    // Each tile draws one face rect with the ivory fill.
    return group.querySelectorAll('rect[fill="#fbf7ec"]').length;
  }

  it('draws every tile in both hands and melds, and no discards', () => {
    const svg = xmjFinalHandsSvg(view, 'east', 'west', 'international', 'Both final hands');
    expect(seatTiles(svg, 'xmj-card-hand', 'east')).toBe(4);
    expect(seatTiles(svg, 'xmj-card-hand', 'west')).toBe(5 + 3);
    expect(svg).not.toContain('xmj-card-pond');
  });

  it("puts each seat's match points in its own half, the winner's lit", () => {
    const doc = new DOMParser().parseFromString(
      xmjFinalHandsSvg(view, 'east', 'west', 'international', 't', 'Timeout'),
      'image/svg+xml',
    );
    const score = (seat: string) => doc.querySelector(`text.xmj-card-score[data-seat="${seat}"]`);
    expect(score('west')?.textContent).toBe('6');
    expect(score('east')?.textContent).toBe('3');
    // West sits on top when east is the bottom seat; the centre line is at half height.
    const half = Number(doc.querySelector('svg')?.getAttribute('viewBox')?.split(' ')[3]) / 2;
    expect(Number(score('west')?.getAttribute('y'))).toBeLessThan(half);
    expect(Number(score('east')?.getAttribute('y'))).toBeGreaterThan(half);
    expect(score('west')?.getAttribute('fill')).not.toBe(score('east')?.getAttribute('fill'));
  });

  it('names how the match ended on the centre line, and draws no pill without a label', () => {
    const svg = xmjFinalHandsSvg(view, 'east', 'west', 'international', 't', 'On <points>');
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('g.xmj-card-ending text')?.textContent).toBe('On <points>');
    expect(xmjFinalHandsSvg(view, 'east', 'west', 'international', 't')).not.toContain(
      'xmj-card-ending',
    );
  });

  it('lights neither score when there is no winner', () => {
    const svg = xmjFinalHandsSvg(view, 'east', null, 'international', 't', 'Draw');
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const fills = [...doc.querySelectorAll('text.xmj-card-score')].map((n) =>
      n.getAttribute('fill'),
    );
    expect(new Set(fills).size).toBe(1);
  });

  it("puts the bottom seat's hand below the top seat's", () => {
    const svg = xmjFinalHandsSvg(view, 'east', null, 'international', 't');
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const y = (seat: string) => {
      const transform =
        doc.querySelector(`g.xmj-card-hand[data-seat="${seat}"]`)?.getAttribute('transform') ?? '';
      return Number(/translate\([\d.]+ ([\d.]+)\)/.exec(transform)?.[1]);
    };
    expect(y('east')).toBeGreaterThan(y('west'));
    const flipped = new DOMParser().parseFromString(
      xmjFinalHandsSvg(view, 'west', null, 'international', 't'),
      'image/svg+xml',
    );
    const yFlipped = (seat: string) =>
      Number(
        /translate\([\d.]+ ([\d.]+)\)/.exec(
          flipped
            .querySelector(`g.xmj-card-hand[data-seat="${seat}"]`)
            ?.getAttribute('transform') ?? '',
        )?.[1],
      );
    expect(yFlipped('west')).toBeGreaterThan(yFlipped('east'));
  });

  it('dims only the losing hand, and neither when there is no winner', () => {
    const won = xmjFinalHandsSvg(view, 'east', 'west', 'international', 't');
    expect(won).toMatch(/opacity="0\.78" data-result="lost" data-seat="east"/);
    expect(won).toMatch(/data-result="won" data-seat="west"/);
    const none = xmjFinalHandsSvg(view, 'east', null, 'international', 't');
    expect(none).not.toContain('data-result="lost"');
  });

  it('draws nothing for a hand it was not given', () => {
    const hidden: XmjFinalView = {
      ...view,
      hands: { east: null, west: null } as unknown as Record<'east' | 'west', XmjTile[]>,
      melds: { east: [], west: [] },
    };
    const svg = xmjFinalHandsSvg(hidden, 'east', null, 'international', 't');
    expect(svg).not.toContain('xmj-card-hand');
  });

  it('escapes its accessible title', () => {
    expect(xmjFinalHandsSvg(view, 'east', null, 'international', 'a <b> & c')).toContain(
      'aria-label="a &lt;b&gt; &amp; c"',
    );
  });
});
