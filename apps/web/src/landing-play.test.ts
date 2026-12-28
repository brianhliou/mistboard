import {
  canonicalVariantOrderIndex,
  DARK_CHESS_SPEC_ID,
  DARK_XIANGQI_SPEC_ID,
  type GameSpecId,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analytics from './analytics.js';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import { setInlineSignInFormLoaderForTest } from './inline-sign-in.js';
import { fetchPlayableEnginesOnce } from './landing.js';
import {
  buildLandingPlayPanel,
  buildLobbyPanel,
  buildLobbyRequestsWindow,
  joinLobbyFromPlay,
  type LandingRoomSetup,
  LOBBY_JOIN_ERROR_MS,
  LOBBY_JOIN_TIMEOUT_MS,
  landingPlayDeepLinkAccepts,
  maybeOpenPlayDeepLink,
  openLandingSetupDialog,
  roomCreationRequestBody,
  setRoomNavigator,
} from './landing-play.js';
import { resetLiveStatsCacheForTests } from './live-stats-client.js';
import { withdrawLobbySeeks } from './lobby-seek-registry.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedSignedIn } from './signed-in-state.js';
import { type AuthUser, landingPhoneMediaQuery } from './site-shell.js';
import {
  resetThreeKingdomsBanqiRosterForTests,
  setThreeKingdomsBanqiEngineOptions,
} from './three-kingdoms-banqi-access.js';
import { jungleFlipEngineOptions, setJungleFlipEngineOptions } from './variant-tenant/registry.js';
import { ENGINE_OFFER_AFTER_MS } from './web-utils.js';
import { writeStoredXiangqiPieceSet } from './xiangqi-appearance-storage.js';

// The public shelf keeps the xiangqi family together, pairs Fog Xiangqi with
// Fog Chess, then closes with Jungle + Flip Jungle.
const BASELINE_PICKER_SPECS = [
  'jieqi',
  'banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
];

// /api/live-stats reads are shared through a module cache; start each test cold.
beforeEach(() => {
  resetLiveStatsCacheForTests();
  setJungleFlipEngineOptions([]);
});

// These pin the old desktop accordion (still reachable with ?setup=accordion);
// the default desktop layout opens every row, like the phone sheet.
const useAccordionSetup = (): void => window.history.replaceState(null, '', '/?setup=accordion');

describe('landing play panel', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
  });

  afterEach(() => {
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
    window.localStorage.clear();
    setRatedModeEnabled(false);
    setResolvedSignedIn(undefined);
    setRoomNavigator(null);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    '#1111 shows account requirements and a primary sign-in action before any press (%s)',
    async (locale) => {
      await ensureLocaleCatalog(locale);
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setRatedModeEnabled(true, true);
      setResolvedSignedIn(false);
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      // Find opponent posts an open seek, which needs an account.
      openLandingSetupDialog({
        mode: 'lobby',
        initialGameSpecId: 'jieqi',
        initialRated: false,
        locale,
      });

      clickModalButton(t('setup.correspondence', {}, locale));
      const notice = document.querySelector<HTMLElement>('.landing-setup-correspondence-notice');
      expect(notice?.hidden).toBe(false);
      expect(notice?.textContent).toBe(t('setup.correspondenceAccountExplanation', {}, locale));
      const signIn = () => document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
      expect(signIn()?.hidden).toBe(false);
      expect(signIn()?.textContent).toBe(t('correspondence.hostSignIn', {}, locale));
      expect(document.querySelector<HTMLButtonElement>('button.landing-setup-start')?.hidden).toBe(
        true,
      );
      expect(document.querySelector('.landing-setup-status a')).toBeNull();

      clickModalButton(t('setup.realTime', {}, locale));
      expect(notice?.hidden).toBe(true);
      expect(signIn()?.hidden).toBe(true);
      clickModalButton(t('play.rated', {}, locale));
      const ratedNotice = document.querySelector<HTMLElement>(
        '[data-setup-section="gameType"] .landing-setup-account-notice',
      );
      expect(ratedNotice?.hidden).toBe(false);
      expect(ratedNotice?.textContent).toBe(t('lobby.panelRatedSignIn', {}, locale));
      expect(signIn()?.hidden).toBe(false);
      // Only the author's offer loads (for the Play row); nothing starts a game.
      expect(
        fetchSpy.mock.calls.filter(([url]) => String(url) !== '/api/correspondence/host'),
      ).toEqual([]);

      // A guest's casual friend invite opens a direct room (#1059): no wall.
      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
      openLandingSetupDialog({
        mode: 'pvp',
        initialGameSpecId: 'jieqi',
        initialRated: false,
        initialTimeMode: 'correspondence',
        locale,
      });
      expect(signIn()?.hidden).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button.landing-setup-start')?.hidden).toBe(
        false,
      );
      expect(
        [...document.querySelectorAll<HTMLElement>('.landing-setup-account-notice')].every(
          (el) => el.hidden,
        ),
      ).toBe(true);

      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
      setResolvedSignedIn(true);
      openLandingSetupDialog({
        mode: 'pvp',
        initialGameSpecId: 'jieqi',
        initialRated: true,
        initialTimeMode: 'correspondence',
        locale,
      });
      expect(signIn()?.hidden).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('button.landing-setup-start')?.hidden).toBe(
        false,
      );
      expect(
        [...document.querySelectorAll<HTMLElement>('.landing-setup-account-notice')].every(
          (el) => el.hidden,
        ),
      ).toBe(true);
    },
  );

  it.each(['friend', 'lobby'] as const)(
    '#1111 returns from sign-in with every rated setup choice kept (%s)',
    (play) => {
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setRatedModeEnabled(true, true);
      setResolvedSignedIn(false);
      for (const correspondence of [false, true]) {
        openLandingSetupDialog({
          mode: play === 'friend' ? 'pvp' : 'lobby',
          initialGameSpecId: 'jieqi',
          initialRated: false,
        });
        if (correspondence) {
          clickModalButton('Correspondence');
          clickModalTimeControl('7');
        } else {
          clickModalTimeControl('5 + 5');
        }
        if (play === 'friend') clickModalColor('Black');
        clickModalButton('Rated');
        const link = document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
        expect(link?.hidden).toBe(false);
        const href = new URL(link!.href);
        expect(href.pathname).toBe('/account');
        const referrer = href.searchParams.get('referrer')!;
        const params = new URL(referrer, window.location.origin).searchParams;
        expect(params.get('rated')).toBe('1');
        expect(params.get('tc')).toBe(correspondence ? 'corr' : '5m5');
        if (correspondence) expect(params.get('days')).toBe('7');
        document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
        window.localStorage.clear();
        setResolvedSignedIn(true);
        window.history.replaceState(null, '', referrer);
        maybeOpenPlayDeepLink([]);
        expect(selectedVariantSpec()).toBe('jieqi');
        expect(
          document.querySelector('[data-setup-section="gameType"] button[aria-checked="true"]')
            ?.textContent,
        ).toBe('Rated');
        expect(selectedModalTimeControl()).toBe(correspondence ? '7 days' : '5 + 5');
        if (play === 'friend') expect(selectedModalColor()).toBe('Black');
        expect(
          document.querySelector<HTMLButtonElement>('button.landing-setup-start')?.hidden,
        ).toBe(false);
        expect(document.querySelector<HTMLAnchorElement>('a.landing-setup-start')?.hidden).toBe(
          true,
        );
        expect(window.location.search).toBe('');
        document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
        setResolvedSignedIn(false);
      }
    },
  );

  // #1321: the same rated setup, signed in over the dialog instead of on
  // /account. Nothing navigates; a success swaps the sign-in link back to Start
  // with every pick still made, and a cancel leaves the dialog as it was.
  it.each(['friend', 'lobby'] as const)(
    '#1321 signs in over the setup dialog and keeps Rated ready to start (%s)',
    async (play) => {
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setRatedModeEnabled(true, true);
      setResolvedSignedIn(false);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status: 503 })),
      );
      setInlineSignInFormLoaderForTest(async () => ({ buildInlineLoginForm: stubSignInForm }));
      try {
        openLandingSetupDialog({
          mode: play === 'friend' ? 'pvp' : 'lobby',
          initialGameSpecId: 'jieqi',
          initialRated: false,
        });
        clickModalTimeControl('5 + 5');
        if (play === 'friend') clickModalColor('Black');
        clickModalButton('Rated');
        const link = () => document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
        const start = () => document.querySelector<HTMLButtonElement>('button.landing-setup-start');
        const ratedPicked = () =>
          document.querySelector('[data-setup-section="gameType"] button[aria-checked="true"]')
            ?.textContent;
        const click = () => {
          const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
          link()!.dispatchEvent(event);
          return event;
        };

        expect(click().defaultPrevented).toBe(true);
        expect(document.querySelector('.inline-sign-in-dialog')?.getAttribute('data-source')).toBe(
          'rated-toggle',
        );
        await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
        // Escape closes the sign-in form only, never the setup dialog under it.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
        expect(document.querySelector('.landing-setup-close')).not.toBeNull();
        expect(ratedPicked()).toBe('Rated');
        expect(link()?.hidden).toBe(false);
        expect(start()?.hidden).toBe(true);

        click();
        await vi.waitFor(() => expect(document.querySelector('.stub-sign-in')).not.toBeNull());
        document.querySelector<HTMLButtonElement>('.stub-sign-in')!.click();
        expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
        expect(window.location.pathname).toBe('/');
        expect(selectedVariantSpec()).toBe('jieqi');
        expect(ratedPicked()).toBe('Rated');
        expect(selectedModalTimeControl()).toBe('5 + 5');
        if (play === 'friend') expect(selectedModalColor()).toBe('Black');
        expect(link()?.hidden).toBe(true);
        expect(start()?.hidden).toBe(false);
        expect(
          [...document.querySelectorAll<HTMLElement>('.landing-setup-account-notice')].every(
            (el) => el.hidden,
          ),
        ).toBe(true);
        document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
      } finally {
        setInlineSignInFormLoaderForTest(null);
      }
    },
  );

  it.each(['true', 'false'])(
    'keeps fog bots out of all hero lobby buckets and backfills (xiangqi mahjong enabled: %s)',
    (mahjongEnabled) => {
      vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', mahjongEnabled);
      vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
      vi.useFakeTimers({ toFake: ['Date'] });
      const buckets: Set<string | undefined>[] = [];
      for (let bucket = 0; bucket < 6; bucket++) {
        vi.setSystemTime(new Date((82_620 + bucket) * 6 * 60 * 60 * 1_000));
        const panel = buildLobbyPanel('en', { hydrate: false });
        const specs = new Set(
          [...panel.querySelectorAll<HTMLElement>('.landing-lobby-seed')].map(
            (row) => row.dataset.gameSpec,
          ),
        );
        expect(specs.size).toBe(6);
        expect(specs).not.toContain(DARK_CHESS_SPEC_ID);
        expect(specs).not.toContain(DARK_XIANGQI_SPEC_ID);
        buckets.push(specs);
      }
      const expected = [
        'xiangqi',
        'jieqi',
        'banqi',
        'duck-xiangqi',
        'crazyhouse-xiangqi',
        'jungle',
        'jungle-flip',
        ...(mahjongEnabled === 'true' ? ['xiangqi-mahjong'] : []),
      ];
      for (let bucket = 0; bucket < buckets.length; bucket++) {
        expect(new Set([...buckets[bucket]!, ...buckets[(bucket + 1) % buckets.length]!])).toEqual(
          new Set(expected),
        );
      }
    },
  );

  it('keeps both fog variants in the Play panel computer picker', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Play a bot');

    expect(variantPickerSpecs()).toContain(DARK_CHESS_SPEC_ID);
    expect(variantPickerSpecs()).toContain(DARK_XIANGQI_SPEC_ID);
  });

  it('hides parked chess variants in production without client launch flags', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Challenge a friend');

    expect(variantPickerSpecs()).toEqual(BASELINE_PICKER_SPECS);
  });

  it('hides the bot row when only one bot is available', () => {
    useAccordionSetup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    // Dark chess is the variant whose bot roster comes from the passed-in list
    // (empty here); the dialog opens on xiangqi, which has its own tenant bots.
    selectModalVariant('dark-chess');
    const overlay = document.querySelector('.landing-setup-overlay');

    expect(document.querySelector<HTMLElement>('[data-setup-section="engine"]')?.hidden).toBe(true);
    expect(overlay?.textContent).not.toContain('Random Legal');
  });

  it('localizes the first-screen play actions', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );

    const panel = buildLandingPlayPanel([], { locale: 'zh-Hant' });
    document.body.append(panel);

    // The panel is the single unified Play button; the per-opponent choices
    // localize inside the dialog's switcher.
    expect(panel.textContent).toContain('開始對局');
    openPlaySetup(panel, '對戰機器人');
    const switcher = document.querySelector('.landing-setup-mode-switcher');
    expect(switcher?.textContent).toContain('電腦');
    expect(switcher?.textContent).toContain('好友');
    expect(switcher?.textContent).toContain('線上');
  });

  it('renders only one homepage Play action in each locale', () => {
    for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
      const panel = buildLandingPlayPanel([], { locale });
      expect(panel.querySelectorAll('.landing-play-action')).toHaveLength(1);
      expect(panel.querySelector('.landing-play-quick')).toBeNull();
      expect(panel.querySelector('.landing-play-action')?.textContent).toContain(
        t('play.playGame', {}, locale),
      );
    }
  });

  it('localizes the play setup dialog shell', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );

    const panel = buildLandingPlayPanel([], { locale: 'zh-Hant' });
    document.body.append(panel);

    openPlaySetup(panel, '挑戰好友');

    expect(document.querySelector('.landing-setup-title')?.textContent).toBe('開始對局');
    expect(document.querySelector('[aria-label="計分方式"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="棋種"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="用時"]')).not.toBeNull();
    // Xiangqi pivot: DMX is hidden from the picker; assert a still-visible
    // xiangqi variant card (Dark Xiangqi) localizes instead.
    expect(document.body.textContent).toContain('迷霧象棋');
    expect(document.querySelector('.landing-setup-start')?.textContent).toBe('建立房間');
    expect(document.querySelector('.landing-setup-close')?.getAttribute('aria-label')).toBe(
      '關閉設定',
    );
  });

  it('puts Opponent first and shows Bot when there are multiple choices in the legacy accordion', () => {
    useAccordionSetup();
    vi.stubEnv('VITE_XIANGQI_ENABLED', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    expect(document.querySelector('.landing-setup-title')?.textContent).toBe('Play a game');
    selectModalVariant('dark-chess');
    // Bot games never rate, so the bot flow has no game type row (#1334).
    expect(setupSectionOrder()).toEqual(['opponent', 'variant', 'time', 'side']);
    selectModalVariant('dark-xiangqi');
    expect(document.querySelector<HTMLElement>('[data-setup-section="gameType"]')?.hidden).toBe(
      true,
    );
    selectModalVariant('xiangqi');
    expect(setupSectionOrder()).toEqual(['opponent', 'engine', 'variant', 'time', 'side']);

    openPlaySetup(panel, 'Challenge a friend');
    expect(setupSectionOrder()).toEqual([
      'opponent',
      'pace',
      'variant',
      'time',
      'side',
      'gameType',
    ]);

    openPlaySetup(panel, 'Find opponent');
    expect(setupSectionOrder()).toEqual(['opponent', 'pace', 'variant', 'time', 'gameType']);
  });

  it('uses chess kings for Fog Chess and red/blue elephants for Jungle sides', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('dark-chess');
    const kings = document.querySelectorAll('.landing-color-piece.chess svg');
    expect(kings).toHaveLength(4);
    expect([...kings].every((king) => king.getAttribute('viewBox') === '0 0 45 45')).toBe(true);

    selectModalVariant('jungle');
    const options = [...document.querySelectorAll<HTMLElement>('.landing-color-option')];
    expect(
      options.map((option) => option.querySelector('.landing-color-label')?.textContent),
    ).toEqual(['Red', 'Random', 'Blue']);
    expect(
      [...options[0]!.querySelectorAll<HTMLImageElement>('.landing-color-piece.jungle img')].map(
        (image) => image.getAttribute('src'),
      ),
    ).toEqual(['/piece-sets/jungle/dobutsu/red-elephant.png?v=3']);
    expect(
      [...options[1]!.querySelectorAll<HTMLImageElement>('.landing-color-piece.jungle img')].map(
        (image) => image.getAttribute('src'),
      ),
    ).toEqual([
      '/piece-sets/jungle/dobutsu/red-elephant.png?v=3',
      '/piece-sets/jungle/dobutsu/black-elephant.png?v=3',
    ]);
    expect(
      [...options[2]!.querySelectorAll<HTMLImageElement>('.landing-color-piece.jungle img')].map(
        (image) => image.getAttribute('src'),
      ),
    ).toEqual(['/piece-sets/jungle/dobutsu/black-elephant.png?v=3']);
  });

  it('localizes the open lobby requests window', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          requests: [
            {
              gameSpecId: 'dark-chess',
              rated: false,
              timeControl: { initialMs: 180_000, incrementMs: 2_000 },
              waitingMs: 65_000,
            },
          ],
        }),
      ),
    );

    const shell = buildLobbyRequestsWindow('zh-Hant');
    document.body.append(shell);
    await flushPromises();

    expect(shell.getAttribute('aria-label')).toBe('公開配對請求');
    expect(shell.textContent).toContain('公開請求');
    expect(shell.textContent).toContain('1 個等待中');
    expect(shell.textContent).toContain('休閒');
    expect(shell.textContent).toContain('已等待 1分鐘');
    expect(shell.textContent).not.toMatch(/\d+[sm]\b/);
    expect(shell.querySelector('button')?.textContent).toBe('加入');
  });

  it('shows finalized one-color markers for the baseline picker variants', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');
    vi.stubEnv('VITE_JIEQI_ENABLED', 'false');
    vi.stubEnv('VITE_BANQI_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');

    expect(variantPickerPresent()).toBe(true);
    expect(variantPickerSpecs()).toEqual(BASELINE_PICKER_SPECS);
    expect(
      document.querySelector(
        '.landing-variant-card[data-game-spec="dark-chess"] span[data-variant-marker-id="dark-chess"]',
      ),
    ).not.toBeNull();
    // Mini Xiangqi is hidden from the baseline picker post-pivot; assert a
    // still-listed xiangqi variant renders its marker instead.
    expect(
      document.querySelector(
        '.landing-variant-card[data-game-spec="dark-xiangqi"] span[data-variant-marker-id="dark-xiangqi"]',
      ),
    ).not.toBeNull();
  });

  it('starts setup on Opponent and shows all offered variants together', () => {
    useAccordionSetup();
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');

    expect(activeSetupSection()).toBe('opponent');
    expect(document.querySelector('[aria-label="Game group"]')).toBeNull();
    expect(visibleVariantPickerSpecs()).toEqual(BASELINE_PICKER_SPECS);
    expect(selectedVariantSpec()).toBe('dark-chess');

    selectModalVariant('crazyhouse-xiangqi');

    expect(activeSetupSection()).toBe('time');
    expect(selectedVariantSpec()).toBe('crazyhouse-xiangqi');
  });

  it('opens a first-time player on the flagship variant, not the fog one', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    for (const entry of ['Play a bot', 'Challenge a friend', 'Find opponent']) {
      openPlaySetup(panel, entry);
      expect(selectedVariantSpec()).toBe('xiangqi');
      document.querySelector('.landing-setup-overlay')?.remove();
    }
  });

  it('does not render game groups in the engine flow', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');

    expect(document.querySelector('[aria-label="Game group"]')).toBeNull();
    expect(variantPickerSpecs()).toContain('dark-chess');
    expect(variantPickerSpecs()).toContain('dark-xiangqi');
    const darkXiangqi = document.querySelector<HTMLButtonElement>(
      '.landing-variant-card[data-game-spec="dark-xiangqi"]',
    );
    expect(darkXiangqi?.disabled).toBe(false);
  });

  it('creates dark chess rooms with a canonical game spec id behind the Variant UI', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/dark_home' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('dark-chess');
    const createButton = [...document.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === 'Create room',
    );
    createButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    const roomCall = fetchSpy.mock.calls.find(([input]) => String(input) === '/api/rooms');
    expect(roomCall).toBeDefined();
    expect(JSON.parse(String(roomCall?.[1]?.body))).toEqual({
      mode: 'pvp',
      gameSpecId: 'dark-chess',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
      rated: false,
      preferredColor: 'random',
    });
    expect(window.location.pathname).toBe('/room/dark_home');
  });

  it('remembers start setup separately for engine, friend, and lobby entry points', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/sticky' });
      if (String(input) === '/api/lobby' && init?.method === 'POST') {
        return jsonResponse({ status: 'waiting', ticketId: 'sticky-ticket', pollAfterMs: 60_000 });
      }
      return jsonResponse({ requests: [] });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    clickModalButton('1 + 1');
    clickModalColor('Black');
    clickModalButton('Start game');
    await flushPromises();
    document.querySelector('.landing-setup-overlay')?.remove();

    // Each entry point starts at the variant's default pace (xiangqi = 10+5)
    // until that entry point has remembered a choice of its own.
    openPlaySetup(panel, 'Challenge a friend');
    expect(selectedModalTimeControl()).toBe('10 + 5');
    expect(selectedModalColor()).toBe('Random');
    // Xiangqi is the default variant, so the colour row reads Red/Random/Black.
    clickModalColor('Red');
    clickModalButton('Create room');
    await flushPromises();
    document.querySelector('.landing-setup-overlay')?.remove();

    openPlaySetup(panel, 'Find opponent');
    expect(selectedModalTimeControl()).toBe('10 + 5');
    // Find opponent has no side row: the server assigns colors.
    expect(document.querySelector<HTMLElement>('[data-setup-section="side"]')?.hidden ?? true).toBe(
      true,
    );
    clickModalButton('1 + 1');
    clickModalButton('Find opponent');
    await flushPromises();
    document.querySelector('.landing-setup-overlay')?.remove();

    openPlaySetup(panel, 'Play a bot');
    expect(selectedModalTimeControl()).toBe('1 + 1');
    expect(selectedModalColor()).toBe('Black');
    document.querySelector('.landing-setup-overlay')?.remove();

    openPlaySetup(panel, 'Challenge a friend');
    expect(selectedModalTimeControl()).toBe('10 + 5');
    expect(selectedModalColor()).toBe('Red');
    document.querySelector('.landing-setup-overlay')?.remove();

    openPlaySetup(panel, 'Find opponent');
    expect(selectedModalTimeControl()).toBe('1 + 1');
  });

  describe('bot start status (reported 2026-12-13)', () => {
    const checking = () => t('setup.checkingEngineSeats', {}, 'en');

    // Starts a bot game with the given /api/rooms answer and records every text
    // the status line and the start button take, so a one-frame flash counts.
    async function startBotGame(rooms: () => Promise<Response>) {
      vi.useFakeTimers();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === '/api/rooms') return rooms();
          if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
          return jsonResponse({}, { status: 404 });
        }),
      );
      const navigated: string[] = [];
      setRoomNavigator((url) => navigated.push(url));
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);
      openPlaySetup(panel, 'Play a bot');
      const status = document.querySelector<HTMLElement>('.landing-setup-status')!;
      const start = document.querySelector<HTMLButtonElement>('.landing-setup-start')!;
      const statusTexts: string[] = [];
      const buttonTexts: string[] = [];
      const record = () => {
        statusTexts.push(status.textContent ?? '');
        buttonTexts.push(start.textContent ?? '');
      };
      const observer = new MutationObserver(record);
      observer.observe(status, { childList: true, characterData: true, subtree: true });
      observer.observe(start, { childList: true, characterData: true, subtree: true });
      clickModalButton('Start game');
      record();
      return { status, start, statusTexts, buttonTexts, navigated, observer };
    }

    it('a fast start goes to the game without any status text', async () => {
      const run = await startBotGame(async () => jsonResponse({ url: '/room/fast_bot' }));
      expect(run.start.disabled).toBe(true);
      expect(run.start.getAttribute('aria-busy')).toBe('true');
      await vi.advanceTimersByTimeAsync(2_000);
      run.observer.disconnect();

      expect(run.navigated).toEqual(['/room/fast_bot']);
      expect(run.statusTexts).not.toContain(checking());
      expect(run.statusTexts.every((text) => text === '')).toBe(true);
      expect(run.buttonTexts.some((text) => text.includes(t('setup.creating', {}, 'en')))).toBe(
        false,
      );
    });

    it('a slow start says it is checking the bot only after the wait passes 600 ms', async () => {
      let answer: (response: Response) => void = () => {};
      const run = await startBotGame(() => new Promise<Response>((resolve) => (answer = resolve)));
      await vi.advanceTimersByTimeAsync(599);
      expect(run.status.textContent).toBe('');
      expect(run.start.disabled).toBe(true);

      await vi.advanceTimersByTimeAsync(1);
      expect(run.status.textContent).toBe(checking());
      expect(run.start.textContent).toContain(t('setup.creating', {}, 'en'));
      expect(run.start.disabled).toBe(true);

      answer(jsonResponse({ url: '/room/slow_bot' }));
      await vi.advanceTimersByTimeAsync(0);
      run.observer.disconnect();
      expect(run.navigated).toEqual(['/room/slow_bot']);
    });

    it('a failed start still shows the error and frees the button', async () => {
      const analytics = await import('./analytics.js');
      const track = vi.spyOn(analytics, 'track');
      const run = await startBotGame(async () =>
        jsonResponse({ error: 'engine_unavailable' }, { status: 503 }),
      );
      await vi.advanceTimersByTimeAsync(2_000);
      run.observer.disconnect();

      expect(run.navigated).toEqual([]);
      expect(run.status.textContent).toBe(t('home.setupErrorEngineUnavailable', {}, 'en'));
      expect(run.statusTexts).not.toContain(checking());
      expect(run.start.disabled).toBe(false);
      // #1418: the failure is reported with its code and the variant.
      expect(track).toHaveBeenCalledWith(
        'room_create_failed',
        expect.objectContaining({ mode: 'pve', reason: 'engine_unavailable' }),
      );
    });

    // #1459: the one-game refusal is a working limit, not a failure, so it stays
    // out of the room_create_failed alert and has an event of its own.
    it('a refused second bot game is not reported as a failed start', async () => {
      const analytics = await import('./analytics.js');
      const track = vi.spyOn(analytics, 'track');
      track.mockClear();
      const run = await startBotGame(async () =>
        jsonResponse(
          {
            error: 'bot_game_in_progress',
            roomId: 'bot-live',
            url: '/room/bot-live',
            game: {
              gameSpecId: 'xiangqi',
              opponents: [{ botId: 'misty', isEngine: true, name: 'Misty' }],
              roomId: 'bot-live',
              url: '/room/bot-live',
              yourTurn: true,
            },
          },
          { status: 409 },
        ),
      );
      await vi.advanceTimersByTimeAsync(2_000);
      run.observer.disconnect();
      for (const node of document.querySelectorAll('dialog, .game-in-progress-ask')) node.remove();

      expect(run.navigated).toEqual([]);
      expect(run.start.disabled).toBe(false);
      expect(track).not.toHaveBeenCalledWith('room_create_failed', expect.anything());
      expect(track).toHaveBeenCalledWith(
        'bot_game_in_progress_shown',
        expect.objectContaining({ mode: 'pve' }),
      );
    });
  });

  // A rules-page CTA names no side, and landing on second means the board moves
  // before the visitor has touched anything. On the flip pair the picker is move
  // order rather than ink, so "Second" is the whole first impression.
  for (const { gameSpecId, label } of [
    { gameSpecId: 'jungle-flip', label: 'First' },
    { gameSpecId: 'banqi', label: 'First' },
    { gameSpecId: 'jieqi', label: 'Red' },
  ]) {
    it(`opens a ${gameSpecId} engine deep link on the first mover`, async () => {
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
        if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/first_mover' });
        return jsonResponse({}, { status: 404 });
      });
      vi.stubGlobal('fetch', fetchSpy);
      setRoomNavigator(() => {});
      window.history.replaceState(null, '', `/?play=computer&gameSpecId=${gameSpecId}`);

      maybeOpenPlayDeepLink([]);
      expect(selectedModalColor()).toBe(label);

      clickModalButton('Start game');
      await flushPromises();

      expect(roomPostBody(fetchSpy)).toMatchObject({
        mode: 'pve',
        gameSpecId,
        preferredColor: 'red',
      });
    });
  }

  it('preselects a linked bot over the remembered one without starting a game', () => {
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL) =>
      jsonResponse({ playing: 0, online: 0 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    window.localStorage.setItem(
      'mistboard:setup:pve',
      JSON.stringify({ engineIdByGameSpec: { jieqi: 'pikafish-jieqi-level-5' } }),
    );
    window.history.replaceState(
      null,
      '',
      '/?play=computer&gameSpecId=jieqi&engineId=pikafish-jieqi-level-1&utm_source=article',
    );

    maybeOpenPlayDeepLink([]);

    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')?.value).toBe(
      'pikafish-jieqi-level-1',
    );
    expect(window.location.search).toBe('?utm_source=article');
    expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/rooms')).toBe(false);
    expect(
      JSON.parse(window.localStorage.getItem('mistboard:setup:pve')!).engineIdByGameSpec.jieqi,
    ).toBe('pikafish-jieqi-level-5');
  });

  it.each(['unknown-bot', 'fairy-stockfish-xiangqi-level-1'])(
    'ignores an unavailable linked bot %s and keeps the remembered choice',
    (engineId) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
      );
      window.localStorage.setItem(
        'mistboard:setup:pve',
        JSON.stringify({ engineIdByGameSpec: { jieqi: 'pikafish-jieqi-level-5' } }),
      );
      window.history.replaceState(
        null,
        '',
        `/?play=computer&gameSpecId=jieqi&engineId=${engineId}`,
      );

      maybeOpenPlayDeepLink([]);

      expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')?.value).toBe(
        'pikafish-jieqi-level-5',
      );
    },
  );

  // Fortress and Atomic Xiangqi retired on 2026-10-11. An old "play the
  // computer" link (the brianhliou.com post) still opens setup, but on another
  // variant: the dialog never names a retired one, and the server would refuse
  // it anyway (410 retired_game_spec).
  it('never starts a retired variant from its old deep link', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/atomic_link' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    window.history.replaceState(null, '', '/?play=computer&gameSpecId=atomic-xiangqi');

    maybeOpenPlayDeepLink([]);
    expect(document.querySelector('.landing-setup-overlay')).not.toBeNull();

    clickModalButton('Start game');
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toMatchObject({ mode: 'pve' });
    expect(roomPostBody(fetchSpy)).not.toMatchObject({ gameSpecId: 'atomic-xiangqi' });
    expect(landingPlayDeepLinkAccepts('atomic-xiangqi')).toBe(false);
    expect(landingPlayDeepLinkAccepts('fortress-xiangqi')).toBe(false);
  });

  it('keeps the coin flip on Challenge a friend, where it is the fairness rule', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    expect(selectedModalColor()).toBe('Random');
  });

  // Brian's playtest (2026-10-02): the postgame "Challenge a friend" opened on
  // Black, the side his last friend dialog remembered. The postgame link asks
  // for the coin flip explicitly, and the stored pick must not override it.
  it('opens the postgame friend link on Random over a remembered side', () => {
    window.localStorage.setItem(
      'mistboard:setup:pvp',
      JSON.stringify({ gameSpecId: 'xiangqi', preferredColor: 'black' }),
    );
    window.history.replaceState(null, '', '/?play=friend&variant=xiangqi');
    maybeOpenPlayDeepLink([]);
    // The remembered pick still wins on a plain friend link.
    expect(selectedModalColor()).toBe('Black');
    document.querySelector('.landing-setup-overlay')?.remove();

    window.history.replaceState(null, '', '/?play=friend&variant=xiangqi&side=random');
    maybeOpenPlayDeepLink([]);
    expect(selectedModalColor()).toBe('Random');
    expect(window.location.search).toBe('');
  });

  it('a friend link offers Rated to a signed-in player and asks a guest to sign in', () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    window.history.replaceState(null, '', '/?play=friend&variant=xiangqi');
    maybeOpenPlayDeepLink([]);
    const ratedOption = () =>
      [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find((button) =>
        button.textContent?.startsWith('Rated'),
      );
    expect(ratedOption()?.textContent).toBe('Rated');
    expect(ratedOption()?.disabled).toBe(false);
    document.querySelector('.landing-setup-overlay')?.remove();

    setResolvedSignedIn(false);
    window.history.replaceState(null, '', '/?play=friend&variant=xiangqi');
    maybeOpenPlayDeepLink([]);
    expect(ratedOption()?.textContent).toBe('Rated');
    expect(ratedOption()?.disabled).toBe(false);
    ratedOption()?.click();
    expect(document.querySelector('a.landing-setup-start')?.textContent).toBe('Sign in to play');
  });

  // Sides are variant-declared, so an untouched default must not persist as if it
  // were a pick: xiangqi's 'red' coerces to the SECOND seat in any variant whose
  // first mover is not red, which would seat a player who never chose anything.
  it('does not let an untouched engine side follow the player into another variant', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/no_leak' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([
      { id: 'python-v2-v1.0', name: 'Misty', familyName: 'Misty', kind: 'fog-chess' },
    ]);
    document.body.append(panel);

    // Xiangqi (red opens): take the default without touching the picker.
    openPlaySetup(panel, 'Play a bot');
    expect(selectedModalColor()).toBe('Red');
    clickModalButton('Start game');
    await flushPromises();
    document.querySelector('.landing-setup-overlay')?.remove();
    // roomPostBody reads the FIRST /api/rooms POST; drop the xiangqi one so the
    // assertion below cannot pass on a stale call.
    fetchSpy.mockClear();

    // Fog Chess opens white. A remembered 'red' would coerce to Black here.
    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('dark-chess');
    expect(selectedModalColor()).toBe('White');

    clickModalButton('Start game');
    await flushPromises();
    expect(roomPostBody(fetchSpy)).toMatchObject({
      mode: 'pve',
      preferredColor: 'white',
    });
  });

  it('offers all eight Flip Jungle levels after runtime confirmation, defaults to 4 and posts the picked level', async () => {
    setJungleFlipEngineOptions(jungleFlipEngineOptions(true));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms')
        return jsonResponse({ url: '/jungle-flip/game/jgf_test' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('jungle-flip');
    const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!;
    expect([...picker.options].map((option) => option.value).sort()).toEqual(
      [
        ...Array.from({ length: 6 }, (_, index) => `misty-jungle-flip-level-${index + 1}`),
        'misty-jungle-flip',
        'misty-jungle-flip-level-8',
      ].sort(),
    );
    expect(picker.value).toBe('misty-jungle-flip-level-4');
    expect(document.querySelector<HTMLElement>('[data-setup-section="engine"]')?.hidden).toBe(
      false,
    );
    selectModalEngine('misty-jungle-flip-level-1');
    clickModalButton('Start game');
    await flushPromises();
    expect(roomPostBody(fetchSpy)).toMatchObject({
      gameSpecId: 'jungle-flip',
      engineId: 'misty-jungle-flip-level-1',
    });
    document.querySelector('.landing-setup-overlay')?.remove();
    openPlaySetup(panel, 'Play a bot');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')?.value).toBe(
      'misty-jungle-flip-level-1',
    );
  });

  // Regression (2026-12-19): before any roster answer, the Play menu read
  // Three Kingdoms and Fanfanqi as "Soon" / "no bot opponent yet".
  it('shows Three Kingdoms Banqi neutral, not Soon, until a roster answer says otherwise', () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    resetThreeKingdomsBanqiRosterForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    try {
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);
      openPlaySetup(panel, 'Play a bot');
      const tkCard = () =>
        document.querySelector<HTMLButtonElement>(
          '.landing-variant-card[data-game-spec="three-kingdoms-banqi"]',
        )!;
      expect(tkCard().classList.contains('landing-variant-card-disabled')).toBe(false);
      expect(tkCard().querySelector('.landing-variant-card-badge')).toBeNull();
      expect(tkCard().hasAttribute('title')).toBe(false);
      expect(tkCard().getAttribute('aria-busy')).toBe('true');
      expect(tkCard().disabled).toBe(true);

      // A successful answer with no TK bot is what greys it out.
      setThreeKingdomsBanqiEngineOptions([]);
      expect(tkCard().classList.contains('landing-variant-card-disabled')).toBe(true);
      expect(tkCard().querySelector('.landing-variant-card-badge')?.textContent).toBe(
        t('setup.soon', {}, 'en'),
      );
      expect(tkCard().hasAttribute('aria-busy')).toBe(false);
    } finally {
      setThreeKingdomsBanqiEngineOptions([]);
    }
  });

  it('offers Three Kingdoms Banqi in the open Play dialog as soon as its roster lands', () => {
    vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
    setThreeKingdomsBanqiEngineOptions([]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    try {
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);
      openPlaySetup(panel, 'Play a bot');
      const tkCard = () =>
        document.querySelector<HTMLButtonElement>(
          '.landing-variant-card[data-game-spec="three-kingdoms-banqi"]',
        );
      const soon = t('setup.soon', {}, 'en');
      // No roster yet: the bot flow greys Three Kingdoms out.
      expect(tkCard()?.disabled).toBe(true);
      expect(tkCard()?.querySelector('.landing-variant-card-badge')?.textContent).toBe(soon);
      const selectedBefore = selectedVariantSpec();

      setThreeKingdomsBanqiEngineOptions(
        Array.from({ length: 8 }, (_, i) => ({
          id: `misty-three-kingdoms-banqi-level-${i + 1}`,
          name: `Misty Level ${i + 1}`,
          familyName: 'Misty',
          kind: 'container',
        })),
      );

      // Same dialog, no Lobby/Bot toggle: the card is playable and the pick kept.
      expect(tkCard()?.disabled).toBe(false);
      expect(tkCard()?.classList.contains('landing-variant-card-disabled')).toBe(false);
      expect(tkCard()?.querySelector('.landing-variant-card-badge')).toBeNull();
      expect(selectedVariantSpec()).toBe(selectedBefore);
      selectModalVariant('three-kingdoms-banqi');
      expect(selectedVariantSpec()).toBe('three-kingdoms-banqi');
      expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')?.value).toBe(
        'misty-three-kingdoms-banqi-level-4',
      );
    } finally {
      setThreeKingdomsBanqiEngineOptions([]);
    }
  });

  it('hides neural Flip Jungle L8 when runtime net confirmation is absent, missing or lost', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/engines/playable')
        return jsonResponse({
          engines: [{ id: 'fixture', name: 'Fixture', familyName: 'Fixture', kind: 'container' }],
          jungleFlipEngines: jungleFlipEngineOptions(false),
        });
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchSpy);
    for (const reload of [false, true]) {
      if (reload) {
        setJungleFlipEngineOptions(jungleFlipEngineOptions(true));
        await fetchPlayableEnginesOnce();
      }
      const panel = buildLandingPlayPanel([]);
      document.body.replaceChildren(panel);
      openPlaySetup(panel, 'Play a bot');
      selectModalVariant('jungle-flip');
      const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!;
      expect([...picker.options].map((option) => option.value)).toEqual(
        jungleFlipEngineOptions(false).map((tier) => tier.id),
      );
      expect(picker.value).toBe('misty-jungle-flip-level-4');
      document.querySelector('.landing-setup-overlay')?.remove();
    }
  });

  it('offers all eight Banqi levels, defaults to 4 and posts the picked level', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/banqi/game/bq_test' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('banqi');
    const picker = document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!;
    expect([...picker.options].map((option) => option.value).sort()).toEqual(
      [
        ...Array.from({ length: 6 }, (_, index) => `misty-banqi-level-${index + 1}`),
        'misty-banqi',
        'misty-banqi-level-8',
      ].sort(),
    );
    expect(picker.value).toBe('misty-banqi-level-4');
    expect(document.querySelector<HTMLElement>('[data-setup-section="engine"]')?.hidden).toBe(
      false,
    );
    selectModalEngine('misty-banqi-level-1');
    clickModalButton('Start game');
    await flushPromises();
    expect(roomPostBody(fetchSpy)).toMatchObject({
      gameSpecId: 'banqi',
      engineId: 'misty-banqi-level-1',
    });
    document.querySelector('.landing-setup-overlay')?.remove();
    openPlaySetup(panel, 'Play a bot');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')?.value).toBe(
      'misty-banqi-level-1',
    );
  });

  it('remembers an engine side the player actually picked', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/sticky_side' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('jungle-flip');
    expect(selectedModalColor()).toBe('First');
    clickModalColor('Second');
    clickModalButton('Start game');
    await flushPromises();
    expect(roomPostBody(fetchSpy)).toMatchObject({ preferredColor: 'black' });
    document.querySelector('.landing-setup-overlay')?.remove();

    openPlaySetup(panel, 'Play a bot');
    expect(selectedModalColor()).toBe('Second');
  });

  // Brian, 2026-10-23: with the international set the side picker still showed
  // 帥 and 將. It draws the general in the player's own piece set.
  it('draws the xiangqi side choices in the saved piece set', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const pickerFor = (pieceSet: 'international' | 'traditional') => {
      document.body.replaceChildren();
      writeStoredXiangqiPieceSet(pieceSet);
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);
      openPlaySetup(panel, 'Challenge a friend');
      selectModalVariant('xiangqi');
      return [...document.querySelectorAll<HTMLElement>('.landing-color-glyph')];
    };

    const international = pickerFor('international');
    expect(
      international.map((g) => g.querySelectorAll('.landing-color-piece.xiangqi svg').length),
    ).toEqual([1, 2, 1]);
    expect(international.map((g) => g.innerHTML).join('')).not.toMatch(/[帥將]/);
    expect(international[0]?.querySelector('svg')?.getAttribute('aria-label')).toBe('red general');

    const traditional = pickerFor('traditional');
    // The character set draws its own disc and outlined 帥, not the figure.
    expect(traditional[0]?.querySelector('svg')?.getAttribute('aria-label')).toBe('red general');
    expect(traditional[0]?.querySelector('image')).toBeNull();
    expect(international[0]?.querySelector('image')).not.toBeNull();
  });

  it('shows Banqi first and second move-order choices in the setup modal', async () => {
    vi.stubEnv('VITE_BANQI_ENABLED', 'true');
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/bq_home' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('banqi');

    const picker = document
      .querySelector('.landing-color-option')
      ?.closest<HTMLElement>('.landing-start-options');
    expect(picker?.getAttribute('aria-label')).toBe('Move order');
    expect(modalColorOptions()).toEqual([
      { label: 'First', glyph: '1', classes: 'landing-color-glyph banqi-seat' },
      { label: 'Random', glyph: '12', classes: 'landing-color-glyph random banqi-seat' },
      { label: 'Second', glyph: '2', classes: 'landing-color-glyph banqi-seat' },
    ]);

    clickModalColor('Second');
    clickModalButton('Create room');
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toEqual({
      mode: 'pvp',
      gameSpecId: 'banqi',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
      rated: false,
      preferredColor: 'black',
    });
    expect(window.location.pathname).toBe('/room/bq_home');
  });

  // #1054: Xiangqi Mahjong shows the same Move order row; the choice is who
  // deals the first hand, sent as the east/west seat the server reads.
  it.each([
    { label: 'Play a bot', button: 'Start game', pick: 'Second', expected: 'west' },
    { label: 'Play a bot', button: 'Start game', pick: 'First', expected: 'east' },
    { label: 'Challenge a friend', button: 'Create room', pick: 'First', expected: 'east' },
    { label: 'Challenge a friend', button: 'Create room', pick: 'Second', expected: 'west' },
    { label: 'Challenge a friend', button: 'Create room', pick: 'Random', expected: 'random' },
  ])(
    'shows Xiangqi Mahjong move order in $label and sends $pick as $expected',
    async ({ label, button, pick, expected }) => {
      vi.stubEnv('VITE_XIANGQI_MAHJONG_ENABLED', 'true');
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
        if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/xmj_home' });
        return jsonResponse({}, { status: 404 });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, label);
      selectModalVariant('xiangqi-mahjong');

      const picker = document
        .querySelector('.landing-color-option')
        ?.closest<HTMLElement>('.landing-start-options');
      expect(picker?.getAttribute('aria-label')).toBe('Move order');
      expect(picker?.closest<HTMLElement>('.landing-setup-section')?.style.display).not.toBe(
        'none',
      );
      expect(modalColorOptions()).toEqual([
        { label: 'First', glyph: '1', classes: 'landing-color-glyph banqi-seat' },
        { label: 'Random', glyph: '12', classes: 'landing-color-glyph random banqi-seat' },
        { label: 'Second', glyph: '2', classes: 'landing-color-glyph banqi-seat' },
      ]);

      clickModalColor(pick);
      clickModalButton(button);
      await flushPromises();

      const body = roomPostBody(fetchSpy);
      expect(body.gameSpecId).toBe('xiangqi-mahjong');
      expect(body.mode).toBe(label === 'Play a bot' ? 'pve' : 'pvp');
      expect(body.preferredColor).toBe(expected);
    },
  );

  it('remembers each variant engine pick independently (no cross-variant clobber)', () => {
    vi.stubEnv('VITE_XIANGQI_ENABLED', 'true');
    vi.stubEnv('VITE_JIEQI_ENABLED', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    // Pick the strongest xiangqi engine (a newcomer's default is level 2)...
    selectModalVariant('xiangqi');
    selectModalEngine('fairy-stockfish-xiangqi-level-8');
    // ...then visit Jieqi and pick its level 5 (its own ladder; a newcomer's
    // default is level 2)...
    selectModalVariant('jieqi');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!.value).toBe(
      'pikafish-jieqi-level-2',
    );
    selectModalEngine('pikafish-jieqi-level-5');
    // ...and back to xiangqi: the earlier pick must survive the round-trip.
    selectModalVariant('xiangqi');
    expect(document.querySelector<HTMLElement>('[data-setup-section="engine"]')?.hidden).toBe(
      false,
    );
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!.value).toBe(
      'fairy-stockfish-xiangqi-level-8',
    );
    // ...and jieqi keeps its own pick too.
    selectModalVariant('jieqi');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!.value).toBe(
      'pikafish-jieqi-level-5',
    );
  });

  // The setup dialog opens a newcomer on the same rung the homepage offers
  // (landing-bot-policy first-game levels), and a level remembered from a
  // homepage one-click start (stored as the bot id) is kept.
  it('opens a newcomer on the homepage first-game level and keeps a remembered one', () => {
    vi.stubEnv('VITE_XIANGQI_ENABLED', 'true');
    vi.stubEnv('VITE_JIEQI_ENABLED', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const botSelect = () => document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!;
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('xiangqi');
    expect(botSelect().value).toBe('fairy-stockfish-xiangqi-level-2');
    selectModalVariant('jieqi');
    expect(botSelect().value).toBe('pikafish-jieqi-level-2');

    document.body.replaceChildren();
    window.localStorage.setItem(
      'mistboard:setup:pve',
      JSON.stringify({
        engineIdByGameSpec: { xiangqi: 'fairy-stockfish-level-6', jieqi: 'pikafish-level-5' },
      }),
    );
    const returning = buildLandingPlayPanel([]);
    document.body.append(returning);
    openPlaySetup(returning, 'Play a bot');
    selectModalVariant('xiangqi');
    expect(botSelect().value).toBe('fairy-stockfish-xiangqi-level-6');
    selectModalVariant('jieqi');
    expect(botSelect().value).toBe('pikafish-jieqi-level-5');
  });

  it('makes the last-played engine sticky across reopening the setup dialog', async () => {
    vi.stubEnv('VITE_XIANGQI_ENABLED', 'true');
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/xq_engine' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('xiangqi');
    selectModalEngine('fairy-stockfish-xiangqi-level-8');
    clickModalColor('Black');
    clickModalButton('Start game');
    await flushPromises();

    // Reopen: level 8 (a non-default pick) should be preselected.
    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('xiangqi');
    expect(document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]')!.value).toBe(
      'fairy-stockfish-xiangqi-level-8',
    );
  });

  // The fog engines' per-move floor outruns a 1s or 2s increment and they lose
  // on time in long games (#283), so bot games there need a 5s increment. The
  // floor is PvE-only: the same variant keeps every pace against a human.
  it('offers Fog Chess bot games at 5+5 and 10+5 only and starts them at 10+5', async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/floored' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('dark-chess');
    expect(visibleModalTimeControls()).toEqual(['5 + 5', '10 + 5']);

    // Starting without touching the picker sends the bot default.
    clickModalButton('Start game');
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toMatchObject({
      mode: 'pve',
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    });
  });

  it('offers Fog Xiangqi bot games at 5+5 and 10+5 only as well', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('dark-xiangqi');

    expect(visibleModalTimeControls()).toEqual(['5 + 5', '10 + 5']);
  });

  it('starts every bot game at 10+5 when the player has not picked a pace', async () => {
    vi.stubEnv('VITE_BANQI_ENABLED', 'true');
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/bot_default' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    // Banqi keeps 3+2 for human games; its bot game still opens on 10+5.
    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('banqi');
    const selected = document.querySelector<HTMLButtonElement>(
      '.landing-time-presets:not(.landing-correspondence-presets) button.selected',
    );
    expect(selected?.textContent?.trim()).toBe('10 + 5');
  });

  it('leaves human fog games on every pace', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('dark-chess');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);

    selectModalVariant('dark-xiangqi');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);
  });

  it('offers 1+1 for Crazyhouse Xiangqi', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('crazyhouse-xiangqi');

    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);
  });

  describe('Find opponent by correspondence with the site author', () => {
    const HOST_INFO = {
      enabled: true,
      host: { handle: 'brianhliou', displayName: 'brianhliou' },
      daysPerMove: 2,
      gameSpecIds: ['xiangqi', 'jieqi'],
      limits: { perPlayer: 2, total: 15 },
      signedIn: true,
      isHost: false,
      canPlay: true,
      reason: null,
    };
    const hostRow = () => document.querySelector<HTMLElement>('[data-setup-section="playWith"]');
    const hostRowShown = () => hostRow() !== null && hostRow()!.hidden === false;
    const hostButton = () =>
      document.querySelector<HTMLButtonElement>('.landing-host-opponent [data-play-with="host"]');
    const startButton = () =>
      document.querySelector<HTMLButtonElement>('button.landing-setup-start');
    const stubHost = (info: unknown, post?: () => Response) => {
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/correspondence/host') {
          if (init?.method === 'POST') return post ? post() : jsonResponse({}, { status: 500 });
          return info === null ? jsonResponse({}, { status: 404 }) : jsonResponse(info);
        }
        return jsonResponse({ playing: 0, online: 0 });
      });
      vi.stubGlobal('fetch', fetchSpy);
      return fetchSpy;
    };

    beforeEach(() => {
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setResolvedSignedIn(true);
    });

    it('shows only for Online by correspondence with the offer on', async () => {
      stubHost(HOST_INFO);
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Find opponent');
      await flushPromises();
      expect(hostRowShown()).toBe(false); // live play never shows it
      clickModalButton('Correspondence');
      await flushPromises();
      expect(hostRowShown()).toBe(true);
      clickModalButton('Real time');
      expect(hostRowShown()).toBe(false);

      // A friend challenge keeps Send to and never offers the author.
      openPlaySetup(panel, 'Challenge a friend');
      clickModalButton('Correspondence');
      await flushPromises();
      expect(hostRowShown()).toBe(false);
    });

    it('stays hidden while the offer is off or the viewer is the author', async () => {
      for (const info of [null, { ...HOST_INFO, isHost: true }]) {
        stubHost(info);
        const panel = buildLandingPlayPanel([]);
        document.body.append(panel);
        openPlaySetup(panel, 'Find opponent');
        clickModalButton('Correspondence');
        await flushPromises();
        expect(hostRowShown()).toBe(false);
        document.body.replaceChildren();
      }
    });

    it('narrows the variants to his, fixes his days, drops Rated and starts through his endpoint', async () => {
      setRatedModeEnabled(true, true);
      const navigated: string[] = [];
      setRoomNavigator((url) => {
        navigated.push(url);
      });
      const fetchSpy = stubHost(HOST_INFO, () =>
        jsonResponse({ url: '/correspondence/game_host1' }, { status: 201 }),
      );
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Find opponent');
      selectModalVariant('dark-chess');
      clickModalButton('Correspondence');
      await flushPromises();
      clickModalButton('7 days');
      clickModalButton('brianhliou');

      expect(new Set(visibleVariantPickerSpecs())).toEqual(new Set(['xiangqi', 'jieqi']));
      expect(['xiangqi', 'jieqi']).toContain(selectedVariantSpec());
      expect(visibleCorrespondenceOptions()).toEqual(['2 days']);
      expect(document.querySelector<HTMLElement>('[data-setup-section="gameType"]')?.hidden).toBe(
        true,
      );
      expect(document.querySelector<HTMLElement>('[data-setup-section="side"]')?.hidden).toBe(
        false,
      );
      expect(startButton()?.textContent).toBe('Play brianhliou');

      selectModalVariant('jieqi');
      clickModalColor('Black');
      startButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flushPromises();

      const post = fetchSpy.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/correspondence/host' &&
          (init as RequestInit | undefined)?.method === 'POST',
      );
      expect(post).toBeDefined();
      expect(JSON.parse(String((post![1] as RequestInit).body))).toEqual({
        gameSpecId: 'jieqi',
        side: 'second',
      });
      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/correspondence/seeks')).toBe(
        false,
      );
      expect(navigated).toEqual(['/correspondence/game_host1']);

      // Back to Anyone: every variant and the open seek's own days return.
      document.body.replaceChildren(panel);
      openPlaySetup(panel, 'Find opponent');
      clickModalButton('Correspondence');
      await flushPromises();
      clickModalButton('brianhliou');
      clickModalButton('Anyone');
      expect(visibleVariantPickerSpecs().length).toBeGreaterThan(2);
      expect(visibleCorrespondenceOptions()).toEqual(['1 day', '2 days', '3 days', '7 days']);
    });

    it('turns his choice off with the reason on it once every variant is active with the host', async () => {
      stubHost({
        ...HOST_INFO,
        activeSpecsWithYou: ['xiangqi', 'jieqi'],
        canPlay: false,
        reason: 'host_spec_active',
      });
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Find opponent');
      clickModalButton('Correspondence');
      await flushPromises();

      expect(hostRowShown()).toBe(true);
      expect(hostButton()?.disabled).toBe(true);
      expect(hostButton()?.textContent).toContain('Active game in every variant');
      expect(hostButton()?.title).toBe(
        t('correspondence.hostAllSpecsActive', { name: 'brianhliou' }, 'en'),
      );
      expect(
        document
          .querySelector('.landing-host-opponent [data-play-with="anyone"]')
          ?.classList.contains('selected'),
      ).toBe(true);
    });

    it('turns his choice off when a start is refused at the cap', async () => {
      stubHost(HOST_INFO, () => jsonResponse({ error: 'host_full', limit: 15 }, { status: 409 }));
      setRoomNavigator(() => {});
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Find opponent');
      clickModalButton('Correspondence');
      await flushPromises();
      clickModalButton('brianhliou');
      startButton()?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await flushPromises();

      expect(document.querySelector('.landing-setup-status')?.textContent).toBe(
        t('correspondence.hostFull', { name: 'brianhliou', limit: 15 }, 'en'),
      );
      expect(hostButton()?.disabled).toBe(true);
      expect(hostButton()?.textContent).toContain('Full, try again in a few days');
    });
  });

  it('offers correspondence days for casual dark chess in both friend challenge and find opponent', () => {
    useAccordionSetup();
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    // Challenge a friend, dark chess: the Real time / Correspondence segmented
    // toggle is offered, and flipping to Correspondence reveals the day chips.
    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('dark-chess');
    expect(correspondenceToggleVisible()).toBe(true);
    expect(visibleCorrespondenceOptions()).toEqual([]); // hidden until the segment is active
    clickModalButton('Correspondence');
    expect(visibleCorrespondenceOptions()).toEqual(['1 day', '2 days', '3 days', '7 days']);

    // Every variant carries correspondence since 2026-10-02: switching to Fog
    // Xiangqi keeps the toggle and the chosen segment.
    selectModalVariant('dark-xiangqi');
    expect(correspondenceToggleVisible()).toBe(true);
    expect(visibleCorrespondenceOptions()).toEqual(['1 day', '2 days', '3 days', '7 days']);

    // Find opponent offers it too (submitting posts an open seek to the board).
    openPlaySetup(panel, 'Find opponent');
    selectModalVariant('dark-chess');
    expect(correspondenceToggleVisible()).toBe(true);
    clickModalButton('Correspondence');
    expect(visibleCorrespondenceOptions()).toEqual(['1 day', '2 days', '3 days', '7 days']);
  });

  // #1055: the friend dialog's correspondence submit posted Fog Chess whatever the
  // variant, and turned Red into Random. A correspondence friend invite is a link
  // challenge on the picked variant, with the side sent as its move-order seat.
  for (const { gameSpecId, color, seat } of [
    { gameSpecId: 'xiangqi', color: 'Red', seat: 'first' },
    { gameSpecId: 'xiangqi', color: 'Black', seat: 'second' },
    { gameSpecId: 'jieqi', color: 'Red', seat: 'first' },
    { gameSpecId: 'jieqi', color: 'Black', seat: 'second' },
    { gameSpecId: 'dark-chess', color: 'White', seat: 'first' },
    { gameSpecId: 'dark-chess', color: 'Black', seat: 'second' },
    { gameSpecId: 'dark-chess', color: 'Random', seat: 'random' },
  ]) {
    it(`a correspondence friend invite on ${gameSpecId} as ${color} posts that variant and side`, async () => {
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setResolvedSignedIn(true);
      const navigated: string[] = [];
      setRoomNavigator((url) => {
        navigated.push(url);
      });
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input) === '/api/correspondence/seeks') {
          return jsonResponse(
            { seek: { id: 'seek_abc', gameSpecId }, challengeUrl: '/challenge/seek_abc' },
            { status: 201 },
          );
        }
        return jsonResponse({ playing: 0, online: 0 });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Challenge a friend');
      selectModalVariant(gameSpecId);
      clickModalButton('Correspondence');
      // Correspondence chips include their day unit.
      clickModalTimeControl('2');
      clickModalColor(color);
      expect(selectedModalColor()).toBe(color);
      clickModalButton('Create room');
      await flushPromises();

      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/rooms')).toBe(false);
      expect(seekPostBody(fetchSpy)).toEqual({
        gameSpecId,
        daysPerMove: 2,
        preferredColor: seat,
        visibility: 'private',
      });
      expect(navigated).toEqual(['/challenge/seek_abc']);
    });
  }

  it('offers Rated on a correspondence friend invite and posts it rated', async () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    setRatedModeEnabled(true, true);
    setResolvedSignedIn(true);
    setRoomNavigator(() => {});
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/correspondence/seeks') {
        return jsonResponse(
          { seek: { id: 'seek_r', gameSpecId: 'jieqi' }, challengeUrl: '/challenge/seek_r' },
          { status: 201 },
        );
      }
      return jsonResponse({ playing: 0, online: 0 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('jieqi');
    clickModalButton('Correspondence');
    clickModalTimeControl('2');
    expect(document.body.textContent).not.toContain('coming soon');
    clickModalButton('Rated');
    clickModalButton('Create room');
    await flushPromises();

    expect(seekPostBody(fetchSpy)).toMatchObject({
      gameSpecId: 'jieqi',
      daysPerMove: 2,
      visibility: 'private',
      rated: true,
    });
  });

  // #1059: signed out, Challenge a friend creates a direct invite room the guest
  // sits in at once, instead of a sign-in wall. The side goes as the variant's
  // own color, and no link challenge is posted.
  for (const { gameSpecId, color, sent } of [
    { gameSpecId: 'xiangqi', color: 'Black', sent: 'black' },
    { gameSpecId: 'jieqi', color: 'Red', sent: 'red' },
    { gameSpecId: 'dark-chess', color: 'White', sent: 'white' },
    { gameSpecId: 'dark-chess', color: 'Random', sent: 'random' },
  ]) {
    it(`signed out, a correspondence friend invite on ${gameSpecId} as ${color} opens a room`, async () => {
      vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
      setResolvedSignedIn(false);
      const navigated: string[] = [];
      setRoomNavigator((url) => {
        navigated.push(url);
      });
      const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input) === '/api/rooms') {
          return jsonResponse({ roomId: 'xq_guest', url: '/room/xq_guest' }, { status: 201 });
        }
        return jsonResponse({ playing: 0, online: 0 });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);

      openPlaySetup(panel, 'Challenge a friend');
      selectModalVariant(gameSpecId);
      clickModalButton('Correspondence');
      clickModalTimeControl('3');
      clickModalColor(color);
      clickModalButton('Create room');
      await flushPromises();

      expect(fetchSpy.mock.calls.some(([url]) => String(url) === '/api/correspondence/seeks')).toBe(
        false,
      );
      const roomPost = fetchSpy.mock.calls.find(([url]) => String(url) === '/api/rooms');
      expect(JSON.parse(String(roomPost?.[1]?.body))).toEqual({
        gameSpecId,
        mode: 'correspondence',
        daysPerMove: 3,
        preferredColor: sent,
      });
      expect(navigated).toEqual(['/room/xq_guest']);
      expect(document.querySelector('.landing-setup-status')?.textContent ?? '').toBe('');
    });
  }

  // #1232: the server opens no guest invite room for a restricted variant (its
  // correspondence is for signed-in accounts only, and POST /api/rooms answers
  // 501 for it). A guest's FFQ banqi friend invite asks for sign-in up front,
  // with the same notice and sign-in action a guest sees on Find opponent,
  // instead of posting a room the server refuses. Gomoku and Chinese checkers,
  // both launched, still open the guest room. Planted failure: before the fix a
  // restricted variant's guest got the Create room button, which posted
  // /api/rooms.
  it('signed out, a restricted variant friend invite asks for sign-in; launched games open a room', async () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    setResolvedSignedIn(false);
    const navigated: string[] = [];
    setRoomNavigator((url) => {
      navigated.push(url);
    });
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/rooms') {
        const { gameSpecId } = JSON.parse(String(init?.body)) as { gameSpecId: string };
        const roomId = gameSpecId === 'gomoku' ? 'gm_guest' : 'cc_guest';
        return jsonResponse({ roomId, url: `/room/${roomId}` }, { status: 201 });
      }
      return jsonResponse({ playing: 0, online: 0 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const notice = () =>
      document.querySelector<HTMLElement>('.landing-setup-correspondence-notice');
    const signIn = () => document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
    const start = () => document.querySelector<HTMLButtonElement>('button.landing-setup-start');
    const roomPosts = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url) === '/api/rooms').length;

    openLandingSetupDialog({
      mode: 'pvp',
      initialGameSpecId: 'ffq-banqi',
      initialRated: false,
      initialTimeMode: 'correspondence',
    });
    expect(notice()?.hidden).toBe(false);
    expect(notice()?.textContent).toBe(t('setup.correspondenceAccountExplanation'));
    expect(signIn()?.hidden).toBe(false);
    expect(signIn()?.textContent).toBe(t('correspondence.hostSignIn'));
    expect(signIn()?.getAttribute('href')).toContain('ffq-banqi');
    expect(start()?.hidden).toBe(true);
    start()?.click();
    await flushPromises();
    expect(roomPosts()).toBe(0);
    expect(navigated).toEqual([]);

    for (const [gameSpecId, room] of [
      ['gomoku', '/room/gm_guest'],
      ['chinese-checkers', '/room/cc_guest'],
    ] as const) {
      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
      const before = roomPosts();
      openLandingSetupDialog({
        mode: 'pvp',
        initialGameSpecId: gameSpecId,
        initialRated: false,
        initialTimeMode: 'correspondence',
      });
      expect(notice()?.hidden, gameSpecId).toBe(true);
      expect(signIn()?.hidden, gameSpecId).toBe(true);
      expect(start()?.hidden, gameSpecId).toBe(false);
      start()?.click();
      await flushPromises();
      expect(roomPosts(), gameSpecId).toBe(before + 1);
      expect(navigated.at(-1), gameSpecId).toBe(room);
    }
  });

  // #1055: a stale signed-in hint (the session expired) gets a sign-in link
  // whose referrer reopens the dialog with the same setup.
  it('the correspondence sign-in link brings the player back to the same setup', async () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    setResolvedSignedIn(true);
    setRoomNavigator(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/correspondence/seeks') {
          return jsonResponse({ error: 'not_signed_in' }, { status: 401 });
        }
        return jsonResponse({ playing: 0, online: 0 });
      }),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('jieqi');
    clickModalButton('Correspondence');
    clickModalTimeControl('7');
    clickModalColor('Black');
    clickModalButton('Create room');
    await flushPromises();

    expect(document.querySelector('.landing-setup-correspondence-notice')?.textContent).toContain(
      t('setup.correspondenceAccountExplanation'),
    );
    expect(document.querySelector('.landing-setup-status')?.textContent).toBe('');
    expect(document.querySelector('.landing-setup-status')?.textContent).not.toContain('Try again');
    const link = document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
    expect(link).not.toBeNull();
    const href = new URL(link!.getAttribute('href')!, 'https://mistboard.test');
    expect(href.pathname).toBe('/account');
    const referrer = href.searchParams.get('referrer');
    expect(referrer).toBe('/?play=friend&variant=jieqi&tc=corr&days=7&rated=0&side=black');

    // Sign-in returns to the referrer: the dialog reopens with every pick intact.
    document.querySelector('.landing-setup-overlay')?.remove();
    window.history.replaceState(null, '', referrer!);
    maybeOpenPlayDeepLink([]);
    expect(selectedVariantSpec()).toBe('jieqi');
    expect(
      document
        .querySelector('.landing-time-mode .selected .landing-start-option-text')
        ?.textContent?.trim(),
    ).toBe('Correspondence');
    expect(
      document.querySelector('.landing-correspondence-presets .selected')?.textContent?.trim(),
    ).toBe('7 days');
    expect(selectedModalColor()).toBe('Black');
    expect(window.location.search).toBe('');
  });

  it('shows the correspondence sign-in notice in Chinese', async () => {
    vi.stubEnv('VITE_CORRESPONDENCE_ENABLED', 'true');
    setResolvedSignedIn(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === '/api/correspondence/seeks') {
          return jsonResponse({ error: 'not_signed_in' }, { status: 401 });
        }
        return jsonResponse({ playing: 0, online: 0 });
      }),
    );
    for (const [locale, expected] of [
      ['zh-Hans', t('setup.correspondenceAccountExplanation', {}, 'zh-Hans')],
      ['zh-Hant', t('setup.correspondenceAccountExplanation', {}, 'zh-Hant')],
    ] as const) {
      await ensureLocaleCatalog(locale);
      openLandingSetupDialog({
        engines: [],
        initialCorrespondenceDays: 2,
        initialGameSpecId: 'xiangqi',
        initialTimeMode: 'correspondence',
        locale,
        mode: 'pvp',
      });
      clickModalButton(t('setup.createRoom', {}, locale));
      await flushPromises();
      const notice = document.querySelector<HTMLElement>('.landing-setup-correspondence-notice');
      expect(notice?.hidden).toBe(false);
      expect(notice?.textContent).toContain(expected);
      expect(notice?.textContent).not.toMatch(/[A-Za-z]{4}/);
      document.querySelector('.landing-setup-overlay')?.remove();
    }
  });

  it('an untouched pace follows the variant; a chosen one sticks across variants', () => {
    // Every variant OFFERS 10+5, but only xiangqi and jieqi DEFAULT to it. That
    // distinction only survives if an untouched preset re-resolves on a variant
    // switch: the preset is no longer narrowed out of the allowed set when you
    // leave xiangqi, so without this, xiangqi's default would follow the player
    // into banqi and every variant would inherit 10+5 by the back door.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    expect(selectedModalTimeControl()).toBe('10 + 5'); // xiangqi, the default variant

    selectModalVariant('banqi');
    expect(selectedModalTimeControl()).toBe('3 + 2'); // banqi keeps the house pace

    // An explicit pick survives the switch, including onto a variant whose own
    // default differs.
    clickModalButton('10 + 5');
    selectModalVariant('jungle');
    expect(selectedModalTimeControl()).toBe('10 + 5');
  });

  it('offers every rated-eligible pace in rated setup', () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    // The default variant here is xiangqi, which offers all four paces, and
    // all of them rate since 2026-11-06 (10+5 shares the rapid rating with 5+5),
    // so Casual and Rated show the same set. A variant whose picker omits a
    // pace still omits it rated: allowedTimePresetIds narrows the variant's
    // own set.
    openPlaySetup(panel, 'Find opponent');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);

    clickModalButton('Casual');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);

    clickModalButton('Rated');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);
  });

  it('lets signed-out players select Rated before signing in', () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Find opponent');

    clickModalButton('Rated');
    expect(document.querySelector('a.landing-setup-start')?.textContent).toBe('Sign in to play');
    expect(document.body.textContent).not.toContain('coming soon');
    // Rated keeps the officially supported real-time clocks.
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);
  });

  describe('a setup dialog opened before the page knows the player', () => {
    const openDeepLink = (query: string): void => {
      window.history.replaceState(null, '', `/?${query}`);
      maybeOpenPlayDeepLink([]);
    };
    const rated = () =>
      [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find((button) =>
        button.textContent?.startsWith('Rated'),
      );
    const ratedPicked = () => rated()?.getAttribute('aria-checked') === 'true';
    const ratedNotice = () =>
      document.querySelector<HTMLElement>(
        '[data-setup-section="gameType"] .landing-setup-account-notice',
      );
    const startButton = () =>
      document.querySelector<HTMLButtonElement>('button.landing-setup-start');
    const signInLink = () => document.querySelector<HTMLAnchorElement>('a.landing-setup-start');
    const playerRow = () =>
      document
        .querySelector('[data-send-to="player"]')
        ?.closest<HTMLElement>('.landing-setup-section');

    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({}, { status: 404 })),
      );
    });

    it('drops the guest notice once sign-in resolves', () => {
      setRatedModeEnabled(true);
      openDeepLink('play=friend&variant=xiangqi');
      clickModalButton('Rated');
      expect(ratedNotice()?.hidden).toBe(false);
      expect(signInLink()?.hidden).toBe(false);
      expect(playerRow()?.hidden).toBe(true);

      setResolvedSignedIn(true);
      expect(ratedNotice()?.hidden).toBe(true);
      expect(signInLink()?.hidden).toBe(true);
      expect(startButton()?.hidden).toBe(false);
      expect(playerRow()?.hidden).toBe(false);
      expect(ratedPicked()).toBe(true);
    });

    it('restores the remembered Rated choice, and keeps one made in the dialog', () => {
      setRatedModeEnabled(true);
      window.localStorage.setItem('mistboard:setup:lobby', JSON.stringify({ rated: true }));
      openDeepLink('play=lobby&variant=xiangqi');
      expect(ratedPicked()).toBe(false);
      setResolvedSignedIn(true);
      expect(ratedPicked()).toBe(true);
      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();

      setResolvedSignedIn(undefined);
      openDeepLink('play=lobby&variant=xiangqi');
      clickModalButton('Casual');
      setResolvedSignedIn(true);
      expect(ratedPicked()).toBe(false);
    });

    it('keeps a remembered Casual choice and a friend link casual', () => {
      setRatedModeEnabled(true);
      window.localStorage.setItem('mistboard:setup:lobby', JSON.stringify({ rated: false }));
      openDeepLink('play=lobby&variant=xiangqi');
      setResolvedSignedIn(true);
      expect(ratedPicked()).toBe(false);
      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();

      setResolvedSignedIn(undefined);
      window.localStorage.setItem('mistboard:setup:pvp', JSON.stringify({ rated: true }));
      openDeepLink('play=friend&variant=xiangqi');
      setResolvedSignedIn(true);
      expect(ratedPicked()).toBe(false);
    });

    it('does not turn a guest dialog rated when the player signs in later', () => {
      setRatedModeEnabled(true);
      setResolvedSignedIn(false);
      openDeepLink('play=lobby&variant=xiangqi');
      expect(ratedPicked()).toBe(false);
      setResolvedSignedIn(true);
      expect(ratedPicked()).toBe(false);
    });

    it('offers Rated once the server says rated play is on', () => {
      setResolvedSignedIn(true);
      window.localStorage.setItem('mistboard:setup:lobby', JSON.stringify({ rated: true }));
      openDeepLink('play=lobby&variant=xiangqi');
      expect(rated()?.textContent).toContain('coming soon');
      expect(rated()?.disabled).toBe(true);

      setRatedModeEnabled(true);
      expect(rated()?.textContent).toBe('Rated');
      expect(rated()?.disabled).toBe(false);
      expect(ratedPicked()).toBe(true);
    });

    it('stops listening when the dialog closes', () => {
      openDeepLink('play=friend&variant=xiangqi');
      const row = rated();
      const player = playerRow();
      document.querySelector<HTMLButtonElement>('.landing-setup-close')?.click();
      setRatedModeEnabled(true);
      setResolvedSignedIn(true);
      expect(row?.disabled).toBe(true);
      expect(player?.hidden).toBe(true);
    });
  });

  it('offers Rated on a friend game and creates the room rated', async () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/jq_friend' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('jieqi');

    const rated = [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find(
      (button) => button.textContent?.startsWith('Rated'),
    );
    expect(rated?.textContent).toBe('Rated');
    expect(rated?.disabled).toBe(false);
    // A friend game starts casual (#1462); Rated is one explicit click, and it
    // narrows the clocks to the rated ones.
    expect(rated?.getAttribute('aria-checked')).toBe('false');
    clickModalButton('Rated');
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')]
        .find((button) => button.textContent?.startsWith('Rated'))
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    expect(visibleModalTimeControls()).toEqual(['1 + 1', '3 + 2', '5 + 5', '10 + 5', '30 + 20']);

    clickModalTimeControl('3 + 2');
    [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent === 'Create room')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toMatchObject({
      mode: 'pvp',
      gameSpecId: 'jieqi',
      rated: true,
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    });
  });

  it('sends a casual friend game as casual', async () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/bq_friend' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');
    selectModalVariant('banqi');
    clickModalButton('Casual');
    [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent === 'Create room')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toMatchObject({
      mode: 'pvp',
      gameSpecId: 'banqi',
      rated: false,
    });
  });

  // #1462 (decided 2026-12-21): a guest who scans a friend invite must not land
  // on a sign-in wall, so a friend game starts casual every time, even for a
  // signed-in player whose last friend and lobby picks were Rated. Find
  // opponent keeps its sticky pick.
  it('starts a friend game casual over a stored Rated pick, and Find opponent stays rated', async () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(true);
    window.localStorage.setItem(
      'mistboard:setup:pvp',
      JSON.stringify({ gameSpecId: 'xiangqi', rated: true }),
    );
    window.localStorage.setItem('mistboard:setup:lobby', JSON.stringify({ rated: true }));
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/xq_friend' });
      return jsonResponse({ playing: 0, online: 0, requests: [] });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    const ratedChecked = () =>
      [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')]
        .find((button) => button.textContent?.startsWith('Rated'))
        ?.getAttribute('aria-checked');

    openPlaySetup(panel, 'Find opponent');
    expect(ratedChecked()).toBe('true');

    openPlaySetup(panel, 'Challenge a friend');
    expect(ratedChecked()).toBe('false');
    [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent === 'Create room')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(roomPostBody(fetchSpy)).toMatchObject({ mode: 'pvp', rated: false });

    // The deep link opens the same way.
    document.querySelector('.landing-setup-overlay')?.remove();
    window.history.replaceState(null, '', '/?play=friend&variant=xiangqi');
    maybeOpenPlayDeepLink([]);
    expect(ratedChecked()).toBe('false');
  });

  it('asks a signed-out player to sign in for a rated friend game', () => {
    setRatedModeEnabled(true);
    setResolvedSignedIn(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Challenge a friend');

    const rated = [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find(
      (button) => button.textContent?.startsWith('Rated'),
    );
    expect(rated?.textContent).toBe('Rated');
    expect(rated?.disabled).toBe(false);
    rated?.click();
    expect(document.querySelector('a.landing-setup-start')?.textContent).toBe('Sign in to play');
  });

  // #1334 (decided 2026-12-15): bot games never rate, so the bot dialog shows no
  // Casual/Rated row on any layout, and switching to a person brings it back on
  // the player's own stored pick.
  it.each([
    ['phone', true, false],
    ['open', false, false],
    ['accordion', false, true],
  ] as const)(
    'the bot dialog has no Casual/Rated row, and Find opponent keeps the sticky pick (%s)',
    (_layout, phone, accordion) => {
      setRatedModeEnabled(true);
      setResolvedSignedIn(true);
      if (accordion) useAccordionSetup();
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: phone && query === landingPhoneMediaQuery,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        })),
      );
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ playing: 0, online: 0, requests: [] })),
      );
      window.localStorage.setItem('mistboard:setup:lobby', JSON.stringify({ rated: true }));
      const panel = buildLandingPlayPanel([]);
      document.body.append(panel);
      const gameType = () => document.querySelector<HTMLElement>('[data-setup-section="gameType"]');
      const ratedOption = () =>
        [...document.querySelectorAll<HTMLButtonElement>('.landing-start-option')].find((button) =>
          button.textContent?.startsWith('Rated'),
        );

      openPlaySetup(panel, 'Play a bot');
      expect(gameType()?.hidden).toBe(true);
      expect(ratedOption()?.closest<HTMLElement>('[hidden]')).not.toBeNull();

      openPlaySetup(panel, 'Find opponent');
      expect(document.querySelector('.landing-setup-start')?.textContent).toBe('Find opponent');
      expect(gameType()?.hidden).toBe(false);
      expect(ratedOption()?.getAttribute('aria-checked')).toBe('true');

      openPlaySetup(panel, 'Play a bot');
      expect(gameType()?.hidden).toBe(true);
      expect(JSON.parse(window.localStorage.getItem('mistboard:setup:lobby') ?? '{}').rated).toBe(
        true,
      );
    },
  );

  it('keeps "coming soon" only while the rated switch is off', () => {
    setRatedModeEnabled(false);
    setResolvedSignedIn(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Find opponent');

    expect(document.body.textContent).toContain('Ratedcoming soon');
  });

  it('hides Dark Mini Xiangqi from the browse picker even with its flags on', () => {
    // Xiangqi pivot: DMX is de-listed from the browse picker (offerInMenu=false)
    // regardless of its enable flags; it stays reachable only by deep link.
    vi.stubEnv('DEV', false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    [...panel.querySelectorAll('button')]
      .find((candidate) => candidate.textContent === 'Challenge a friend')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  it('creates a Dark Xiangqi engine room with server-defaulted bot and selected color', async () => {
    useAccordionSetup();
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
      if (String(input) === '/api/rooms') return jsonResponse({ url: '/room/dxq_engine' });
      return jsonResponse({}, { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    setRoomNavigator(() => {});
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);

    openPlaySetup(panel, 'Play a bot');
    selectModalVariant('dark-xiangqi');
    expect(document.querySelector<HTMLElement>('[data-setup-section="engine"]')?.hidden).toBe(true);
    clickModalColor('Black');
    clickModalButton('Start game');
    await flushPromises();

    expect(roomPostBody(fetchSpy)).toMatchObject({
      mode: 'pve',
      gameSpecId: 'dark-xiangqi',
      preferredColor: 'black',
    });
    expect(roomPostBody(fetchSpy)).not.toHaveProperty('engineId');
  });

  it.each([
    ['dark-xiangqi', 'play=computer&gameSpecId=dark-xiangqi'],
    ['dark-chess', 'play=computer&variant=dark-chess'],
    ['dark-chess', 'variant=dark-chess'],
  ])(
    'keeps the excluded %s deep link on Fog after a remembered Jieqi setup (%s)',
    (spec, query) => {
      vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
      );
      for (const mode of ['pve', 'pvp']) {
        localStorage.setItem(`mistboard:setup:${mode}`, JSON.stringify({ gameSpecId: 'jieqi' }));
      }
      window.history.replaceState(null, '', `/?${query}`);
      maybeOpenPlayDeepLink([]);
      expect(selectedVariantSpec()).toBe(spec);
    },
  );

  it('keeps the old engine deep-link alias working', () => {
    window.history.replaceState(null, '', '/?play=engine');

    maybeOpenPlayDeepLink([]);

    expect(document.querySelector('.landing-setup-title')?.textContent).toBe('Play a game');
    expect(window.location.search).toBe('');
  });

  it('offers Dark Xiangqi (9x10) in the play menu', () => {
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Challenge a friend');

    expect(variantPickerSpecs()).toContain('dark-xiangqi');
  });

  it('keeps Dark Xiangqi in the play menu when the old flag is off', () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'false');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Challenge a friend');

    expect(variantPickerSpecs()).toContain('dark-xiangqi');
  });

  it('orders the variant picker by the shared canonical variant order', () => {
    vi.stubEnv('VITE_DARK_XIANGQI_ENABLED', 'true');
    vi.stubEnv('VITE_JIEQI_ENABLED', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openPlaySetup(panel, 'Challenge a friend');

    const specs = variantPickerSpecs();
    const canonical = [...specs].sort(
      (a, b) =>
        canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
    );
    expect(specs).toEqual(canonical);
    // The mini xiangqi trio is hidden; the two public fog games stay adjacent
    // ahead of the Jungle pair.
    expect(specs).toContain('dark-xiangqi');
    expect(specs.indexOf('dark-xiangqi')).toBeLessThan(specs.indexOf('dark-chess'));
    expect(specs.indexOf('dark-chess')).toBeLessThan(specs.indexOf('jungle'));
    expect(specs.indexOf('jungle')).toBeLessThan(specs.indexOf('jungle-flip'));
  });

  it('sends the chess game spec id when finding a chess opponent', async () => {
    window.localStorage.setItem('mistboard.device', 'lobby-browser-776');
    const fetchSpy = lobbyFetchSpy();
    vi.stubGlobal('fetch', fetchSpy);
    const panel = buildLandingPlayPanel([]);
    document.body.append(panel);
    openLobbySetup(panel);
    selectModalVariant('dark-chess');
    document
      .querySelector<HTMLButtonElement>('.landing-setup-start')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    expect(lobbyPostBody(fetchSpy).gameSpecId).toBe('dark-chess');
    const post = fetchSpy.mock.calls.find(
      ([url, init]) => url === '/api/lobby' && init?.method === 'POST',
    );
    expect(new Headers(post?.[1]?.headers).get('x-mistboard-device-id')).toBe('lobby-browser-776');
  });

  // RETIRED 2026-09-04 (Brian). Mini Xiangqi was hidden from the picker in the
  // 2026-07-03 pivot but kept an unconditional deep link, so a link was its only
  // door; that door is now closed. The three tests that pinned its friend /
  // engine / lobby deep links were replaced by this one.
  it('no longer soft-links Mini Xiangqi from a deep link, in any play mode', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ playing: 0, online: 0 })),
    );
    for (const mode of ['friend', 'computer', 'lobby']) {
      document.body.replaceChildren();
      window.history.replaceState(null, '', `/?play=${mode}&gameSpecId=mini-xiangqi`);
      maybeOpenPlayDeepLink([]);
      expect(softLinkedVariantLabel(), `play=${mode}`).toBeUndefined();
      expect(document.body.textContent, `play=${mode}`).not.toContain('Mini Xiangqi');
    }
  });
});

