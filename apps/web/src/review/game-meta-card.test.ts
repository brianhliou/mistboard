import { describe, expect, it } from 'vitest';
import { createGameMetaCard } from './game-meta-card.js';

// The variant is the card's title line and the time control / mode sit under
// it. On one line ("1 day per move • Casual • Jieqi") the headline wrapped in
// the ~190px room rail, and long names ("Crazyhouse Xiangqi") always did.
describe('game meta card head', () => {
  it('puts the variant on the title line and the time control under it', () => {
    const card = createGameMetaCard({
      headline: ['1 day', null, 'Casual'],
      variantName: 'Crazyhouse Xiangqi',
      subline: 'Playing right now',
    });
    const lines = [...card.el.querySelectorAll('.game-meta-card__head-text > p')].map((line) => [
      line.className,
      line.textContent,
    ]);
    expect(lines).toEqual([
      ['game-meta-card__title', 'Crazyhouse Xiangqi'],
      ['game-meta-card__headline', '1 day • Casual'],
      ['game-meta-card__subline', 'Playing right now'],
    ]);
  });

  it('drops the empty time-control line when there are no segments', () => {
    const card = createGameMetaCard({ headline: [], variantName: 'Xiangqi' });
    expect(card.el.querySelector('.game-meta-card__title')?.textContent).toBe('Xiangqi');
    expect(card.el.querySelector('.game-meta-card__headline')).toBeNull();
  });

  it('keeps a headline link (a broadcast event) on the line under the variant', () => {
    const card = createGameMetaCard({
      headline: ['WXF Open'],
      headlineHref: '/broadcast/xiangqi/wxf',
      variantName: 'Xiangqi',
    });
    const link = card.el.querySelector<HTMLAnchorElement>(
      '.game-meta-card__headline a.game-meta-card__headline-link',
    );
    expect(link?.getAttribute('href')).toBe('/broadcast/xiangqi/wxf');
    expect(card.el.querySelector('.game-meta-card__title')?.textContent).toBe('Xiangqi');
  });

  it('makes the headline the title when there is no variant name', () => {
    const card = createGameMetaCard({ headline: ['Analysis board'] });
    expect(card.el.querySelector('.game-meta-card__title')?.textContent).toBe('Analysis board');
    expect(card.el.querySelector('.game-meta-card__headline')).toBeNull();
  });
});

describe('game meta card players', () => {
  it('puts the full name on the clipped element, including after players update', () => {
    const card = createGameMetaCard({
      headline: [],
      players: [{ color: 'black', name: 'Misty level 7', isEngine: true, score: '1' }],
    });
    const fullName = 'MistyThreeKingdomsBanqi level 7';
    card.setPlayers([{ color: 'black', name: fullName, isEngine: true, score: '1' }]);
    const name = card.el.querySelector<HTMLElement>('.game-meta-card__name');
    expect(name?.textContent).toBe(fullName);
    expect(name?.title).toBe(fullName);
    expect(card.el.querySelector('.game-meta-card__bot')).not.toBeNull();
    expect(card.el.querySelector('.game-meta-card__score')?.textContent).toBe('1');
  });
  it('draws a disc per player, and none for a game whose seats have no colour', () => {
    const coloured = createGameMetaCard({
      headline: [],
      variantName: 'Xiangqi',
      players: [
        { color: 'red', name: 'A' },
        { color: 'black', name: 'B' },
      ],
    });
    expect(coloured.el.querySelectorAll('.game-meta-card__disc').length).toBe(2);
    const mahjong = createGameMetaCard({
      headline: [],
      variantName: 'Xiangqi Mahjong',
      players: [
        { color: 'east', noDisc: true, name: 'You' },
        { color: 'west', noDisc: true, name: 'Bot' },
      ],
    });
    expect(mahjong.el.querySelectorAll('.game-meta-card__disc').length).toBe(0);
    expect(mahjong.el.querySelectorAll('.game-meta-card__name').length).toBe(2);
  });

  it('reads the seat colour to screen readers only, beside a disc', () => {
    // The disc is aria-hidden; the visible name ("Guest") no longer says the
    // colour, so the colour word rides in a visually hidden span after it.
    const card = createGameMetaCard({
      headline: [],
      variantName: 'Jieqi',
      players: [{ color: 'red', name: 'Guest', colorLabel: 'Red' }],
    });
    expect(card.el.querySelector('.game-meta-card__name')?.textContent).toBe('Guest');
    expect(card.el.querySelector('.game-meta-card__disc')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
    expect(card.el.querySelector('.game-meta-card__seat-color')?.textContent).toBe(' (Red)');
    const noDisc = createGameMetaCard({
      headline: [],
      variantName: 'Mahjong',
      players: [{ color: 'east', noDisc: true, name: 'Guest (East)', colorLabel: 'East' }],
    });
    expect(noDisc.el.querySelector('.game-meta-card__seat-color')).toBeNull();
  });

  it('keeps the screen-reader colour out of the layout', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('src/review/game-meta-card.css', 'utf8');
    const rule = css.match(/\.game-meta-card__seat-color \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('position: absolute');
    expect(rule).toContain('clip-path: inset(50%)');
  });
});

// Go's scored result: the lead at the status weight, the totals muted behind a
// middle dot, and the komi working only as hover text.
describe('game meta card status detail', () => {
  it('appends the detail as a muted span and clears it with the status', () => {
    const card = createGameMetaCard({
      headline: ['5+3', 'Casual'],
      status: 'White wins by 38.5',
      statusDetail: '63.5 to 25',
      statusTitle: 'White wins by 38.5 points: Black 25, White 63.5 (56 + 7.5 komi)',
    });
    const status = card.el.querySelector<HTMLElement>('.game-meta-card__status');
    expect(status?.textContent).toBe('White wins by 38.5 · 63.5 to 25');
    expect(status?.querySelector('.game-meta-card__status-detail')?.textContent).toBe(
      '· 63.5 to 25',
    );
    expect(status?.title).toContain('7.5 komi');
    card.setStatus('Black wins by resignation');
    expect(status?.textContent).toBe('Black wins by resignation');
    expect(status?.querySelector('.game-meta-card__status-detail')).toBeNull();
    expect(status?.hasAttribute('title')).toBe(false);
  });
});
