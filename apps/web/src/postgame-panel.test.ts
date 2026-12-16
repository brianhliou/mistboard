import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAppI18nDomains } from './i18n/catalog.js';
import { ladderStepArm, resetLadderStepArmForTests } from './ladder-step-split.js';
import {
  abortedGameActions,
  clearPostGameSheet,
  type PostGameActionsInput,
  postGameActions,
  renderGameResult,
  renderPostGameActions,
  resultScore,
  setRivalryScoreLoaderForTest,
} from './postgame-panel.js';
import type { RivalryScoreOnly } from './rivalry-link.js';

vi.mock('./analytics.js', () => ({
  track: vi.fn(),
  trackCorrespondenceSeekPosted: vi.fn(),
}));

function labels(box: HTMLElement): string[] {
  return [...box.children].map((child) => child.textContent ?? '');
}

describe('postGameActions', () => {
  // "Play again by correspondence" (#606) was removed on 2026-11-25: no finished
  // game offers it, after a live game between two accounts or a correspondence one.
  it.each(['pvp', 'correspondence'])(
    'offers no correspondence play-again after a finished %s game between two accounts',
    (mode) => {
      const rematch = document.createElement('button');
      rematch.textContent = 'Rematch';
      const seated = postGameActions({
        variant: 'xiangqi',
        mode,
        seated: true,
        rematch,
        reviewHref: '/game/room-1',
      });
      expect(labels(seated).slice(0, 2)).toEqual(['Rematch', 'Review game']);
      expect(labels(seated)).not.toContain('Play again by correspondence');
      expect(seated.querySelector('[data-correspondence-again]')).toBeNull();
      expect(seated.querySelector('.postgame-actions__correspondence')).toBeNull();
      expect(seated.textContent?.toLowerCase()).not.toContain('by correspondence');
    },
  );

  it('gives a spectator only the review', () => {
    const box = postGameActions({
      variant: 'xiangqi',
      mode: 'pve',
      seated: false,
      rematch: document.createElement('button'),
      reviewHref: '/game/x',
    });
    expect(labels(box)).toEqual(['Review game']);
  });

  // #618: a lone action rides in the phone room's bottom bar (live-review.css);
  // two or more, or a rematch offer block, keep the band.
  it('marks a lone action for the bar and leaves groups and rematch blocks alone', () => {
    const spectator = postGameActions({
      variant: 'xiangqi',
      mode: 'pvp',
      seated: false,
      rematch: null,
      reviewHref: '/game/x',
    });
    expect(spectator.classList.contains('postgame-actions--solo')).toBe(true);
    const seated = postGameActions({
      variant: 'xiangqi',
      mode: 'pvp',
      seated: true,
      rematch: null,
      reviewHref: '/game/x',
    });
    expect(seated.classList.contains('postgame-actions--solo')).toBe(false);
    const offer = document.createElement('div');
    offer.className = 'room-rematch';
    const offerOnly = postGameActions({
      variant: 'no-such-variant',
      mode: 'pvp',
      seated: true,
      rematch: offer,
      reviewHref: null,
    });
    expect(offerOnly.children).toHaveLength(1);
    expect(offerOnly.classList.contains('postgame-actions--solo')).toBe(false);
  });

  // #1235: Review game is second, the accent outline under the filled rematch.
  it('orders a seated bot game rematch, review, new game, then the friend invite', () => {
    const rematch = document.createElement('button');
    rematch.textContent = 'Rematch';
    const box = postGameActions({
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      rematch,
      reviewHref: '/game/x',
    });
    // A bot game's second action is "New game" (the dialog reopens on the same
    // bot), not "New opponent" (lichess's post-AI-game label).
    expect(labels(box)).toEqual(['Rematch', 'Review game', 'New game', 'Challenge a friend']);
    expect(rematch.classList.contains('postgame-actions__rematch')).toBe(true);
    const review = box.children[1] as HTMLAnchorElement;
    expect(review.classList.contains('postgame-actions__review')).toBe(true);
    expect(review.getAttribute('href')).toBe('/game/x');
    // Only the review link carries the outline class.
    expect(box.querySelectorAll('.postgame-actions__review')).toHaveLength(1);
    const newGame = box.children[2] as HTMLAnchorElement;
    expect(newGame.getAttribute('href')).toContain('play=computer');
    expect(newGame.classList.contains('postgame-actions__review')).toBe(false);
  });

  it('sends a PvP player to Find opponent, then offers the friend invite', () => {
    const box = postGameActions({
      variant: 'xiangqi',
      mode: 'pvp',
      seated: true,
      rematch: null,
      reviewHref: '/game/x',
    });
    // No rematch: Review game leads.
    expect(labels(box)).toEqual(['Review game', 'New opponent', 'Challenge a friend']);
    expect(box.children[0]?.classList.contains('postgame-actions__review')).toBe(true);
    expect((box.children[1] as HTMLAnchorElement).getAttribute('href')).toContain('play=lobby');
  });

  it('keeps the rest in order when there is no review link', () => {
    const rematch = document.createElement('button');
    rematch.textContent = 'Rematch';
    const box = postGameActions({
      variant: 'xiangqi',
      mode: 'pvp',
      seated: true,
      rematch,
      reviewHref: null,
    });
    expect(labels(box)).toEqual(['Rematch', 'New opponent', 'Challenge a friend']);
    expect(box.querySelector('.postgame-actions__review')).toBeNull();
  });

  it('drops New opponent for a variant the play dialog would not open', () => {
    const box = postGameActions({
      variant: 'no-such-variant',
      mode: 'pve',
      seated: true,
      rematch: null,
      reviewHref: '/game/x',
    });
    expect(labels(box)).toEqual(['Review game']);
  });
});

