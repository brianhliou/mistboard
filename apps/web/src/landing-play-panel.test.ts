import { readFileSync } from 'node:fs';
import {
  FFQ_BANQI_LADDER,
  FFQ_BANQI_SPEC_ID,
  GAME_SPECS,
  gameSpecForId,
  isPublicGameSpec,
  RATED_TIME_CONTROLS,
} from '@mistboard/game';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { knownEngineIds, loadEngine } from '../../server/src/engine-registry.js';
import { FIRST_PARTY_BOT_PROFILES } from '../../server/src/first-party-bots.js';
import { THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES } from '../../server/src/three-kingdoms-banqi-engine.js';
import * as analytics from './analytics.js';
import { findArticle } from './articles-data.js';
import { setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { landingBotLadder } from './landing-bot-policy.js';
import {
  closeActiveLandingDialog,
  enabledLandingVariantGameSpecs,
  LOBBY_JOIN_ERROR_MS,
  setRoomNavigator,
} from './landing-play.js';
import {
  buildPlayPanel,
  HOME_DEFAULT_ROW_SPECS,
  HOME_GAME_ROWS,
  homeComputerRows,
  orderPanelSpecs,
  panelBotPaces,
  panelPersonPaces,
  playPanelEnabled,
  setPlayPanelArticleLookup,
} from './landing-play-panel.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import { openLobbySeekCount, withdrawLobbySeeks } from './lobby-seek-registry.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedAdmin, setResolvedSignedIn } from './signed-in-state.js';
import type { AuthUser } from './site-shell.js';
import { setThreeKingdomsBanqiEngineOptions } from './three-kingdoms-banqi-access.js';
import { ENGINE_OFFER_AFTER_MS } from './web-utils.js';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function row(board: HTMLElement, spec: string): HTMLElement {
  const el = board.querySelector<HTMLElement>(`.pp-row-bot[data-game-spec="${spec}"]`);
  if (!el) throw new Error(`no bot row for ${spec}`);
  return el;
}

/** Every game Play a person offers, in order: the row with All opened. */
function personGames(board: HTMLElement): string[] {
  const all = board.querySelector<HTMLButtonElement>('.ppn-all');
  if (all?.getAttribute('aria-expanded') === 'false') all.click();
  return [...board.querySelectorAll<HTMLElement>('.ppn-game[data-game-spec]')].map(
    (el) => el.dataset.gameSpec!,
  );
}

/** Shows a game large on Play a person and returns its name. */
function pickPersonGame(board: HTMLElement, spec: string): HTMLElement {
  if (!personGames(board).includes(spec)) throw new Error(`no person game ${spec}`);
  board.querySelector<HTMLButtonElement>(`.ppn-game[data-game-spec="${spec}"]`)!.click();
  return board.querySelector<HTMLElement>('.ppn-title .pp-name')!;
}

function stepValue(el: HTMLElement, which: 'level' | 'clock'): string {
  // The level a rung reads as: its second line when the engine has levels,
  // otherwise the engine name alone (the NNUE tag is not part of it).
  const value = el.querySelector(`.pp-step-${which} .pp-step-value`);
  const sub = value?.querySelector('.pp-step-sub')?.textContent;
  if (sub) return sub;
  return value?.querySelector('.pp-step-main')?.firstChild?.textContent ?? '';
}

function clickNext(el: HTMLElement, which: 'level' | 'clock', times = 1): void {
  for (let i = 0; i < times; i++) {
    el.querySelectorAll<HTMLButtonElement>(`.pp-step-${which} .pp-step-btn`)[1]!.click();
  }
}

// /api/live-stats reads are shared through a module cache; start each test cold.
// The homepage hands the panel its article lookup after first paint.
beforeAll(() => setPlayPanelArticleLookup(findArticle));
beforeEach(() => resetLiveStatsCacheForTests());