// Resolve the "Find opponent" mode → setup screen (via the unified Play button
// plus the dialog's opponent switcher); the start button is
// `.landing-setup-start`.
function openLobbySetup(panel: HTMLElement): void {
  openPlaySetup(panel, 'Find opponent');
}

// The panel is a single unified Play button since the homepage rework; the
// old per-mode entry labels map onto the dialog's opponent switcher segments.
const PLAY_SETUP_MODE_BY_LABEL: Record<string, 'pve' | 'pvp' | 'lobby'> = {
  'Play a bot': 'pve',
  對戰機器人: 'pve',
  'Challenge a friend': 'pvp',
  挑戰好友: 'pvp',
  'Find opponent': 'lobby',
  尋找對手: 'lobby',
};

function openPlaySetup(panel: HTMLElement, label: string): void {
  panel
    .querySelector<HTMLButtonElement>('.landing-play-action')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const mode = PLAY_SETUP_MODE_BY_LABEL[label];
  if (mode) {
    document
      .querySelector<HTMLButtonElement>(`.landing-setup-mode-switcher [data-play-mode="${mode}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
}

function clickModalButton(label: string): void {
  [...document.querySelectorAll<HTMLButtonElement>('.landing-setup-dialog button')]
    .find(
      (button) =>
        button.textContent === label ||
        button.querySelector('.landing-start-option-text')?.textContent === label,
    )
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function clickModalColor(label: string): void {
  [...document.querySelectorAll<HTMLButtonElement>('.landing-color-option')]
    .find((button) => button.querySelector('.landing-color-label')?.textContent === label)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function clickModalTimeControl(label: string): void {
  [...document.querySelectorAll<HTMLButtonElement>('.landing-time-presets button')]
    .find(
      (button) =>
        button.textContent?.trim() === label ||
        button.textContent?.trim() === `${label} days` ||
        button.textContent?.trim() === `${label} day`,
    )
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function selectModalVariant(gameSpecId: string): void {
  const card = document.querySelector<HTMLButtonElement>(
    `.landing-variant-card[data-game-spec="${gameSpecId}"]`,
  );
  expect(card).not.toBeNull();
  card!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

// The variant picker is a card grid (was a <select>): these read the cards.
function variantPickerSpecs(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.landing-variant-card[data-game-spec]')].map(
    (el) => el.dataset.gameSpec ?? '',
  );
}

function visibleVariantPickerSpecs(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.landing-variant-card[data-game-spec]')]
    .filter((el) => !el.hidden)
    .map((el) => el.dataset.gameSpec ?? '');
}

function selectedVariantSpec(): string | undefined {
  return document.querySelector<HTMLElement>('.landing-variant-card.selected[data-game-spec]')
    ?.dataset.gameSpec;
}

function activeSetupSection(): string | undefined {
  return document.querySelector<HTMLElement>('.landing-setup-accordion-section.active')?.dataset
    .setupSection;
}

function setupSectionOrder(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.landing-setup-accordion-section')]
    .filter((section) => !section.hidden)
    .map((section) => section.dataset.setupSection ?? '');
}

function variantPickerPresent(): boolean {
  return document.querySelector('.landing-variant-grid') !== null;
}

// Post-pivot, a menu-hidden variant
// reached by deep link is not a browse-grid card — the picker collapses to a single
// soft-linked variant control. In the engine flow the FIRST control is the variant
// and the second is the bot, so read the first.
function softLinkedVariantLabel(): string | undefined {
  return document.querySelector<HTMLElement>('.landing-variant-control')?.textContent?.trim();
}

function selectModalEngine(engineId: string): void {
  const engineSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Bot"]');
  expect(engineSelect).not.toBeNull();
  engineSelect!.value = engineId;
  engineSelect!.dispatchEvent(new Event('change', { bubbles: true }));
}

function selectedModalTimeControl(): string | undefined {
  return [
    ...document.querySelectorAll<HTMLButtonElement>('.landing-time-presets .selected'),
  ][0]?.textContent?.trim();
}

function visibleModalTimeControls(): string[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>(
      '.landing-time-presets:not(.landing-correspondence-presets) button',
    ),
  ]
    .filter((button) => !button.hidden && !button.hasAttribute('data-time-custom'))
    .map((button) => button.textContent?.trim() ?? '');
}

// Day chips are revealed/hidden as a group by the active time-control segment, so
// read the group's hidden state rather than each button's.
function visibleCorrespondenceOptions(): string[] {
  const group = document.querySelector<HTMLElement>('.landing-correspondence-presets');
  if (!group || group.hidden) return [];
  return [...group.querySelectorAll<HTMLButtonElement>('button')]
    .filter((button) => !button.hidden)
    .map((button) => button.textContent?.trim() ?? '');
}

function correspondenceToggleVisible(): boolean {
  const toggle = document.querySelector<HTMLElement>('.landing-time-mode');
  return toggle !== null && !toggle.hidden;
}

function selectedModalColor(): string | undefined {
  return document
    .querySelector<HTMLButtonElement>('.landing-color-option.selected .landing-color-label')
    ?.textContent?.trim();
}

function modalColorOptions(): Array<{ label: string; glyph: string; classes: string }> {
  return [...document.querySelectorAll<HTMLButtonElement>('.landing-color-option')].map(
    (button) => ({
      label: button.querySelector('.landing-color-label')?.textContent?.trim() ?? '',
      glyph: button.querySelector('.landing-color-glyph')?.textContent?.trim() ?? '',
      classes: button.querySelector('.landing-color-glyph')?.className ?? '',
    }),
  );
}

function lobbyFetchSpy(): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/api/live-stats') return jsonResponse({ playing: 0, online: 0 });
    if (String(input) === '/api/lobby' && init?.method === 'POST') {
      return jsonResponse({ status: 'matched', roomId: 'dmxq_lobby', url: '/room/dmxq_lobby' });
    }
    if (String(input) === '/api/lobby') return jsonResponse({ requests: [] });
    return jsonResponse({}, { status: 404 });
  });
}

function lobbyPostBody(fetchSpy: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchSpy.mock.calls.find(
    ([input, init]) =>
      String(input) === '/api/lobby' && (init as RequestInit | undefined)?.method === 'POST',
  );
  expect(call).toBeDefined();
  return JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown>;
}

function roomPostBody(fetchSpy: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchSpy.mock.calls.find(
    ([input, init]) =>
      String(input) === '/api/rooms' && (init as RequestInit | undefined)?.method === 'POST',
  );
  expect(call).toBeDefined();
  return JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown>;
}

function seekPostBody(fetchSpy: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = fetchSpy.mock.calls.find(
    ([input, init]) =>
      String(input) === '/api/correspondence/seeks' &&
      (init as RequestInit | undefined)?.method === 'POST',
  );
  expect(call).toBeDefined();
  return JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown>;
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status: init.status ?? 200,
  });
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('roomCreationRequestBody — jungle PvE bots', () => {
  function setupFor(gameSpecId: LandingRoomSetup['gameSpecId']): LandingRoomSetup {
    return {
      gameSpecId,
      rated: false,
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
      preferredColor: 'random',
    };
  }

  // Regression: the flip body hardcoded `mode: 'pvp'`, so "Play a bot"
  // created a PvP invite link instead of a bot game.
  it('sends mode=pve and the picked engine id for Flip Jungle', () => {
    const body = roomCreationRequestBody('pve', setupFor('jungle-flip'), 'misty-jungle-flip');
    expect(body.mode).toBe('pve');
    expect(body.engineId).toBe('misty-jungle-flip');
  });

  it('omits the engine id for a PvP Flip Jungle room', () => {
    const body = roomCreationRequestBody('pvp', setupFor('jungle-flip'), 'misty-jungle-flip');
    expect(body.mode).toBe('pvp');
    expect(body.engineId).toBeUndefined();
  });

  it('sends mode=pve and the picked engine id for Jungle', () => {
    const body = roomCreationRequestBody('pve', setupFor('jungle'), 'misty-jungle-level-2');
    expect(body.mode).toBe('pve');
    expect(body.engineId).toBe('misty-jungle-level-2');
  });
});

describe('roomCreationRequestBody — variant fails closed', () => {
  const setup = (gameSpecId: string): LandingRoomSetup => ({
    gameSpecId: gameSpecId as LandingRoomSetup['gameSpecId'],
    rated: false,
    timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    preferredColor: 'random',
  });

  // Regression: an unlisted variant fell through to dark chess, so the bot
  // game asked for a fog chess room with the xiangqi mahjong bot (400).
  it('sends xiangqi-mahjong for a Xiangqi Mahjong bot game', () => {
    const body = roomCreationRequestBody('pve', setup('xiangqi-mahjong'), 'misty-xiangqi-mahjong');
    expect(body.gameSpecId).toBe('xiangqi-mahjong');
    expect(body.engineId).toBe('misty-xiangqi-mahjong');
  });

  it('maps the Xiangqi Mahjong move order to the east and west seats', () => {
    const withColor = (preferredColor: LandingRoomSetup['preferredColor']) => ({
      ...setup('xiangqi-mahjong'),
      preferredColor,
    });
    for (const mode of ['pve', 'pvp'] as const) {
      expect(roomCreationRequestBody(mode, withColor('red')).preferredColor).toBe('east');
      expect(roomCreationRequestBody(mode, withColor('black')).preferredColor).toBe('west');
      expect(roomCreationRequestBody(mode, withColor('random')).preferredColor).toBe('random');
    }
  });

  it('throws for a variant it has no mapping for instead of sending dark chess', () => {
    expect(() => roomCreationRequestBody('pve', setup('no-such-variant'), 'misty')).toThrow(
      /no game spec mapping/,
    );
  });
});

// #1398: a Fog seek may carry any custom clock (a people game has no floor),
// but the 15 s "play the bot instead" offer comes only when the Fog bot can play
// that clock (5 minutes and 5 s a move); a preset still offers it re-paced.
describe('the bot offer while a Fog Chess seek waits', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  const waitForOffer = async (initialMs: number, incrementMs: number) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) =>
        input === '/api/lobby' && init?.method === 'POST'
          ? Response.json({ status: 'waiting', ticketId: 'f1', pollAfterMs: 600_000 })
          : Response.json({ ok: true }),
      ),
    );
    const button = document.createElement('button');
    const status = document.createElement('p');
    document.body.append(button, status);
    const cancel = joinLobbyFromPlay(
      button,
      {
        gameSpecId: DARK_CHESS_SPEC_ID,
        rated: false,
        timeControl: { initialMs, incrementMs },
        preferredColor: 'random',
      },
      status,
      'en',
      'misty',
    );
    await vi.advanceTimersByTimeAsync(ENGINE_OFFER_AFTER_MS + 1);
    const play = document.querySelector<HTMLButtonElement>(
      '.landing-engine-offer .landing-setup-start',
    );
    const text = play?.textContent ?? null;
    await cancel();
    return text;
  };

  it('offers no bot to a custom clock under the Fog floor', async () => {
    expect(await waitForOffer(4 * 60_000, 3_000)).toBeNull();
    expect(await waitForOffer(8 * 60_000, 2_000)).toBeNull();
  });

  it('offers no bot to a custom clock over the floor either: the Fog bots play 5+5 and 10+5 only (#1431)', async () => {
    expect(await waitForOffer(8 * 60_000, 8_000)).toBeNull();
  });

  it('still offers a preset under the floor the bot at its own pace', async () => {
    expect(await waitForOffer(3 * 60_000, 2_000)).toMatch(/^Play a bot \(\d+\+\d+\)$/);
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

// #1415: a join from the lobby lists wrote its error to a status element that
// was never on the page, put the whole row's text back as the label, could hang
// on "Joining" for good, and sent no analytics event.
describe('a failed join from the lobby lists', () => {
  const openSeek = {
    gameSpecId: 'dark-chess',
    rated: false,
    timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    waitingMs: 5_000,
  };
  const COULD_NOT_JOIN = 'Could not join the lobby. Try again.';

  afterEach(async () => {
    await withdrawLobbySeeks();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  /** The lobby's own GET serves one open seek; the join POST does `join`. */
  const stubLobby = (join: (init: RequestInit) => Promise<Response>) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/lobby' && init?.method === 'POST') return join(init);
        if (url === '/api/lobby') return Promise.resolve(jsonResponse({ requests: [openSeek] }));
        return Promise.resolve(jsonResponse({}));
      }),
    );
  };

  const failedJoins = (tracked: { mock: { calls: unknown[][] } }) =>
    tracked.mock.calls.filter(([name]) => name === 'lobby_join_failed').map(([, props]) => props);

  const clickFailingTableRow = async () => {
    vi.useFakeTimers();
    stubLobby(async () => jsonResponse({ error: 'boom' }, { status: 503 }));
    const board = buildLobbyPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    const row = board.querySelector<HTMLButtonElement>('.landing-lobby-tbody .landing-lobby-trow');
    expect(row).not.toBeNull();
    row!.click();
    await vi.advanceTimersByTimeAsync(10);
    return { board, row: row! };
  };

  it('shows the error beside the table rows, outside the rows the poll rebuilds', async () => {
    const { board } = await clickFailingTableRow();
    const notice = board.querySelector<HTMLElement>('.landing-lobby-join-error');
    expect(notice?.isConnected).toBe(true);
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toBe(COULD_NOT_JOIN);
    // The 3 s poll rebuilds the rows; the notice is not one of them.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(notice?.isConnected).toBe(true);
    expect(notice?.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(LOBBY_JOIN_ERROR_MS);
    expect(notice?.hidden).toBe(true);
  });

  it('puts back the mode label of the row after "Try again", not the whole row text', async () => {
    const { row } = await clickFailingTableRow();
    const label = row.querySelector('.landing-play-action-label');
    expect(label?.textContent).toBe('Try again');
    await vi.advanceTimersByTimeAsync(1_800);
    expect(label?.textContent).toBe('Casual');
  });

  it('tracks the failed join with the lobby bucket props and the reason', async () => {
    const tracked = vi.spyOn(analytics, 'track');
    await clickFailingTableRow();
    expect(failedJoins(tracked)).toEqual([
      expect.objectContaining({
        reason: 'http',
        httpStatus: 503,
        stage: 'join',
        source: 'lobby-seek',
        rated: false,
        initialMs: 180_000,
        incrementMs: 2_000,
        time_class: expect.any(String),
      }),
    ]);
    expect(tracked).toHaveBeenCalledWith(
      'lobby_join_attempted',
      expect.objectContaining({ source: 'lobby-seek', initialMs: 180_000 }),
    );
  });

  it('gives up on a join POST that never answers and says so', async () => {
    vi.useFakeTimers();
    const tracked = vi.spyOn(analytics, 'track');
    stubLobby(
      (init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const board = buildLobbyPanel('en');
    document.body.append(board);
    await vi.advanceTimersByTimeAsync(0);
    const label = () =>
      board.querySelector('.landing-lobby-tbody .landing-play-action-label')?.textContent;
    board.querySelector<HTMLButtonElement>('.landing-lobby-tbody .landing-lobby-trow')!.click();
    await vi.advanceTimersByTimeAsync(LOBBY_JOIN_TIMEOUT_MS - 1);
    expect(failedJoins(tracked)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(board.querySelector('.landing-lobby-join-error')?.textContent).toBe(COULD_NOT_JOIN);
    expect(failedJoins(tracked)).toEqual([
      expect.objectContaining({ reason: 'timeout', stage: 'join' }),
    ]);
    // The poll has rebuilt the rows meanwhile; the fresh row reads its mode.
    expect(label()).toBe('Casual');
  });

  it('shows the error in the open requests window and puts back "Join"', async () => {
    vi.useFakeTimers();
    stubLobby(async () => {
      throw new TypeError('Failed to fetch');
    });
    const tracked = vi.spyOn(analytics, 'track');
    const shell = buildLobbyRequestsWindow('en');
    document.body.append(shell);
    await vi.advanceTimersByTimeAsync(0);
    const join = shell.querySelector<HTMLButtonElement>('.landing-lobby-request-row button')!;
    join.click();
    await vi.advanceTimersByTimeAsync(10);
    const notice = shell.querySelector<HTMLElement>('.landing-lobby-join-error');
    expect(notice?.isConnected).toBe(true);
    expect(notice?.hidden).toBe(false);
    expect(notice?.textContent).toBe(COULD_NOT_JOIN);
    expect(failedJoins(tracked)).toEqual([
      expect.objectContaining({ reason: 'network', stage: 'join' }),
    ]);
    await vi.advanceTimersByTimeAsync(1_800);
    expect(join.textContent).toBe('Join');
  });

  it('localizes the error line', async () => {
    await ensureLocaleCatalog('zh-Hans');
    vi.useFakeTimers();
    stubLobby(async () => jsonResponse({}, { status: 500 }));
    const shell = buildLobbyRequestsWindow('zh-Hans');
    document.body.append(shell);
    await vi.advanceTimersByTimeAsync(0);
    shell.querySelector<HTMLButtonElement>('.landing-lobby-request-row button')!.click();
    await vi.advanceTimersByTimeAsync(10);
    expect(shell.querySelector('.landing-lobby-join-error')?.textContent).toBe(
      t('setup.couldNotJoinLobby', {}, 'zh-Hans'),
    );
    expect(shell.querySelector('.landing-lobby-join-error')?.textContent).not.toBe(COULD_NOT_JOIN);
  });
});