// #1432: the ladder step split. The test arm leads a win with a stronger rung
// above with "Challenge <next bot>" (filled) and puts the rematch under it as an
// outline; the control arm is the panel as it was.
describe('ladder step split (#1432)', () => {
  type Arm = 'control' | 'test';
  type Outcome = 'win-next-rung' | 'win-top-rung' | 'loss' | 'draw' | 'pvp';

  function pinArm(arm: Arm) {
    resetLadderStepArmForTests();
    ladderStepArm(() => (arm === 'test' ? 0.9 : 0.1));
  }

  afterEach(() => {
    resetLadderStepArmForTests();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  function button(className: string, text: string): HTMLButtonElement {
    const el = document.createElement('button');
    if (className) el.className = className;
    el.textContent = text;
    return el;
  }

  // What the room passes for each outcome: a win under the top rung brings the
  // next-bot button (and, signed in on a new rung, the unlock banner); a win on
  // the top rung only the banner; a loss or a draw neither; PvP neither.
  function input(outcome: Outcome, seated = true): PostGameActionsInput {
    const pve = outcome !== 'pvp';
    const banner =
      outcome === 'win-next-rung' || outcome === 'win-top-rung'
        ? Object.assign(document.createElement('div'), { className: 'postgame-bot-ladder' })
        : null;
    return {
      variant: 'xiangqi',
      mode: pve ? 'pve' : 'pvp',
      seated,
      rematch: button('primary', 'Rematch'),
      reviewHref: '/game/x',
      botLadderBanner: banner,
      nextBotChallenge:
        outcome === 'win-next-rung'
          ? button('postgame-actions__next-bot', 'Challenge Fairy-Stockfish Level 4')
          : null,
      guestSignInNote: null,
    };
  }

  const rows = (box: Element | null | undefined) =>
    [...(box?.children ?? [])].map((el) => el.className);

  function render(width: number, arm: Arm, outcome: Outcome) {
    pinArm(arm);
    const media = new EventTarget() as MediaQueryList;
    Object.defineProperty(media, 'matches', { value: width <= 600, writable: true });
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    renderPostGameActions(host, input(outcome));
    return host;
  }
  const desktopRows = (host: HTMLElement) => rows(host.querySelector(':scope > .postgame-actions'));
  const phoneRows = (host: HTMLElement) =>
    rows(host.querySelector('.postgame-sheet .postgame-actions'));

  const REMATCH = 'primary postgame-actions__rematch';

  describe('postGameActions', () => {
    it('leads a next-rung win with the challenge and puts the rematch under it in the test arm', () => {
      pinArm('test');
      const box = postGameActions(input('win-next-rung'));
      expect(labels(box).slice(1)).toEqual([
        'Challenge Fairy-Stockfish Level 4',
        'Rematch',
        'Review game',
        'New game',
        'Challenge a friend',
      ]);
      expect(rows(box).slice(0, 3)).toEqual([
        'postgame-bot-ladder',
        'postgame-actions__next-bot postgame-actions__next-bot--primary',
        `${REMATCH} postgame-actions__rematch--secondary`,
      ]);
    });

    it('keeps the control order: rematch, then the challenge', () => {
      pinArm('control');
      const box = postGameActions(input('win-next-rung'));
      expect(rows(box).slice(0, 3)).toEqual([
        'postgame-bot-ladder',
        REMATCH,
        'postgame-actions__next-bot',
      ]);
      expect(box.querySelector('[class*="--primary"], [class*="--secondary"]')).toBeNull();
    });

    it('leads with the challenge when there is no rematch', () => {
      pinArm('test');
      const box = postGameActions({ ...input('win-next-rung'), rematch: null });
      expect(rows(box).slice(0, 2)).toEqual([
        'postgame-bot-ladder',
        'postgame-actions__next-bot postgame-actions__next-bot--primary',
      ]);
      const bare = postGameActions({
        ...input('win-next-rung'),
        rematch: null,
        botLadderBanner: null,
      });
      expect(rows(bare)[0]).toBe('postgame-actions__next-bot postgame-actions__next-bot--primary');
    });

    it.each(['win-top-rung', 'loss', 'draw', 'pvp'] as const)(
      'renders a %s the same in both arms',
      (outcome) => {
        pinArm('control');
        const control = postGameActions(input(outcome)).outerHTML;
        pinArm('test');
        const test = postGameActions(input(outcome)).outerHTML;
        expect(test).toBe(control);
        expect(test).not.toContain('--secondary');
        expect(test).not.toContain('next-bot');
      },
    );

    it('gives a spectator only the review in the test arm', () => {
      pinArm('test');
      expect(labels(postGameActions(input('win-next-rung', false)))).toEqual(['Review game']);
    });
  });

  describe('renderPostGameActions', () => {
    it('keeps the desktop column as on main in the test arm (#1433)', () => {
      const host = render(1200, 'test', 'win-next-rung');
      expect(desktopRows(host)).toEqual(desktopRows(render(1200, 'control', 'win-next-rung')));
      expect(host.querySelector('.postgame-actions__next-bot, .postgame-bot-ladder')).toBeNull();
    });

    it('keeps the desktop column as on main in the control arm', () => {
      const host = render(1200, 'control', 'win-next-rung');
      expect(desktopRows(host)[0]).toBe(REMATCH);
      expect(host.querySelector('.postgame-actions__next-bot, .postgame-bot-ladder')).toBeNull();
    });

    it('puts the challenge above the rematch in the phone sheet in the test arm', () => {
      const host = render(390, 'test', 'win-next-rung');
      expect(phoneRows(host).slice(0, 4)).toEqual([
        'postgame-bot-ladder',
        'postgame-actions__next-bot postgame-actions__next-bot--primary',
        `${REMATCH} postgame-actions__rematch--secondary`,
        'postgame-actions__link postgame-actions__review',
      ]);
    });

    it('keeps the phone sheet order in the control arm', () => {
      const host = render(390, 'control', 'win-next-rung');
      expect(phoneRows(host).slice(0, 3)).toEqual([
        'postgame-bot-ladder',
        REMATCH,
        'postgame-actions__next-bot',
      ]);
    });

    it('drops the challenge on desktop and restores it first back on the phone', () => {
      const host = render(390, 'test', 'win-next-rung');
      const media = window.matchMedia('(max-width: 600px)');
      Object.defineProperty(media, 'matches', { value: false });
      media.dispatchEvent(new Event('change'));
      expect(desktopRows(host)[0]).toBe(REMATCH);
      expect(host.querySelector('.postgame-actions__next-bot')).toBeNull();
      Object.defineProperty(media, 'matches', { value: true });
      media.dispatchEvent(new Event('change'));
      expect(phoneRows(host).slice(0, 3)).toEqual([
        'postgame-bot-ladder',
        'postgame-actions__next-bot postgame-actions__next-bot--primary',
        `${REMATCH} postgame-actions__rematch--secondary`,
      ]);
    });

    it.each([
      [1200, 'win-top-rung'],
      [1200, 'loss'],
      [1200, 'draw'],
      [1200, 'pvp'],
      [390, 'win-top-rung'],
      [390, 'loss'],
      [390, 'draw'],
      [390, 'pvp'],
    ] as const)('renders a %ipx %s the same in both arms', (width, outcome) => {
      const control = render(width, 'control', outcome).innerHTML;
      const test = render(width, 'test', outcome).innerHTML;
      expect(test).toBe(control);
      expect(test).not.toContain('--secondary');
      expect(test).not.toContain('next-bot');
    });
  });
});

describe('abortedGameActions', () => {
  // A bot game that never started still leads back to the bot picker; a PvP
  // abort and a variant with no setup deep link offer nothing.
  it('offers only New game after an aborted bot game', () => {
    const box = abortedGameActions('xiangqi', 'pve');
    expect(box && labels(box)).toEqual(['New game']);
    expect(box?.querySelector('a')?.getAttribute('href')).toBe('/?play=computer&variant=xiangqi');
    expect(box?.classList.contains('postgame-actions--solo')).toBe(true);
    expect(abortedGameActions('xiangqi', 'pvp')).toBeNull();
    expect(abortedGameActions(undefined, 'pve')).toBeNull();
    expect(abortedGameActions('not-a-variant', 'pve')).toBeNull();
  });
});

describe('renderGameResult', () => {
  function tableFixture() {
    const console = document.createElement('section');
    console.className = 'game-console';
    const anchor = document.createElement('div');
    const result = document.createElement('div');
    result.dataset.gameResult = '';
    result.hidden = true;
    console.append(anchor, result);
    return { anchor, result };
  }

  it('fills and clears the result block', () => {
    const { anchor, result } = tableFixture();
    renderGameResult(anchor, { score: resultScore(1), summary: 'Checkmate • Black is victorious' });
    expect(result.hidden).toBe(false);
    expect(result.textContent).toBe('0-1Checkmate • Black is victorious');
    renderGameResult(anchor, null);
    expect(result.hidden).toBe(true);
    expect(result.textContent).toBe('');
  });

  describe('rivalry subtitle (#1428)', () => {
    beforeAll(async () => {
      await loadAppI18nDomains();
    });
    afterEach(() => setRivalryScoreLoaderForTest(null));

    const player = (handle: string, displayName: string) => ({
      handle,
      displayName,
      title: null,
      flair: null,
    });
    const score = (a: number, b: number, viewerSide: 'a' | 'b' | null): RivalryScoreOnly => ({
      players: [player('ana', 'Ana'), player('bo', 'Bo')],
      viewerSide,
      score: { a, b, draws: 0, total: a + b },
      firstGameAt: null,
      lastGameAt: null,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('reads "You lead Bo 13 : 9" as a link to the rivalry page', async () => {
      const calls: string[] = [];
      setRivalryScoreLoaderForTest(async (handle, other) => {
        calls.push(`${handle}/${other}`);
        return score(13, 9, 'a');
      });
      const { anchor, result } = tableFixture();
      const lines = {
        score: resultScore(0),
        summary: 'Checkmate • Red is victorious',
        rivalry: { handle: 'ana', other: 'bo' },
      };
      renderGameResult(anchor, lines);
      await settle();
      const link = result.querySelector<HTMLAnchorElement>('.game-result__rivalry');
      expect(link?.textContent).toBe('You lead Bo 13 : 9');
      expect(link?.getAttribute('href')).toBe('/@/ana/vs/bo?from=postgame');
      // A re-render of the same result keeps the line and reads the score once.
      renderGameResult(anchor, lines);
      await settle();
      expect(result.querySelectorAll('.game-result__rivalry')).toHaveLength(1);
      expect(calls).toEqual(['ana/bo']);
    });

    it('trails and levels from the viewer side', async () => {
      setRivalryScoreLoaderForTest(async () => score(4, 6, 'a'));
      const trail = tableFixture();
      renderGameResult(trail.anchor, {
        score: null,
        summary: 'x',
        rivalry: { handle: 'ana', other: 'bo' },
      });
      await settle();
      expect(trail.result.querySelector('.game-result__rivalry')?.textContent).toBe(
        'You trail Bo 4 : 6',
      );
    });

    it('adds nothing without a pair, for a non-player, on a failed read or a cleared result', async () => {
      setRivalryScoreLoaderForTest(async () => score(1, 0, null));
      const outsider = tableFixture();
      renderGameResult(outsider.anchor, {
        score: null,
        summary: 'x',
        rivalry: { handle: 'ana', other: 'bo' },
      });
      await settle();
      expect(outsider.result.querySelector('.game-result__rivalry')).toBeNull();

      setRivalryScoreLoaderForTest(async () => null);
      const failed = tableFixture();
      renderGameResult(failed.anchor, {
        score: null,
        summary: 'x',
        rivalry: { handle: 'ana', other: 'bo' },
      });
      await settle();
      expect(failed.result.querySelector('.game-result__rivalry')).toBeNull();

      setRivalryScoreLoaderForTest(async () => score(2, 1, 'a'));
      const cleared = tableFixture();
      renderGameResult(cleared.anchor, {
        score: null,
        summary: 'x',
        rivalry: { handle: 'ana', other: 'bo' },
      });
      renderGameResult(cleared.anchor, null);
      await settle();
      expect(cleared.result.querySelector('.game-result__rivalry')).toBeNull();

      const loader = vi.fn(async () => score(2, 1, 'a'));
      setRivalryScoreLoaderForTest(loader);
      const none = tableFixture();
      renderGameResult(none.anchor, { score: null, summary: 'x' });
      await settle();
      expect(loader).not.toHaveBeenCalled();
    });
  });

  it('scores draws and first-seat wins', () => {
    expect(resultScore(null)).toBe('½-½');
    expect(resultScore(0)).toBe('1-0');
  });
});

describe('post-game sheet without <dialog> support', () => {
  // Safari before 15.4 makes <dialog> an unknown element: no showModal, close
  // or open. Desktop syncs the sheet closed on every finished-game render, and
  // that close() threw "r.close is not a function" in live rooms.
  const names = ['show', 'showModal', 'close', 'open'] as const;
  const saved = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)] as const,
  );
  afterEach(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    }
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it.each([
    [1024, false],
    [390, true],
  ])('renders, re-renders and clears at %ipx without throwing', (width, phone) => {
    for (const name of names)
      delete (HTMLDialogElement.prototype as unknown as Record<string, unknown>)[name];
    const media = new EventTarget() as MediaQueryList;
    Object.defineProperty(media, 'matches', { value: width <= 600 });
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const host = document.createElement('div');
    document.body.append(host);
    const rematch = document.createElement('button');
    rematch.textContent = 'Rematch';
    const input = { variant: 'xiangqi', mode: 'pvp', seated: true, rematch, reviewHref: '/game/r' };

    expect(() => renderPostGameActions(host, input)).not.toThrow();
    const sheet = host.querySelector('dialog.postgame-sheet');
    expect(sheet?.hasAttribute('open')).toBe(phone);
    expect(() => renderPostGameActions(host, input)).not.toThrow();
    expect(() => clearPostGameSheet(host)).not.toThrow();
    expect(sheet?.hasAttribute('open')).toBe(false);
  });
});
