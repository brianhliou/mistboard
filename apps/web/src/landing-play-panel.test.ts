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
import type { CorrespondenceGame } from './correspondence-model.js';
import { setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import { setInlineSignInFormLoaderForTest } from './inline-sign-in.js';
import { landingBotLadder } from './landing-bot-policy.js';
import type { YourMoveFeed } from './landing-correspondence-moves.js';
import { CUSTOM_INCREMENT_STEPS_MS, CUSTOM_INITIAL_STEPS_MS } from './landing-pace-sliders.js';
import {
  closeActiveLandingDialog,
  enabledLandingVariantGameSpecs,
  LOBBY_JOIN_ERROR_MS,
  lobbyTakesCustomPace,
  setRoomNavigator,
} from './landing-play.js';
import {
  buildPlayPanel,
  CORR_CARD_MIN_READABLE_PX,
  gridColumnCount,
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

function row(board: HTMLElement, spec: string, kind: 'bot' | 'person' = 'bot'): HTMLElement {
  const selector = kind === 'bot' ? '.pp-row-bot' : '.pp-person-rows .pp-tile';
  const el = board.querySelector<HTMLElement>(`${selector}[data-game-spec="${spec}"]`);
  if (!el) throw new Error(`no ${kind} row for ${spec}`);
  return el;
}

function stepValue(el: HTMLElement, which: 'level' | 'clock'): string {
  // The level a rung reads as: its second line when the engine has levels,
  // otherwise the engine name alone (the NNUE tag is not part of it).
  const value = el.querySelector(`.pp-step-${which} .pp-step-value`);
  const sub = value?.querySelector('.pp-step-sub')?.textContent;
  if (sub) return sub;
  return value?.querySelector('.pp-step-main')?.firstChild?.textContent ?? '';
}

// The shared pace bar above the Play a person tiles.
function paceBar(board: HTMLElement): HTMLElement {
  const el = board.querySelector<HTMLElement>('.pp-view-person .pp-pace');
  if (!el) throw new Error('no pace bar');
  return el;
}

function tiles(board: HTMLElement): HTMLElement[] {
  return [...board.querySelectorAll<HTMLElement>('.pp-person-rows .pp-tile')];
}

function tileNote(tile: HTMLElement): string | null {
  return tile.querySelector('.pp-tile-meta')?.textContent ?? null;
}

function clickNext(el: HTMLElement, which: 'level' | 'clock', times = 1): void {
  for (let i = 0; i < times; i++) {
    el.querySelectorAll<HTMLButtonElement>(`.pp-step-${which} .pp-step-btn`)[1]!.click();
  }
}

// Signed in, Play a person opens on 3 days per move (#1058); a test of the live search picks 5+5 the
// way a returning visitor's saved pace does.
function rememberLivePace(): void {
  localStorage.setItem('mistboard.playPanel.v1', JSON.stringify({ personFamily: 'live' }));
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
        expect(board.querySelector('.pp-person-rows [data-game-spec="ffq-banqi"]') !== null).toBe(
          surface === 'casual',
        );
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
    const people = specsOf(fresh, '.pp-person-rows .pp-tile');
    const bots = specsOf(fresh, '.pp-row-bot');
    // The last bot game is on both lists, so one stored game moves both.
    const last = bots.at(-1);
    expect(bots.length).toBeGreaterThan(2);
    expect(people).toContain(last);
    window.localStorage.setItem('mistboard:last-played-variant', String(last));

    const returning = buildPlayPanel('en', { hydrate: false });
    expect(specsOf(returning, '.pp-person-rows .pp-tile')).toEqual([
      last,
      ...people.filter((id) => id !== last),
    ]);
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

      // #1484: the top Chinese checkers level takes about 2 s a move whatever the
      // clock says, so the server refuses it 1+1.
      it('takes a clock the picked level cannot play off the row', () => {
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
        const faster = () =>
          checkers.querySelector<HTMLButtonElement>('.pp-step-clock .pp-step-btn')!;
        expect([stepValue(checkers, 'level'), stepValue(checkers, 'clock')]).toEqual([
          'Level 6',
          '1+1',
        ]);
        clickNext(checkers, 'level');
        expect([stepValue(checkers, 'level'), stepValue(checkers, 'clock')]).toEqual([
          'Level 7',
          '3+2',
        ]);
        expect(faster().disabled).toBe(true);
        const stored = JSON.parse(localStorage.getItem('mistboard.playPanel.v1') ?? '{}');
        expect(stored.bots['chinese-checkers']).toEqual({
          botId: 'chinese-checkers-level-7',
          tc: '3m2',
        });
        // Back on Level 6 the row offers 1+1 again.
        checkers.querySelector<HTMLButtonElement>('.pp-step-level .pp-step-btn')!.click();
        expect(faster().disabled).toBe(false);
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

  it('opens the friend setup from Invite a friend on Play a person (#1436)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ requests: [] })),
    );
    const tracked = vi.spyOn(analytics, 'track');
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const invite = board.querySelector<HTMLButtonElement>('.pp-view-person .pp-invite-friend');
    expect(invite?.textContent).toBe('Invite a friend');
    invite!.click();
    expect(document.querySelector('.landing-setup-dialog')).not.toBeNull();
    expect(tracked).toHaveBeenCalledWith(
      'setup_dialog_opened',
      expect.objectContaining({ source: 'panel-invite-friend', mode: 'pvp' }),
    );
    closeActiveLandingDialog('dismissed');
    await flush();
    tracked.mockRestore();
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'links every game name on both tabs to its public rules in %s',
    (locale) => {
      for (const flag of ['XIANGQI', 'GOMOKU', 'XIANGQI_MAHJONG', 'THREE_KINGDOMS_BANQI']) {
        vi.stubEnv(`VITE_${flag}_ENABLED`, 'true');
      }
      const board = buildPlayPanel(locale, { hydrate: false });
      const prefix = locale === 'en' ? '' : `/${locale.toLowerCase()}`;
      for (const selector of ['.pp-row-bot', '.pp-person-rows .pp-tile']) {
        const rows = board.querySelectorAll<HTMLElement>(selector);
        expect(rows.length).toBeGreaterThan(5);
        for (const game of rows) {
          const spec = game.dataset.gameSpec!;
          const slug = spec === 'xiangqi-mahjong' ? 'xiangqi-mahjong-32' : spec;
          const link = game.querySelector<HTMLAnchorElement>('a.pp-name');
          expect(link?.getAttribute('href'), spec).toBe(`${prefix}/rules/${slug}`);
          expect(link?.getAttribute('target'), spec).toBeNull();
          expect(link?.textContent, spec).not.toBe('');
        }
      }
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
        for (const kind of ['bot', 'person'] as const) {
          const game = row(board, 'jieqi', kind);
          expect(game.querySelector('a.pp-name')).toBeNull();
          expect(game.querySelector('.pp-name')?.textContent).toContain('Jieqi');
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
    const clickName = (game: HTMLElement): void => {
      const link = game.querySelector<HTMLAnchorElement>('a.pp-name');
      expect(link).not.toBeNull();
      link!.addEventListener('click', (event) => event.preventDefault(), { once: true });
      const stored = localStorage.getItem('mistboard.playPanel.v1');
      link!.click();
      expect(localStorage.getItem('mistboard.playPanel.v1')).toBe(stored);
    };
    clickName(bot);
    expect(stepValue(bot, 'level')).toBe(level);
    expect(stepValue(bot, 'clock')).toBe(clock);
    board.querySelectorAll<HTMLButtonElement>('.pp-tab')[1]!.click();
    clickNext(paceBar(board), 'clock');
    const pace = stepValue(paceBar(board), 'clock');
    clickName(row(board, 'xiangqi', 'person'));
    expect(stepValue(paceBar(board), 'clock')).toBe(pace);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(board.querySelector<HTMLElement>('.pp-search')?.hidden).toBe(true);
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
    const people = tiles(board).map((el) => el.dataset.gameSpec);
    expect(people).toEqual(
      orderPanelSpecs(
        enabledLandingVariantGameSpecs('pvp', 'en')
          .filter(
            (spec) =>
              isPublicGameSpec(spec.gameSpecId) &&
              !['dark-xiangqi', 'dark-chess'].includes(spec.gameSpecId),
          )
          .map((spec) => spec.gameSpecId),
      ),
    );
    for (const spec of [
      ...excluded,
      ...GAME_SPECS.filter((spec) => !isPublicGameSpec(spec.id)).map((spec) => spec.id),
    ]) {
      expect(board.querySelector(`[data-game-spec="${spec}"]`)).toBeNull();
    }
    expect(people.at(-1)).toBe('gomoku');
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
    for (const selector of ['.pp-row-bot', '.pp-person-rows .pp-tile']) {
      expect(
        board.querySelector(`${selector}[data-game-spec="three-kingdoms-banqi"]`) !== null,
      ).toBe(flag === 'true');
    }
  });

  it('names the TK tile TK Banqi and keeps the full name as its title', () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    const board = buildPlayPanel('en', { hydrate: false });
    const name = row(board, 'three-kingdoms-banqi', 'person').querySelector('.pp-name');
    expect(name?.textContent).toBe('TK Banqi');
    expect(name?.getAttribute('title')).toBe('Three Kingdoms Banqi');
    const banqi = row(board, 'banqi', 'person').querySelector('.pp-name');
    expect(banqi?.getAttribute('title')).toBeNull();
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

  it('#1220: says the correspondence deadline once under open games, only when one can be joined', async () => {
    vi.useFakeTimers();
    const mountWith = async (seeks: Array<Record<string, unknown>>) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          if (input === '/api/correspondence/seeks') return Response.json({ seeks });
          if (input === '/api/lobby') return Response.json({ requests: [] });
          return Response.json({ bots: [], engines: [], playing: 0, online: 0 });
        }),
      );
      const board = buildPlayPanel('en');
      document.body.append(board);
      await flush();
      return board;
    };
    const other = {
      id: 'corr-1',
      gameSpecId: 'xiangqi',
      daysPerMove: 3,
      rated: false,
      creatorName: 'Erin',
      isMine: false,
    };
    const joinable = await mountWith([other, { ...other, id: 'corr-2', daysPerMove: 1 }]);
    expect(joinable.querySelectorAll('.pp-offers .pp-offer')).toHaveLength(2);
    const lines = joinable.querySelectorAll('.pp-offers-deadline');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.textContent).toBe(
      'Every move has a deadline. Miss one and you lose the game.',
    );
    expect(joinable.querySelector('.pp-offers .correspondence-deadline-notice')).toBeNull();
    joinable.remove();
    await vi.advanceTimersByTimeAsync(3_000);

    const ownOnly = await mountWith([{ ...other, isMine: true }]);
    expect(ownOnly.querySelectorAll('.pp-offers .pp-offer')).toHaveLength(1);
    expect(ownOnly.querySelector('.pp-offers-deadline')).toBeNull();
    ownOnly.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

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
      /\.landing-demo \.pp-card \{[^}]*min-height: calc\(\s*var\(--pp-min-rows\) \* var\(--pp-row-min\) \+ 2 \* var\(--pp-card-border-width\)\s*\);[^}]*border-width: var\(--pp-card-border-width\);/,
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

  // The stepper clips with an ellipsis: at 118px "3 days/move" read "3 days/…".
  // Its text needs 81px at 13.5px, the two 26px arrows with their 3px gaps
  // take 58 and the inner padding and rim 6, so the stepper is at least 145px.
  it('gives the shared pace stepper room for the whole days label', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const width = Number(css.match(/\.pp-pace \.pp-step-clock \{\s*flex: 0 0 (\d+)px;/)?.[1]);
    expect(width).toBeGreaterThanOrEqual(145);
  });

  // Play a person never scrolls (2026-10-27): the tiles share the height left
  // under the open games, so on desktop their grid flexes and its rows shrink.
  it('lets the tile grid give up height instead of scrolling on desktop', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const desktop = [...css.matchAll(/@media \(min-width: 641px\) \{([\s\S]*?)^\}/gm)]
      .map((m) => m[1])
      .join('\n');
    expect(desktop).toMatch(
      /\.pp-person-rows \{\s*flex: 1 1 auto;\s*min-height: 0;\s*grid-auto-rows: minmax\(min-content, 46px\);/,
    );
    expect(css).toMatch(
      /\.pp-offers,\n\.pp-person-rows \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
    );
    const phone = css.match(/@media \(max-width: 640px\) \{[\s\S]*$/)?.[0] ?? '';
    expect(phone).toMatch(
      /\.pp-offers,\n {2}\.pp-person-rows \{\s*grid-template-columns: minmax\(0, 1fr\);/,
    );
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

  it('only searches for a person from Find, never from a stray tile click', () => {
    const fetchSpy = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchSpy);
    const board = buildPlayPanel('en', { hydrate: false });
    document.body.append(board);
    const person = row(board, 'xiangqi', 'person');
    person.querySelector<HTMLElement>('.pp-name')!.click();
    person.click();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(board.querySelector<HTMLElement>('.pp-search')?.hidden).toBe(true);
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

  it('shows a waiting player on top and counts open games on the person tab', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === '/api/lobby') {
          return Response.json({
            requests: [
              {
                gameSpecId: 'xiangqi',
                rated: false,
                timeControl: { initialMs: 300_000, incrementMs: 5_000 },
                waitingMs: 14_000,
              },
            ],
          });
        }
        if (input === '/api/live-stats') return Response.json({ playingBySpec: { jieqi: 3 } });
        return Response.json({});
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    expect(board.querySelector('.pp-feature-waiting')?.textContent).toContain('Xiangqi');
    expect(board.querySelector('.pp-badge')?.textContent).toBe('1');
    expect(row(board, 'jieqi').querySelector('.pp-playing')?.textContent).toBe('3 playing');
    // Its own line under the label, so a long name cannot ellipsise it away.
    const jieqiName = row(board, 'jieqi').querySelector('.pp-name');
    expect(jieqiName?.querySelector('.pp-name-label')?.textContent).toBe('Jieqi');
    expect(jieqiName?.lastElementChild?.className).toBe('pp-playing');
    const person = row(board, 'xiangqi', 'person');
    expect(person.classList.contains('has-waiting')).toBe(true);
    expect(row(board, 'jieqi', 'person').classList.contains('has-waiting')).toBe(false);
    // The open game is a chip above the tiles.
    const chip = board.querySelector<HTMLElement>('.pp-offers .pp-offer');
    expect(chip?.dataset.gameSpec).toBe('xiangqi');
    expect(chip?.querySelector('.pp-tile-meta')?.textContent).toContain('5+5');
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('#1194: the waiting row reports shown and accepted for casual jieqi and xiangqi only', async () => {
    vi.useFakeTimers();
    rememberLivePace();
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

  it('does not offer you your own seek while you wait', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    const mine = {
      gameSpecId: 'xiangqi',
      rated: false,
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      waitingMs: 1_000,
    };
    let posted = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          posted = true;
          return Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 });
        }
        if (input === '/api/lobby') return Response.json({ requests: posted ? [mine] : [] });
        return Response.json({});
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    row(board, 'xiangqi', 'person').querySelector<HTMLButtonElement>('.pp-act')!.click();
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();

    expect(posted).toBe(true);
    expect(board.querySelector('.pp-offer')).toBeNull();
    expect(board.querySelector('.pp-feature-waiting')).toBeNull();
    expect(board.querySelector<HTMLElement>('.pp-badge')?.hidden).toBe(true);
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  // #1398: Custom is the last live step; it opens the two sliders, the tiles
  // seek at their clock, and an open game at a custom clock is a chip to join.
  it('offers Custom as the last live step where the lobby takes every clock', () => {
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
    const live = (spec: string) =>
      panelPersonPaces(spec as never, 'casual', true).filter((p) => p.kind === 'live');
    expect(live('xiangqi').at(-1)).toEqual({ kind: 'live', id: 'custom' });
    expect(live('jieqi').at(-1)).toEqual({ kind: 'live', id: 'custom' });
    expect(lobbyTakesCustomPace('xiangqi')).toBe(true);
    // Go offers every preset since 30+20 joined it.
    expect(lobbyTakesCustomPace('go')).toBe(true);
    // A Fog seek is a people game: no bot floor, so any clock (decided 2026-12-12).
    expect(lobbyTakesCustomPace('dark-chess')).toBe(true);
    expect(lobbyTakesCustomPace('dark-xiangqi')).toBe(true);
    // Xiangqi Mahjong plays two clocks and FFQ banqi keeps its own.
    expect(lobbyTakesCustomPace('xiangqi-mahjong')).toBe(false);
    expect(live('xiangqi-mahjong').some((p) => p.kind === 'live' && p.id === 'custom')).toBe(false);
    expect(lobbyTakesCustomPace(FFQ_BANQI_SPEC_ID)).toBe(false);
  });

  it('seeks at the sliders clock from the Custom step and badges only that exact clock', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    const seek = (initialMin: number, incSec: number) => ({
      gameSpecId: 'xiangqi',
      rated: false,
      timeControl: { initialMs: initialMin * 60_000, incrementMs: incSec * 1_000 },
      waitingMs: 4_000,
    });
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return Response.json({ status: 'waiting', ticketId: 't1', pollAfterMs: 60_000 });
        }
        if (input === '/api/lobby') return Response.json({ requests: [seek(8, 2)] });
        return Response.json({});
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    const custom = () => board.querySelector<HTMLElement>('.pp-view-person .pp-custom')!;
    expect(custom().hidden).toBe(true);
    for (let i = 0; i < 12 && stepValue(paceBar(board), 'clock') !== 'Custom'; i++) {
      clickNext(paceBar(board), 'clock');
    }
    expect(stepValue(paceBar(board), 'clock')).toBe('Custom');
    expect(custom().hidden).toBe(false);
    // The sliders open on the slowest clock, the step Custom sits beside.
    const xiangqi = () => row(board, 'xiangqi', 'person');
    expect(xiangqi().querySelector('.pp-act')?.getAttribute('aria-label')).toMatch(/ · 30\+20$/);
    expect(xiangqi().classList.contains('has-waiting')).toBe(false);
    const [m, sec] = custom().querySelectorAll<HTMLInputElement>('input[type="range"]');
    const slide = (minutes: number, seconds: number) => {
      m!.value = String(CUSTOM_INITIAL_STEPS_MS.indexOf(minutes * 60_000));
      m!.dispatchEvent(new Event('input', { bubbles: true }));
      sec!.value = String(CUSTOM_INCREMENT_STEPS_MS.indexOf(seconds * 1_000));
      sec!.dispatchEvent(new Event('input', { bubbles: true }));
    };
    slide(8, 3);
    expect(xiangqi().querySelector('.pp-act')?.getAttribute('aria-label')).toMatch(/ · 8\+3$/);
    // An open 8+2 is not this clock: no badge, but it is still a chip to join.
    expect(xiangqi().classList.contains('has-waiting')).toBe(false);
    slide(8, 2);
    expect(xiangqi().classList.contains('has-waiting')).toBe(true);
    slide(8, 3);
    xiangqi().querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    expect(posts.at(-1)).toMatchObject({
      gameSpecId: 'xiangqi',
      rated: false,
      timeControl: { initialMs: 480_000, incrementMs: 3_000 },
    });
    // The pick and its clock come back on this device.
    const again = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(paceBar(again), 'clock')).toBe('Custom');
    expect(
      row(again, 'xiangqi', 'person').querySelector('.pp-act')?.getAttribute('aria-label'),
    ).toMatch(/ · 8\+3$/);
    // Back to presets returns to the preset shown before Custom, or on a
    // panel that opened on Custom, to the default clock.
    again.querySelector<HTMLButtonElement>('.pp-custom .landing-pace-back')!.click();
    expect(stepValue(paceBar(again), 'clock')).toBe('5+5');
    expect(again.querySelector<HTMLElement>('.pp-custom')?.hidden).toBe(true);
    board.querySelector<HTMLButtonElement>('.pp-custom .landing-pace-back')!.click();
    expect(stepValue(paceBar(board), 'clock')).toBe('30+20');
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('lists an open game at a custom clock with its clock, and Join posts that clock', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    const tc = { initialMs: 420_000, incrementMs: 3_000 };
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return Response.json(
            { status: 'matched', ticketId: 'c1', url: '/room/custom_paired' },
            { status: 201 },
          );
        }
        if (input === '/api/lobby') {
          return Response.json({
            requests: [{ gameSpecId: 'jieqi', rated: false, timeControl: tc, waitingMs: 2_000 }],
          });
        }
        return Response.json({});
      }),
    );
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    const chip = board.querySelector<HTMLElement>('.pp-offers .pp-offer');
    expect(chip?.dataset.gameSpec).toBe('jieqi');
    expect(chip?.querySelector('.pp-tile-meta')?.textContent).toContain('7+3');
    // A custom clock is no preset tile's, so no tile badges it.
    expect(row(board, 'jieqi', 'person').classList.contains('has-waiting')).toBe(false);
    chip!.querySelector<HTMLButtonElement>('.pp-act-join')!.click();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(posts.at(-1)).toMatchObject({ gameSpecId: 'jieqi', rated: false, timeControl: tc });
    expect(navigate).toHaveBeenCalledWith('/room/custom_paired');
    setRoomNavigator(null);
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  // The badge on Play a person counted casual seeks while Rated was on, but the
  // list showed only rated ones: a "1" with nothing to accept under it.
  it('lists every open game the badge counts, the other mode in its own group, each joinable as posted', async () => {
    vi.useFakeTimers();
    setResolvedSignedIn(true);
    setRatedModeEnabled(true);
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({ personFamily: 'live', mode: 'rated', tab: 'person' }),
    );
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return Response.json(
            { status: 'matched', ticketId: 'c1', url: '/room/casual_paired' },
            { status: 201 },
          );
        }
        if (input === '/api/lobby') {
          return Response.json({
            requests: [
              {
                gameSpecId: 'xiangqi',
                rated: false,
                timeControl: { initialMs: 300_000, incrementMs: 5_000 },
                waitingMs: 4_000,
              },
            ],
          });
        }
        return Response.json({});
      }),
    );
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(board.querySelector('.pp-mode-btn.is-active')?.textContent).toBe('Rated');
    const badge = board.querySelector<HTMLElement>('.pp-badge');
    expect(badge?.textContent).toBe('1');
    const joins = board.querySelectorAll<HTMLButtonElement>('.pp-offers .pp-offer .pp-act-join');
    expect(joins).toHaveLength(Number(badge?.textContent));
    // Not the Rated mode's game, so it sits under its own label.
    expect(
      [...board.querySelectorAll('.pp-view-person .pp-section')].map((el) => el.textContent),
    ).toContain('Open casual games · 1');
    joins[0]!.click();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    // Join takes the seek as it was posted, casual, whatever the toggle says.
    expect(posts.at(-1)).toMatchObject({ gameSpecId: 'xiangqi', rated: false });
    setRoomNavigator(null);
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('seeks a rated Custom game and says it rates by the length of the clock', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    setResolvedSignedIn(true);
    setRatedModeEnabled(true);
    const posts: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/lobby' && init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return Response.json({ status: 'waiting', ticketId: 'r1', pollAfterMs: 60_000 });
        }
        if (input === '/api/lobby') return Response.json({ requests: [] });
        return Response.json({});
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    [...board.querySelectorAll<HTMLButtonElement>('.pp-mode-btn')]
      .find((el) => el.textContent === 'Rated')!
      .click();
    expect(board.querySelector('.pp-note')?.textContent).toMatch(/^Rated: 1\+1/);
    for (let i = 0; i < 12 && stepValue(paceBar(board), 'clock') !== 'Custom'; i++) {
      clickNext(paceBar(board), 'clock');
    }
    expect(stepValue(paceBar(board), 'clock')).toBe('Custom');
    // 30+20 by default: classical.
    expect(board.querySelector('.pp-note')?.textContent).toBe(
      'Rated as Classical, by the length of the clock.',
    );
    const [m, sec] = board.querySelectorAll<HTMLInputElement>('.pp-custom input[type="range"]');
    m!.value = String(CUSTOM_INITIAL_STEPS_MS.indexOf(4 * 60_000));
    m!.dispatchEvent(new Event('input', { bubbles: true }));
    sec!.value = String(CUSTOM_INCREMENT_STEPS_MS.indexOf(1_000));
    sec!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(board.querySelector('.pp-note')?.textContent).toBe(
      'Rated as Blitz, by the length of the clock.',
    );
    row(board, 'xiangqi', 'person').querySelector<HTMLButtonElement>('.pp-act')!.click();
    await flush();
    expect(posts.at(-1)).toMatchObject({
      gameSpecId: 'xiangqi',
      rated: true,
      timeControl: { initialMs: 240_000, incrementMs: 1_000 },
    });
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  // #1321: a guest who picks Rated signs in over the panel, never leaving the
  // homepage; the panel comes back on the same tab with Rated on.
  it('signs a guest who picks Rated in over the panel and comes back on Rated', async () => {
    setRatedModeEnabled(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 503 })),
    );
    setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
    try {
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      // Casual/Rated sits in the Play a person tab's pace bar.
      [...board.querySelectorAll<HTMLButtonElement>('.pp-tab')]
        .find((el) => el.textContent?.includes('Play a person'))
        ?.click();
      const ratedOf = (el: ParentNode) =>
        [...el.querySelectorAll<HTMLButtonElement>('.pp-mode-btn')].find(
          (btn) => btn.textContent === 'Rated',
        );
      ratedOf(board)?.click();
      expect(window.location.pathname).toBe('/');
      expect(document.querySelector('.inline-sign-in-dialog')?.getAttribute('data-source')).toBe(
        'rated-toggle',
      );

      // Cancel: the same panel, still a guest's, still Casual.
      await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
      document.querySelector<HTMLButtonElement>('.inline-sign-in-close')?.click();
      expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
      expect(board.isConnected).toBe(true);
      expect(ratedOf(board)?.classList.contains('is-active')).toBe(false);
      expect(board.querySelector<HTMLElement>('.pp-signin')?.hidden).toBe(false);

      // Success: the panel is drawn again in place, signed in, on Rated.
      ratedOf(board)?.click();
      await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
      document.querySelector<HTMLButtonElement>('.stub-sign-in')?.click();
      expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
      expect(board.isConnected).toBe(false);
      const rebuilt = document.querySelector<HTMLElement>('.pp-board')!;
      expect(rebuilt).not.toBeNull();
      expect(rebuilt.querySelector('.pp-tab.is-active')?.textContent).toContain('Play a person');
      expect(ratedOf(rebuilt)?.classList.contains('is-active')).toBe(true);
      expect(rebuilt.querySelector<HTMLElement>('.pp-signin')?.hidden).toBe(true);
      expect(window.location.pathname).toBe('/');
    } finally {
      setInlineSignInFormLoaderForTest(null);
    }
  });

  it('says in plain words why Rated is out of reach, per account state', async () => {
    const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
    await ensureLocaleCatalog('zh-Hans');
    await ensureLocaleCatalog('zh-Hant');
    const note = (board: HTMLElement) => board.querySelector('.pp-note')?.textContent;
    // Rated off on the server: no switch, no note.
    expect(note(buildPlayPanel('en', { hydrate: false }))).toBe('');
    setRatedModeEnabled(true);
    // A guest gets one sign-in button for rated and days, and no note.
    const guest = buildPlayPanel('en', { hydrate: false });
    expect(note(guest)).toBe('');
    expect(guest.querySelector<HTMLAnchorElement>('.pp-signin')?.textContent).toBe(
      'Sign in for rated games and days per move',
    );
    expect(guest.querySelector<HTMLAnchorElement>('.pp-signin')?.hidden).toBe(false);
    // A signed-in account in Casual sees nothing, in every locale. An account
    // excluded from stats is no different (2026-11-26): it plays rated too.
    setResolvedSignedIn(true);
    const member = buildPlayPanel('en', { hydrate: false });
    expect(note(member)).toBe('');
    expect(member.querySelector<HTMLAnchorElement>('.pp-signin')?.hidden).toBe(true);
    for (const locale of ['zh-Hans', 'zh-Hant'] as const) {
      expect(note(buildPlayPanel(locale, { hydrate: false }))).toBe('');
    }
    const rated = [...member.querySelectorAll<HTMLButtonElement>('.pp-mode-btn')].find(
      (el) => el.textContent === 'Rated',
    );
    expect(rated?.disabled).toBe(false);
  });

  it('shows Casual/Rated once /api/server-status turns rated on after the panel is built', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    expect(board.querySelectorAll('.pp-mode-btn')).toHaveLength(0);
    setRatedModeEnabled(true);
    const labels = [...board.querySelectorAll('.pp-mode-btn')].map((el) => el.textContent);
    expect(labels).toEqual(['Casual', 'Rated']);
  });

  // One control row (2026-11-17): Casual/Rated sits in the pace bar beside
  // Live/Days per move and the clock, not in a second bar above it.
  it('puts Casual/Rated, the pace toggle and the clock in one row', () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    const board = buildPlayPanel('en', { hydrate: false });
    const bar = paceBar(board);
    expect(bar.querySelectorAll('.pp-mode-btn')).toHaveLength(2);
    expect(bar.querySelectorAll('.pp-pace-btn')).toHaveLength(2);
    expect(bar.querySelectorAll('.pp-step-clock')).toHaveLength(1);
    expect(board.querySelector('.pp-view-person .pp-control')).toBeNull();
    // Picking a pace re-renders the bar and keeps the switch in it.
    bar.querySelector<HTMLButtonElement>('[data-family="live"]')!.click();
    expect(paceBar(board).querySelectorAll('.pp-mode-btn')).toHaveLength(2);
  });

  it('opens signed in on 3 days per move for every tile, with no bot-offer note', () => {
    setResolvedSignedIn(true);
    const board = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(paceBar(board), 'clock')).toBe('3 days/move');
    const days = paceBar(board).querySelector('[data-family="days"]');
    expect(days?.getAttribute('aria-pressed')).toBe('true');
    const person = row(board, 'xiangqi', 'person');
    expect(person.querySelector('.pp-act')?.textContent).toBe('+ Post');
    expect(person.querySelector('.pp-act')?.getAttribute('aria-label')).toBe(
      '+ Post: Xiangqi · 3 days/move',
    );
    expect(tileNote(person)).toBeNull();
    expect(board.querySelector('.pp-note')?.textContent).toBe('');
    // The pace bar is one control: no tile has its own stepper.
    expect(board.querySelectorAll('.pp-view-person .pp-step-clock')).toHaveLength(1);
    // Rated has no days while rated correspondence is held, so it opens on 5+5
    // and says why the days went away.
    setRatedModeEnabled(true);
    const signedIn = buildPlayPanel('en', { hydrate: false });
    [...signedIn.querySelectorAll<HTMLButtonElement>('.pp-mode-btn')]
      .find((el) => el.textContent === 'Rated')!
      .click();
    expect(stepValue(paceBar(signedIn), 'clock')).toBe('5+5');
    expect(
      paceBar(signedIn).querySelector<HTMLButtonElement>('[data-family="days"]')?.disabled,
    ).toBe(true);
    expect(row(signedIn, 'xiangqi', 'person').querySelector('.pp-act')?.textContent).toBe('Find');
    expect(signedIn.querySelector('.pp-note')?.textContent).toBe(
      'Rated: 1+1, 3+2, 5+5, 10+5, 30+20. Correspondence is casual for now.',
    );
  });

  it('offers a signed-out visitor live clocks only, opening on 5+5 with Find', () => {
    setResolvedSignedIn(false);
    // An old pick of days per move on this device does not bring days back.
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({ people: { xiangqi: '3d' }, personFamily: 'days', personPace: '7d' }),
    );
    expect(panelPersonPaces('xiangqi', 'casual', false).every((p) => p.kind === 'live')).toBe(true);
    const board = buildPlayPanel('en', { hydrate: false });
    const bar = paceBar(board);
    expect(stepValue(bar, 'clock')).toBe('5+5');
    const days = bar.querySelector<HTMLButtonElement>('[data-family="days"]')!;
    expect(days.disabled).toBe(true);
    expect(days.title).toBe('Sign in for days per move');
    const hint = board.querySelector<HTMLAnchorElement>('.pp-signin');
    expect(hint?.textContent).toBe('Sign in for days per move');
    expect(hint?.getAttribute('href')).toContain('/account?tab=login');
    expect(tiles(board).length).toBeGreaterThan(1);
    for (const person of tiles(board)) {
      expect(person.querySelector('.pp-act')?.textContent, person.dataset.gameSpec).toBe('Find');
    }
    // Walk the whole stepper: no days per move anywhere, on the bar or a tile.
    clickNext(bar, 'clock', 12);
    expect(stepValue(paceBar(board), 'clock')).not.toMatch(/day/);
    for (const person of tiles(board)) {
      expect(person.querySelector('.pp-act')?.getAttribute('aria-label')).not.toMatch(/day/);
    }
  });

  it('labels one day per move in the singular', () => {
    setResolvedSignedIn(true);
    const board = buildPlayPanel('en', { hydrate: false });
    const prev = () =>
      paceBar(board).querySelectorAll<HTMLButtonElement>('.pp-step-clock .pp-step-btn')[0]!.click();
    prev();
    prev();
    expect(stepValue(paceBar(board), 'clock')).toBe('1 day/move');
  });

  it('moves every tile with the one shared pace, and names a game that lacks it', () => {
    // Xiangqi Mahjong plays two live clocks and no days per move.
    vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
    setResolvedSignedIn(true);
    rememberLivePace();
    const board = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(paceBar(board), 'clock')).toBe('5+5');
    for (const el of tiles(board)) {
      expect(el.querySelector('.pp-act')?.getAttribute('aria-label'), el.dataset.gameSpec).toMatch(
        / · 5\+5$/,
      );
      expect(tileNote(el), el.dataset.gameSpec).toBeNull();
    }
    // Days per move: every tile posts at 3 days, but Xiangqi Mahjong has no days
    // per move and says which clock it plays instead.
    paceBar(board).querySelector<HTMLButtonElement>('[data-family="days"]')!.click();
    expect(stepValue(paceBar(board), 'clock')).toBe('3 days/move');
    const mahjongSeen = tiles(board).some((el) => el.dataset.gameSpec === 'xiangqi-mahjong');
    expect(mahjongSeen).toBe(true);
    for (const el of tiles(board)) {
      const spec = el.dataset.gameSpec!;
      const hasDays = panelPersonPaces(spec as never, 'casual', true).some(
        (p) => p.kind === 'days',
      );
      const label = el.querySelector('.pp-act')?.getAttribute('aria-label') ?? '';
      if (hasDays) {
        expect(label, spec).toMatch(/ · 3 days\/move$/);
        expect(tileNote(el), spec).toBeNull();
      } else {
        expect(el.querySelector('.pp-act')?.textContent, spec).toBe('Find');
        expect(tileNote(el), spec).toBe('5+5 only');
      }
    }
    expect(tileNote(row(board, 'xiangqi-mahjong', 'person'))).toBe('5+5 only');
    // Walk every live clock: a tile that has it plays it with no note; one
    // that lacks it plays its nearest live clock and says so.
    paceBar(board).querySelector<HTMLButtonElement>('[data-family="live"]')!.click();
    const btns = () =>
      paceBar(board).querySelectorAll<HTMLButtonElement>('.pp-step-clock .pp-step-btn');
    for (let i = 0; i < 12; i++) btns()[0]!.click();
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const shown = stepValue(paceBar(board), 'clock');
      seen.add(shown);
      // The Custom step plays the sliders' clock, 30+20 until they move.
      const clock = shown === 'Custom' ? '30+20' : shown;
      for (const el of tiles(board)) {
        const spec = el.dataset.gameSpec!;
        const label = el.querySelector('.pp-act')?.getAttribute('aria-label') ?? '';
        const note = tileNote(el);
        if (label.endsWith(` · ${clock}`)) expect(note, `${spec} ${shown}`).toBeNull();
        else expect(note, `${spec} ${shown}: ${label}`).toMatch(/^\S+ instead$/);
      }
      btns()[1]!.click();
    }
    expect(seen.size).toBeGreaterThan(2);
    expect(seen.has('Custom')).toBe(true);
  });

  it('remembers the one shared pace on this device', () => {
    setResolvedSignedIn(true);
    rememberLivePace();
    const board = buildPlayPanel('en', { hydrate: false });
    // Days per move, then down from 3 days to 1.
    paceBar(board).querySelector<HTMLButtonElement>('[data-family="days"]')!.click();
    paceBar(board).querySelectorAll<HTMLButtonElement>('.pp-step-clock .pp-step-btn')[0]!.click();
    paceBar(board).querySelectorAll<HTMLButtonElement>('.pp-step-clock .pp-step-btn')[0]!.click();
    expect(stepValue(paceBar(board), 'clock')).toBe('1 day/move');
    const again = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(paceBar(again), 'clock')).toBe('1 day/move');
    expect(row(again, 'jieqi', 'person').querySelector('.pp-act')?.getAttribute('aria-label')).toBe(
      '+ Post: Jieqi · 1 day/move',
    );
    const stored = JSON.parse(localStorage.getItem('mistboard.playPanel.v1')!);
    expect(stored.personFamily).toBe('days');
    expect(stored.personPace).toBe('1d');
    expect(stored.personPicks).toBeUndefined();
  });

  it('reads old or broken panel storage without crashing, and drops the per-row records', () => {
    setResolvedSignedIn(true);
    for (const raw of ['null', '[]', '7', '{"personPace":5,"personFamily":"weekly"}']) {
      localStorage.setItem('mistboard.playPanel.v1', raw);
      const board = buildPlayPanel('en', { hydrate: false });
      expect(stepValue(paceBar(board), 'clock'), raw).toBe('3 days/move');
    }
    // The per-row records from before the shared pace are ignored.
    localStorage.setItem(
      'mistboard.playPanel.v1',
      JSON.stringify({
        tab: 'person',
        people: { xiangqi: '5m5' },
        personPicks: { jieqi: '7d' },
      }),
    );
    const board = buildPlayPanel('en', { hydrate: false });
    expect(stepValue(paceBar(board), 'clock')).toBe('3 days/move');
    clickNext(paceBar(board), 'clock');
    const stored = JSON.parse(localStorage.getItem('mistboard.playPanel.v1')!);
    expect(stored.people).toBeUndefined();
    expect(stored.personPicks).toBeUndefined();
    expect(stored.tab).toBe('person');
    expect(stored.personPace).toBe('7d');
  });

  it('posts a days-per-move seek straight from + Post and lands on /correspondence', async () => {
    setResolvedSignedIn(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const fetchSpy = vi.fn(async (_input: string, _init?: RequestInit) =>
      Response.json({ seek: { gameSpecId: 'jieqi' } }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      clickNext(paceBar(board), 'clock'); // 3 days -> 7 days
      expect(stepValue(paceBar(board), 'clock')).toBe('7 days/move');
      row(board, 'jieqi', 'person').querySelector<HTMLButtonElement>('.pp-act')!.click();
      await flush();
      expect(document.querySelector('.landing-setup-overlay')).toBeNull();
      const post = fetchSpy.mock.calls.find(([url]) => url === '/api/correspondence/seeks');
      expect(post?.[1]?.method).toBe('POST');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        gameSpecId: 'jieqi',
        daysPerMove: 7,
        preferredColor: 'random',
      });
      expect(navigate).toHaveBeenCalledWith('/correspondence');
    } finally {
      setRoomNavigator(null);
      document.body.replaceChildren();
    }
  });

  it('shows why a + Post failed and keeps the button for another try', async () => {
    setResolvedSignedIn(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'needs_account' }, { status: 401 })),
    );
    try {
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      const xiangqi = row(board, 'xiangqi', 'person');
      xiangqi.querySelector<HTMLButtonElement>('.pp-act')!.click();
      await flush();
      await flush();
      expect(navigate).not.toHaveBeenCalled();
      const bar = board.querySelector<HTMLElement>('.pp-search')!;
      expect(bar.hidden).toBe(false);
      expect(bar.querySelector('.pp-search-status')?.textContent).not.toBe('');
      expect(xiangqi.querySelector('.pp-act')?.textContent).toBe('Try again');
      bar.querySelector<HTMLButtonElement>('.pp-search-cancel')!.click();
      expect(bar.hidden).toBe(true);
      expect(row(board, 'xiangqi', 'person').querySelector('.pp-act')?.textContent).toBe('+ Post');
    } finally {
      setRoomNavigator(null);
      document.body.replaceChildren();
    }
  });

  it('shows four open games at most: past four, three and a link to the rest', async () => {
    vi.useFakeTimers();
    rememberLivePace();
    const request = (gameSpecId: string) => ({
      gameSpecId,
      rated: false,
      timeControl: { initialMs: 300_000, incrementMs: 5_000 },
      waitingMs: 1_000,
    });
    const specs = ['xiangqi', 'jieqi', 'banqi', 'xiangqi', 'jieqi', 'banqi'];
    let open = specs.slice(0, 4);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === '/api/lobby') return Response.json({ requests: open.map(request) });
        return Response.json({});
      }),
    );
    const board = buildPlayPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(board.querySelectorAll('.pp-offers .pp-offer')).toHaveLength(4);
    expect(board.querySelector('.pp-offers-more')).toBeNull();
    open = specs;
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(board.querySelectorAll('.pp-offers .pp-offer')).toHaveLength(3);
    const more = board.querySelector<HTMLAnchorElement>('.pp-offers-more');
    expect(more?.textContent).toBe('+3 more');
    expect(more?.getAttribute('href')).toBe('/correspondence');
    expect(board.querySelector('.pp-view-person .pp-section')?.textContent).toBe('Open games · 6');
    board.remove();
    await vi.advanceTimersByTimeAsync(3_000);
  });

  it('narrows rated to the rated clocks; days per move are rated where correspondence rates', () => {
    // Rated switch off: rated is live clocks only.
    const rated = panelPersonPaces('xiangqi', 'rated', true);
    // Custom rates too, in the class its estimated length falls in (#1398).
    const ratedIds = new Set<string>([...RATED_TIME_CONTROLS.map((tc) => tc.id), 'custom']);
    expect(rated.every((p) => p.kind === 'live' && ratedIds.has(p.id))).toBe(true);
    const casual = panelPersonPaces('xiangqi', 'casual', true);
    expect(casual.some((p) => p.kind === 'days')).toBe(true);
    // Every variant plays by correspondence since 2026-10-02.
    expect(panelPersonPaces('jieqi', 'casual', true).some((p) => p.kind === 'days')).toBe(true);
    // Rated switch off: no rated days anywhere.
    expect(panelPersonPaces('jieqi', 'rated', true).some((p) => p.kind === 'days')).toBe(false);
    // Rated switch on (2026-10-02): a correspondence-rated variant offers days in Rated
    // too, live clocks still narrowed to the rated ones.
    // Live rated on alone (rated correspondence held, the default): no rated days.
    setRatedModeEnabled(true);
    expect(panelPersonPaces('xiangqi', 'rated', true).some((p) => p.kind === 'days')).toBe(false);
    setRatedModeEnabled(true, true);
    const ratedOn = panelPersonPaces('xiangqi', 'rated', true);
    expect(ratedOn.filter((p) => p.kind === 'live').every((p) => ratedIds.has(p.id))).toBe(true);
    expect(ratedOn.some((p) => p.kind === 'days')).toBe(true);
    expect(panelPersonPaces('jieqi', 'rated', true).some((p) => p.kind === 'days')).toBe(true);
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
      row(board, 'xiangqi', 'person').querySelector<HTMLButtonElement>('.pp-act')!.click();
      await settle();
    };

    beforeEach(() => {
      vi.useFakeTimers();
      rememberLivePace();
    });
    afterEach(async () => {
      await withdrawLobbySeeks();
    });

    it('withdraws the seek before a bot row starts its game', async () => {
      const net = lobbyFetch();
      const board = buildPlayPanel('en', { hydrate: false });
      document.body.append(board);
      await seek(board);
      expect(board.querySelector<HTMLElement>('.pp-search')?.hidden).toBe(false);

      row(board, 'jieqi').querySelector<HTMLButtonElement>('.pp-act')!.click();
      await settle();

      const del = net.index('/api/lobby/t1', 'DELETE');
      expect(del).toBeGreaterThanOrEqual(0);
      expect(del).toBeLessThan(net.index('/api/rooms', 'POST'));
      expect(net.calls[del]?.keepalive).toBe(true);
      expect(board.querySelector<HTMLElement>('.pp-search')?.hidden).toBe(true);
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
      await seek(board);
      await settle(ENGINE_OFFER_AFTER_MS);
      const play = board.querySelector<HTMLButtonElement>(
        '.landing-engine-offer .landing-setup-start',
      );
      expect(play).not.toBeNull();
      play!.click();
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
      board.querySelector<HTMLButtonElement>('.pp-search-cancel')!.click();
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

// 2026-12-02, lichess's Correspondence tab: the open days-per-move seeks are a
// tab of their own for every visitor, after Play a person. The same day it took
// in the Your move tab (2026-11-11): its badge counts your games on your move,
// and their cards lead its row.
describe('homepage play panel: Correspondence tab', () => {
  type Listener = (games: readonly CorrespondenceGame[]) => void;
  function fakeFeed(): { feed: YourMoveFeed; push: (games: CorrespondenceGame[]) => void } {
    const listeners: Listener[] = [];
    return {
      feed: { subscribe: (_anchor, listener) => void listeners.push(listener) },
      push: (games) => {
        for (const listener of listeners) listener(games);
      },
    };
  }
  function corrGame(roomId: string, isYourMove: boolean, dueInDays = 2): CorrespondenceGame {
    return {
      roomId,
      url: `/room/${roomId}`,
      gameSpecId: 'jieqi',
      mySeat: 'red',
      isYourMove,
      opponentName: `Player ${roomId}`,
      dueAt: new Date(Date.now() + dueInDays * 86_400_000).toISOString(),
    };
  }
  const seek = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    gameSpecId: 'xiangqi',
    daysPerMove: 3,
    rated: false,
    creatorName: `Player ${id}`,
    isMine: false,
    ...over,
  });
  const corrTab = (board: HTMLElement): HTMLButtonElement =>
    board.querySelector<HTMLButtonElement>('.pp-tab-corr')!;
  const corrView = (board: HTMLElement): HTMLElement =>
    board.querySelector<HTMLElement>('.pp-view-corr')!;

  let seekCalls = 0;
  const mountWith = async (
    feed: { seeks: Array<Record<string, unknown>> } | 'disabled',
    yourMove?: YourMoveFeed,
  ): Promise<HTMLElement> => {
    seekCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === '/api/correspondence/seeks') {
          seekCalls += 1;
          return feed === 'disabled'
            ? Response.json({ error: 'correspondence_disabled' }, { status: 404 })
            : Response.json(feed);
        }
        if (input === '/api/lobby') return Response.json({ requests: [] });
        return Response.json({ bots: [], engines: [], playing: 0, online: 0 });
      }),
    );
    const board = buildPlayPanel('en', yourMove ? { yourMove } : {});
    document.body.append(board);
    await flush();
    return board;
  };

  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    vi.useFakeTimers();
  });

  afterEach(async () => {
    document.body.replaceChildren();
    // The panel's poll clears itself on the next tick once it is unmounted.
    await vi.advanceTimersByTimeAsync(3_000);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    setResolvedSignedIn(undefined);
  });

  it.each([false, true])(
    'is always shown, third and last, signed in: %s, with no Your move tab',
    (signedIn) => {
      setResolvedSignedIn(signedIn);
      const { feed, push } = fakeFeed();
      const board = buildPlayPanel('en', { hydrate: false, yourMove: feed });
      const tabs = [...board.querySelectorAll<HTMLElement>('.pp-tab')];
      expect(tabs.map((el) => el.textContent?.replace(/\d+$/, ''))).toEqual([
        'Play the computer',
        'Play a person',
        'Correspondence',
      ]);
      expect(board.querySelector('.pp-tab-moves, .pp-view-moves')).toBeNull();
      expect(corrTab(board).getAttribute('role')).toBe('tab');
      push([corrGame('mine', true)]);
      expect(board.querySelectorAll('.pp-tab')).toHaveLength(3);
      expect(corrTab(board).hidden).toBe(false);
      // The panel never opens on it, so first paint is the bot list.
      expect(board.querySelector('.pp-tab.is-active')?.textContent).toBe('Play the computer');
    },
  );

  it('badges the tab with your games on your move, as Play a person badges its own', () => {
    setResolvedSignedIn(true);
    const { feed, push } = fakeFeed();
    const board = buildPlayPanel('en', { hydrate: false, yourMove: feed });
    const badge = corrTab(board).querySelector<HTMLElement>('.pp-badge')!;
    expect(badge.className).toBe('pp-badge');
    expect(badge.hidden).toBe(true);
    push([corrGame('a', true), corrGame('theirs', false), corrGame('b', true)]);
    expect(badge.hidden).toBe(false);
    expect(corrTab(board).textContent).toBe('Correspondence2');
    // None on your move (or signed out): no badge, and the label alone.
    push([corrGame('theirs', false)]);
    expect(badge.hidden).toBe(true);
    expect(corrTab(board).textContent).toBe('Correspondence');
    push([]);
    expect(badge.hidden).toBe(true);
  });

  it('opens a stored Your move tab (the removed tab) on Play the computer', () => {
    localStorage.setItem('mistboard.playPanel.v1', JSON.stringify({ tab: 'moves' }));
    const board = buildPlayPanel('en', { hydrate: false, yourMove: fakeFeed().feed });
    expect(board.querySelector('.pp-tab.is-active')?.textContent).toBe('Play the computer');
  });

  it('is absent when the build turns correspondence off', () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'false');
    const board = buildPlayPanel('en', { hydrate: false });
    expect(corrTab(board).hidden).toBe(true);
  });

  // The tab draws the /correspondence page's own pieces, whose code loads the
  // first time the tab opens.
  const openTab = async (board: HTMLElement): Promise<HTMLElement> => {
    corrTab(board).click();
    await flush();
    await vi.dynamicImportSettled();
    await flush();
    return corrView(board);
  };

  it.each([false, true])(
    'signed in: %s, with no open seeks shows the page empty line and its start controls',
    async (signedIn) => {
      setResolvedSignedIn(signedIn);
      const board = await mountWith({ seeks: [] });
      const view = await openTab(board);
      expect(view.hidden).toBe(false);
      expect(view.querySelector('.correspondence-quiet-panel')?.textContent).toBe(
        signedIn
          ? 'No open seeks right now. Post one and it is the first thing other players see here.'
          : 'No open seeks right now. Sign in and post the first one.',
      );
      expect(view.querySelectorAll('.current-game-card.is-seek')).toHaveLength(0);
      const foot = view.querySelector<HTMLElement>('.pp-corr-foot')!;
      expect(foot.hidden).toBe(false);
      if (signedIn) {
        expect(foot.querySelector('.correspondence-btn')?.textContent).toBe('New seek');
        expect(foot.querySelector('a.pp-corr-link')?.getAttribute('href')).toBe('/correspondence');
      } else {
        // Signed out (2026-12-02): the same New seek, as a sign-in that returns
        // to /correspondence with the post dialog open; no account buttons, no
        // form here, and no link with nothing left out of the row.
        expect(foot.querySelector('.correspondence-signedout-actions')).toBeNull();
        const newSeek = foot.querySelector<HTMLAnchorElement>('a.correspondence-btn')!;
        expect(newSeek.textContent).toBe('New seek');
        expect(newSeek.getAttribute('href')).toBe(
          '/account?tab=login&referrer=%2Fcorrespondence%3Fnew%3D1&source=correspondence',
        );
        expect(foot.querySelector<HTMLElement>('a.pp-corr-link')!.hidden).toBe(true);
        expect(foot.querySelector('dialog')).toBeNull();
      }
      // The old lobby table and its deadline sentence are gone from the tab.
      expect(view.querySelector('.landing-lobby-trow-corr, .landing-lobby-thead-corr')).toBeNull();
      expect(view.textContent).not.toContain('Every move has a deadline');
    },
  );

  it.each([
    [false, 1],
    [false, 3],
    [true, 1],
    [true, 3],
  ])('signed in: %s, draws %i open seeks as the page seek cards', async (signedIn, count) => {
    setResolvedSignedIn(signedIn);
    const seeks = Array.from({ length: count }, (_, i) =>
      seek(`s${i}`, { daysPerMove: i + 1, preferredColor: 'first' }),
    );
    const board = await mountWith({ seeks });
    const view = await openTab(board);
    const cards = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
    expect(cards).toHaveLength(count);
    expect(cards[0]?.dataset.seekId).toBe('s0');
    expect(cards[0]?.textContent).toContain('Player s0');
    expect(cards[0]?.querySelector('a.current-game-open')?.getAttribute('href')).toBe(
      '/challenge/s0',
    );
    // The page's section head and count, inside the panel's scroller.
    expect(view.querySelector('.pp-corr-list .correspondence-section-head')?.textContent).toBe(
      `Open seeks${count}`,
    );
    expect(view.querySelector('.correspondence-deadline-notice')).toBeNull();
    expect(view.textContent).not.toContain('Every move has a deadline');
    // Signed out, Accept is a sign-in link back to the seek; signed in, a button.
    const accept = cards[0]!.querySelector('.is-accept')!;
    expect(accept.tagName).toBe(signedIn ? 'BUTTON' : 'A');
  });

  // 2026-12-02: one row of cards and no scroll inside the panel. The row holds
  // as many cards as the grid has columns (140px minimum, 12px gap); a 600px
  // grid holds four.
  describe('one row', () => {
    let restoreWidth: (() => void) | null = null;
    const gridWidth = (px: number): void => {
      const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains('correspondence-grid') ? px : 0;
        },
      });
      restoreWidth = () => {
        if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original);
        else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      };
    };
    afterEach(() => {
      restoreWidth?.();
      restoreWidth = null;
    });

    it.each([false, true])(
      'signed in: %s, six seeks show four and link to all six',
      async (signedIn) => {
        setResolvedSignedIn(signedIn);
        gridWidth(600);
        const seeks = Array.from({ length: 6 }, (_, i) => seek(`s${i}`));
        const board = await mountWith({ seeks });
        const view = await openTab(board);
        const cards = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
        expect(cards).toHaveLength(6);
        expect(cards.filter((el) => !el.hidden).map((el) => el.dataset.seekId)).toEqual([
          's0',
          's1',
          's2',
          's3',
        ]);
        // The section count stays the whole number.
        expect(view.querySelector('.correspondence-section-head')?.textContent).toBe('Open seeks6');
        expect(view.querySelector('.pp-corr-list')?.classList.contains('pp-scroll')).toBe(false);
        // One link to /correspondence, saying how many there are.
        const links = [...view.querySelectorAll<HTMLAnchorElement>('.pp-corr-foot a.pp-corr-link')];
        expect(links).toHaveLength(1);
        expect(links[0]!.hidden).toBe(false);
        expect(links[0]!.textContent).toBe('See all 6 seeks →');
        expect(links[0]!.getAttribute('href')).toBe('/correspondence');
      },
    );

    it.each([
      [false, 4],
      [true, 4],
      [true, 2],
    ])('signed in: %s, %i seeks that fit show all, with no See all', async (signedIn, count) => {
      setResolvedSignedIn(signedIn);
      gridWidth(600);
      const seeks = Array.from({ length: count }, (_, i) => seek(`s${i}`));
      const board = await mountWith({ seeks });
      const view = await openTab(board);
      const cards = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
      expect(cards.filter((el) => !el.hidden)).toHaveLength(count);
      const link = view.querySelector<HTMLAnchorElement>('.pp-corr-foot a.pp-corr-link')!;
      expect(link.textContent).not.toContain('See all');
      // Signed in it is your games there; signed out there is nothing to link.
      expect(link.hidden).toBe(!signedIn);
      if (signedIn) expect(link.textContent).toBe('Your correspondence games →');
    });

    it('puts your games on your move first, as the page cards, and seeks fill the row', async () => {
      setResolvedSignedIn(true);
      gridWidth(600);
      const { feed, push } = fakeFeed();
      const seeks = Array.from({ length: 6 }, (_, i) => seek(`s${i}`));
      const board = await mountWith({ seeks }, feed);
      push([corrGame('later', true, 3), corrGame('theirs', false), corrGame('sooner', true, 1)]);
      const view = await openTab(board);
      const grid = view.querySelector<HTMLElement>('.pp-corr-list .correspondence-grid')!;
      const cards = [...grid.querySelectorAll<HTMLElement>('.current-game-card')];
      // One grid: two game cards, soonest deadline first, then the six seeks.
      expect(cards).toHaveLength(8);
      const games = cards.filter((el) => el.classList.contains('correspondence-game-card'));
      expect(games.map((el) => el.dataset.roomId)).toEqual(['sooner', 'later']);
      expect(cards.slice(0, 2)).toEqual(games);
      // The /correspondence page's own Your move card: board, opponent, time
      // left, and the card opens the game. Its Play your move link is still
      // built (the page's card), and the tab's stylesheet hides it.
      const first = games[0]!;
      expect(first.classList.contains('is-your-move')).toBe(true);
      expect(first.querySelector('.current-game-board')).not.toBeNull();
      expect(first.textContent).toContain('Player sooner');
      expect(first.querySelector('.current-game-seat-clock.is-deadline')?.textContent).toMatch(
        /\d/,
      );
      expect(first.querySelector('a.current-game-open')?.getAttribute('href')).toBe('/room/sooner');
      expect(first.querySelector('a.correspondence-card-play')?.getAttribute('href')).toBe(
        '/room/sooner',
      );
      // Still one row of four: the two games and the first two seeks.
      const shown = cards.filter((el) => !el.hidden);
      expect(shown.map((el) => el.dataset.roomId ?? el.dataset.seekId)).toEqual([
        'sooner',
        'later',
        's0',
        's1',
      ]);
      // Each group has its own heading over its own cards (2026-12-27); one
      // link, for the seeks left out.
      const heads = [...grid.querySelectorAll<HTMLElement>('.correspondence-section-head')];
      expect(heads.map((el) => el.textContent)).toEqual(['Your move2', 'Open seeks6']);
      expect(heads.map((el) => el.hidden)).toEqual([false, false]);
      expect(heads.map((el) => el.style.gridColumn)).toEqual(['1 / span 2', '3 / -1']);
      const links = [...view.querySelectorAll<HTMLAnchorElement>('.pp-corr-foot a.pp-corr-link')];
      expect(links).toHaveLength(1);
      expect(links[0]!.hidden).toBe(false);
      expect(links[0]!.textContent).toBe('See all 6 seeks →');
      expect(links[0]!.getAttribute('href')).toBe('/correspondence');
    });

    it('with every seek in the row, links to your games; with none, keeps the games', async () => {
      setResolvedSignedIn(true);
      gridWidth(600);
      const { feed, push } = fakeFeed();
      const board = await mountWith({ seeks: [seek('s0')] }, feed);
      const view = await openTab(board);
      // Games that arrive with the tab open draw in place.
      push([corrGame('g1', true)]);
      await flush();
      const shown = [
        ...view.querySelectorAll<HTMLElement>('.correspondence-grid > .current-game-card'),
      ].filter((el) => !el.hidden);
      expect(shown.map((el) => el.dataset.roomId ?? el.dataset.seekId)).toEqual(['g1', 's0']);
      const link = view.querySelector<HTMLAnchorElement>('.pp-corr-foot a.pp-corr-link')!;
      expect(link.hidden).toBe(false);
      expect(link.textContent).toBe('Your correspondence games →');
      // Five games on your move fill the row and push the one seek out: four
      // shown, and the link stays your games ("See all 1 seeks" reads wrong;
      // the page lists the seek too).
      push(Array.from({ length: 5 }, (_, i) => corrGame(`g${i}`, true, i + 1)));
      await flush();
      const cards = [
        ...view.querySelectorAll<HTMLElement>('.correspondence-grid > .current-game-card'),
      ];
      expect(cards.filter((el) => !el.hidden).map((el) => el.dataset.roomId)).toEqual([
        'g0',
        'g1',
        'g2',
        'g3',
      ]);
      expect(cards.filter((el) => el.classList.contains('is-seek'))).toHaveLength(1);
      // No seek in the row, so no Open seeks heading over nothing.
      const heads = [...view.querySelectorAll<HTMLElement>('.correspondence-section-head')];
      expect(heads.map((el) => [el.textContent, el.hidden])).toEqual([
        ['Your move5', false],
        ['Open seeks1', true],
      ]);
      expect(link.textContent).toBe('Your correspondence games →');
      expect(view.querySelector('.correspondence-quiet-panel')).toBeNull();
    });

    // 2026-12-27: the host's own standing seeks sat after their game with no
    // label, so they read as games waiting on them. They stay, as a reminder
    // that they are open, under Open seeks and with a greyed Yours.
    it("shows the host's own standing seeks under Open seeks, as Yours", async () => {
      setResolvedSignedIn(true);
      gridWidth(600);
      const { feed, push } = fakeFeed();
      const mine = ['xiangqi', 'jieqi', 'duck-xiangqi'].map((id) =>
        seek(`host-standing:${id}`, { gameSpecId: id, isMine: true, isHostStanding: true }),
      );
      const board = await mountWith({ seeks: mine }, feed);
      push([corrGame('g1', true)]);
      const view = await openTab(board);
      await flush();
      const heads = [...view.querySelectorAll<HTMLElement>('.correspondence-section-head')];
      expect(heads.map((el) => el.textContent)).toEqual(['Your move1', 'Open seeks3']);
      expect(heads.map((el) => el.style.gridColumn)).toEqual(['1 / span 1', '2 / -1']);
      const seeks = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
      expect(seeks.map((el) => el.hidden)).toEqual([false, false, false]);
      for (const card of seeks) {
        const yours = card.querySelector<HTMLButtonElement>('button.is-host-standing-mine');
        expect(yours?.textContent).toBe('Yours');
        expect(yours?.disabled).toBe(true);
      }
    });

    it('with no seeks open, the Your move heading takes the whole line', async () => {
      setResolvedSignedIn(true);
      gridWidth(600);
      const { feed, push } = fakeFeed();
      const board = await mountWith({ seeks: [] }, feed);
      push([corrGame('g1', true)]);
      const view = await openTab(board);
      await flush();
      const heads = [...view.querySelectorAll<HTMLElement>('.correspondence-section-head')];
      expect(heads.map((el) => el.textContent)).toEqual(['Your move1']);
      // Or the one card is laid beside its heading.
      expect(heads[0]!.style.gridColumn).toBe('1 / -1');
    });

    it('counts a narrower grid as fewer columns', async () => {
      setResolvedSignedIn(true);
      gridWidth(300);
      const board = await mountWith({ seeks: Array.from({ length: 3 }, (_, i) => seek(`s${i}`)) });
      const view = await openTab(board);
      const shown = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')].filter(
        (el) => !el.hidden,
      );
      expect(shown).toHaveLength(2);
      expect(view.querySelector('a.pp-corr-link')?.textContent).toBe('See all 3 seeks →');
    });

    // A row too tall for the panel (a taller first card) takes at most one more
    // column, and only while a card stays readable; past that it keeps the
    // grid's own count and clamps the lower text (2026-12-02, the 1440 bug:
    // a Your move card pushed four columns to six).
    describe('fit cap', () => {
      let restoreHeights: (() => void) | null = null;
      // The list's content is too tall while the grid has `tallUntil` or fewer
      // columns; an explicit count is read off the grid's inline template.
      const rowHeights = (tallUntil: number): void => {
        const proto = HTMLElement.prototype;
        const scroll = Object.getOwnPropertyDescriptor(proto, 'scrollHeight');
        const client = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
        const columns = (list: HTMLElement): number => {
          const grid = list.querySelector<HTMLElement>('.correspondence-grid');
          const explicit = grid?.style.gridTemplateColumns.match(/repeat\((\d+)/);
          return explicit ? Number(explicit[1]) : grid ? (gridColumnCount(grid) ?? 0) : 0;
        };
        Object.defineProperty(proto, 'scrollHeight', {
          configurable: true,
          get(this: HTMLElement) {
            if (!this.classList.contains('pp-corr-list')) return 0;
            return columns(this) <= tallUntil ? 300 : 200;
          },
        });
        Object.defineProperty(proto, 'clientHeight', {
          configurable: true,
          get(this: HTMLElement) {
            return this.classList.contains('pp-corr-list') ? 200 : 0;
          },
        });
        restoreHeights = () => {
          for (const [name, desc] of [
            ['scrollHeight', scroll],
            ['clientHeight', client],
          ] as const) {
            if (desc) Object.defineProperty(proto, name, desc);
            else delete (proto as unknown as Record<string, unknown>)[name];
          }
        };
      };
      afterEach(() => {
        restoreHeights?.();
        restoreHeights = null;
      });
      const shownAfter = async (width: number, tallUntil: number) => {
        setResolvedSignedIn(true);
        gridWidth(width);
        rowHeights(tallUntil);
        const { feed, push } = fakeFeed();
        const board = await mountWith(
          { seeks: Array.from({ length: 8 }, (_, i) => seek(`s${i}`)) },
          feed,
        );
        push([corrGame('g1', true)]);
        const view = await openTab(board);
        await flush();
        const list = view.querySelector<HTMLElement>('.pp-corr-list')!;
        const cards = [
          ...list.querySelectorAll<HTMLElement>('.correspondence-grid > .current-game-card'),
        ];
        return { shown: cards.filter((el) => !el.hidden).length, list };
      };

      it('takes one more column when that fits and the cards stay readable', async () => {
        // 700px: four natural columns; five are (700 - 48) / 5 = 130px wide.
        const { shown, list } = await shownAfter(700, 4);
        expect(shown).toBe(5);
        expect(list.classList.contains('is-tight')).toBe(false);
      });

      it('never goes past one more column', async () => {
        // Too tall at five too: back to the natural four, text clamped, not six.
        const { shown, list } = await shownAfter(700, 5);
        expect(shown).toBe(4);
        expect(list.classList.contains('is-tight')).toBe(true);
      });

      it('never makes a card narrower than the readable minimum', async () => {
        // 600px: five columns would be 110px, under the minimum.
        expect((600 - 48) / 5).toBeLessThan(CORR_CARD_MIN_READABLE_PX);
        const { shown, list } = await shownAfter(600, 4);
        expect(shown).toBe(4);
        expect(list.classList.contains('is-tight')).toBe(true);
      });

      // A panel taller than one row of the grid's own count takes fewer,
      // bigger cards, the fewest that fit, never under three (2026-12-16: the
      // 1024px homepage left 150px blank under four small cards).
      it('takes fewer, bigger cards when the panel has height to spare', async () => {
        // 700px: four natural columns; three still fit the panel's height.
        const { shown, list } = await shownAfter(700, 2);
        expect(shown).toBe(3);
        expect(
          list.querySelector<HTMLElement>('.correspondence-grid')!.style.gridTemplateColumns,
        ).toBe('repeat(3, minmax(0, 1fr))');
        expect(list.classList.contains('is-tight')).toBe(false);
      });

      it('keeps the grid count when fewer cards would be too tall', async () => {
        const { shown, list } = await shownAfter(700, 3);
        expect(shown).toBe(4);
        expect(
          list.querySelector<HTMLElement>('.correspondence-grid')!.style.gridTemplateColumns,
        ).toBe('');
      });

      it('never goes under three cards', async () => {
        // 1000px: six natural columns; every count fits, so three, not one.
        const { shown } = await shownAfter(1000, 0);
        expect(shown).toBe(3);
      });
    });

    it('shows no Play your move on a Your move card in the tab; the page card keeps it', async () => {
      setResolvedSignedIn(true);
      gridWidth(600);
      // Panel sheet first, page sheet last: the page's rules load later and
      // still lose.
      const style = document.createElement('style');
      style.textContent = [
        readFileSync('src/landing-play-panel.css', 'utf8'),
        readFileSync('src/correspondence.css', 'utf8'),
      ].join('\n');
      document.head.append(style);
      try {
        const { feed, push } = fakeFeed();
        const board = await mountWith({ seeks: [seek('s0')] }, feed);
        push([corrGame('g1', true)]);
        const view = await openTab(board);
        await flush();
        const card = view.querySelector<HTMLElement>('.correspondence-game-card.is-your-move')!;
        const play = card.querySelector<HTMLElement>('.correspondence-card-play')!;
        expect(getComputedStyle(play).display).toBe('none');
        // Its time-left pill still marks it.
        const pill = card.querySelector<HTMLElement>('.current-game-seat-clock.is-deadline')!;
        expect(pill.hidden).toBe(false);
        expect(getComputedStyle(pill).display).not.toBe('none');
        // The same card in the page's grid (outside the tab) shows the button.
        const pageGrid = document.createElement('div');
        pageGrid.className = 'current-games-grid correspondence-grid';
        const pageCard = card.cloneNode(true) as HTMLElement;
        pageGrid.append(pageCard);
        document.body.append(pageGrid);
        expect(
          getComputedStyle(pageCard.querySelector<HTMLElement>('.correspondence-card-play')!)
            .display,
        ).not.toBe('none');
        pageGrid.remove();
      } finally {
        style.remove();
      }
    });

    it('hides Play your move on a Your move card in the tab only, with more classes than the page', () => {
      const css = readFileSync('src/landing-play-panel.css', 'utf8');
      const rule = css.match(
        /\.pp-view-corr\s+\.pp-corr-list\s+\.correspondence-grid\s+\.current-game-card\.is-your-move\s+>\s+\.correspondence-card-play \{([^}]*)\}/,
      );
      expect(rule?.[1]).toMatch(/display: none;/);
      // The page's own rules for the button carry fewer classes, so this one
      // wins whichever sheet loads last; none of them hides it.
      const page = readFileSync('src/correspondence.css', 'utf8');
      const pageRules = [...page.matchAll(/([^{}]*\.correspondence-card-play[^{}]*)\{([^}]*)\}/g)];
      expect(pageRules.length).toBeGreaterThan(0);
      for (const [, selector, body] of pageRules) {
        expect(selector!).not.toContain('pp-');
        expect((selector!.match(/\.[\w-]+/g) ?? []).length).toBeLessThan(6);
        expect(body).not.toMatch(/display: none/);
      }
    });

    it('keeps the list from scrolling in the stylesheet', () => {
      const css = readFileSync('src/landing-play-panel.css', 'utf8');
      const rule = css.match(/\.pp-corr-list \{([^}]*)\}/);
      expect(rule?.[1]).toMatch(/overflow: hidden;/);
      expect(rule?.[1]).not.toMatch(/overflow-y: auto/);
    });
  });

  it('opens the page start form from New seek, in the page dialog', async () => {
    setResolvedSignedIn(true);
    const board = await mountWith({ seeks: [seek('s1')] });
    const view = await openTab(board);
    const dialog = view.querySelector<HTMLDialogElement>('dialog.correspondence-dialog--setup')!;
    expect(dialog).not.toBeNull();
    expect(dialog.open).toBe(false);
    view.querySelector<HTMLButtonElement>('.pp-corr-foot .correspondence-btn')!.click();
    expect(dialog.open).toBe(true);
    // The /correspondence start form, titled as the page titles it.
    expect(dialog.querySelector('form.correspondence-seek-form')).not.toBeNull();
    expect(dialog.querySelector('h2')?.textContent).toBe('Post a seek');
  });

  // 2026-12-02 follow-ups: a post from the tab closes the dialog and goes to
  // /correspondence, and posts and accepts from here report surface `home`.
  it('closes the dialog and goes to /correspondence after a post, reported as home', async () => {
    setResolvedSignedIn(true);
    const navigate = vi.fn();
    setRoomNavigator(navigate);
    const posted = vi.spyOn(analytics, 'trackCorrespondenceSeekPosted');
    try {
      const board = await mountWith({ seeks: [seek('s1')] });
      const view = await openTab(board);
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) =>
          input === '/api/correspondence/seeks' && init?.method === 'POST'
            ? Response.json({ seek: { id: 'mine' } }, { status: 201 })
            : Response.json({ seeks: [] }),
        ),
      );
      const dialog = view.querySelector<HTMLDialogElement>('dialog.correspondence-dialog--setup')!;
      view.querySelector<HTMLButtonElement>('.pp-corr-foot .correspondence-btn')!.click();
      expect(dialog.open).toBe(true);
      dialog
        .querySelector('form.correspondence-seek-form')!
        .dispatchEvent(new Event('submit', { cancelable: true }));
      await flush();
      expect(posted).toHaveBeenCalledWith(expect.objectContaining({ surface: 'home' }));
      expect(dialog.open).toBe(false);
      expect(navigate).toHaveBeenCalledWith('/correspondence');
    } finally {
      posted.mockRestore();
      setRoomNavigator(null);
    }
  });

  it('reports an accept from the tab as home', async () => {
    setResolvedSignedIn(true);
    const accepted = vi.spyOn(analytics, 'trackCorrespondenceSeekAccepted');
    try {
      const board = await mountWith({ seeks: [seek('s1')] });
      const view = await openTab(board);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ url: '#room-s1' })),
      );
      view.querySelector<HTMLButtonElement>('.current-game-card.is-seek button.is-accept')!.click();
      await flush();
      expect(accepted).toHaveBeenCalledWith(
        expect.objectContaining({ gameSpecId: 'xiangqi', surface: 'home' }),
      );
    } finally {
      accepted.mockRestore();
    }
  });

  it('gives the card terms two one-line rows in the tab, the time on its own', () => {
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    const rule = css.match(
      /\.pp-view-corr\s+\.pp-corr-list\s+\.correspondence-grid\s+\.current-game-card\.is-seek\s+>\s+\.current-game-line \{([^}]*)\}/,
    );
    expect(rule?.[1]).toMatch(/white-space: normal;/);
    expect(css).toMatch(
      /> \.current-game-line\s+> :is\(\.current-game-seek-game, \.current-game-seek-time\) \{[^}]*white-space: nowrap;/,
    );
    // The page's own one-line rule is untouched.
    const page = readFileSync('src/current-games.css', 'utf8');
    expect(page).toMatch(
      /\.current-game-card:is\(\.is-slim, \.is-seek\)\s+> \.current-game-line \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/,
    );
  });

  it('leaves your own seek out, as the page does', async () => {
    setResolvedSignedIn(true);
    const board = await mountWith({ seeks: [seek('mine', { isMine: true }), seek('other')] });
    const view = await openTab(board);
    const cards = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
    expect(cards.map((el) => el.dataset.seekId)).toEqual(['other']);
  });

  it('says coming soon when the server has correspondence off', async () => {
    setResolvedSignedIn(true);
    const board = await mountWith('disabled');
    const view = await openTab(board);
    expect(view.querySelector('.correspondence-quiet-panel')?.textContent).toBe(
      'Correspondence play is coming soon.',
    );
    expect(view.querySelector<HTMLElement>('.pp-corr-foot')!.hidden).toBe(true);
  });

  it('fetches the seeks when the tab is opened, not again for a re-click', async () => {
    const board = await mountWith({ seeks: [] });
    const atMount = seekCalls;
    corrTab(board).click();
    await flush();
    expect(seekCalls).toBe(atMount + 1);
    corrTab(board).click();
    await flush();
    expect(seekCalls).toBe(atMount + 1);
    // Switching away does not fetch; coming back does.
    board.querySelector<HTMLButtonElement>('.pp-tab')!.click();
    await flush();
    expect(seekCalls).toBe(atMount + 1);
    corrTab(board).click();
    await flush();
    expect(seekCalls).toBe(atMount + 2);
  });

  it('is laid over the covered bot list, so the panel keeps one height on every tab', () => {
    const board = buildPlayPanel('en', { hydrate: false });
    const computer = board.querySelector<HTMLElement>('.pp-view-computer')!;
    corrTab(board).click();
    expect(corrView(board).hidden).toBe(false);
    // The bot list stays in flow (it sets the card's height), only covered.
    expect(computer.hidden).toBe(false);
    expect(computer.classList.contains('is-covered')).toBe(true);
    expect(corrView(board).parentElement).toBe(computer.parentElement);
    // Not remembered as the opening tab.
    const again = buildPlayPanel('en', { hydrate: false });
    expect(again.querySelector('.pp-tab.is-active')?.textContent).toBe('Play the computer');
    const css = readFileSync('src/landing-play-panel.css', 'utf8');
    expect(css).toMatch(/\.pp-view-person,\s*\.pp-view-corr \{\s*position: absolute;\s*inset: 0;/);
    expect(css).not.toMatch(/pp-view-moves|pp-move-rows|pp-moves-foot/);
  });

  it('filters standing host seeks out of Play a person offers and badge, while keeping them on the Correspondence tab', async () => {
    setResolvedSignedIn(true);
    const seeks = [
      seek('user-1', { gameSpecId: 'xiangqi', daysPerMove: 3 }),
      {
        ...seek('host-standing:xiangqi', { gameSpecId: 'xiangqi', daysPerMove: 2 }),
        creatorName: 'Brian',
        creatorHandle: 'brianhliou-dev',
        isHostStanding: true,
      },
      {
        ...seek('host-standing:jieqi', { gameSpecId: 'jieqi', daysPerMove: 2 }),
        creatorName: 'Brian',
        creatorHandle: 'brianhliou-dev',
        isHostStanding: true,
      },
    ];
    const board = await mountWith({ seeks });

    // Play a person tab badge counts only non-standing offers (1 user seek, not the 2 standing ones).
    const personTab = [...board.querySelectorAll<HTMLButtonElement>('.pp-tab')].find((b) =>
      b.textContent?.includes('Play a person'),
    )!;
    expect(personTab.querySelector('.pp-badge')?.textContent).toBe('1');
    personTab.click();
    await flush();
    const offerChips = [...board.querySelectorAll<HTMLElement>('.pp-view-person .pp-offer')];
    expect(offerChips).toHaveLength(1);
    expect(offerChips[0]?.textContent).toContain('Player user-1');
    expect(offerChips[0]?.textContent).not.toContain('Brian');

    // Correspondence tab shows user seek FIRST, then both standing host seeks with is-host-standing.
    const view = await openTab(board);
    const cards = [...view.querySelectorAll<HTMLElement>('.current-game-card.is-seek')];
    expect(cards.map((c) => c.dataset.seekId)).toEqual([
      'user-1',
      'host-standing:xiangqi',
      'host-standing:jieqi',
    ]);
    expect(cards[0]?.classList.contains('is-host-standing')).toBe(false);
    expect(cards[1]?.classList.contains('is-host-standing')).toBe(true);
    expect(cards[2]?.classList.contains('is-host-standing')).toBe(true);
  });
});

/** The /account form's stand-in: one button that signs in as the real form
 *  does (the shared signed-in state first, then the form's success). */
function stubSignInForm(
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
