// The seek card (/games, /correspondence) is a game card waiting for its second
// player: the poster above the board, its controls in the empty seat below it,
// so it has the game card's rows (seat, board, seat, one quiet line) and the
// same height beside one. The seat discs say the colours.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildSeekCard, fitStartBoardSvg, type SeekCardSeek, seekBoardSide } from './seek-card.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';

const seek: SeekCardSeek = {
  id: 'seek_1',
  gameSpecId: 'xiangqi',
  daysPerMove: 3,
  creatorName: 'Poster',
};

function accept(): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = 'Accept';
  return button;
}

function rows(card: HTMLElement): string[] {
  return [...card.children]
    .filter((el) => !el.classList.contains('current-game-open'))
    .map((el) =>
      el.classList.contains('current-game-seek-slot')
        ? 'slot'
        : el.classList.contains('is-empty-seat')
          ? 'waiting'
          : el.classList.contains('current-game-seat')
            ? 'poster'
            : el.classList.contains('current-game-board')
              ? 'board'
              : el.className,
    );
}

const disc = (row: Element | null | undefined) =>
  row?.querySelector<HTMLElement>('.current-game-seat-disc') ?? null;

describe('buildSeekCard', () => {
  it('puts the poster above the board and Accept in the empty seat below it', () => {
    for (const color of [undefined, 'first', 'second', 'random']) {
      const card = buildSeekCard(seek, { action: accept(), color, href: null });
      expect(rows(card)).toEqual([
        'poster',
        'board',
        'slot',
        'current-game-meta current-game-line',
      ]);
    }
    const card = buildSeekCard(seek, { action: accept(), href: null });
    const slot = card.querySelector('.current-game-seek-slot');
    expect(slot?.classList.contains('current-game-seat')).toBe(true);
    expect(slot?.querySelector('button.current-game-seek-action')?.textContent).toBe('Accept');
    expect(card.querySelector('.is-empty-seat, .current-game-seek-actions')).toBeNull();
  });

  it('gives Accept the disc of the side you would play and turns the board to it', () => {
    // The poster took Red: you play Black, at the bottom.
    const red = buildSeekCard(seek, { action: accept(), color: 'first', href: null });
    const slot = red.querySelector('.current-game-seek-slot');
    expect(disc(slot)?.classList.contains('seat-disc--black')).toBe(true);
    expect(disc(slot)?.getAttribute('aria-label')).toBe('Black');
    expect(disc(slot)?.nextElementSibling?.textContent).toBe('Accept');
    const poster = red.querySelector('.current-game-seat:not(.current-game-seek-slot)');
    expect(disc(poster)?.classList.contains('seat-disc--red')).toBe(true);
    expect(red.querySelector<HTMLElement>('.current-game-board')?.dataset.perspective).toBe(
      'second',
    );
    // The poster took Black: you play Red, and the board keeps Red at the bottom.
    const black = buildSeekCard(seek, { action: accept(), color: 'second', href: null });
    expect(disc(black.querySelector('.current-game-seek-slot'))?.className).toContain(
      'seat-disc--red',
    );
    expect(black.querySelector<HTMLElement>('.current-game-board')?.dataset.perspective).toBe(
      'first',
    );
    // Chess seats play white and black.
    const chess = buildSeekCard(
      { ...seek, gameSpecId: 'chess' },
      { action: accept(), color: 'second', href: null },
    );
    expect(disc(chess.querySelector('.current-game-seek-slot'))?.className).toContain(
      'seat-disc--white',
    );
  });

  it('marks random colours with a split disc on both seats and keeps the default board', () => {
    const card = buildSeekCard(seek, { action: accept(), color: 'random', href: null });
    const splits = card.querySelectorAll<HTMLElement>('.current-game-seek-random-disc');
    expect(splits).toHaveLength(2);
    for (const split of splits) {
      expect(split.title).toBe('Random colors');
      expect(split.getAttribute('aria-label')).toBe('Random colors');
      expect(split.getAttribute('role')).toBe('img');
      expect([...split.children].map((half) => half.className)).toEqual([
        'seat-disc seat-disc--red',
        'seat-disc seat-disc--black',
      ]);
    }
    expect(card.querySelector<HTMLElement>('.current-game-board')?.dataset.perspective).toBe(
      undefined,
    );
    expect(card.querySelector('.current-game-line')?.textContent).toBe('Xiangqi · 3 days per move');
  });

  it('draws no disc without a known side, and says the side in words where seats have no colour', () => {
    expect(buildSeekCard(seek, { action: accept(), href: null }).querySelector('.seat-disc')).toBe(
      null,
    );
    const mahjong = buildSeekCard(
      { ...seek, gameSpecId: 'xiangqi-mahjong' },
      { action: accept(), color: 'random', colorLabel: 'random colors', href: null },
    );
    expect(mahjong.querySelector('.seat-disc')).toBeNull();
    expect(mahjong.querySelector('.current-game-line')?.textContent).toMatch(/· random colors$/);
    // Where the discs say it, the line does not.
    const xiangqi = buildSeekCard(seek, {
      action: accept(),
      color: 'first',
      colorLabel: 'You play Black',
      href: null,
    });
    expect(xiangqi.querySelector('.current-game-line')?.textContent).toBe(
      'Xiangqi · 3 days per move',
    );
  });

  it('keeps the dashed waiting seat under the board when the card has no controls', () => {
    const card = buildSeekCard(seek, { color: 'first', href: '/correspondence' });
    expect(rows(card)).toEqual([
      'poster',
      'board',
      'waiting',
      'current-game-meta current-game-line',
    ]);
    expect(card.querySelector('.is-empty-seat')?.textContent).toBe('Waiting for an opponent');
    expect(disc(card.querySelector('.is-empty-seat'))?.className).toContain('seat-disc--black');
  });

  it('says variant and days per move in one line, Rated only when rated', () => {
    const line = (rated: boolean) =>
      buildSeekCard(
        { ...seek, rated },
        { action: accept(), color: 'random', details: ['expires in 2d'], href: null },
      ).querySelector('.current-game-line');
    expect(line(false)?.textContent).toBe('Xiangqi · 3 days per move · expires in 2d');
    expect(line(true)?.textContent).toBe('Xiangqi · 3 days per move · Rated · expires in 2d');
    expect(line(false)?.getAttribute('title')).toBe(line(false)?.textContent);
    expect(line(false)?.textContent).not.toMatch(/Casual|Open seek/);
    const card = buildSeekCard(seek, { action: accept(), href: null });
    expect(card.querySelectorAll('.current-game-meta')).toHaveLength(1);
    expect(card.querySelector('.current-game-kind, .current-game-chip')).toBeNull();
  });

  it('says one day per move in the singular', () => {
    const card = buildSeekCard({ ...seek, daysPerMove: 1 }, { href: null });
    expect(card.querySelector('.current-game-line')?.textContent).toBe('Xiangqi · 1 day per move');
  });

  it('leads the line with who your own seek waits for once controls take the seat', () => {
    const card = buildSeekCard(seek, {
      action: accept(),
      href: null,
      waiting: document.createTextNode('Link challenge'),
    });
    expect(card.querySelector('.current-game-line')?.textContent).toBe(
      'Link challenge · Xiangqi · 3 days per move',
    );
  });

  it('puts a notice and then the status line under the meta', () => {
    const notice = document.createElement('p');
    notice.className = 'notice';
    const status = document.createElement('p');
    status.className = 'status';
    const card = buildSeekCard(seek, { action: accept(), href: null, notice, status });
    expect(rows(card).slice(-3)).toEqual([
      'current-game-meta current-game-line',
      'notice',
      'status',
    ]);
  });

  it('redraws its start board when the board style changes', async () => {
    const card = buildSeekCard(seek, { action: accept(), href: null });
    document.body.append(card);
    const frame = async () => {
      for (let i = 0; i < 100; i++) {
        const el = card.querySelector('.current-game-start-board');
        if (el) return el;
        await new Promise((r) => setTimeout(r, 20));
      }
      return null;
    };
    const first = await frame();
    expect(first).not.toBeNull();
    window.dispatchEvent(new Event(xiangqiAppearanceChangedEvent));
    for (let i = 0; i < 100 && card.querySelector('.current-game-start-board') === first; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(card.querySelector('.current-game-start-board')).not.toBe(first);
    card.remove();
  });

  it('draws a standing host seek as an ordinary seek card with the photo and Founder beside the username', () => {
    const terms = {
      gameSpecId: 'xiangqi',
      daysPerMove: 2,
      creatorName: 'brianhliou-dev',
      creatorHandle: 'brianhliou-dev',
    } as const;
    const card = buildSeekCard(
      { ...terms, id: 'host-standing:xiangqi', isHostStanding: true },
      { action: accept(), color: 'random', href: '/challenge/host-standing%3Axiangqi' },
    );
    const plain = buildSeekCard(
      { ...terms, id: 'seek-1' },
      { action: accept(), color: 'random', href: '/challenge/seek-1' },
    );
    expect(card.classList.contains('is-seek')).toBe(true);
    expect(card.classList.contains('is-host-standing')).toBe(true);
    // No row of its own: the photo sits before the name in the seat row and
    // the badge after it.
    expect(card.querySelector('.current-game-host-row')).toBeNull();
    const who = card.querySelector('.current-game-seat-who');
    const link = who?.querySelector<HTMLAnchorElement>('a.current-game-seat-name');
    const photo = who?.querySelector<HTMLImageElement>('img.current-game-host-photo');
    expect(photo).not.toBeNull();
    expect(photo?.width).toBe(20);
    expect(photo?.alt).toBe('');
    expect(photo?.nextElementSibling).toBe(link);
    expect(card.querySelectorAll('img')).toHaveLength(1);
    expect(plain.querySelector('img')).toBeNull();
    // The username, as on every other seek, never the display name override.
    expect(link?.textContent).toBe('brianhliou-dev');
    expect(card.textContent).not.toContain('Brian H. Liou');
    expect(link?.getAttribute('href')).toBe('/@/brianhliou-dev');
    const badge = who?.querySelector<HTMLAnchorElement>('a.current-game-host-badge');
    expect(badge?.textContent).toBe('Founder');
    expect(badge?.getAttribute('href')).toBe('/about');
    expect(badge?.previousElementSibling).toBe(link);
    // Field by field the same card as an ordinary seek, the photo and badge
    // aside.
    const shape = (el: HTMLElement): string[] => [...el.children].map((child) => child.className);
    expect(shape(card)).toEqual(shape(plain));
    badge?.remove();
    photo?.remove();
    expect(card.querySelector('.current-game-seat')?.innerHTML).toBe(
      plain.querySelector('.current-game-seat')?.innerHTML,
    );
    expect(card.querySelector('.current-game-line')?.textContent).toBe(
      plain.querySelector('.current-game-line')?.textContent,
    );
  });

  it('greys a standing host seek this player cannot take: no way in, Accept disabled, the reason on the card', () => {
    const cases: Array<[SeekCardSeek['unavailableReason'], string]> = [
      [
        'player_limit_reached',
        'You already have 2 games going with brianhliou. Finish one to start another.',
      ],
      ['host_full', 'brianhliou has 30 games going, the most at once. Try again in a few days.'],
      [
        'host_spec_active',
        'You already have an active Xiangqi game with brianhliou. Finish it to start another.',
      ],
    ];
    for (const [unavailableReason, text] of cases) {
      let accepted = 0;
      const action = accept();
      action.addEventListener('click', () => {
        accepted += 1;
      });
      const card = buildSeekCard(
        {
          id: 'host-standing:xiangqi',
          gameSpecId: 'xiangqi',
          daysPerMove: 2,
          creatorName: 'brianhliou',
          creatorHandle: 'brianhliou',
          isHostStanding: true,
          unavailableReason,
        },
        { action, color: 'random', href: '/challenge/host-standing%3Axiangqi' },
      );
      document.body.append(card);
      expect(card.classList.contains('is-unavailable')).toBe(true);
      expect(card.getAttribute('aria-disabled')).toBe('true');
      // No card-wide link, and the caller's live Accept is not on the card.
      expect(card.querySelector('.current-game-open')).toBeNull();
      expect(card.contains(action)).toBe(false);
      const button = card.querySelector<HTMLButtonElement>('.current-game-seek-slot button');
      expect(button?.disabled).toBe(true);
      expect(button?.getAttribute('aria-disabled')).toBe('true');
      expect(button?.textContent).toBe('Accept');
      // The reason is text on the card, not a tooltip.
      expect(card.querySelector('.current-game-seek-unavailable')?.textContent).toBe(text);
      expect(button?.title ?? '').toBe('');
      expect(card.textContent).not.toContain('Brian H. Liou');
      // A click anywhere on it goes nowhere: not the name link, not the card.
      let reachedPage = 0;
      const onPage = () => {
        reachedPage += 1;
      };
      document.addEventListener('click', onPage);
      for (const target of [
        card,
        card.querySelector('a.current-game-seat-name'),
        card.querySelector('.current-game-board'),
      ]) {
        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        target?.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
      }
      document.removeEventListener('click', onPage);
      expect(reachedPage).toBe(0);
      expect(accepted).toBe(0);
      card.remove();
    }
  });

  it('leaves a seek with no reason as it was: Accept live, the card link in place', () => {
    const card = buildSeekCard(
      { ...seek, isHostStanding: true },
      { action: accept(), href: '/challenge/x' },
    );
    expect(card.classList.contains('is-unavailable')).toBe(false);
    expect(card.hasAttribute('aria-disabled')).toBe(false);
    expect(card.querySelector('.current-game-open')).not.toBeNull();
    expect(card.querySelector('.current-game-seek-unavailable')).toBeNull();
  });

  it('puts the time on a line of its own under the variant, keeping the terms one sentence', () => {
    const card = buildSeekCard(
      { ...seek, gameSpecId: 'three-kingdoms-banqi', rated: true },
      { action: accept(), color: 'random', details: ['expires in 2d'], href: null },
    );
    const line = card.querySelector('.current-game-line');
    expect(line?.querySelector('.current-game-seek-game')?.textContent).toBe(
      'Three Kingdoms Banqi',
    );
    expect(line?.querySelector('.current-game-seek-time')?.textContent).toBe(
      '3 days per move · Rated · expires in 2d',
    );
    expect(line?.querySelector('.current-game-seek-sep')?.getAttribute('aria-hidden')).toBe('true');
    expect(line?.textContent).toBe(
      'Three Kingdoms Banqi · 3 days per move · Rated · expires in 2d',
    );
  });

  it('draws a fog seek with random colours as the first seat sees its start, never a blank panel', async () => {
    for (const gameSpecId of ['dark-xiangqi', 'dark-chess']) {
      expect(seekBoardSide(gameSpecId, null)).toBe('first');
      const card = buildSeekCard(
        { ...seek, gameSpecId },
        { action: accept(), color: 'random', href: null },
      );
      document.body.append(card);
      let svg: SVGSVGElement | null = null;
      for (let i = 0; i < 150 && !svg; i++) {
        svg = card.querySelector('.current-game-start-board svg');
        if (!svg) await new Promise((r) => setTimeout(r, 20));
      }
      expect(svg, gameSpecId).not.toBeNull();
      card.remove();
    }
    // Open variants keep their default side; a picked side still wins.
    expect(seekBoardSide('xiangqi', null)).toBeUndefined();
    expect(seekBoardSide('jieqi', null)).toBeUndefined();
    expect(seekBoardSide('dark-xiangqi', 'second')).toBe('second');
  });

  it('lets the stylesheet size a start board whose svg carries an inline height', () => {
    const frame = document.createElement('div');
    frame.innerHTML =
      '<svg class="banqi-board" width="100%" style="height:auto;display:block" viewBox="0 0 10 10"></svg>';
    const svg = frame.querySelector('svg');
    fitStartBoardSvg(svg);
    expect(svg?.style.height).toBe('');
    expect(svg?.style.display).toBe('block');
    expect(svg?.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
  });
});

describe('seek card styles', () => {
  const css = readFileSync('src/current-games.css', 'utf8');
  const body = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const px = (rule: string, prop: string): number =>
    Number(rule.match(new RegExp(`${prop}:\\s*(-?\\d+)px`))?.[1] ?? Number.NaN);

  it('makes Accept and the other seat controls at least 40px tall', () => {
    expect(
      px(
        body('.current-game-card .current-game-seek-slot > .current-game-seek-action'),
        'min-height',
      ),
    ).toBeGreaterThanOrEqual(40);
    expect(
      px(body('.current-game-card .current-game-seek-slot .correspondence-ghost'), 'min-height'),
    ).toBeGreaterThanOrEqual(40);
    expect(px(body('.current-game-seek-accept'), 'min-height')).toBeGreaterThanOrEqual(40);
  });

  it('draws both seats of a seek with one disc size', () => {
    // The poster's disc sat at the default 12px against the slot's 18px.
    expect(css).not.toContain('.current-game-seek-slot > .current-game-seat-disc {');
    const seek = body('.current-game-card.is-seek .current-game-seat-disc');
    expect(px(seek, '--seat-disc-size')).toBeGreaterThan(
      px(body('\n.current-game-seat-disc'), '--seat-disc-size'),
    );
  });

  it('gives game and seek cards in Playing now and /correspondence one seat height that holds Accept', () => {
    const seat = body(
      ':is(.current-games-section[data-section="playing"], .correspondence-grid)\n  .current-game-card:is(.is-slim, .is-seek)\n  > .current-game-seat',
    );
    const action = body(
      ':is(.current-games-section[data-section="playing"], .correspondence-grid)\n  .current-game-card.is-seek\n  > .current-game-seek-slot\n  > .current-game-seek-action',
    );
    // A 40px button in the seat row, overhanging into the board's 6px margin.
    expect(px(seat, 'min-height') - 2 * px(action, 'margin-block')).toBeGreaterThanOrEqual(40);
    expect(-px(action, 'margin-block')).toBeLessThan(6);
  });

  it('gives standing host seeks the ordinary seek frame, a photo, a badge and a muted self-view', () => {
    // No tinted frame of their own (decided 2026-12-13).
    expect(css).not.toContain('.current-game-card.is-seek.is-host-standing');
    const photo = body('.current-game-host-photo');
    expect(photo).toContain('flex: none');
    expect(photo).toContain('border-radius: 50%');
    expect(px(photo, 'width')).toBe(20);
    expect(photo).not.toContain('--site-accent');
    expect(body('.current-game-host-badge')).toContain('border-radius: 999px');
    expect(body('.current-game-host-badge')).toContain('flex: none');
    // The badge link sits above the card's whole-card link (z-index 1).
    expect(body('a.current-game-host-badge')).toMatch(/z-index: 2/);
    expect(body('.current-game-card .current-game-seek-slot > .is-host-standing-mine')).toContain(
      'cursor: default',
    );
  });
});