describe('homepage play panel', () => {
  it('offers launched FFQ to guests and waits for the runtime computer roster', () => {
    const spec = gameSpecForId(FFQ_BANQI_SPEC_ID);
    const original = spec.publicSurface;
    setResolvedAdmin(false);
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    try {
      for (const surface of ['hidden', 'casual'] as const) {
        spec.publicSurface = surface;
        setFFQBanqiEngineOptions([]);
        const board = buildPlayPanel('en', { hydrate: false });
        expect(personGames(board).includes('ffq-banqi')).toBe(surface === 'casual');
        // Before the roster answers the row is already there at full size,
        // but its Play cannot start a game the server has not confirmed.
        const pending = board.querySelector('.pp-row-bot[data-game-spec="ffq-banqi"]');
        expect(pending !== null).toBe(surface === 'casual');
        if (pending)
          expect(pending.querySelector<HTMLButtonElement>('.pp-act')?.disabled).toBe(true);
        setFFQBanqiEngineOptions(
          [1, 4].map((level) => ({
            id: `misty-ffq-banqi-level-${level}`,
            name: `Misty Level ${level}`,
            familyName: 'Misty',
            kind: 'container',
          })),
        );
        const loaded = buildPlayPanel('en', { hydrate: false });
        expect(loaded.querySelector('.pp-row-bot[data-game-spec="ffq-banqi"]') !== null).toBe(
          surface === 'casual',
        );
        if (surface === 'casual')
          expect(stepValue(row(loaded, FFQ_BANQI_SPEC_ID), 'level')).toBe('Level 4');
      }
    } finally {
      spec.publicSurface = original;
      setFFQBanqiEngineOptions([]);
      setResolvedAdmin(undefined);
    }
  });
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    sessionStorage.clear();
    setResolvedSignedIn(false);
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    setRatedModeEnabled(false);
    setThreeKingdomsBanqiEngineOptions([]);
    window.history.replaceState(null, '', '/');
  });

  it('opens on Play the computer with a row per bot-playable game', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    const tabs = [...board.querySelectorAll('.pp-tab')].map((el) => el.textContent);
    expect(tabs[0]).toBe('Play the computer');
    expect(tabs[1]).toContain('Play a person');
    expect(board.querySelector('.pp-tab.is-active')?.textContent).toBe('Play the computer');
    const specs = [...board.querySelectorAll<HTMLElement>('.pp-row-bot')].map(
      (el) => el.dataset.gameSpec,
    );
    expect(specs).toEqual(expect.arrayContaining(['xiangqi', 'jieqi', 'banqi']));
    expect(new Set(specs).size).toBe(specs.length);
  });

  it('leads both lists with the game this browser last played', () => {
    const specsOf = (board: HTMLElement, selector: string) =>
      [...board.querySelectorAll<HTMLElement>(selector)].map((el) => el.dataset.gameSpec);
    const fresh = buildPlayPanel('en', { hydrate: false });
    const people = personGames(fresh);
    const bots = specsOf(fresh, '.pp-row-bot');
    // The last bot game is on both lists, so one stored game moves both.
    const last = bots.at(-1);
    expect(bots.length).toBeGreaterThan(2);
    expect(people).toContain(last);
    window.localStorage.setItem('mistboard:last-played-variant', String(last));

    const returning = buildPlayPanel('en', { hydrate: false });
    expect(personGames(returning)).toEqual([last, ...people.filter((id) => id !== last)]);
    expect(specsOf(returning, '.pp-row-bot')).toEqual([last, ...bots.filter((id) => id !== last)]);
  });

  it('keeps the computer list in order when the last game has no bot', () => {
    const specsOf = (board: HTMLElement, selector: string) =>
      [...board.querySelectorAll<HTMLElement>(selector)].map((el) => el.dataset.gameSpec);
    const fresh = buildPlayPanel('en', { hydrate: false });
    const bots = specsOf(fresh, '.pp-row-bot');
    const noBot = specsOf(fresh, '.pp-person-rows .pp-tile').find((id) => !bots.includes(id));
    if (!noBot) return;
    window.localStorage.setItem('mistboard:last-played-variant', String(noBot));
    expect(specsOf(buildPlayPanel('en', { hydrate: false }), '.pp-row-bot')).toEqual(bots);
  });

  describe('eight game rows (decided 2026-12-11, reordered 2026-12-13)', () => {
    const botSpecs = (board: HTMLElement, visibleOnly = false): string[] =>
      [...board.querySelectorAll<HTMLElement>('.pp-row-bot')]
        .filter((el) => !visibleOnly || !el.hidden)
        .map((el) => el.dataset.gameSpec as string);
    const defaults = [
      'jieqi',
      'xiangqi',
      'gomoku',
      'go',
      'chinese-checkers',
      'jungle',
      'banqi',
      'ffq-banqi',
    ];

    // Every default on, as in production (the test build leaves some flags off).
    const offerDefaults = (): void => {
      for (const flag of [
        'XIANGQI',
        'GOMOKU',
        'GO',
        'CHINESE_CHECKERS',
        'XIANGQI_MAHJONG',
        'THREE_KINGDOMS_BANQI',
      ]) {
        vi.stubEnv(`VITE_${flag}_ENABLED`, 'true');
      }
    };

    it('names the eight defaults in order, all ids the registry knows', () => {
      expect(HOME_DEFAULT_ROW_SPECS).toEqual(defaults);
      expect(HOME_GAME_ROWS).toBe(8);
      for (const id of HOME_DEFAULT_ROW_SPECS) expect(gameSpecForId(id).id).toBe(id);
    });

    it('fills a skipped default from the next offered game and lists recent games first', () => {
      const offered = orderPanelSpecs([
        ...defaults.filter((id) => id !== 'gomoku'),
        'duck-xiangqi',
        'jungle-flip',
      ]);
      // Gomoku not offered: its row goes to the first offered non-default.
      expect(homeComputerRows(offered, [])).toEqual([
        'jieqi',
        'xiangqi',
        'go',
        'chinese-checkers',
        'jungle',
        'banqi',
        'ffq-banqi',
        orderPanelSpecs(['duck-xiangqi', 'jungle-flip'])[0],
      ]);
      // Recent first, most recent leading; an unoffered recent id is skipped
      // and a recent default is not listed twice.
      expect(homeComputerRows(offered, ['jungle-flip', 'gomoku', 'banqi'])).toEqual([
        'jungle-flip',
        'banqi',
        'jieqi',
        'xiangqi',
        'go',
        'chinese-checkers',
        'jungle',
        'ffq-banqi',
      ]);
      expect(homeComputerRows(['jieqi', 'banqi'], ['nope'])).toEqual(['jieqi', 'banqi']);
    });

    it('shows the eight defaults then All games on a first visit', () => {
      offerDefaults();
      setFFQBanqiEngineOptions(
        [1, 4].map((level) => ({
          id: `misty-ffq-banqi-level-${level}`,
          name: `Misty Level ${level}`,
          familyName: 'Misty',
          kind: 'container',
        })),
      );
      try {
        const board = buildPlayPanel('en', { hydrate: false });
        const offered = orderPanelSpecs(
          enabledLandingVariantGameSpecs('pvp', 'en').map((v) => v.gameSpecId),
        );
        const expected = homeComputerRows(
          offered.filter((id) => defaults.includes(id) || id !== 'ffq-banqi'),
          [],
        );
        expect(botSpecs(board)).toHaveLength(8);
        expect(botSpecs(board, true)).toHaveLength(8);
        // Each default the build offers holds its place.
        const shown = botSpecs(board);
        expect(shown.filter((id) => defaults.includes(id))).toEqual(
          defaults.filter((id) => shown.includes(id)),
        );
        expect(shown.slice(0, 3)).toEqual(expected.slice(0, 3));
        const view = board.querySelector('.pp-view-computer')!;
        const all = view.lastElementChild as HTMLButtonElement;
        expect(all.className).toBe('pp-all-games');
        expect(all.textContent).toBe('All games');
      } finally {
        setFFQBanqiEngineOptions([]);
      }
    });

    it('moves recently played games to the top, most recent first', () => {
      offerDefaults();
      const fresh = botSpecs(buildPlayPanel('en', { hydrate: false }));
      expect(fresh).toHaveLength(8);
      const tail = fresh.at(-1)!;
      window.localStorage.setItem(
        'mistboard:recent-played-variants',
        JSON.stringify([tail, 'banqi']),
      );
      const returning = botSpecs(buildPlayPanel('en', { hydrate: false }));
      expect(returning).toEqual(
        [tail, 'banqi', ...fresh.filter((id) => id !== tail && id !== 'banqi')].slice(0, 8),
      );
    });

    // #1461: Play again marks the last game's row instead of adding a row
    // above it that repeated the same game and pushed the eighth one off.
    describe('Play again on the last game row (#1461)', () => {
      const lastBotGame = (gameSpecId: string, botId: string, initialMs = 300_000) =>
        localStorage.setItem(
          'mistboard:last-bot-game',
          JSON.stringify({ gameSpecId, botId, timeControl: { initialMs, incrementMs: 5_000 } }),
        );
      const againRows = (board: HTMLElement) =>
        [...board.querySelectorAll<HTMLElement>('.pp-row-again')].map((el) => el.dataset.gameSpec);

      // #1485: the top Chinese checkers level sizes its search by its clock, so it
      // plays 1+1 as the levels below it do.
      it('keeps 1+1 on the row when the top level is picked', () => {
        vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
        offerDefaults();
        localStorage.setItem(
          'mistboard:last-bot-game',
          JSON.stringify({
            gameSpecId: 'chinese-checkers',
            botId: 'chinese-checkers-level-6',
            timeControl: { initialMs: 60_000, incrementMs: 1_000 },
          }),
        );
        const board = buildPlayPanel('en', { hydrate: false });
        const checkers = row(board, 'chinese-checkers');
        expect([stepValue(checkers, 'level'), stepValue(checkers, 'clock')]).toEqual([
          'Level 6',
          '1+1',
        ]);
        clickNext(checkers, 'level');
        expect([stepValue(checkers, 'level'), stepValue(checkers, 'clock')]).toEqual([
          'Level 7',
          '1+1',
        ]);
        const stored = JSON.parse(localStorage.getItem('mistboard.playPanel.v1') ?? '{}');
        expect(stored.bots['chinese-checkers']).toEqual({
          botId: 'chinese-checkers-level-7',
          tc: '1m1',
        });
      });

      it('keeps all eight game rows and adds no row of its own', () => {
        offerDefaults();
        lastBotGame('jieqi', 'pikafish-jieqi-level-5');
        localStorage.setItem('mistboard:recent-played-variants', JSON.stringify(['jieqi']));
        const board = buildPlayPanel('en', { hydrate: false });
        expect(board.querySelector('.pp-features')?.childElementCount).toBe(0);
        expect(board.querySelector('.pp-feature')).toBeNull();
        expect(botSpecs(board)).toHaveLength(8);
        expect(botSpecs(board, true)).toHaveLength(8);
        expect(againRows(board)).toEqual(['jieqi']);
      });

      it('marks row one and opens its steppers on the last bot and pace, over the stored pick', () => {
        offerDefaults();
        localStorage.setItem(
          'mistboard.playPanel.v1',
          JSON.stringify({ bots: { jieqi: { botId: 'pikafish-level-2', tc: '10m5' } } }),
        );
        lastBotGame('jieqi', 'pikafish-jieqi-level-5');
        localStorage.setItem(
          'mistboard:recent-played-variants',
          JSON.stringify(['xiangqi', 'jieqi']),
        );
        const board = buildPlayPanel('en', { hydrate: false });
        const first = board.querySelector<HTMLElement>('.pp-row-bot')!;
        expect(first.dataset.gameSpec).toBe('jieqi');
        expect(first.classList.contains('pp-row-again')).toBe(true);
        const name = first.querySelector('.pp-name')!;
        expect(name.firstElementChild?.className).toBe('pp-kicker');
        expect(name.firstElementChild?.textContent).toBe('Play again');
        expect(name.querySelector('.pp-name-label')?.textContent).toBe('Jieqi');
        expect(first.querySelector('.pp-step-level .pp-step-main')?.textContent).toBe('Pikafish');
        expect(stepValue(first, 'level')).toBe('Level 5');
        expect(stepValue(first, 'clock')).toBe('5+5');
        // Only the last game's row is marked.
        expect(againRows(board)).toEqual(['jieqi']);
        // The stored pick is left as it was until the player steps the row.
        expect(JSON.parse(localStorage.getItem('mistboard.playPanel.v1')!).bots.jieqi).toEqual({
          botId: 'pikafish-level-2',
          tc: '10m5',
        });
      });

      it.each([
        ['zh-Hans', '再来一局'],
        ['zh-Hant', '再來一局'],
      ] as const)('says Play again in %s on the marked row', (locale, kicker) => {
        lastBotGame('jieqi', 'pikafish-jieqi-level-5');
        const board = buildPlayPanel(locale, { hydrate: false });
        expect(board.querySelector('.pp-row-again .pp-kicker')?.textContent).toBe(kicker);
      });

      it('puts the last game first even when the recent list does not name it', () => {
        expect(panelBotPaces('jungle-flip').ids).toContain('5m5');
        lastBotGame('jungle-flip', 'misty-jungle-flip-level-6');
        localStorage.setItem(
          'mistboard:recent-played-variants',
          JSON.stringify(['banqi', 'xiangqi']),
        );
        const board = buildPlayPanel('en', { hydrate: false });
        const specs = botSpecs(board, true);
        expect(specs.slice(0, 3)).toEqual(['jungle-flip', 'banqi', 'xiangqi']);
        expect(specs).toHaveLength(Math.min(HOME_GAME_ROWS, botSpecs(board).length));
        expect(againRows(board)).toEqual(['jungle-flip']);
        expect(stepValue(row(board, 'jungle-flip'), 'level')).toBe('Level 6');
        expect(stepValue(row(board, 'jungle-flip'), 'clock')).toBe('5+5');
      });

      it('marks nothing and keeps the usual order for a pace the panel no longer offers', () => {
        offerDefaults();
        const fresh = botSpecs(buildPlayPanel('en', { hydrate: false }));
        // 7+0 has no panel preset, so the last game cannot be started again as it was.
        localStorage.setItem(
          'mistboard:last-bot-game',
          JSON.stringify({
            gameSpecId: 'banqi',
            botId: 'misty-banqi-level-5',
            timeControl: { initialMs: 420_000, incrementMs: 0 },
          }),
        );
        const board = buildPlayPanel('en', { hydrate: false });
        expect(againRows(board)).toEqual([]);
        expect(board.querySelector('.pp-kicker')).toBeNull();
        expect(botSpecs(board)).toEqual(fresh);
        expect(botSpecs(board, true)).toHaveLength(8);
      });

      it('still gives a waiting player one of the eight rows', async () => {
        offerDefaults();
        vi.useFakeTimers();
        lastBotGame('jieqi', 'pikafish-jieqi-level-5');
        vi.stubGlobal(
          'fetch',
          vi.fn(async (input: string) =>
            input === '/api/lobby'
              ? Response.json({
                  requests: [
                    {
                      gameSpecId: 'xiangqi',
                      rated: false,
                      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
                      waitingMs: 14_000,
                    },
                  ],
                })
              : Response.json({}),
          ),
        );
        const board = buildPlayPanel('en');
        document.body.append(board);
        await vi.advanceTimersByTimeAsync(0);
        await flush();
        expect(board.querySelectorAll('.pp-features > .pp-feature-waiting')).toHaveLength(1);
        expect(botSpecs(board)).toHaveLength(8);
        const visible = botSpecs(board, true);
        expect(visible).toHaveLength(7);
        expect(visible).toEqual(botSpecs(board).slice(0, 7));
        expect(visible[0]).toBe('jieqi');
        expect(againRows(board)).toEqual(['jieqi']);
        board.remove();
        await vi.advanceTimersByTimeAsync(3_000);
      });

      it('reports Play again while the row shows the last game, and a row start once stepped', async () => {
        lastBotGame('jieqi', 'pikafish-jieqi-level-5');
        const fetchSpy = vi.fn(async () =>
          Response.json({ url: '/jieqi/room-1' }, { status: 201 }),
        );
        vi.stubGlobal('fetch', fetchSpy);
        const source = () =>
          JSON.parse(sessionStorage.getItem('mistboard.gameStartSource') ?? '{}').source;

        const board = buildPlayPanel('en', { hydrate: false });
        document.body.append(board);
        row(board, 'jieqi').querySelector<HTMLButtonElement>('.pp-act')!.click();
        await flush();
        expect(source()).toBe('panel-play-again');

        sessionStorage.clear();
        const stepped = buildPlayPanel('en', { hydrate: false });
        document.body.replaceChildren(stepped);
        const jieqi = row(stepped, 'jieqi');
        clickNext(jieqi, 'level');
        expect(stepValue(jieqi, 'level')).toBe('Level 6');
        jieqi.querySelector<HTMLButtonElement>('.pp-act')!.click();
        await flush();
        expect(source()).toBe('panel-bot');
        const bodies = (fetchSpy.mock.calls as unknown as [string, RequestInit][]).map(([, init]) =>
          JSON.parse(String(init.body)),
        );
        expect(bodies[0]).toMatchObject({ botId: 'pikafish-level-5', gameSpecId: 'jieqi' });
        expect(bodies[1]).toMatchObject({ botId: 'pikafish-level-6', gameSpecId: 'jieqi' });
      });
    });

    it.each([
      ['en', 'All games'],
      ['zh-Hans', '全部棋种'],
      ['zh-Hant', '全部棋種'],
    ] as const)('labels the All games row in %s', (locale, label) => {
      const board = buildPlayPanel(locale, { hydrate: false });
      expect(board.querySelector('.pp-all-games')?.textContent).toBe(label);
    });

    it('opens the Play a game window on every game from All games', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ requests: [] })),
      );
      const tracked = vi.spyOn(analytics, 'track');
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      board.querySelector<HTMLButtonElement>('.pp-all-games')!.click();
      const dialog = document.querySelector('.landing-setup-dialog');
      expect(dialog).not.toBeNull();
      expect(tracked).toHaveBeenCalledWith(
        'setup_dialog_opened',
        expect.objectContaining({ source: 'panel-all-games', mode: 'pve' }),
      );
      const tiles = [
        ...dialog!.querySelectorAll<HTMLElement>('.landing-variant-card[data-game-spec]'),
      ].map((el) => el.dataset.gameSpec);
      // More games than the panel lists, every panel row among them.
      expect(tiles.length).toBeGreaterThan(8);
      for (const id of botSpecs(board)) expect(tiles).toContain(id);
      closeActiveLandingDialog('dismissed');
      await flush();
      // A later test's spyOn would reuse this spy and its calls.
      tracked.mockRestore();
    });
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'links every game name on both tabs to its public rules in %s',
    (locale) => {
      for (const flag of ['XIANGQI', 'GOMOKU', 'XIANGQI_MAHJONG', 'THREE_KINGDOMS_BANQI']) {
        vi.stubEnv(`VITE_${flag}_ENABLED`, 'true');
      }
      const board = buildPlayPanel(locale, { hydrate: false });
      const prefix = locale === 'en' ? '' : `/${locale.toLowerCase()}`;
      const checkLink = (spec: string, link: HTMLElement | null): void => {
        const slug = spec === 'xiangqi-mahjong' ? 'xiangqi-mahjong-32' : spec;
        expect(link?.tagName, spec).toBe('A');
        expect(link?.getAttribute('href'), spec).toBe(`${prefix}/rules/${slug}`);
        expect(link?.getAttribute('target'), spec).toBeNull();
        expect(link?.textContent, spec).not.toBe('');
      };
      const rows = board.querySelectorAll<HTMLElement>('.pp-row-bot');
      expect(rows.length).toBeGreaterThan(5);
      for (const game of rows) checkLink(game.dataset.gameSpec!, game.querySelector('.pp-name'));
      const people = personGames(board);
      expect(people.length).toBeGreaterThan(5);
      for (const spec of people) checkLink(spec, pickPersonGame(board, spec));
    },
  );

  it.each(['draft', 'scheduled', 'missing'] as const)(
    'keeps a game name plain when its rules page is %s',
    (visibility) => {
      const article = findArticle('jieqi')!;
      const { slug, status, publishedAt } = article;
      if (visibility === 'draft') article.status = 'draft';
      if (visibility === 'scheduled') article.publishedAt = '2999-01-01';
      if (visibility === 'missing') article.slug = 'missing-jieqi-rules';
      vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
      try {
        const board = buildPlayPanel('en', { hydrate: false });
        for (const name of [
          row(board, 'jieqi').querySelector('.pp-name'),
          pickPersonGame(board, 'jieqi'),
        ]) {
          expect(name?.tagName).not.toBe('A');
          expect(name?.textContent).toContain('Jieqi');
        }
      } finally {
        Object.assign(article, { slug, status, publishedAt });
      }
    },
  );

  it('keeps bot, clock and person pace picks unchanged when a rules name is clicked', () => {
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const bot = row(board, 'xiangqi');
    clickNext(bot, 'level');
    clickNext(bot, 'clock');
    const level = stepValue(bot, 'level');
    const clock = stepValue(bot, 'clock');
    const clickName = (link: HTMLElement | null): void => {
      expect(link).not.toBeNull();
      link!.addEventListener('click', (event) => event.preventDefault(), { once: true });
      const stored = localStorage.getItem('mistboard.playPanel.v1');
      link!.click();
      expect(localStorage.getItem('mistboard.playPanel.v1')).toBe(stored);
    };
    clickName(bot.querySelector<HTMLElement>('a.pp-name'));
    expect(stepValue(bot, 'level')).toBe(level);
    expect(stepValue(bot, 'clock')).toBe(clock);
    board.querySelectorAll<HTMLButtonElement>('.pp-tab')[1]!.click();
    const pace = () => board.querySelector('.ppn-pace .pp-step-value')?.textContent;
    board.querySelectorAll<HTMLButtonElement>('.ppn-pace .pp-step-btn')[1]!.click();
    const picked = pace();
    clickName(pickPersonGame(board, 'xiangqi'));
    expect(pace()).toBe(picked);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(board.querySelector('.ppn-search-title')).toBeNull();
  });

  it('separates 44px phone rules and arrow targets without adding row height', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const phone = css.slice(css.indexOf('@media (max-width: 640px)'));
    const rule = (selector: string, source = phone): string =>
      source.match(
        new RegExp(`^\\s*${selector.replace(/[.>:]/g, '\\$&')} \\{([^}]*)\\}`, 'm'),
      )?.[1] ?? '';
    const px = (block: string, prop: string): number =>
      Number(block.match(new RegExp(`(?:^|\\s)${prop}: (-?[\\d.]+)px;`))?.[1] ?? 0);
    const target = rule('.pp-rules-link::before');
    expect(px(target, 'height')).toBeGreaterThanOrEqual(44);
    expect(target).toContain('position: absolute;');
    const arrow = phone.match(/@media \(pointer: coarse\) \{\s*\.pp-step-btn \{([^}]*)/)?.[1] ?? '';
    // Transparent borders enlarge the hit area; negative margins return all
    // that space so the existing row height is preserved.
    const border = px(arrow, 'border-block-width');
    expect(px(rule('.pp-step-btn', css), 'height') + 2 * border).toBeGreaterThanOrEqual(44);
    expect(px(arrow, 'margin-block')).toBe(-border);
    // The level arrows follow the engine text, under the clock column. The
    // clock's left arrow is now the closest arrow to the name horizontally.
    expect(rule('.pp-row-bot .pp-step-level .pp-step-value')).toContain('order: -1;');
    const arrowTouch = css.match(/@media \(pointer: coarse\) \{\s*\.pp-step-btn \{([^}]*)/)!;
    const sideBorder = Number(arrowTouch[1].match(/border-width: \d+px (\d+)px/)?.[1]);
    const gap =
      px(rule('.pp-row'), 'column-gap') +
      px(rule('.pp-row-bot > .pp-rules-link'), 'margin-right') -
      sideBorder;
    expect(gap).toBeGreaterThanOrEqual(4);
  });

  it('walks the xiangqi ladder to full-strength Pikafish and stops there', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const xiangqi = row(board, 'xiangqi');
    // A device with no bot history starts on the first-game rung (#365).
    expect(stepValue(xiangqi, 'level')).toBe('Level 2');
    clickNext(xiangqi, 'level', 12);
    expect(stepValue(xiangqi, 'level')).toBe('Pikafish');
    const [, harder] = xiangqi.querySelectorAll<HTMLButtonElement>('.pp-step-level .pp-step-btn');
    expect(harder?.disabled).toBe(true);
  });

  it('ends the jieqi ladder on AB-JChess', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    const jieqi = row(board, 'jieqi');
    // A device with no remembered jieqi bot starts on the newcomer level.
    expect(stepValue(jieqi, 'level')).toBe('Level 2');
    clickNext(jieqi, 'level', 6);
    expect(stepValue(jieqi, 'level')).toBe('Level 8');
    clickNext(jieqi, 'level', 12);
    expect(stepValue(jieqi, 'level')).toBe('AB-JChess');
  });

  it('already lists every live-roster bot variant at first paint unless explicitly exempted', async () => {
    vi.useFakeTimers();
    for (const flag of [
      'XIANGQI',
      'JIEQI',
      'BANQI',
      'DARK_XIANGQI',
      'JUNGLE',
      'JUNGLE_FLIP',
      'CHINESE_CHECKERS',
      'XIANGQI_MAHJONG',
      'GO',
      'GOMOKU',
      'THREE_KINGDOMS_BANQI',
      'FFQ_BANQI',
      'MAHJONG',
    ]) {
      vi.stubEnv(`VITE_${flag}_ENABLED`, 'true');
    }
    // Intentional homepage omissions: Fog games remain in the setup dialog.
    // Fanfanqi's runtime-only roster is in the fixture: its row paints pending
    // before the roster and must still be there, in place, after it.
    const excluded = ['dark-xiangqi', 'dark-chess'];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json(
          url === '/api/engines/playable'
            ? {
                banqiEngines: knownEngineIds().map((id) => ({ id })),
                jungleFlipEngines: knownEngineIds().map((id) => ({ id })),
                threeKingdomsBanqiEngines: THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES,
                ffqBanqiEngines: knownEngineIds()
                  .filter((id) => loadEngine(id).gameSpecId === 'ffq-banqi')
                  .map((id) => ({ id, name: id, familyName: 'Misty', kind: 'builtin' })),
              }
            : url === '/api/bots'
              ? {
                  bots: FIRST_PARTY_BOT_PROFILES.map((bot) => ({
                    id: bot.id,
                    playOptions: Object.keys(bot.engines).map((gameSpecId) => ({
                      gameSpecId,
                      playable: true,
                    })),
                  })),
                }
              : {},
        ),
      ),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    const firstPaintBots = [...board.querySelectorAll<HTMLElement>('.pp-row-bot')].map(
      (el) => el.dataset.gameSpec,
    );
    await vi.advanceTimersByTimeAsync(0);
    // The same bot identities used by /api/bots, independent of the web
    // picker's PvE predicate: a server bot omitted by the web must fail too.
    // Engine-only bots (TK) have no public bot profile. Include the server's
    // engine catalog too, or a profile omission hides the missing row again.
    const botSpecs = new Set([
      ...FIRST_PARTY_BOT_PROFILES.flatMap((bot) => Object.keys(bot.engines)),
      ...knownEngineIds().map((id) => loadEngine(id).gameSpecId),
    ]);
    const expected = GAME_SPECS.filter(
      (spec) =>
        spec.runtimeStatus === 'live' &&
        isPublicGameSpec(spec.id) &&
        !excluded.includes(spec.id) &&
        botSpecs.has(spec.id),
    ).map((spec) => spec.id);
    const bots = [...board.querySelectorAll<HTMLElement>('.pp-row-bot')].map(
      (el) => el.dataset.gameSpec,
    );
    // Eight rows (decided 2026-12-11); every other bot game is under All games.
    expect(bots).toEqual(homeComputerRows(orderPanelSpecs(expected), []));
    expect(bots).toHaveLength(Math.min(HOME_GAME_ROWS, expected.length));
    for (const spec of bots) {
      expect(firstPaintBots, `${spec} must already have a row before the live roster`).toContain(
        spec,
      );
    }
    // No row is added, dropped or moved once the rosters answer.
    expect(firstPaintBots).toEqual(bots);
    // A generic fallback row is not coverage if its bot does not play this
    // spec. In particular, TK cannot send Misty's public-profile botId.
    for (const spec of expected) {
      const ladder = landingBotLadder(spec, new Set(), new Set(knownEngineIds()));
      expect(ladder.length, `${spec} needs a homepage bot ladder`).toBeGreaterThan(0);
      for (const rung of ladder) {
        if (rung.botId) {
          expect(
            FIRST_PARTY_BOT_PROFILES.find((bot) => bot.id === rung.botId)?.engines[spec],
            `${spec}: ${rung.botId} must support the advertised variant`,
          ).toBeDefined();
        }
        if (rung.engineId) {
          expect(loadEngine(rung.engineId).gameSpecId).toBe(spec);
        }
      }
    }
    // Play a person offers every public game with a lobby; All counts them.
    const people = personGames(board);
    expect([...people].sort()).toEqual(
      enabledLandingVariantGameSpecs('pvp', 'en')
        .filter(
          (spec) =>
            isPublicGameSpec(spec.gameSpecId) &&
            !['dark-xiangqi', 'dark-chess'].includes(spec.gameSpecId),
        )
        .map((spec) => spec.gameSpecId as string)
        .sort(),
    );
    for (const spec of [
      ...excluded,
      ...GAME_SPECS.filter((spec) => !isPublicGameSpec(spec.id)).map((spec) => spec.id),
    ]) {
      expect(board.querySelector(`[data-game-spec="${spec}"]`)).toBeNull();
    }
    expect(people.slice(0, 3)).toEqual(['xiangqi', 'jieqi', 'gomoku']);
  });

  it('omits flag-off variants and hidden playtests from both tabs', () => {
    vi.stubEnv('DEV', false);
    for (const flag of ['XIANGQI', 'GOMOKU', 'XIANGQI_MAHJONG', 'THREE_KINGDOMS_BANQI']) {
      vi.stubEnv(`VITE_${flag}_ENABLED`, 'false');
    }
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    const board = buildPlayPanel('en', { hydrate: false });
    for (const spec of [
      'xiangqi',
      'gomoku',
      'xiangqi-mahjong',
      'three-kingdoms-banqi',
      'ffq-banqi',
    ]) {
      expect(board.querySelector(`[data-game-spec="${spec}"]`)).toBeNull();
    }
  });

  it.each(['true', 'false'])('offers TK on both tabs only with its launch flag on (%s)', (flag) => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', flag);
    setThreeKingdomsBanqiEngineOptions([
      {
        id: 'misty-three-kingdoms-banqi-level-1',
        name: 'Misty Level 1',
        familyName: 'Misty',
        kind: 'container',
      },
    ]);
    const board = buildPlayPanel('en', { hydrate: false });
    expect(board.querySelector('.pp-row-bot[data-game-spec="three-kingdoms-banqi"]') !== null).toBe(
      flag === 'true',
    );
    expect(personGames(board).includes('three-kingdoms-banqi')).toBe(flag === 'true');
  });

  it('names the TK tile TK Banqi and the game shown large in full', () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const board = buildPlayPanel('en', { hydrate: false });
    personGames(board);
    const tile = board.querySelector('.ppn-game[data-game-spec="three-kingdoms-banqi"]');
    expect(tile?.querySelector('.ppn-game-name')?.textContent).toBe('TK Banqi');
    // Shown large there is room for the whole name.
    expect(pickPersonGame(board, 'three-kingdoms-banqi').textContent).toBe('Three Kingdoms Banqi');
  });

  it.each(['true', 'false'])(
    'paints the static TK Levels 1-7 in its row only with the public flag (%s), before any engine response',
    (flag) => {
      vi.useFakeTimers();
      vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', flag);
      // TK is not a default row (2026-12-13); a browser that played it lists it first.
      localStorage.setItem(
        'mistboard:recent-played-variants',
        JSON.stringify(['three-kingdoms-banqi']),
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise<Response>(() => {})),
      );
      const board = buildPlayPanel('en');
      document.body.append(board);
      if (flag === 'false') {
        expect(
          board.querySelector('.pp-row-bot[data-game-spec="three-kingdoms-banqi"]'),
        ).toBeNull();
        return;
      }
      const tk = row(board, 'three-kingdoms-banqi');
      expect(tk.previousElementSibling).toBeNull();
      expect(stepValue(tk, 'level')).toBe('Level 4');
      expect(tk.querySelector('.pp-step-tag')).toBeNull();
      const easier = tk.querySelectorAll<HTMLButtonElement>('.pp-step-level .pp-step-btn')[0]!;
      for (let i = 0; i < 10; i++) easier.click();
      const levels = [stepValue(tk, 'level')];
      for (let i = 0; i < 6; i++) {
        clickNext(tk, 'level');
        levels.push(stepValue(tk, 'level'));
      }
      clickNext(tk, 'level');
      expect(levels).toEqual(Array.from({ length: 7 }, (_, i) => `Level ${i + 1}`));
      expect(stepValue(tk, 'level')).toBe('Level 7');
      expect(
        tk.querySelectorAll<HTMLButtonElement>('.pp-step-level .pp-step-btn')[1]!.disabled,
      ).toBe(true);
    },
  );

  it('hydrates the TK row at the top once played, defaults to Level 4, and starts the exact engine-only pick', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    localStorage.setItem(
      'mistboard:recent-played-variants',
      JSON.stringify(['three-kingdoms-banqi']),
    );
    const fetchSpy = vi.fn(async (url: string, _init?: RequestInit) =>
      Response.json(
        url === '/api/engines/playable'
          ? { threeKingdomsBanqiEngines: THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES }
          : url === '/api/rooms'
            ? { url: '/room/tk-level-5' }
            : {},
        { status: url === '/api/rooms' ? 201 : 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en');
    document.body.append(board);
    expect(stepValue(row(board, 'three-kingdoms-banqi'), 'level')).toBe('Level 4');
    await vi.advanceTimersByTimeAsync(0);
    const tk = row(board, 'three-kingdoms-banqi');
    expect(tk.previousElementSibling).toBeNull();
    expect(tk.querySelector('.pp-step-main')?.textContent).toBe('Misty');
    expect(stepValue(tk, 'level')).toBe('Level 4');
    expect(stepValue(tk, 'clock')).toBe('10+5');
    expect(panelBotPaces('three-kingdoms-banqi').ids).toEqual([
      '1m1',
      '3m2',
      '5m5',
      '10m5',
      '30m20',
    ]);
    clickNext(tk, 'level');
    tk.querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    const requests = () =>
      fetchSpy.mock.calls
        .filter(([url]) => url === '/api/rooms')
        .map(([, init]) => JSON.parse(String(init?.body)));
    expect(requests()).toEqual([
      {
        mode: 'pve',
        gameSpecId: 'three-kingdoms-banqi',
        engineId: 'misty-three-kingdoms-banqi-level-5',
        timeControl: { initialMs: 600_000, incrementMs: 5_000 },
        preferredColor: 'random',
        rated: false,
      },
    ]);
    const returning = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(row(returning, 'three-kingdoms-banqi'), 'level')).toBe('Level 5');
    expect(returning.querySelector<HTMLElement>('.pp-row-again')?.dataset.gameSpec).toBe(
      'three-kingdoms-banqi',
    );
    returning.querySelector<HTMLButtonElement>('.pp-row-again .pp-act')!.click();
    await flush();
    expect(requests()[1]).toEqual(requests()[0]);
    clickNext(row(returning, 'three-kingdoms-banqi'), 'level', 10);
    expect(stepValue(row(returning, 'three-kingdoms-banqi'), 'level')).toBe('Level 8');
    expect(row(returning, 'three-kingdoms-banqi').querySelector('.pp-step-tag')?.textContent).toBe(
      'NNUE',
    );
  });

  it.each(['no-net', 'no-binary', 'empty', 'missing', 'failed', 'unavailable'])(
    'replaces the static TK ladder only with an explicit live list (%s)',
    async (availability) => {
      vi.useFakeTimers();
      vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url !== '/api/engines/playable') return Response.json({});
          if (availability === 'failed') throw new Error('offline');
          if (availability === 'unavailable') return new Response(null, { status: 503 });
          if (availability === 'missing') return Response.json({});
          const tiers = THREE_KINGDOMS_BANQI_PLAYABLE_ENGINES;
          return Response.json({
            threeKingdomsBanqiEngines:
              availability === 'no-net'
                ? tiers.slice(0, 7)
                : availability === 'no-binary'
                  ? tiers.slice(0, 1)
                  : [],
          });
        }),
      );
      const board = buildPlayPanel('en');
      document.body.append(board);
      await vi.advanceTimersByTimeAsync(0);
      if (availability === 'empty') {
        expect(
          board.querySelector('.pp-row-bot[data-game-spec="three-kingdoms-banqi"]'),
        ).toBeNull();
      } else {
        const tk = row(board, 'three-kingdoms-banqi');
        clickNext(tk, 'level', 10);
        expect(stepValue(tk, 'level')).toBe(availability === 'no-binary' ? 'Level 1' : 'Level 7');
        expect(tk.querySelector('.pp-step-tag')).toBeNull();
      }
    },
  );

  // The Fanfanqi row used to be inserted when /api/engines/playable answered,
  // pushing every row below it on a slow connection. It now paints from the
  // start with Play disabled; the roster enables it, or drops the row when the
  // server lists no tier or cannot be reached.
  it.each(['listed', 'empty', 'failed'])(
    'paints the Fanfanqi bot row before the roster answers (%s)',
    async (availability) => {
      vi.useFakeTimers();
      vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
      setFFQBanqiEngineOptions([]);
      let answer: (() => void) | undefined;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url !== '/api/engines/playable') return Response.json({});
          await answered;
          if (availability === 'failed') throw new Error('offline');
          return Response.json({
            ffqBanqiEngines:
              availability === 'listed'
                ? FFQ_BANQI_LADDER.map((rung) => ({
                    id: rung.id,
                    name: `Misty Level ${rung.level}`,
                    familyName: 'Misty',
                    kind: 'builtin',
                  }))
                : [],
          });
        }),
      );
      try {
        const board = buildPlayPanel('en');
        document.body.append(board);
        await vi.advanceTimersByTimeAsync(0);
        const rowsBefore = board.querySelectorAll('.pp-row-bot').length;
        const pendingPlay = row(board, FFQ_BANQI_SPEC_ID).querySelector<HTMLButtonElement>(
          '.pp-act',
        );
        expect(pendingPlay?.disabled).toBe(true);
        answer?.();
        await vi.advanceTimersByTimeAsync(0);
        const ffq = board.querySelector('.pp-row-bot[data-game-spec="ffq-banqi"]');
        if (availability === 'listed') {
          expect(board.querySelectorAll('.pp-row-bot').length).toBe(rowsBefore);
          expect(ffq?.querySelector<HTMLButtonElement>('.pp-act')?.disabled).toBe(false);
        } else {
          expect(ffq).toBeNull();
        }
      } finally {
        setFFQBanqiEngineOptions([]);
      }
    },
  );

  it.each(['dark-xiangqi', 'dark-chess'])(
    'keeps %s off remembered and waiting-player hero rows',
    async (spec) => {
      vi.useFakeTimers();
      localStorage.setItem(
        'mistboard.playPanel.v1',
        JSON.stringify({ last: { gameSpecId: spec, botId: 'misty', tc: '10m5' } }),
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          if (input === '/api/lobby')
            return Response.json({
              requests: [
                {
                  gameSpecId: spec,
                  rated: false,
                  timeControl: { initialMs: 600_000, incrementMs: 5_000 },
                  createdAt: Date.now(),
                },
              ],
            });
          if (input === '/api/correspondence/seeks')
            return Response.json({
              seeks: [{ id: 'fog-seek', gameSpecId: spec, daysPerMove: 1, rated: false }],
            });
          return Response.json({ bots: [], engines: [], playing: 0, online: 0 });
        }),
      );
      const board = buildPlayPanel('en');
      document.body.append(board);
      await flush();
      expect(board.querySelector(`[data-game-spec="${spec}"]`)).toBeNull();
      expect(board.querySelector('.pp-row-again')).toBeNull();
      expect(board.querySelector('.pp-feature-waiting')).toBeNull();
      expect(board.querySelector<HTMLElement>('.pp-badge')?.hidden).toBe(true);
      board.remove();
      await vi.advanceTimersByTimeAsync(3_000);
    },
  );

  it('keeps the waiting row and its "taken" notice through a lobby refresh when the seek was just cancelled', async () => {
    vi.useFakeTimers();
    let listed = true;
    const deletes: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/lobby' && init?.method === 'POST') {
          // The seeker cancelled between the refresh and the click: the join
          // finds no seek and the server makes this browser a ticket instead.
          listed = false;
          return Response.json({ status: 'waiting', ticketId: 't-race', pollAfterMs: 1_000 });
        }
        if (url.startsWith('/api/lobby/') && init?.method === 'DELETE') {
          deletes.push(url);
          return new Response(null, { status: 204 });
        }
        if (url === '/api/lobby')
          return Response.json({
            requests: listed
              ? [
                  {
                    gameSpecId: 'jieqi',
                    rated: false,
                    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
                    createdAt: Date.now(),
                  },
                ]
              : [],
          });
        return Response.json({ bots: [], engines: [], playing: 0, online: 0 });
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    const join = () => board.querySelector<HTMLButtonElement>('.pp-feature-waiting .pp-act-join');
    expect(join()).not.toBeNull();

    // Click just before the 3 s refresh, so the refresh lands inside the notice.
    await vi.advanceTimersByTimeAsync(2_500);
    join()!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(join()?.textContent).toBe('Offer just taken, try another');
    expect(deletes).toEqual(['/api/lobby/t-race?how=offer_taken']);

    await vi.advanceTimersByTimeAsync(600); // the 3 s refresh: the seek is no longer listed
    expect(join()?.textContent).toBe('Offer just taken, try another');

    await vi.advanceTimersByTimeAsync(2_000); // notice read: the row redraws from fresh data
    expect(board.querySelector('.pp-feature-waiting')).toBeNull();
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  // #1415: the panel's join wrote its error to a detached status element, so
  // only the button's "Try again" showed and nothing said what had happened.
  it('shows the message of a failed join in the waiting row through a lobby refresh', async () => {
    vi.useFakeTimers();
    const tracked = vi.spyOn(analytics, 'track');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/lobby' && init?.method === 'POST')
          return Response.json({ error: 'boom' }, { status: 500 });
        if (url === '/api/lobby')
          return Response.json({
            requests: [
              {
                gameSpecId: 'jieqi',
                rated: false,
                timeControl: { initialMs: 600_000, incrementMs: 5_000 },
                createdAt: Date.now(),
              },
            ],
          });
        return Response.json({ bots: [], engines: [], playing: 0, online: 0 });
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    const error = () => board.querySelector<HTMLElement>('.pp-feature-waiting .pp-join-error');
    const join = () => board.querySelector<HTMLButtonElement>('.pp-feature-waiting .pp-act-join');
    expect(error()).toBeNull();

    await vi.advanceTimersByTimeAsync(2_500);
    join()!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(error()?.textContent).toBe('Could not join the lobby. Try again.');
    expect(error()?.closest('.pp-feature-text')).not.toBeNull();
    expect(tracked).toHaveBeenCalledWith(
      'lobby_join_failed',
      expect.objectContaining({
        reason: 'http',
        httpStatus: 500,
        stage: 'join',
        source: 'panel-waiting',
      }),
    );

    await vi.advanceTimersByTimeAsync(1_000); // the 3 s refresh lands inside the notice
    expect(error()?.textContent).toBe('Could not join the lobby. Try again.');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(join()?.textContent).toBe('Join');

    await vi.advanceTimersByTimeAsync(LOBBY_JOIN_ERROR_MS);
    expect(error()).toBeNull();
    expect(join()?.textContent).toBe('Join');
    tracked.mockRestore();
    board.remove();
    await withdrawLobbySeeks();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('walks Gomoku Levels 1-8, shows its icon and clock, and starts the chosen Rapfi level', async () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    const fetchSpy = vi.fn(async (_input: string, _init?: RequestInit) =>
      Response.json({ url: '/room/gomoku' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    const gomoku = row(board, 'gomoku');
    expect(gomoku.querySelector('[data-variant-marker-id="gomoku"]')).not.toBeNull();
    expect(stepValue(gomoku, 'clock')).toBe('10+5');
    for (let level = 1; level <= 8; level++) {
      expect(stepValue(gomoku, 'level')).toBe(`Level ${level}`);
      expect(gomoku.querySelector('.pp-step-main')?.textContent).toBe('Rapfi');
      if (level < 8) clickNext(gomoku, 'level');
    }
    expect(
      gomoku.querySelectorAll<HTMLButtonElement>('.pp-step-level .pp-step-btn')[1]?.disabled,
    ).toBe(true);
    gomoku.querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
      botId: 'rapfi-level-8',
      gameSpecId: 'gomoku',
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    });
  });

  it.each(['banqi', 'jungle-flip'])(
    'starts %s at Level 4, sends Level 5 and remembers it for Play again',
    async (spec) => {
      const fetchSpy = vi.fn(async (_input: string, _init?: RequestInit) =>
        Response.json({ url: '/room/level-5' }, { status: 201 }),
      );
      vi.stubGlobal('fetch', fetchSpy);
      const board = buildPlayPanel('en', { hydrate: false });
      const bot = row(board, spec);
      expect(bot.querySelector('.pp-step-main')?.textContent).toBe('Misty');
      expect(stepValue(bot, 'level')).toBe('Level 4');
      clickNext(bot, 'level');
      bot.querySelector<HTMLButtonElement>('.pp-act')!.click();
      await flush();
      const engineId = `misty-${spec}-level-5`;
      expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toMatchObject({
        botId: 'misty',
        gameSpecId: spec,
        engineId,
        mode: 'pve',
        rated: false,
      });
      expect(JSON.parse(localStorage.getItem('mistboard.playPanel.v1')!).bots[spec].botId).toBe(
        engineId,
      );
      expect(
        JSON.parse(localStorage.getItem('mistboard:setup:pve')!).engineIdByGameSpec[spec],
      ).toBe(engineId);
      expect(JSON.parse(localStorage.getItem('mistboard:last-bot-game')!).botId).toBe(engineId);
      const returning = buildPlayPanel('en', { hydrate: false });
      expect(stepValue(row(returning, spec), 'level')).toBe('Level 5');
      expect(returning.querySelector<HTMLElement>('.pp-row-again')?.dataset.gameSpec).toBe(spec);
      returning.querySelector<HTMLButtonElement>('.pp-row-again .pp-act')!.click();
      await flush();
      expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body)).engineId).toBe(engineId);
    },
  );

  it.each(['banqi', 'jungle-flip'])('maps an old %s stored Misty pick to Level 7', (spec) => {
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({ bots: { [spec]: { botId: 'misty', tc: '10m5' } } }),
    );
    const board = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(row(board, spec), 'level')).toBe('Level 7');
    clickNext(row(board, spec), 'level', 4);
    expect(stepValue(row(board, spec), 'level')).toBe('Level 7');
  });

  it.each(['banqi', 'jungle-flip'])(
    'offers NNUE %s L8 only after the runtime roster confirms it',
    async (spec) => {
      vi.useFakeTimers();
      const engineId = `misty-${spec}-level-8`;
      localStorage.setItem(
        'mistboard.playPanel.v1',
        JSON.stringify({ bots: { [spec]: { botId: engineId, tc: '10m5' } } }),
      );
      let available = true;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) =>
          Response.json(
            url === '/api/engines/playable'
              ? {
                  [spec === 'banqi' ? 'banqiEngines' : 'jungleFlipEngines']: available
                    ? [{ id: engineId }]
                    : [],
                }
              : {},
          ),
        ),
      );
      const board = buildPlayPanel('en');
      document.body.append(board);
      expect(stepValue(row(board, spec), 'level')).toBe('Level 4');
      await vi.advanceTimersByTimeAsync(0);
      expect(stepValue(row(board, spec), 'level')).toBe('Level 8');
      expect(row(board, spec).querySelector('.pp-step-tag')?.textContent).toBe('NNUE');
      board.remove();
      available = false;
      const noNet = buildPlayPanel('en');
      document.body.append(noNet);
      await vi.advanceTimersByTimeAsync(0);
      clickNext(row(noNet, spec), 'level', 12);
      expect(stepValue(row(noNet, spec), 'level')).toBe('Level 7');
      expect(row(noNet, spec).querySelector('.pp-step-tag')).toBeNull();
    },
  );

  it('puts the engine on top and the level with its NNUE tag under it', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    const xiangqi = row(board, 'xiangqi');
    const main = () =>
      xiangqi.querySelector('.pp-step-level .pp-step-main')?.firstChild?.textContent;
    const tag = () => xiangqi.querySelector('.pp-step-level .pp-step-tag')?.textContent ?? null;
    const sub = () => xiangqi.querySelector('.pp-step-level .pp-step-sub')?.textContent ?? null;
    expect([main(), tag(), sub()]).toEqual(['Fairy-Stockfish', null, 'Level 2']);
    clickNext(xiangqi, 'level', 6);
    expect([main(), tag(), sub()]).toEqual(['Fairy-Stockfish', 'NNUE', 'Level 8']);
    // The tag rides the second line, never the engine name's.
    expect(xiangqi.querySelector('.pp-step-level .pp-step-main .pp-step-tag')).toBeNull();
    expect(xiangqi.querySelector('.pp-step-level .pp-step-meta .pp-step-tag')).not.toBeNull();
    clickNext(xiangqi, 'level');
    expect([main(), tag(), sub()]).toEqual(['Pikafish', 'NNUE', null]);
    expect(xiangqi.querySelector('.pp-step-level .pp-step-main')?.textContent).toBe('Pikafish');
    const jieqi = row(board, 'jieqi');
    expect(jieqi.querySelector('.pp-step-level .pp-step-main')?.firstChild?.textContent).toBe(
      'Pikafish',
    );
    expect(jieqi.querySelector('.pp-step-level .pp-step-tag')).toBeNull();
    // No name is gold: gold in this panel means a person.
    expect(board.querySelector('.pp-step-level .is-named')).toBeNull();
  });

  it('sizes the marker with a rule that outranks the shared 24px seed thumb', () => {
    // The production bundle loads landing.css after this panel's CSS, so an
    // equal-specificity .pp-thumb lost to .landing-lobby-seed-thumb (24px) in
    // prod while dev, loading them the other way round, showed 40px.
    const panelCss = readFileSync('src/landing-play-panel.css', 'utf8');
    const landingCss = readFileSync('src/landing.css', 'utf8');
    expect(landingCss).toMatch(/^\.landing-lobby-seed-thumb \{[^}]*width: 24px/m);
    expect(panelCss).toMatch(/^\.pp-board \.pp-thumb \{[^}]*width: var\(--pp-icon\)/m);
    expect(panelCss).not.toMatch(/^\.pp-thumb \{/m);
  });

  it('reserves eight game rows and All games on the shared card only in the three-column hero', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const desktop = css.match(/@media \(min-width: 1241px\) \{([\s\S]*?)^\}/m)?.[1] ?? '';
    expect(desktop).toMatch(new RegExp(`--pp-min-rows: ${HOME_GAME_ROWS + 1};`));
    expect(desktop).toMatch(/--pp-row-min: 44px;/);
    expect(desktop).toMatch(/--pp-card-border-width: 1px;/);
    expect(desktop).toMatch(
      /\.landing-demo \.pp-card \{[^}]*min-height: max\(\s*var\(--pp-person-height\),\s*calc\(\s*var\(--pp-min-rows\) \* var\(--pp-row-min\) \+ 2 \* var\(--pp-card-border-width\)\s*\)\s*\);[^}]*border-width: var\(--pp-card-border-width\);/,
    );
    // A Play again or waiting row is exactly a game row's height, and All
    // games is a row too, so the floor is filled to the pixel.
    expect(desktop).toMatch(
      /\.landing-demo \.pp-view-computer \.pp-feature \{[^}]*height: var\(--pp-row-min\);/,
    );
    expect(desktop).toMatch(
      /\.landing-demo \.pp-all-games \{[^}]*min-height: var\(--pp-row-min\);/,
    );
    expect(desktop).toMatch(
      /\.landing-demo \.pp-view-computer \.pp-row \{[^}]*flex: 1 0 auto;\s*min-height: var\(--pp-row-min\);\s*max-height: calc\(var\(--pp-row-min\) \+ 4px\);/,
    );
    // No minimum leaks into the two-column or stacked layouts.
    expect(css.replace(desktop, '')).not.toContain('--pp-min-rows');

    const board = buildPlayPanel('en', { hydrate: false });
    const card = board.querySelector('.pp-card')!;
    expect(card.contains(board.querySelector('.pp-view-computer'))).toBe(true);
    expect(card.contains(board.querySelector('.pp-view-person'))).toBe(true);
    board.querySelectorAll<HTMLButtonElement>('.pp-tab')[1]!.click();
    expect(board.querySelector('.pp-card')).toBe(card);
  });

  // #543: .pp-name clips its overflow, so a line box shorter than the font's
  // glyph box (Noto Sans 1.36, CJK fallback 1.45) cuts descenders.
  it('gives both name lines a line box tall enough for descenders', () => {
    const panelCss = readFileSync('src/landing-play-panel.css', 'utf8');
    for (const selector of ['.pp-name-label', '.pp-playing']) {
      const block = panelCss.match(
        new RegExp(`^${selector.replace('.', '\\.')} \\{([^}]*)\\}`, 'm'),
      )?.[1];
      const lineHeight = Number(block?.match(/line-height: ([\d.]+);/)?.[1]);
      expect(lineHeight, selector).toBeGreaterThanOrEqual(1.45);
    }
  });

  // A name with its "N playing" line was two 1.5 line boxes (40.5px) in a
  // 40px row. Rows never grow for a count: every row is tall enough for both.
  it('fits a playing count inside a row of the usual height', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const rule = (selector: string) =>
      css.match(new RegExp(`^${selector.replace(/[.>():]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ??
      '';
    const px = (block: string, prop: string) =>
      Number(block.match(new RegExp(`(?:^|\\s)${prop}: (-?[\\d.]+)(?:px)?;`))?.[1] ?? 0);
    const desktop = css.match(/@media \(min-width: 1241px\) \{([\s\S]*?)^\}/m)?.[1] ?? '';
    const rowMin = Number(desktop.match(/--pp-row-min: (\d+)px;/)?.[1]);
    const rowBorder = Number(rule('.pp-row').match(/border-bottom: (\d+)px/)?.[1]);
    const playing = rule('.pp-playing');
    const nameLines =
      px(rule('.pp-name'), 'font-size') * px(rule('.pp-name-label'), 'line-height') +
      px(playing, 'font-size') * px(playing, 'line-height');
    // No rule makes a counted row taller, and nothing overhangs the row.
    expect(css).not.toMatch(/:has\(\.pp-playing/);
    expect(desktop).not.toMatch(/margin-block: -/);
    // At least 3px clear above and below the two lines in the shortest row.
    expect(rowMin - rowBorder - nameLines).toBeGreaterThanOrEqual(6);
  });

  it('covers the bot list on the person tab instead of removing it', () => {
    // The bot list sets the panel's height for both tabs, so it must stay in
    // flow: [hidden] is display:none !important site-wide.
    const board = buildPlayPanel('en', { hydrate: false });
    const computer = board.querySelector<HTMLElement>('.pp-view-computer')!;
    const person = board.querySelector<HTMLElement>('.pp-view-person')!;
    const [computerTab, personTab] = board.querySelectorAll<HTMLButtonElement>('.pp-tab');
    personTab!.click();
    expect(computer.hidden).toBe(false);
    expect(computer.classList.contains('is-covered')).toBe(true);
    expect(computer.inert).toBe(true);
    expect(person.hidden).toBe(false);
    computerTab!.click();
    expect(computer.classList.contains('is-covered')).toBe(false);
    expect(computer.inert).toBe(false);
    expect(person.hidden).toBe(true);
  });

  it('offers KataGo above Misty in jungle once /api/bots says it is playable', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn(async (input: string, _init?: RequestInit) => {
      if (input === '/api/bots') {
        return Response.json({
          bots: [
            {
              id: 'misty',
              playOptions: [
                { gameSpecId: 'jungle', playable: true },
                { gameSpecId: 'jungle-flip', playable: true },
              ],
            },
            { id: 'katago', playOptions: [{ gameSpecId: 'jungle', playable: true }] },
          ],
        });
      }
      if (input === '/api/rooms') return Response.json({ url: '/jungle/room-1' }, { status: 201 });
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en');
    document.body.append(board);
    // Before the roster lands the row is the fixed Misty every box can serve.
    expect(row(board, 'jungle').querySelector('.pp-step-level.is-fixed')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    const jungle = row(board, 'jungle');
    expect(stepValue(jungle, 'level')).toBe('Level 7');
    expect(jungle.querySelector('.pp-step-level.is-fixed')).toBeNull();
    const [easier, stronger] = jungle.querySelectorAll<HTMLButtonElement>(
      '.pp-step-level .pp-step-btn',
    );
    expect(easier?.getAttribute('aria-label')).toBe('Easier opponent');
    expect(stronger?.getAttribute('aria-label')).toBe('Stronger opponent');
    expect(easier?.disabled).toBe(true);
    clickNext(jungle, 'level');
    expect(stepValue(jungle, 'level')).toBe('KataGo');
    expect(stronger?.disabled).toBe(true);
    // A ResNet, not an NNUE: the general net tag (Brian, 2026-10-04).
    expect(jungle.querySelector('.pp-step-level .pp-step-meta .pp-step-tag')?.textContent).toBe(
      'Neural net',
    );
    // Flip Jungle's classical ladder does not depend on the bot profile.
    expect(stepValue(row(board, 'jungle-flip'), 'level')).toBe('Level 4');

    jungle.querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    const create = fetchSpy.mock.calls.find(([url]) => url === '/api/rooms');
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({
      mode: 'pve',
      botId: 'katago',
      gameSpecId: 'jungle',
    });
    const stored = JSON.parse(localStorage.getItem('mistboard.playPanel.v1') ?? '{}');
    expect(stored.bots.jungle.botId).toBe('katago');
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('comes back to a remembered KataGo, and never offers it when the server cannot seat it', async () => {
    vi.useFakeTimers();
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({ bots: { jungle: { botId: 'katago', tc: '10m5' } } }),
    );
    let katagoPlayable = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        input === '/api/bots'
          ? Response.json({
              bots: [
                { id: 'misty', playOptions: [{ gameSpecId: 'jungle', playable: true }] },
                {
                  id: 'katago',
                  playOptions: [{ gameSpecId: 'jungle', playable: katagoPlayable }],
                },
              ],
            })
          : Response.json({}),
      ),
    );
    const remembered = buildPlayPanel('en');
    document.body.append(remembered);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(stepValue(row(remembered, 'jungle'), 'level')).toBe('KataGo');
    remembered.remove();

    katagoPlayable = false;
    const unplayable = buildPlayPanel('en');
    document.body.append(unplayable);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    const jungle = row(unplayable, 'jungle');
    expect(stepValue(jungle, 'level')).toBe('Level 7');
    expect(jungle.querySelector('.pp-step-level.is-fixed')).not.toBeNull();
    unplayable.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('starts a bot game only from Play, never from a stray row click', () => {
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const bot = row(board, 'xiangqi');
    bot.querySelector<HTMLElement>('.pp-name')!.click();
    bot.click();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never offers a fog bot a clock under a 5 s increment (#283)', () => {
    const fog = panelBotPaces('dark-chess');
    expect(fog.ids.length).toBeGreaterThan(0);
    expect(fog.ids).not.toContain('3m2');
    expect(fog.ids).not.toContain('1m1');
    expect(panelBotPaces('xiangqi').defaultId).toBe('10m5');
  });

  it('starts the chosen bot and clock in one click, labelled and remembered', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ url: '/xiangqi/room-1' }, { status: 201 }));
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const xiangqi = row(board, 'xiangqi');
    clickNext(xiangqi, 'level', 2);
    // Clock stepper: 10+5 is the slowest bot pace, so step down once.
    xiangqi.querySelectorAll<HTMLButtonElement>('.pp-step-clock .pp-step-btn')[0]!.click();
    xiangqi.querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();

    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/rooms');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      mode: 'pve',
      botId: 'fairy-stockfish-level-4',
      gameSpecId: 'xiangqi',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
    expect(JSON.parse(sessionStorage.getItem('mistboard.gameStartSource') ?? '{}').source).toBe(
      'panel-bot',
    );
    expect(JSON.parse(localStorage.getItem('mistboard:last-bot-game') ?? '{}')).toEqual({
      gameSpecId: 'xiangqi',
      botId: 'fairy-stockfish-level-4',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
  });

  // Brian, 2026-10-23: the row still named Duck Xiangqi against Fairy-Stockfish
  // Level 8 after a later game, because only this panel's own Play button wrote
  // its record. A game started from the setup dialog or a room's play again
  // writes the shared one, and the row follows it.
  it('offers Play again for a bot game started outside the panel', async () => {
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({
        last: { gameSpecId: 'duck-xiangqi', botId: 'fairy-stockfish-level-8', tc: '10m5' },
      }),
    );
    // The setup dialog names the jieqi levels by engine id.
    localStorage.setItem(
      'mistboard:last-bot-game',
      JSON.stringify({
        gameSpecId: 'jieqi',
        botId: 'pikafish-jieqi-level-5',
        timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      }),
    );
    const fetchSpy = vi.fn(async () => Response.json({ url: '/jieqi/room-1' }, { status: 201 }));
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const again = board.querySelectorAll<HTMLElement>('.pp-row-again');
    expect(again).toHaveLength(1);
    expect(again[0]!.dataset.gameSpec).toBe('jieqi');
    expect(again[0]!.querySelector('.pp-step-level .pp-step-main')?.textContent).toBe('Pikafish');
    expect(stepValue(again[0]!, 'level')).toBe('Level 5');
    expect(stepValue(again[0]!, 'clock')).toBe('5+5');

    again[0]!.querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      mode: 'pve',
      botId: 'pikafish-level-5',
      gameSpecId: 'jieqi',
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    });
    expect(JSON.parse(sessionStorage.getItem('mistboard.gameStartSource') ?? '{}').source).toBe(
      'panel-play-again',
    );
  });

  it('offers no Play again for a last game at a pace the panel has no preset for', () => {
    localStorage.setItem(
      'mistboard:last-bot-game',
      JSON.stringify({
        gameSpecId: 'xiangqi',
        botId: 'fairy-stockfish-level-4',
        timeControl: { initialMs: 420_000, incrementMs: 0 },
      }),
    );
    const board = buildPlayPanel('en', { hydrate: false });
    expect(board.querySelector('.pp-row-again')).toBeNull();
  });

  it('marks the row of the panel-only last bot record kept before the shared one', () => {
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({
        last: { gameSpecId: 'jieqi', botId: 'pikafish-level-5', tc: '10m5' },
        bots: { jieqi: { botId: 'pikafish-level-3', tc: '5m5' } },
      }),
    );
    const board = buildPlayPanel('en', { hydrate: false });
    const again = board.querySelector<HTMLElement>('.pp-row-again');
    expect(again?.dataset.gameSpec).toBe('jieqi');
    expect(again?.querySelector('.pp-kicker')?.textContent).toBe('Play again');
    expect(stepValue(again!, 'level')).toBe('Level 5');
    expect(stepValue(again!, 'clock')).toBe('10+5');
  });

  it('#1194: the waiting row reports shown and accepted for casual jieqi and xiangqi only', async () => {
    vi.useFakeTimers();
    const tracked = vi.spyOn(analytics, 'track');
    const tc = { initialMs: 600_000, incrementMs: 5_000 };
    let requests: Array<Record<string, unknown>> = [
      { gameSpecId: 'banqi', rated: false, timeControl: tc, waitingMs: 1_000 },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          return Response.json(
            { status: 'matched', ticketId: 'j1', url: '/room/jq_paired' },
            { status: 201 },
          );
        }
        if (input === '/api/lobby') return Response.json({ requests });
        return Response.json({});
      }),
    );
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const shown = () => tracked.mock.calls.filter(([name]) => name === 'lobby_seek_prompt_shown');
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    // A casual banqi seek gets the row, not the prompt events.
    expect(board.querySelector('.pp-feature-waiting')?.textContent).toContain('Banqi');
    expect(shown()).toHaveLength(0);

    requests = [{ gameSpecId: 'jieqi', rated: true, timeControl: tc, waitingMs: 1_000 }];
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(shown()).toHaveLength(0);

    requests = [{ gameSpecId: 'jieqi', rated: false, timeControl: tc, waitingMs: 1_000 }];
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(board.querySelector('.pp-feature-waiting')?.textContent).toContain('10+5');
    // Once per variant and clock, however often the list refreshes.
    expect(shown()).toHaveLength(1);
    expect(shown()[0]?.[1]).toMatchObject({ surface: 'play-panel', gameSpecId: 'jieqi', ...tc });

    board.querySelector<HTMLButtonElement>('.pp-feature-waiting .pp-act')!.click();
    await flush();
    expect(navigate).toHaveBeenCalledWith('/room/jq_paired');
    expect(tracked).toHaveBeenCalledWith(
      'lobby_seek_prompt_accepted',
      expect.objectContaining({ surface: 'play-panel', gameSpecId: 'jieqi' }),
    );
    setRoomNavigator(null);
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('narrows rated to the rated clocks; days per move are rated where correspondence rates', () => {
    // Rated switch off: rated is live clocks only.
    const rated = panelPersonPaces('xiangqi', 'rated');
    // Custom rates too, in the class its estimated length falls in (#1398).
    const ratedIds = new Set<string>([...RATED_TIME_CONTROLS.map((tc) => tc.id), 'custom']);
    expect(rated.every((p) => p.kind === 'live' && ratedIds.has(p.id))).toBe(true);
    const casual = panelPersonPaces('xiangqi', 'casual');
    expect(casual.some((p) => p.kind === 'days')).toBe(true);
    // Every variant plays by correspondence since 2026-10-02.
    expect(panelPersonPaces('jieqi', 'casual').some((p) => p.kind === 'days')).toBe(true);
    // Rated switch off: no rated days anywhere.
    expect(panelPersonPaces('jieqi', 'rated').some((p) => p.kind === 'days')).toBe(false);
    // Rated switch on (2026-10-02): a correspondence-rated variant offers days in Rated
    // too, live clocks still narrowed to the rated ones.
    // Live rated on alone (rated correspondence held, the default): no rated days.
    setRatedModeEnabled(true);
    expect(panelPersonPaces('xiangqi', 'rated').some((p) => p.kind === 'days')).toBe(false);
    setRatedModeEnabled(true, true);
    const ratedOn = panelPersonPaces('xiangqi', 'rated');
    expect(ratedOn.filter((p) => p.kind === 'live').every((p) => ratedIds.has(p.id))).toBe(true);
    expect(ratedOn.some((p) => p.kind === 'days')).toBe(true);
    expect(panelPersonPaces('jieqi', 'rated').some((p) => p.kind === 'days')).toBe(true);
  });

  it('orders rows in canonical order', () => {
    expect(orderPanelSpecs(['fortress-xiangqi', 'banqi', 'crazyhouse-xiangqi', 'xiangqi'])).toEqual(
      ['xiangqi', 'banqi', 'crazyhouse-xiangqi', 'fortress-xiangqi'],
    );
  });

  it('ignores a play-count order cached by an earlier visit', () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({ order: ['jieqi', 'banqi', 'xiangqi', 'crazyhouse-xiangqi'] }),
    );
    const board = buildPlayPanel('en', { hydrate: false });
    const specs = [...board.querySelectorAll<HTMLElement>('.pp-row-bot')].map(
      (row) => row.dataset.gameSpec as string,
    );
    expect(specs.length).toBeGreaterThan(1);
    expect(specs.slice(0, 3)).toEqual(['jieqi', 'xiangqi', 'gomoku']);
  });

  // Prod, 2026-10-09: a guest's seek outlived the bot game the same tab
  // started, and the next joiner was seated in a room nobody entered.
  describe('an open seek', () => {
    type Call = { url: string; method: string; keepalive: boolean };
    const lobbyFetch = (opts: { post?: Promise<Response>; poll?: () => Response } = {}) => {
      const calls: Call[] = [];
      const fn = vi.fn(async (input: string, init?: RequestInit) => {
        calls.push({ url: input, method: init?.method ?? 'GET', keepalive: !!init?.keepalive });
        if (input === '/api/lobby' && init?.method === 'POST') {
          return (
            opts.post ??
            Response.json(
              { status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 },
              { status: 202 },
            )
          );
        }
        if (input === '/api/lobby/t1' && !init?.method && opts.poll) return opts.poll();
        if (input === '/api/rooms') return Response.json({ url: '/room/bot-1' }, { status: 201 });
        return Response.json({ ok: true });
      });
      vi.stubGlobal('fetch', fn);
      const index = (url: string, method: string): number =>
        calls.findIndex((c) => c.url === url && c.method === method);
      const deletes = (): Call[] => calls.filter((c) => c.method === 'DELETE');
      return { calls, index, deletes };
    };
    const settle = async (ms = 0): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
      await flush();
    };
    const seek = async (board: HTMLElement): Promise<void> => {
      board.querySelector<HTMLButtonElement>('.ppn-find')!.click();
      await settle();
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(async () => {
      closeActiveLandingDialog('dismissed');
      await withdrawLobbySeeks();
    });

    it('withdraws the seek before a bot row starts its game', async () => {
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);
      expect(board.querySelector('.ppn-search-title')).not.toBeNull();

      row(board, 'jieqi').querySelector<HTMLButtonElement>('.pp-act')!.click();
      await settle();

      const del = net.index('/api/lobby/t1', 'DELETE');
      expect(del).toBeGreaterThanOrEqual(0);
      expect(del).toBeLessThan(net.index('/api/rooms', 'POST'));
      expect(net.calls[del]?.keepalive).toBe(true);
      expect(board.querySelector('.ppn-search-title')).toBeNull();
      expect(openLobbySeekCount()).toBe(0);
    });

    it('withdraws the seek before Play again starts its game', async () => {
      localStorage.setItem(
        'mistboard.playPanel.v1',
        JSON.stringify({
          last: { gameSpecId: 'jieqi', botId: 'pikafish-level-5', tc: '10m5' },
          people: { xiangqi: '5m5' },
        }),
      );
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);

      board.querySelector<HTMLButtonElement>('.pp-row-again .pp-act')!.click();
      await settle();

      const del = net.index('/api/lobby/t1', 'DELETE');
      expect(del).toBeGreaterThanOrEqual(0);
      expect(del).toBeLessThan(net.index('/api/rooms', 'POST'));
    });

    it('deletes a ticket whose POST was still in flight when a bot game started', async () => {
      let answer!: (r: Response) => void;
      const post = new Promise<Response>((resolve) => {
        answer = resolve;
      });
      const net = lobbyFetch({ post });
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);
      row(board, 'jieqi').querySelector<HTMLButtonElement>('.pp-act')!.click();
      await settle();
      expect(net.index('/api/rooms', 'POST')).toBe(-1);

      answer(Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 }));
      await settle();

      const del = net.index('/api/lobby/t1', 'DELETE');
      expect(del).toBeGreaterThanOrEqual(0);
      expect(del).toBeLessThan(net.index('/api/rooms', 'POST'));
    });

    it('#1194: taking the bot offer ends the seek as bot_accepted before the bot game starts', async () => {
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      // Xiangqi and jieqi offer their own bot (bot-stand-in.test.ts).
      board.querySelector<HTMLButtonElement>('.ppn-game[data-game-spec="banqi"]')!.click();
      await seek(board);
      await settle(ENGINE_OFFER_AFTER_MS);
      board.querySelector<HTMLButtonElement>('[data-offer="computer"] .ppn-wait-act')!.click();
      // The search runs on until the computer game is really started.
      expect(net.deletes()).toEqual([]);
      expect(openLobbySeekCount()).toBe(1);
      document
        .querySelector<HTMLButtonElement>('.landing-setup-dialog .landing-setup-start')!
        .click();
      await settle();

      expect(net.deletes()).toEqual([
        { url: '/api/lobby/t1?how=bot_accepted', method: 'DELETE', keepalive: true },
      ]);
      expect(net.index('/api/lobby/t1?how=bot_accepted', 'DELETE')).toBeLessThan(
        net.index('/api/rooms', 'POST'),
      );
    });

    it('withdraws the seek with a keepalive DELETE when the page goes away', async () => {
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);

      window.dispatchEvent(new Event('pagehide'));
      await settle();

      expect(net.deletes()).toEqual([
        { url: '/api/lobby/t1?how=left', method: 'DELETE', keepalive: true },
      ]);
    });

    it('stops listening for pagehide once the seek is cancelled or matched', async () => {
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);
      board.querySelector<HTMLButtonElement>('.ppn-cancel')!.click();
      await settle();
      expect(net.deletes()).toHaveLength(1);
      window.dispatchEvent(new Event('pagehide'));
      await settle();
      expect(net.deletes()).toHaveLength(1);

      const matched = lobbyFetch({
        post: Promise.resolve(
          Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 1_000 }),
        ),
        poll: () => Response.json({ status: 'matched', ticketId: 't1', url: '/room/r1' }),
      });
      await seek(board);
      await settle(1_000);
      expect(matched.index('/api/lobby/t1', 'GET')).toBeGreaterThanOrEqual(0);
      window.dispatchEvent(new Event('pagehide'));
      await settle();
      expect(matched.deletes()).toEqual([]);
      expect(openLobbySeekCount()).toBe(0);
    });
  });

  it('is on by default; ?hero=lobby brings the old tabs back until ?hero=grid', () => {
    expect(playPanelEnabled('')).toBe(true);
    expect(playPanelEnabled('?hero=lobby')).toBe(false);
    expect(playPanelEnabled('')).toBe(false);
    expect(playPanelEnabled('?hero=grid')).toBe(true);
    expect(playPanelEnabled('')).toBe(true);
  });
});

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

/** The /account form's stand-in: one button that signs in as the real form
 *  does (the shared signed-in state first, then the form's success). */
function _stubSignInForm(
  _source: unknown,
  onAuth: (user: AuthUser) => void,
  onSession: (user: AuthUser) => void,
): HTMLElement {
  const form = document.createElement('div');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stub-sign-in';
  button.addEventListener('click', () => {
    const user = { id: 'user-inline', handle: 'inline' } as AuthUser;
    setResolvedSignedIn(true);
    onSession(user);
    onAuth(user);
  });
  form.append(button);
  return form;
}
