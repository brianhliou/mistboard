import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeAccountPreference } from '../account-preferences.js';
import { FLAIR_KEYS } from '../flair.js';
import { LOADING_REVEAL_DELAY_MS } from '../game-loading.js';
import { createGameTable } from '../game-table.js';
import type { LiveRefs } from '../live-state.js';
import type { ProfileIdentity } from '../profile-link.js';
import { lastBotGame } from '../pve-memory.js';
import { resetRoomInvitePreviews } from '../room-invite-preview.js';
import { setResolvedSignedIn } from '../signed-in-state.js';
import {
  createTenantRoomChrome,
  type TenantChromeContext,
  type TenantWebView,
  type WebVariantTenant,
  withPlayableClock,
  withRoomBot,
} from './room-chrome.js';

// Direct pins for the chrome branches the per-tenant suites do not reach:
// the scrubbed-replay notice, the PvP invite window (and its PvE/engine
// non-trigger), and the variant-detail meta suffix. The bulk of the chrome
// (clocks, countdowns, confirm dialogs, room actions) stays pinned through
// the DMX room suite, the web reference tenant.

// The locale is read from window.localStorage (i18n/locale.ts resolveLocale);
// happy-dom does not provide one here, so the smallest stand-in does (same shim
// as forum-i18n.test.ts). Empty, every test below reads English.
const store = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  },
});

type Color = 'white' | 'red';

const tenant: WebVariantTenant<Color> = {
  displayName: 'variant.xiangqi.name',
  colors: ['white', 'red'],
  isColor: (value): value is Color => value === 'white' || value === 'red',
  oppositeColor: (color) => (color === 'white' ? 'red' : 'white'),
  enabled: () => true,
  reviewUrl: (roomId) => `/testboard/game/${roomId}`,
  reasonPhrase: () => 'result.gameRules',
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.selectPieceThenDestination',
};

type CtxOverrides = Partial<{
  view: TenantWebView<Color> | null;
  seat: unknown;
  connectionState: string;
  closeReason: string;
  seatRefusal: string;
  connectedSeats: Partial<Record<Color, boolean>>;
  seats: Partial<Record<Color, string>>;
  seatDisplayNames: Partial<Record<Color, string>>;
  seatProfiles: Partial<Record<Color, ProfileIdentity>>;
  clock: {
    activeColor: Color | null;
    incrementMs: number;
    initialMs: number;
    remainingMs: Record<Color, number>;
    runningSince: number | null;
  } | null;
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
  rated: boolean;
  paused: boolean;
  isReplayLive: boolean;
  variantDetail: string | null;
  lobbyMatch: boolean;
  abortDeadline: number | null;
  roomMode: string;
  playAgainRequestBody: Record<string, unknown>;
  pveEngineId: string | null;
  gameSpecId: string;
  drawOffer: Color | null;
  drawOfferCooldown: number;
  canUndo: boolean;
  sent: unknown[];
  reclaimSeat: () => void;
}>;

function chromeHarness(
  overrides: CtxOverrides = {},
  tenantOverride: WebVariantTenant<Color> = tenant,
) {
  const ctx: TenantChromeContext<Color> = {
    ...(overrides.gameSpecId !== undefined ? { gameSpecId: overrides.gameSpecId } : {}),
    view: () => ('view' in overrides ? (overrides.view ?? null) : playingView()),
    seat: () => overrides.seat ?? 'white',
    connectionState: () => overrides.connectionState ?? 'connected',
    closeReason: () => overrides.closeReason ?? '',
    seatRefusal: () => overrides.seatRefusal ?? '',
    clock: () => overrides.clock ?? null,
    timeControl: () => overrides.timeControl ?? null,
    connectedSeats: () => overrides.connectedSeats ?? { white: true, red: true },
    seats: () => overrides.seats ?? { white: 'c-white', red: 'c-red' },
    seatDisplayNames: () => overrides.seatDisplayNames ?? {},
    seatProfiles: () => overrides.seatProfiles ?? {},
    abortDeadline: () => overrides.abortDeadline ?? null,
    forfeitDeadline: () => null,
    roomMode: () => overrides.roomMode ?? 'pvp',
    room: () => 'test_room',
    debugRequested: () => false,
    isReplayLive: () => overrides.isReplayLive ?? true,
    orientation: () => 'white',
    playAgainRequestBody: () => overrides.playAgainRequestBody ?? {},
    pveEngineId: () => overrides.pveEngineId ?? null,
    rematchControls: () => null,
    lobbyMatch: () => overrides.lobbyMatch ?? false,
    rated: () => overrides.rated ?? false,
    paused: () => overrides.paused ?? false,
    drawOffer: () => overrides.drawOffer ?? null,
    drawOfferCooldown: () => overrides.drawOfferCooldown ?? 0,
    canUndo: () => overrides.canUndo ?? false,
    ...(overrides.variantDetail !== undefined
      ? { variantDetail: () => overrides.variantDetail ?? null }
      : {}),
  };
  const refs = refsFixture();
  const chrome = createTenantRoomChrome(tenantOverride, ctx);
  chrome.setRenderTarget(refs, {
    reconnectNow: () => {},
    reclaimSeat: () => overrides.reclaimSeat?.(),
    sendSocket: (payload) => {
      overrides.sent?.push(payload);
      return true;
    },
  });
  return { chrome, refs };
}

function playingView(overrides: Partial<TenantWebView<Color>> = {}): TenantWebView<Color> {
  return {
    id: 'test_room',
    status: { type: 'playing', turn: 'white' },
    moveNumber: 1,
    ...overrides,
  };
}

describe('tenant room chrome action status', () => {
  it('hides the notice during normal connected play', () => {
    const { chrome, refs } = chromeHarness();
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
  });

  it('names the per-account play lock instead of the tenant room-not-active line', () => {
    const { chrome, refs } = chromeHarness({
      connectionState: 'rejected',
      closeReason: 'play disabled',
    });
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent).toContain('Playing is off');
    expect(refs.actionStatus.textContent).toContain('This account cannot play games.');
    expect(refs.actionStatus.textContent).not.toContain('room is not active.');
  });

  it('falls back to the tenant rejected line for every other close reason', () => {
    const { chrome, refs } = chromeHarness({
      connectionState: 'rejected',
      closeReason: 'private room',
    });
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent).toContain('Room unavailable');
    expect(refs.actionStatus.textContent).toContain('This Xiangqi room is not active.');
  });

  it('tells a guest on a rated room it is a rated game and offers a sign-in back here', () => {
    window.history.replaceState(null, '', '/room/jq_rated');
    const { chrome, refs } = chromeHarness({
      connectionState: 'rejected',
      closeReason: 'rated requires account',
    });
    chrome.renderActionStatus();
    const text = refs.actionStatus.textContent ?? '';
    expect(text).toContain('Rated game');
    expect(text).toContain('This is a rated game.');
    expect(text).not.toContain('Room unavailable');
    expect(text).not.toContain('room is not active.');
    const signIn = refs.actionStatus.querySelector<HTMLAnchorElement>('a');
    expect(signIn?.textContent).toBe('Sign in to take your seat');
    // The login page returns the player to this room after sign-in.
    expect(signIn?.getAttribute('href')).toContain('/account?tab=login');
    expect(decodeURIComponent(signIn?.getAttribute('href') ?? '')).toContain('/room/jq_rated');
    window.history.replaceState(null, '', '/');
  });

  it('offers no sign-in on a refusal that signing in would not fix', () => {
    const { chrome, refs } = chromeHarness({
      connectionState: 'rejected',
      closeReason: 'private room',
    });
    chrome.renderActionStatus();
    expect(refs.actionStatus.querySelector('a')).toBeNull();
  });

  it('tells a screen whose seat another device took, and Play here takes it back', () => {
    const reclaimSeat = vi.fn();
    const { chrome, refs } = chromeHarness({ connectionState: 'displaced', reclaimSeat });
    chrome.renderActionStatus();
    const text = refs.actionStatus.textContent ?? '';
    expect(text).toContain('Open on another device');
    expect(text).toContain('This game is open on another device.');
    expect(text).not.toContain('tab');
    const playHere = refs.actionStatus.querySelector<HTMLButtonElement>('button[data-play-here]');
    expect(playHere?.textContent).toBe('Play here');
    playHere?.click();
    expect(reclaimSeat).toHaveBeenCalledTimes(1);
  });

  it('offers Play here only to a displaced screen', () => {
    for (const connectionState of ['connected', 'reconnecting', 'rejected']) {
      const { chrome, refs } = chromeHarness({ connectionState, closeReason: 'private room' });
      chrome.renderActionStatus();
      expect(refs.actionStatus.querySelector('button[data-play-here]')).toBeNull();
    }
  });

  describe('a live game refused to a visitor with no seat', () => {
    // The prod report (2026-10-08): a Fog Xiangqi game opened in a private
    // window read "Room unavailable. This Fog Xiangqi room is not active. Create
    // a new invite to start a game." with the board spinning "Connecting".
    afterEach(() => store.clear());

    function refused(tenantOverride?: WebVariantTenant<Color>) {
      return chromeHarness(
        { view: null, seat: null, connectionState: 'rejected', closeReason: 'live game, no seat' },
        tenantOverride,
      );
    }

    it('says the game is in progress and who can see it, not that the room is inactive', () => {
      const { chrome, refs } = refused();
      chrome.renderActionStatus();
      const text = refs.actionStatus.textContent ?? '';
      expect(text).toContain('Game in progress');
      expect(text).toContain(
        'Only its two players can see this game while it is being played. The full game opens here for everyone once it ends.',
      );
      expect(text).not.toContain('Room unavailable');
      expect(text).not.toContain('not active');
      expect(text).not.toContain('invite');
      expect(text).not.toContain('\u2014');
      // Not styled as an error.
      expect(refs.actionStatus.querySelector('.action-notice')?.className).toBe(
        'action-notice default',
      );
    });

    it('offers a signed-out visitor a way back to their seat', () => {
      window.history.replaceState(null, '', '/room/dxq_live');
      const { chrome, refs } = refused();
      chrome.renderActionStatus();
      const signIn = refs.actionStatus.querySelector<HTMLAnchorElement>('a');
      expect(signIn?.textContent).toBe('One of the players? Sign in to return to your seat');
      expect(decodeURIComponent(signIn?.getAttribute('href') ?? '')).toContain('/room/dxq_live');
      window.history.replaceState(null, '', '/');
    });

    it('offers no sign-in to a visitor who is already signed in', () => {
      store.set('mb_signed_in', '1');
      const { chrome, refs } = refused();
      chrome.renderActionStatus();
      expect(refs.actionStatus.querySelector('a')).toBeNull();
    });

    it('uses the tenant line when its finished rooms do not open up', () => {
      const { chrome, refs } = refused({
        ...tenant,
        liveGameRejectedBody: 'live.roomLiveHandSeatedOnly',
      });
      chrome.renderActionStatus();
      const text = refs.actionStatus.textContent ?? '';
      expect(text).toContain('Only the players at this table can see this hand');
      expect(text).not.toContain('once it ends');
    });

    it('replaces the board spinner with a still label', () => {
      const { chrome, refs } = refused();
      chrome.renderBoardStatus();
      expect(refs.boardStatus.hidden).toBe(false);
      expect(boardStatusLabel(refs)).toBe('Game in progress');
      expect(boardStatusSpinner(refs).hidden).toBe(true);
      expect(refs.boardStatus.dataset.tone).toBe('pending');
    });
  });

  describe('board status overlay', () => {
    it('spins while the socket opens, with a player-facing line shown only past the delay', () => {
      vi.useFakeTimers();
      try {
        const { chrome, refs } = chromeHarness({ view: null, connectionState: 'connecting' });
        chrome.renderBoardStatus();
        expect(refs.boardStatus.hidden).toBe(false);
        expect(boardStatusLabel(refs)).toBe('Loading game');
        expect(boardStatusSpinner(refs).hidden).toBe(false);
        expect(refs.boardStatus.dataset.loadingStage).toBe('socket-opening');
        expect(refs.boardStatus.hasAttribute('data-revealed')).toBe(false);
        vi.advanceTimersByTime(LOADING_REVEAL_DELAY_MS);
        expect(refs.boardStatus.hasAttribute('data-revealed')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the action notice out of the way while the first board loads', () => {
      const { chrome, refs } = chromeHarness({ view: null, connectionState: 'connecting' });
      chrome.renderActionStatus();
      expect(refs.actionSection.hidden).toBe(true);
      expect(refs.actionStatus.textContent ?? '').not.toMatch(/socket/i);
    });

    it('says Reconnecting when the socket drops before the first board', () => {
      const { chrome, refs } = chromeHarness({ view: null, connectionState: 'reconnecting' });
      chrome.renderBoardStatus();
      expect(boardStatusLabel(refs)).toBe('Reconnecting');
    });

    it('stops spinning on any refusal and names it', () => {
      const { chrome, refs } = chromeHarness({
        view: null,
        connectionState: 'rejected',
        closeReason: 'private room',
      });
      chrome.renderBoardStatus();
      expect(boardStatusLabel(refs)).toBe('Room unavailable');
      expect(boardStatusSpinner(refs).hidden).toBe(true);
      expect(refs.boardStatus.dataset.tone).toBe('danger');
      // A refusal is not a load: it shows at once.
      expect(refs.boardStatus.hasAttribute('data-revealed')).toBe(true);
    });

    it('hides once a board arrives', () => {
      const { chrome, refs } = chromeHarness();
      chrome.renderBoardStatus();
      expect(refs.boardStatus.hidden).toBe(true);
    });
  });

  it('keeps the notice hidden while a seated player scrubs a live game', () => {
    // The scrubbed state must not insert a row into the rail: the replay
    // controls and the board carry it without moving the layout.
    const { chrome, refs } = chromeHarness({ isReplayLive: false });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
  });

  it('shows no replay notice to a spectator scrubbed off live', () => {
    // The lit jump-to-latest arrow marks the scrubbed state (game-shell.css);
    // "Return to latest before making a move" never applied to a spectator.
    const { chrome, refs } = chromeHarness({ isReplayLive: false, seat: 'spectator' });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
  });

  it('shows invite guidance while the opponent seat is empty pre-game', () => {
    const { chrome, refs } = chromeHarness({
      connectedSeats: { white: true, red: false },
      seats: { white: 'c-white' },
    });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(false);
    // A live friend room (#1436, #1462): "Show invite" opens the invite card,
    // whose instruction the notice does not repeat.
    expect(refs.actionStatus.textContent).toContain('Waiting for opponent');
    expect(refs.actionStatus.querySelector('[data-friend-invite-reopen]')?.textContent).toBe(
      'Show invite',
    );
    expect(refs.actionStatus.textContent).not.toContain('Send this link to your friend.');
  });

  it('does not read a connected engine seat as a missing opponent', () => {
    // The server reports engine seats as connected, so a PvE room plays
    // normally (notice hidden) instead of asking for an invite.
    const { chrome, refs } = chromeHarness({ connectedSeats: { white: true, red: true } });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
  });

  it('stops asking for an invite once the first full move is complete', () => {
    const { chrome, refs } = chromeHarness({
      view: playingView({ moveNumber: 2 }),
      connectedSeats: { white: true, red: false },
    });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
  });

  it('renders the finished winner via the tenant seatLabel, not the raw seat token', () => {
    // Banqi regression: the winner is a SEAT ('white' here = first mover), but the
    // ink binds on the opening flip, so the first-mover seat can win with the OTHER
    // ink. The "X wins" line must use the tenant's ink-aware label, never the seat.
    const inkTenant: WebVariantTenant<Color> = {
      ...tenant,
      seatLabel: (seat) => (seat === 'white' ? 'setup.black' : 'setup.red'),
      reasonPhrase: () => 'result.noLegalMove',
    };
    const { chrome, refs } = chromeHarness(
      {
        view: {
          id: 'test_room',
          status: { type: 'finished', winner: 'white', reason: 'stalemate' },
          moveNumber: 12,
        },
      },
      inkTenant,
    );
    // The result now closes the move list (postgame-panel.ts) and the notice
    // stays hidden; the winner line must still be the ink-aware label.
    const console = document.createElement('section');
    console.className = 'game-console';
    const result = document.createElement('div');
    result.dataset.gameResult = '';
    result.hidden = true;
    console.append(refs.actionSection, result);
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(true);
    expect(result.hidden).toBe(false);
    expect(result.textContent).toContain('1-0');
    expect(result.textContent).toContain('Black is victorious');
    expect(result.textContent).not.toContain('White');
  });

  it('renders the spectator "to move" label via the tenant seatLabel', () => {
    const inkTenant: WebVariantTenant<Color> = {
      ...tenant,
      seatLabel: (seat) => (seat === 'white' ? 'setup.first' : 'setup.second'),
    };
    const { chrome, refs } = chromeHarness(
      { seat: 'spectator', view: playingView({ status: { type: 'playing', turn: 'red' } }) },
      inkTenant,
    );
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent).toContain('Second to move');
    expect(refs.actionStatus.textContent).not.toContain('Red to move');
  });
});

describe('tenant room chrome correspondence status (#1058)', () => {
  const threeDays = { initialMs: 3 * 86_400_000, incrementMs: 0, daysPerMove: 3 };
  const twoDays = { initialMs: 2 * 86_400_000, incrementMs: 0, daysPerMove: 2 };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    resetRoomInvitePreviews();
  });

  it('says Your move to the seated player on move', () => {
    const { chrome, refs } = chromeHarness({
      timeControl: threeDays,
      seatDisplayNames: { white: 'Me', red: 'Alice' },
    });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(false);
    expect(refs.actionStatus.textContent).toContain('Your move');
  });

  it('names whose reply the game waits on', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    const { chrome, refs } = chromeHarness({
      view: playingView({ status: { type: 'playing', turn: 'red' } }),
      timeControl: threeDays,
      seatDisplayNames: { white: 'Me', red: 'Alice' },
    });
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent).toContain('Waiting on Alice');
    expect(refs.actionStatus.textContent).not.toContain('is a person');
  });

  it('says once that the Play Brian host is a person who replies within the pace', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ enabled: true, host: { handle: 'host' } }), {
            status: 200,
          }),
      ),
    );
    const { chrome, refs } = chromeHarness({
      view: playingView({ status: { type: 'playing', turn: 'red' } }),
      timeControl: twoDays,
      seatDisplayNames: { white: 'Me', red: 'brianhliou' },
      seatProfiles: { red: { handle: 'host' } },
    });
    chrome.renderActionStatus();
    await settle();
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent).toContain('Waiting on brianhliou');
    expect(refs.actionStatus.textContent).toContain(
      'brianhliou is a person, not a bot, and replies within 2 days.',
    );
  });

  // A host game's first moves (correspondence audit, 2026-12-08): a calm line in
  // the status row instead of "aborting in", which a phone drew over the board.
  describe('a game against the host, first move', () => {
    const hostFetch = () =>
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ enabled: true, host: { handle: 'host' } }), {
              status: 200,
            }),
        ),
      );
    const deadline = () => Date.now() + 10 * 60_000;

    it('says the host moves first, and that we email if the visitor is away', async () => {
      hostFetch();
      // colors[0] is white, so the host as white moves first; the visitor is red.
      const { chrome, refs } = chromeHarness({
        seat: 'red',
        view: playingView({ status: { type: 'playing', turn: 'white' } }),
        timeControl: twoDays,
        abortDeadline: deadline(),
        seatDisplayNames: { white: 'brianhliou', red: 'Me' },
        seatProfiles: { white: { handle: 'host' } },
      });
      chrome.renderActionStatus();
      await settle();
      chrome.renderActionStatus();
      chrome.renderGameControls();
      expect(refs.actionStatus.querySelector('strong')?.textContent).toBe('brianhliou moves first');
      expect(refs.actionStatus.textContent).toContain(
        "brianhliou is a person, not a bot. If you're away when it's your turn, we'll email you.",
      );
      expect(refs.gameControls.querySelector('[data-abort-countdown]')).toBeNull();
      expect(refs.gameControls.textContent).not.toContain('aborting');
    });

    it("on the visitor's first move, says the pace and that the host is a person", async () => {
      hostFetch();
      const { chrome, refs } = chromeHarness({
        view: playingView({ status: { type: 'playing', turn: 'white' } }),
        timeControl: twoDays,
        abortDeadline: deadline(),
        seatDisplayNames: { white: 'Me', red: 'brianhliou' },
        seatProfiles: { red: { handle: 'host' } },
      });
      chrome.renderActionStatus();
      await settle();
      chrome.renderActionStatus();
      chrome.renderGameControls();
      expect(refs.actionStatus.textContent).toContain('Your move');
      expect(refs.actionStatus.textContent).toContain(
        'You have 2 days for each move. brianhliou is a person, not a bot.',
      );
      expect(refs.gameControls.querySelector('[data-abort-countdown]')).toBeNull();
    });

    it('after the first move, the visitor gets the plain instruction back', async () => {
      hostFetch();
      const { chrome, refs } = chromeHarness({
        view: playingView({ moveNumber: 2, status: { type: 'playing', turn: 'white' } }),
        timeControl: twoDays,
        seatDisplayNames: { white: 'Me', red: 'brianhliou' },
        seatProfiles: { red: { handle: 'host' } },
      });
      chrome.renderActionStatus();
      await settle();
      chrome.renderActionStatus();
      expect(refs.actionStatus.textContent).not.toContain('is a person');
    });

    it('any other correspondence game keeps the first-move abort countdown', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status: 404 })),
      );
      const { chrome, refs } = chromeHarness({
        view: playingView({ status: { type: 'playing', turn: 'white' } }),
        timeControl: twoDays,
        abortDeadline: deadline(),
        seatDisplayNames: { white: 'Me', red: 'Alice' },
        seatProfiles: { red: { handle: 'alice' } },
      });
      chrome.renderGameControls();
      await settle();
      chrome.renderGameControls();
      expect(refs.gameControls.querySelector('[data-abort-countdown]')).not.toBeNull();
    });
  });

  it('heads a refused signed-out invitee with the invite, not a refusal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ gameSpecId: 'xiangqi', daysPerMove: 3, creatorName: 'Alice' }),
            { status: 200 },
          ),
      ),
    );
    const { chrome, refs } = chromeHarness({
      view: null,
      seat: null,
      connectionState: 'rejected',
      closeReason: 'correspondence requires account',
    });
    chrome.renderActionStatus();
    await settle();
    chrome.renderActionStatus();
    const text = refs.actionStatus.textContent ?? '';
    expect(text).toContain('Alice invited you to Xiangqi, 3 days per move');
    expect(refs.actionStatus.querySelector('.room-invite-board')).not.toBeNull();
    expect(refs.actionStatus.querySelector('a')?.textContent).toBe('Sign in to take your seat');
  });

  it('lets a signed-out invitee watch the waiting board with the sign-in notice beside it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ gameSpecId: 'xiangqi', daysPerMove: 3, creatorName: 'Alice' }),
            { status: 200 },
          ),
      ),
    );
    const { chrome, refs } = chromeHarness({
      seat: 'spectator',
      seatRefusal: 'correspondence requires account',
      seats: { white: 'c-white' },
      timeControl: { initialMs: 0, incrementMs: 0, daysPerMove: 3 },
    });
    chrome.renderBoardStatus();
    expect(refs.boardStatus.hidden).toBe(true);
    chrome.renderActionStatus();
    await settle();
    chrome.renderActionStatus();
    const text = refs.actionStatus.textContent ?? '';
    expect(text).toContain('Alice invited you to Xiangqi, 3 days per move');
    expect(text).toContain('This is a correspondence game.');
    // The real board is already on screen: no second start board in the notice.
    expect(refs.actionStatus.querySelector('.room-invite-board')).toBeNull();
    expect(refs.actionStatus.querySelector('a')?.textContent).toBe('Sign in to take your seat');
  });

  it('drops the sign-in notice for a watcher once the seat is taken', () => {
    const { chrome, refs } = chromeHarness({
      seat: 'spectator',
      seatRefusal: 'correspondence requires account',
      timeControl: { initialMs: 0, incrementMs: 0, daysPerMove: 3 },
    });
    chrome.renderActionStatus();
    expect(refs.actionStatus.textContent ?? '').not.toContain('This is a correspondence game.');
    expect(refs.actionStatus.querySelector('a')).toBeNull();
  });
});

describe('tenant room chrome player names', () => {
  const armedClock = {
    activeColor: 'white' as Color,
    incrementMs: 2000,
    initialMs: 180_000,
    remainingMs: { white: 170_000, red: 175_000 },
    runningSince: null,
  };
  const timeControl = { initialMs: 180_000, incrementMs: 2000 };

  it('renders server-resolved names on the armed clock rows', () => {
    const { chrome, refs } = chromeHarness({
      clock: armedClock,
      timeControl,
      seatDisplayNames: { white: 'brian', red: 'Misty DMX' },
    });
    chrome.renderClocks();
    const names = [refs.playerTop.textContent, refs.playerBottom.textContent];
    // Viewer is white (bottom); opponent red on top. Player lines render into
    // the boxed table's player rows, not the clock slots.
    expect(names[0]).toContain('Misty DMX');
    expect(names[1]).toContain('brian');
    expect(`${names[0]}${names[1]}`).not.toContain('You');
  });

  it('marks the bot, and only the bot, in a bot room', () => {
    const bots = (refs: ReturnType<typeof refsFixture>) =>
      [refs.playerTop, refs.playerBottom].map(
        (row) => row.querySelector('.clock-bot-badge')?.textContent ?? null,
      );
    for (const clock of [armedClock, null]) {
      const { chrome, refs } = chromeHarness({
        roomMode: 'pve',
        clock,
        timeControl,
        seatDisplayNames: { white: 'brian', red: 'Fairy-Stockfish Level 2' },
        seatProfiles: { white: { handle: 'brian' } },
      });
      chrome.renderClocks();
      chrome.renderMeta();
      expect(bots(refs)).toEqual(['BOT', null]);
      expect(refs.gameInfo.querySelectorAll('.game-meta-card__bot')).toHaveLength(1);
    }
    // A person's room never carries it, whatever the seats are called.
    const { chrome, refs } = chromeHarness({
      clock: armedClock,
      timeControl,
      seatDisplayNames: { white: 'brian', red: 'Alice' },
    });
    chrome.renderClocks();
    chrome.renderMeta();
    expect(bots(refs)).toEqual([null, null]);
    expect(refs.gameInfo.querySelector('.game-meta-card__bot')).toBeNull();
  });

  // Rounded to minutes, 0:30+0 read "1+0" and 1:30+5 read "2+5" (#1375).
  it.each([
    [30_000, 0, '0:30+0'],
    [90_000, 5_000, '1:30+5'],
    [1_200_000, 10_000, '20+10'],
  ])('names a %i ms start with a %i ms increment %s', (initialMs, incrementMs, label) => {
    const { chrome, refs } = chromeHarness({
      clock: { ...armedClock, initialMs, incrementMs },
      timeControl: { initialMs, incrementMs },
    });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain(label);
  });

  it('falls back to You / Guest for anonymous seats, seat label for an empty one', () => {
    const { chrome, refs } = chromeHarness({ clock: armedClock, timeControl });
    chrome.renderClocks();
    expect(refs.playerBottom.textContent).toContain('You');
    // The same person is "Guest" on /games and /watch; the room said "Red".
    expect(refs.playerTop.textContent).toContain('Guest');
    expect(refs.playerTop.textContent).not.toContain('Red');

    const empty = chromeHarness({ clock: null, timeControl, seats: { white: 'c-white' } });
    empty.chrome.renderClocks();
    expect(empty.refs.playerTop.textContent).toContain('Red');
    expect(empty.refs.playerTop.textContent).not.toContain('Guest');
  });

  // Xiangqi mahjong's seat ids only alternate the deal; its table names players.
  // The meta card read "points • West is victorious" and the move-list result
  // "Points • West is victorious" beside a table that said "You" and "Bot".
  it('names seats and the finished line through the tenant player hooks', () => {
    const playerTenant: WebVariantTenant<Color> = {
      ...tenant,
      reasonPhrase: () => 'result.onPoints',
      seatPlayerName: (seat) => (seat === 'white' ? 'You' : 'Bot'),
      // A handle leads the line and keeps its own case.
      finishedLine: (winner) =>
        winner === 'red' ? 'brianhliou wins on points' : 'You win on points',
    };
    const finished: TenantWebView<Color> = {
      id: 'test_room',
      status: { type: 'finished', winner: 'red', reason: 'points' },
      moveNumber: 30,
    };
    const { chrome, refs } = chromeHarness({ view: finished }, playerTenant);
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('brianhliou wins on points');
    expect(refs.gameInfo.textContent).not.toContain('Brianhliou');
    expect(refs.gameInfo.textContent).toContain('You');
    expect(refs.gameInfo.textContent).not.toMatch(/Red|White|victorious|\(/);
    const console = document.createElement('section');
    console.className = 'game-console';
    const result = document.createElement('div');
    result.dataset.gameResult = '';
    result.hidden = true;
    console.append(refs.actionSection, result);
    chrome.renderActionStatus();
    expect(result.textContent).toContain('brianhliou wins on points');
    expect(result.textContent).not.toMatch(/Red|victorious|Brianhliou/);
  });

  it('capitalizes the finished line on the meta card like the move-list result', () => {
    const { chrome, refs } = chromeHarness({
      view: {
        id: 'test_room',
        status: { type: 'finished', winner: 'red', reason: 'points' },
        moveNumber: 30,
      },
    });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('The game rules • Red is victorious');
  });

  it('names an anonymous opponent Guest on the meta card too', () => {
    const { chrome, refs } = chromeHarness({});
    chrome.renderMeta();
    const names = [...refs.gameInfo.querySelectorAll('.game-meta-card__name')].map(
      (el) => el.textContent,
    );
    // The disc beside each name shows the colour, so the name does not repeat
    // it (2026-11-24: "Guest (Red)" beside a red disc); screen readers, which
    // skip the aria-hidden disc, still get it from a visually hidden span.
    expect(names.sort()).toEqual(['Guest', 'You']);
    expect(refs.gameInfo.querySelectorAll('.game-meta-card__disc')).toHaveLength(2);
    const spoken = [...refs.gameInfo.querySelectorAll('.game-meta-card__seat-color')].map((el) =>
      el.textContent?.trim(),
    );
    expect(spoken.sort()).toEqual(['(Red)', '(White)']);
  });

  it('keeps the colour in the visible name for seats with no disc', () => {
    const { chrome, refs } = chromeHarness({ gameSpecId: 'mahjong' });
    chrome.renderMeta();
    expect(refs.gameInfo.querySelector('.game-meta-card__disc')).toBeNull();
    expect(refs.gameInfo.textContent).toContain('Guest (Red)');
    expect(refs.gameInfo.textContent).toContain('You (White)');
    expect(refs.gameInfo.querySelector('.game-meta-card__seat-color')).toBeNull();
  });

  it('gives the pregame (unarmed) rows the same seat identity as the armed rows', () => {
    const { chrome, refs } = chromeHarness({
      clock: null,
      timeControl,
      seatDisplayNames: { red: 'gm_visitor' },
    });
    chrome.renderClocks();
    expect(refs.playerTop.textContent).toContain('gm_visitor');
    // 'You', not the seat label 'White': the seat's identity does not depend on
    // whether its clock has armed. The unarmed rows used to read "White" with no
    // presence dot and then become "You" with one, on the same row, mid-game.
    expect(refs.playerBottom.textContent).toContain('You');
    expect(refs.playerTop.querySelector('.presence-dot')).not.toBeNull();
    expect(refs.playerBottom.querySelector('.presence-dot')).not.toBeNull();
  });

  it('gives the meta card the variant marker of the room spec, not a family glyph', () => {
    const { chrome, refs } = chromeHarness({ gameSpecId: 'jungle-flip' });
    chrome.renderMeta();
    const icon = refs.gameInfo.querySelector('.game-meta-card__icon');
    // The room is where a game's identity matters most; it reads the same icon
    // language as the picker, watch rail, and review page rather than a CJK
    // glyph shared by every variant in the family.
    expect(icon?.querySelector('[data-variant-marker-id="jungle-flip"]')).not.toBeNull();
  });

  it('renders no icon box, never a stand-in glyph, for a spec with no marker', () => {
    const { chrome, refs } = chromeHarness({ gameSpecId: 'mahjong' });
    chrome.renderMeta();
    expect(refs.gameInfo.querySelector('.game-meta-card__icon')).toBeNull();
  });

  it('heads the meta card Rated for a rated room and Casual otherwise', () => {
    // Until 2026-10-02 the headline was hard-coded Casual, so a rated lobby game
    // and a rated correspondence game both read Casual in the room.
    const rated = chromeHarness({
      rated: true,
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    });
    rated.chrome.renderMeta();
    expect(rated.refs.gameInfo.textContent).toContain('Rated');
    expect(rated.refs.gameInfo.textContent).not.toContain('Casual');
    const casual = chromeHarness({ timeControl: { initialMs: 180_000, incrementMs: 2_000 } });
    casual.chrome.renderMeta();
    expect(casual.refs.gameInfo.textContent).toContain('Casual');
  });

  it('heads the meta card Rated for a guest refused a rated seat', () => {
    // The refused guest never gets a snapshot, so rated() stays false; the
    // close reason is the only thing that knows the room is rated.
    const refused = chromeHarness({
      closeReason: 'rated requires account',
      timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    });
    refused.chrome.renderMeta();
    expect(refused.refs.gameInfo.textContent).toContain('Rated');
    expect(refused.refs.gameInfo.textContent).not.toContain('Casual');
  });

  it('names a correspondence allowance instead of a minutes clock', () => {
    const { chrome, refs } = chromeHarness({
      rated: true,
      timeControl: { initialMs: 3 * 86_400_000, incrementMs: 0, daysPerMove: 3 },
    });
    chrome.renderMeta();
    // Short form, so the headline fits one line in the room rail.
    expect(refs.gameInfo.textContent).toContain('3 days • Rated');
    expect(refs.gameInfo.textContent).not.toContain('per move');
    expect(refs.gameInfo.textContent).not.toContain('4320+0');
  });

  it('puts tenant seat tags after the name, armed and pregame', () => {
    // Mahjong shows the dealer and the running points here on a phone.
    const tagged: WebVariantTenant<Color> = {
      ...tenant,
      seatTags: (seat) => (seat === 'red' ? ['Dealer', '12 points'] : ['0 points']),
    };
    for (const clock of [armedClock, null]) {
      const { chrome, refs } = chromeHarness(
        { clock, timeControl, seatDisplayNames: { white: 'brian', red: 'Misty' } },
        tagged,
      );
      chrome.renderClocks();
      const tags = (row: HTMLElement) =>
        [...row.querySelectorAll('.clock-seat-tag')].map((el) => el.textContent);
      expect(tags(refs.playerTop)).toEqual(['Dealer', '12 points']);
      expect(tags(refs.playerBottom)).toEqual(['0 points']);
      const top = refs.playerTop.textContent ?? '';
      expect(top.indexOf('Misty')).toBeLessThan(top.indexOf('Dealer'));
    }
  });

  it('uses server names in the meta card player rows', () => {
    const { chrome, refs } = chromeHarness({
      seatDisplayNames: { white: 'brian', red: 'Misty DMX' },
    });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('brian');
    expect(refs.gameInfo.textContent).toContain('Misty DMX');
    expect(refs.gameInfo.textContent).not.toContain('You (');
  });
});

describe('tenant room chrome player discs', () => {
  it.each(['mahjong', 'xiangqi-mahjong'])(
    'omits live clock name discs for the inkless %s seats',
    (gameSpecId) => {
      const { chrome, refs } = chromeHarness({ gameSpecId });
      chrome.renderClocks();
      expect(refs.playerTop.querySelector('.seat-disc')).toBeNull();
      expect(refs.playerBottom.querySelector('.seat-disc')).toBeNull();
      expect(refs.playerTop.querySelector('.clock-name')).not.toBeNull();
      expect(refs.playerBottom.querySelector('.clock-name')).not.toBeNull();
    },
  );

  function discClasses(refs: LiveRefs): string[] {
    return [...refs.gameInfo.querySelectorAll('.game-meta-card__disc')].map((disc) =>
      [...disc.classList].filter((name) => name.startsWith('seat-disc--')).join(' '),
    );
  }

  it('tints the disc by seat when the seat name IS the color', () => {
    const { chrome, refs } = chromeHarness();
    chrome.renderMeta();
    // colors: ['white', 'red'] -> the white ink, the red ink.
    expect(discClasses(refs)).toEqual(['seat-disc--white', 'seat-disc--red']);
  });

  it('tints the disc by the BOUND INK, not the seat, for a flip variant', () => {
    // Flip Jungle regression (jgf_afd6374e): the 'white' seat here is the first mover
    // and its opening flip turned up the OTHER ink, so the first-mover seat must render
    // dark and the second-mover seat red. Server display names suppress the ink-aware
    // seatLabel, which leaves the disc as the only colour cue on the row — so a raw
    // seat here is silently wrong rather than merely inconsistent.
    const flipTenant: WebVariantTenant<Color> = {
      ...tenant,
      seatLabel: (seat) => (seat === 'white' ? 'setup.black' : 'setup.red'),
      seatInk: (seat) => (seat === 'white' ? 'black' : 'red'),
    };
    const { chrome, refs } = chromeHarness(
      { seatDisplayNames: { white: 'brianhliou', red: 'Misty' } },
      flipTenant,
    );
    chrome.renderMeta();
    expect(discClasses(refs)).toEqual(['seat-disc--black', 'seat-disc--red']);
  });

  it('renders a neutral disc while a flip variant has no ink bound yet', () => {
    const preFlipTenant: WebVariantTenant<Color> = {
      ...tenant,
      seatLabel: (seat) => (seat === 'white' ? 'setup.first' : 'setup.second'),
      seatInk: () => null,
    };
    const { chrome, refs } = chromeHarness({}, preFlipTenant);
    chrome.renderMeta();
    expect(discClasses(refs)).toEqual(['seat-disc--unbound', 'seat-disc--unbound']);
  });
});

describe('tenant room chrome meta and invite emphasis', () => {
  it('appends the variant detail to the Variant row', () => {
    const { chrome, refs } = chromeHarness({ variantDetail: '5+5' });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('Xiangqi · 5+5');
  });

  it('keeps the bare variant name without a detail hook', () => {
    const { chrome, refs } = chromeHarness();
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('Xiangqi');
    expect(refs.gameInfo.textContent).not.toContain('·');
  });

  it('labels the seat by its colour word without a seatLabel hook', () => {
    const { chrome, refs } = chromeHarness({ seat: 'white' });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('White');
  });

  it('labels the seat via the tenant seatLabel override (banqi ink/sequence)', () => {
    // Banqi-style: seat names are not colors, so the chrome must honor the tenant's label.
    const labelTenant: WebVariantTenant<Color> = {
      ...tenant,
      seatLabel: (seat) => (seat === 'white' ? 'setup.first' : 'setup.second'),
    };
    const { chrome, refs } = chromeHarness({ seat: 'white' }, labelTenant);
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('First');
    expect(refs.gameInfo.textContent).not.toContain('White');
  });

  it('offers the friend link only while the opponent seat is unclaimed', () => {
    const waitingOverrides: CtxOverrides = {
      connectedSeats: { white: true, red: false },
      seats: { white: 'c-white' },
    };
    const waiting = chromeHarness(waitingOverrides);
    const stage = boardStage(waiting.refs);
    document.body.append(stage);
    waiting.chrome.renderRoomActions();
    waiting.chrome.renderActionStatus();
    // #1436, #1462: a live friend room shows the link, Copy link and the QR
    // code in a card over the board, never the older "Invite opponent" and
    // Copy invite, and nothing for it in the side column (decided 2026-12-21).
    const card = stage.querySelector<HTMLElement>('[data-friend-invite-card]');
    expect(card).not.toBeNull();
    const waitingCopy = card?.querySelector('button.primary');
    expect(waitingCopy?.textContent).toBe('Copy link');
    const link = card?.querySelector<HTMLInputElement>('.friend-link-url');
    expect(link?.value).toContain(window.location.pathname);
    expect(link?.value).toContain('utm_');
    expect(waiting.refs.roomActions.children.length).toBe(0);
    expect(waiting.refs.actionStatus.textContent).toContain('Waiting for opponent');
    expect(waiting.refs.actionStatus.textContent).not.toContain('Invite opponent');
    expect(waiting.refs.roomActions.textContent).not.toContain('Copy invite');
    expect(waiting.refs.actionStatus.textContent).not.toMatch(/\u2014/);
    // Nothing but the card sits over the board; Show invite is in the notice,
    // in place of the instruction the card already gives.
    expect(stage.querySelector('[data-friend-invite-reopen]')).toBeNull();
    const reopen = waiting.refs.actionStatus.querySelector<HTMLButtonElement>(
      '.action-notice [data-friend-invite-reopen]',
    );
    expect(reopen?.textContent).toBe('Show invite');
    expect(reopen?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(waiting.refs.actionStatus.textContent).not.toContain('Send this link');
    // The same card survives a re-render (a pong, a presence frame).
    waiting.chrome.renderRoomActions();
    expect(stage.querySelector('[data-friend-invite-card]')).toBe(card);

    // Closing the card moves nothing: the notice is the same, button included,
    // and focus returns to it, also across a re-render of the notice.
    document.body.append(waiting.refs.actionStatus);
    const before = waiting.refs.actionStatus.innerHTML.replace(/aria-expanded="\w+"/, '');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(card?.parentElement?.hidden).toBe(true);
    waiting.chrome.renderActionStatus();
    waiting.chrome.renderRoomActions();
    expect(waiting.refs.actionStatus.innerHTML.replace(/aria-expanded="\w+"/, '')).toBe(before);
    expect(document.activeElement).toBe(reopen);
    reopen?.click();
    expect(card?.parentElement?.hidden).toBe(false);

    // The friend sits: the card and Show invite go with the invite.
    waitingOverrides.seats = { white: 'c-white', red: 'c-red' };
    waiting.chrome.renderRoomActions();
    waiting.chrome.renderActionStatus();
    expect(stage.querySelector('[data-friend-invite-card]')).toBeNull();
    expect(document.querySelector('[data-friend-invite-reopen]')).toBeNull();
    stage.remove();
    waiting.refs.actionStatus.remove();

    // Both players in: the invite has nothing left to do (Brian's playtest,
    // 2026-10-02: it sat in the column for the whole game).
    const playing = chromeHarness();
    playing.chrome.renderRoomActions();
    expect(playing.refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
    expect(document.querySelector('[data-friend-invite-card]')).toBeNull();

    // The friend took the seat and their tab dropped: the seat is theirs, so
    // there is nobody to invite (keyed on the seat, not the connection).
    const dropped = chromeHarness({ connectedSeats: { white: true, red: false } });
    dropped.chrome.renderActionStatus();
    dropped.chrome.renderRoomActions();
    expect(dropped.refs.actionStatus.textContent).not.toMatch(/Invite opponent|Send this link/);
    expect(dropped.refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
  });

  // #1059: a guest who opened a correspondence invite is asked to sign in once
  // the friend has sat, so the game can email them; the sign-in returns here.
  describe('a guest-held correspondence seat', () => {
    const days = { initialMs: 3 * 86_400_000, incrementMs: 0, daysPerMove: 3 };
    afterEach(() => {
      setResolvedSignedIn(undefined);
      window.history.replaceState(null, '', '/');
    });

    it('asks the guest to sign in once the friend has sat', () => {
      setResolvedSignedIn(false);
      window.history.replaceState(null, '', '/room/xq_guest');
      const { chrome, refs } = chromeHarness({ timeControl: days });
      chrome.renderRoomActions();
      const notice = refs.roomActions.querySelector('.correspondence-guest-notice');
      expect(notice?.textContent).toContain(
        'Sign in so we can email you when it is your move. You keep your seat in this game.',
      );
      expect(notice?.textContent).not.toMatch(/\u2014/);
      const link = notice?.querySelector<HTMLAnchorElement>('a');
      expect(link?.textContent).toBe('Sign in');
      expect(link?.getAttribute('href')).toContain('/account?tab=login');
      expect(decodeURIComponent(link?.getAttribute('href') ?? '')).toContain('/room/xq_guest');
    });

    it('keeps the invite, not the sign-in, while the friend has not sat', () => {
      setResolvedSignedIn(false);
      const { chrome, refs } = chromeHarness({ timeControl: days, seats: { white: 'c-white' } });
      chrome.renderRoomActions();
      expect(refs.roomActions.querySelector('.correspondence-guest-notice')).toBeNull();
      expect(refs.roomActions.textContent).toContain('Copy invite');
    });

    it('asks nobody signed in, and nobody in a live game', () => {
      setResolvedSignedIn(true);
      const signedIn = chromeHarness({ timeControl: days });
      signedIn.chrome.renderRoomActions();
      expect(signedIn.refs.roomActions.querySelector('.correspondence-guest-notice')).toBeNull();

      setResolvedSignedIn(false);
      const live = chromeHarness({ timeControl: { initialMs: 300_000, incrementMs: 5_000 } });
      live.chrome.renderRoomActions();
      expect(live.refs.roomActions.querySelector('.correspondence-guest-notice')).toBeNull();

      const spectator = chromeHarness({ timeControl: days, seat: 'spectator' });
      spectator.chrome.renderRoomActions();
      expect(spectator.refs.roomActions.querySelector('.correspondence-guest-notice')).toBeNull();
    });
  });

  it('offers no copy-invite in a bot game', () => {
    // The engine seat reports connected, so a PvE room is never waiting.
    const bot = chromeHarness({ roomMode: 'pve', seats: { white: 'c-white', red: 'engine' } });
    bot.chrome.renderRoomActions();
    expect(bot.refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
  });

  it('offers New game, and nothing else, after a bot game aborted before its first move', () => {
    const view = playingView({ status: { type: 'aborted', reason: 'no-first-move' } });
    const bot = chromeHarness({
      roomMode: 'pve',
      view,
      seats: { white: 'c-white', red: 'engine' },
      playAgainRequestBody: { gameSpecId: 'xiangqi' },
    });
    bot.chrome.renderRoomActions();
    const actions = [...bot.refs.roomActions.querySelectorAll('.postgame-actions > *')];
    expect(actions.map((el) => el.textContent)).toEqual(['New game']);
    expect(actions[0]?.getAttribute('href')).toContain('play=computer');

    // Between two people an abort still offers nothing: an instant new room
    // there is a solo room the mover could play in before anyone joins.
    const people = chromeHarness({ view, playAgainRequestBody: { gameSpecId: 'xiangqi' } });
    people.chrome.renderRoomActions();
    expect(people.refs.roomActions.childElementCount).toBe(0);
  });
});

describe('tenant room chrome bot rematch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const finished: TenantWebView<Color> = {
    id: 'test_room',
    status: { type: 'finished', winner: 'red', reason: 'resignation' },
    moveNumber: 9,
  };

  it('keeps every tenant action in the phone sheet across finished-room snapshots', () => {
    const media = window.matchMedia('(max-width: 600px)');
    Object.defineProperty(media, 'matches', { value: true });
    const spy = vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const console = document.createElement('section');
    console.className = 'game-console';
    const { chrome, refs } = chromeHarness({
      view: finished,
      roomMode: 'pve',
      playAgainRequestBody: { mode: 'pve', gameSpecId: 'xiangqi' },
    });
    console.append(refs.roomActions);
    document.body.append(console);
    try {
      chrome.renderRoomActions();
      const sheet = console.querySelector<HTMLDialogElement>('.postgame-sheet');
      expect(sheet?.open).toBe(true);
      expect(
        [...sheet!.querySelectorAll('.postgame-actions > *')].map((el) => el.textContent),
      ).toEqual(['Rematch', 'Review game', 'New game', 'Challenge a friend']);
      sheet?.querySelector<HTMLButtonElement>('.postgame-sheet__close')?.click();
      chrome.renderRoomActions();
      expect(console.querySelector('dialog')).toBe(sheet);
      expect(sheet?.open).toBe(false);
    } finally {
      spy.mockRestore();
      console.remove();
    }
  });

  async function rematchBody(seat: Color): Promise<Record<string, unknown>> {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchSpy);
    const { chrome, refs } = chromeHarness({
      view: finished,
      seat,
      roomMode: 'pve',
      // What the tenants send today: a coin flip.
      playAgainRequestBody: { mode: 'pve', gameSpecId: 'xiangqi', preferredColor: 'random' },
    });
    chrome.renderRoomActions();
    const rematch = refs.roomActions.querySelector<HTMLButtonElement>(
      'button.postgame-actions__rematch',
    );
    expect(rematch?.textContent).toBe('Rematch');
    rematch?.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const init = (fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit;
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  // Brian stayed Red on a Crazyhouse Xiangqi rematch against the bot: the
  // tenant asked for 'random'. A rematch swaps sides, as on lichess.
  it('asks for the opposite seat of the game just played', async () => {
    expect(await rematchBody('white')).toMatchObject({
      mode: 'pve',
      gameSpecId: 'xiangqi',
      preferredColor: 'red',
    });
    expect(await rematchBody('red')).toMatchObject({ preferredColor: 'white' });
  });

  // Duck Xiangqi, Flip Jungle and both mahjongs sent a rematch body with no
  // bot: the server picked its default bot, and the home panel's Play again
  // row (which reads the last bot game this device started) skipped the
  // rematch and kept naming an older game.
  it.each([
    ['duck-xiangqi', 'fairy-stockfish-duck-level-3'],
    ['jungle', 'misty-jungle-classical-level-1'],
    ['jungle', 'misty-jungle-classical-level-6'],
    ['jungle', 'misty-jungle-level-2'],
  ])('rematches %s against the same %s tier and remembers it', async (gameSpecId, engineId) => {
    localStorage.removeItem('mistboard:last-bot-game');
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ url: '/r/next' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    try {
      const { chrome, refs } = chromeHarness({
        view: finished,
        seat: 'white',
        roomMode: 'pve',
        pveEngineId: engineId,
        playAgainRequestBody: {
          mode: 'pve',
          gameSpecId,
          preferredColor: 'random',
          timeControl: { initialMs: 300_000, incrementMs: 3_000 },
        },
      });
      chrome.renderRoomActions();
      refs.roomActions
        .querySelector<HTMLButtonElement>('button.postgame-actions__rematch')
        ?.click();
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/r/next'));
      const init = (fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit;
      expect(JSON.parse(String(init.body))).toMatchObject({
        engineId,
      });
      expect(lastBotGame()).toEqual({
        gameSpecId,
        botId: engineId,
        timeControl: { initialMs: 300_000, incrementMs: 3_000 },
      });
    } finally {
      assign.mockRestore();
      vi.unstubAllGlobals();
      localStorage.removeItem('mistboard:last-bot-game');
    }
  });

  // #825: the rematch opened the new game, but Back restored this page (from
  // the back/forward cache) with the button stuck on a disabled "Creating".
  it('is Rematch again once the room exists, and a second click reuses that room', async () => {
    let resolveFetch: (response: Response) => void = () => {};
    const fetchSpy = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    try {
      const { chrome, refs } = chromeHarness({
        view: finished,
        seat: 'white',
        roomMode: 'pve',
        playAgainRequestBody: { mode: 'pve', gameSpecId: 'xiangqi' },
      });
      chrome.renderRoomActions();
      const button = () =>
        refs.roomActions.querySelector<HTMLButtonElement>('button.postgame-actions__rematch');
      button()?.click();
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      expect(button()?.textContent).toBe('Creating');
      expect(button()?.disabled).toBe(true);
      // A double click while the request is out makes no second room.
      button()?.dispatchEvent(new MouseEvent('click'));
      resolveFetch(new Response(JSON.stringify({ url: '/r/next' }), { status: 200 }));
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/r/next'));
      // The page as Back finds it.
      expect(button()?.textContent).toBe('Rematch');
      expect(button()?.disabled).toBe(false);
      button()?.click();
      expect(assign).toHaveBeenCalledTimes(2);
      expect(assign).toHaveBeenLastCalledWith('/r/next');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      assign.mockRestore();
      vi.unstubAllGlobals();
      localStorage.removeItem('mistboard:last-bot-game');
    }
  });

  // #1484: a KataGo game from before the clock floor. The server refuses 1+0 for
  // it now, so the rematch asks for the nearest clock it can play.
  it('rematches an old 1+0 KataGo game at a clock it can play', async () => {
    const fetchSpy = vi.fn(
      async () => new Response(JSON.stringify({ url: '/r/next' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    try {
      const { chrome, refs } = chromeHarness({
        view: finished,
        seat: 'white',
        roomMode: 'pve',
        pveEngineId: 'katago-jungle',
        playAgainRequestBody: {
          mode: 'pve',
          gameSpecId: 'jungle',
          engineId: 'katago-jungle',
          timeControl: { initialMs: 60_000, incrementMs: 0 },
        },
      });
      chrome.renderRoomActions();
      refs.roomActions
        .querySelector<HTMLButtonElement>('button.postgame-actions__rematch')
        ?.click();
      await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/r/next'));
      const init = (fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit;
      expect(JSON.parse(String(init.body))).toMatchObject({
        engineId: 'katago-jungle',
        timeControl: { initialMs: 60_000, incrementMs: 1_000 },
      });
    } finally {
      assign.mockRestore();
      vi.unstubAllGlobals();
      localStorage.removeItem('mistboard:last-bot-game');
    }
  });

  it('changes a clock only for a bot that cannot play it', () => {
    const body = (engineId: string, incrementMs: number, over = {}) => ({
      mode: 'pve',
      gameSpecId: 'jungle',
      engineId,
      timeControl: { initialMs: 60_000, incrementMs },
      ...over,
    });
    // The next bot up needs longer a move than the one just beaten.
    const next = body('katago-jungle', 0);
    expect(withPlayableClock(next, 'misty-jungle-level-2')).toEqual(body('katago-jungle', 1_000));
    for (const same of [
      body('misty-jungle-level-2', 0),
      body('katago-jungle', 1_000),
      body('katago-jungle', 0, { mode: 'pvp' }),
      body('katago-jungle', 0, { timeControl: undefined }),
    ]) {
      expect(withPlayableClock(same, null)).toBe(same);
    }
  });

  it('keeps a bot the tenant body already names', () => {
    const body = { mode: 'pve', gameSpecId: 'xiangqi', engineId: 'pikafish-level-4' };
    expect(withRoomBot(body, 'pikafish-level-8')).toBe(body);
    expect(withRoomBot({ mode: 'pvp' }, 'pikafish-level-8')).toEqual({ mode: 'pvp' });
    expect(withRoomBot({ mode: 'pve' }, null)).toEqual({ mode: 'pve' });
  });
});

// A lobby match pairs two players who were both already waiting, so its room has
// no invite link to share. Prod, 2026-10-02: a jieqi joiner whose matched seeker
// had closed the tab sat under "Copy the invite link and send it to your
// opponent" until the server's no-show abort (LOBBY_NO_SHOW_ABORT_MS) ended it.
describe('tenant room chrome lobby rooms', () => {
  const absentOpponent = { connectedSeats: { white: true, red: false } };
  // A friend room before the friend opens the link: their seat is unclaimed.
  const openSeat = { ...absentOpponent, seats: { white: 'c-white' } };

  it('tells a lobby player its opponent is connecting, never to share an invite', () => {
    const { chrome, refs } = chromeHarness({ ...absentOpponent, lobbyMatch: true });
    chrome.renderActionStatus();
    expect(refs.actionSection.hidden).toBe(false);
    expect(refs.actionStatus.textContent).toContain('Waiting for your opponent to connect.');
    expect(refs.actionStatus.textContent).not.toContain('invite');
    expect(refs.actionStatus.textContent).not.toContain('Invite');
  });

  it('offers no invite link in a lobby room', () => {
    const { chrome, refs } = chromeHarness({ ...absentOpponent, lobbyMatch: true });
    chrome.renderRoomActions();
    expect(refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
  });

  it('counts the no-show abort down in its own words, not as a first-move warning', () => {
    const { chrome, refs } = chromeHarness({
      ...absentOpponent,
      lobbyMatch: true,
      abortDeadline: Date.now() + 20_000,
    });
    chrome.renderGameControls();
    expect(refs.gameControls.textContent).toContain('Opponent has not connected, aborting in');
    expect(refs.gameControls.textContent).not.toContain('Make your first move');
  });

  it('keeps the invite prompt and button for an invite room', () => {
    const { chrome, refs } = chromeHarness({ ...openSeat, lobbyMatch: false });
    const stage = boardStage(refs);
    chrome.renderActionStatus();
    chrome.renderRoomActions();
    expect(refs.actionStatus.textContent).toContain('Show invite');
    // The link and its instruction are on the invite card over the board (#1462).
    expect(stage.textContent).toContain('Copy link');
    expect(stage.textContent).toContain('Send this link to your friend.');
  });

  // A correspondence opponent is offline between moves; a seated one is not
  // missing (2026-10-04: a jieqi game read "Waiting for opponent" with an
  // invite link after the opponent had already moved).
  // Correspondence is read off the time control, as on the wire: no tenant
  // client reports roomMode 'correspondence' (2026-10-06).
  const dayPerMove = { initialMs: 86_400_000, incrementMs: 0, daysPerMove: 1 };

  it('treats a seated, offline correspondence opponent as present', () => {
    const { chrome, refs } = chromeHarness({ ...absentOpponent, timeControl: dayPerMove });
    chrome.renderMeta();
    chrome.renderActionStatus();
    chrome.renderRoomActions();
    expect(refs.gameInfo.textContent).not.toContain('Waiting for opponent');
    expect(refs.actionStatus.textContent).not.toContain('Copy the invite link');
    expect(refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
  });

  it('still offers the invite while a correspondence seat is empty', () => {
    const { chrome, refs } = chromeHarness({
      ...openSeat,
      timeControl: dayPerMove,
    });
    chrome.renderRoomActions();
    expect(refs.roomActions.textContent).toContain('Copy invite');
  });

  it('offers Resign, never Abort, before the first moves where the tenant has no abort', () => {
    const noAbort: WebVariantTenant<Color> = { ...tenant, userAbort: false };
    for (const moveNumber of [0, 1]) {
      const { chrome, refs } = chromeHarness(
        { view: playingView({ moveNumber }), abortDeadline: Date.now() + 20_000 },
        noAbort,
      );
      chrome.renderGameControls();
      const labels = [...refs.gameControls.querySelectorAll('button')].map((b) =>
        b.getAttribute('aria-label'),
      );
      expect(labels).toEqual(['Resign']);
      // The no-show countdown stays: a first mover who never moves still aborts.
      expect(refs.gameControls.textContent).toContain('Make your first move, aborting in');
    }
    // The default keeps Abort.
    const { chrome, refs } = chromeHarness({ view: playingView({ moveNumber: 0 }) });
    chrome.renderGameControls();
    expect(
      [...refs.gameControls.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Abort']);
  });

  it('warns of a loss, not an abort, on a rated first move where the tenant forfeits it', () => {
    const forfeits: WebVariantTenant<Color> = {
      ...tenant,
      userAbort: false,
      ratedPregameTimeoutForfeits: true,
    };
    const deadline = Date.now() + 20_000;
    const rated = chromeHarness(
      { view: playingView(), abortDeadline: deadline, rated: true },
      forfeits,
    );
    rated.chrome.renderGameControls();
    expect(rated.refs.gameControls.textContent).toContain('Make your first move or lose in');
    // Casual games keep the abort, and say so.
    const casual = chromeHarness({ view: playingView(), abortDeadline: deadline }, forfeits);
    casual.chrome.renderGameControls();
    expect(casual.refs.gameControls.textContent).toContain('Make your first move, aborting in');
  });

  it('counts a correspondence first-move window in hours, not seconds', () => {
    const { chrome, refs } = chromeHarness({
      timeControl: dayPerMove,
      abortDeadline: Date.now() + (17 * 60 + 7) * 60_000 + 30_000,
    });
    chrome.renderGameControls();
    expect(refs.gameControls.textContent).toContain(
      'Make your first move, aborting in 17h\u00a07m',
    );
  });

  // Rated is not a reason on its own: a rated friend room is still shared by
  // link (c3f33ac6), so it keeps the invite while the seat is open. A rated
  // lobby pairing, or a rated room with both seats taken, never shows it.
  it('keeps the invite for a rated friend room with an open seat', () => {
    const { chrome, refs } = chromeHarness({ ...openSeat, rated: true });
    const stage = boardStage(refs);
    chrome.renderRoomActions();
    expect(stage.textContent).toContain('Copy link');
  });

  it('offers no invite in a rated lobby room or a rated room with both seats taken', () => {
    for (const overrides of [
      { ...openSeat, rated: true, lobbyMatch: true },
      { ...absentOpponent, rated: true },
    ]) {
      const { chrome, refs } = chromeHarness(overrides);
      chrome.renderActionStatus();
      chrome.renderRoomActions();
      expect(refs.actionStatus.textContent).not.toMatch(/Invite opponent|Send this link/);
      expect(refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
    }
  });

  it('offers no invite to a spectator, even with a seat open', () => {
    const { chrome, refs } = chromeHarness({ ...openSeat, seat: 'spectator' });
    chrome.renderActionStatus();
    chrome.renderRoomActions();
    expect(refs.actionStatus.textContent).not.toMatch(/Invite opponent|Send this link/);
    expect(refs.roomActions.textContent).not.toMatch(/Copy (invite|link)/);
  });
});

describe('tenant room chrome meta card names', () => {
  it('links a server-named seat to its profile and leaves fallbacks plain', () => {
    const { chrome, refs } = chromeHarness({
      seatDisplayNames: { red: 'scene-1174' },
      seatProfiles: { red: { handle: 'scene-1174' }, white: { handle: 'ignored' } },
    });
    chrome.renderMeta();
    const links = [...refs.gameInfo.querySelectorAll('a.player-name-link')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/@/scene-1174']);
    expect(links[0]?.textContent).toBe('scene-1174');
  });

  it('shows a spectator the seat title badge before the name and the flair after it', () => {
    const { chrome, refs } = chromeHarness({
      seat: 'spectator',
      seatDisplayNames: { red: 'Ann', white: 'Bob' },
      seatProfiles: { red: { handle: 'ann', title: 'xgm', flair: FLAIR_KEYS[0]! }, white: {} },
    });
    chrome.renderMeta();
    const link = refs.gameInfo.querySelector<HTMLElement>('a.player-name-link');
    expect(link?.getAttribute('href')).toBe('/@/ann');
    expect([...(link?.children ?? [])].map((child) => child.className.split(' ')[0])).toEqual([
      'title-badge',
      'player-name-text',
      'flair',
    ]);
    expect(link?.querySelector('.player-name-text')?.textContent).toBe('Ann');
    // The seat with no profile stays plain text with no badge.
    expect(refs.gameInfo.querySelectorAll('.title-badge')).toHaveLength(1);
  });
});

// #530: the lichess action row. Icon buttons (½, the flag), a question in
// place of the modal, and the opponent's offer on the same line.
describe('tenant room chrome action row', () => {
  const afterMoveOne = playingView({ moveNumber: 2 });
  const labels = (refs: LiveRefs) =>
    [...refs.gameControls.querySelectorAll('button')].map((button) => ({
      label: button.getAttribute('aria-label'),
      disabled: button.disabled,
    }));
  const action = (refs: LiveRefs, name: string) => {
    const el = refs.gameControls.querySelector<HTMLButtonElement>(`[data-game-action="${name}"]`);
    if (!el) throw new Error(`no ${name} button`);
    return el;
  };
  const question = (refs: LiveRefs) =>
    refs.gameControls.querySelector<HTMLElement>('.game-controls__question');
  // Focus needs the row in the document.
  const mounted = (harness: ReturnType<typeof chromeHarness>) => {
    document.body.append(harness.refs.gameControls);
    return harness;
  };

  afterEach(() => {
    writeAccountPreference('confirmGameActions', true);
    document.body.replaceChildren();
  });

  it('draws ½ and a flag with localized names, not uppercase words', () => {
    const { chrome, refs } = chromeHarness({ view: afterMoveOne });
    chrome.renderGameControls();
    expect(labels(refs)).toEqual([
      { label: 'Offer draw', disabled: false },
      { label: 'Resign', disabled: false },
    ]);
    expect(action(refs, 'draw').title).toBe('Offer draw');
    expect(action(refs, 'resign').title).toBe('Resign');
    expect(action(refs, 'resign').querySelector('svg')).not.toBeNull();
    expect(refs.gameControls.textContent).toBe('½');
  });

  describe('a game against the computer that allows undo', () => {
    const withUndo: WebVariantTenant<Color> = { ...tenant, undoAgainstBot: true };
    const botGame = {
      view: afterMoveOne,
      roomMode: 'pve',
      playAgainRequestBody: { gameSpecId: 'xiangqi' },
    };
    const inConsole = (harness: ReturnType<typeof chromeHarness>) => {
      const table = createGameTable();
      table.el.append(harness.refs.gameControls);
      document.body.append(table.el);
      const row = table.el.querySelector<HTMLButtonElement>('[data-new-game]')!;
      return { ...harness, row };
    };

    it('offers Undo before Resign, and takes the move back without a question', () => {
      const sent: unknown[] = [];
      const { chrome, refs } = chromeHarness({ ...botGame, canUndo: true, sent }, withUndo);
      chrome.renderGameControls();
      expect(labels(refs)).toEqual([
        { label: 'Undo', disabled: false },
        { label: 'Resign', disabled: false },
      ]);
      action(refs, 'undo').click();
      expect(question(refs)).toBeNull();
      expect(sent).toEqual([{ type: 'undo' }]);
    });

    it('keeps Undo in its place, off, while there is nothing to take back', () => {
      const { chrome, refs } = chromeHarness(botGame, withUndo);
      chrome.renderGameControls();
      expect(labels(refs)[0]).toEqual({ label: 'Undo', disabled: true });
    });

    it('is not there against a person, or in a game that does not have it', () => {
      for (const [overrides, room] of [
        [{ ...botGame, roomMode: 'pvp', canUndo: true }, withUndo],
        [{ ...botGame, canUndo: true }, tenant],
      ] as const) {
        const { chrome, refs, row } = inConsole(chromeHarness(overrides, room));
        chrome.renderGameControls();
        expect(labels(refs).map(({ label }) => label)).not.toContain('Undo');
        expect(row.hidden).toBe(true);
      }
    });

    it('New game asks, ends this game, and leaves once it is over', () => {
      const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
      const sent: unknown[] = [];
      const overrides: CtxOverrides = { ...botGame, sent };
      const { chrome, refs, row } = inConsole(chromeHarness(overrides, withUndo));
      chrome.renderGameControls();
      expect(row.hidden).toBe(false);
      row.click();
      expect(question(refs)?.textContent).toBe('End this game and start a new one?');
      expect(sent).toEqual([]);
      action(refs, 'confirm-yes').click();
      expect(sent).toEqual([{ type: 'resign' }]);
      expect(assign).not.toHaveBeenCalled();
      overrides.view = {
        ...afterMoveOne,
        status: { type: 'finished', winner: 'red', reason: 'resignation' },
      };
      chrome.renderGameControls();
      expect(assign).toHaveBeenCalledWith('/?play=computer&variant=xiangqi');
      assign.mockRestore();
    });

    it('New game aborts a game not yet begun, and waits while the computer opens it', () => {
      const sent: unknown[] = [];
      const overrides: CtxOverrides = { ...botGame, view: playingView(), sent };
      const { chrome, refs, row } = inConsole(chromeHarness(overrides, withUndo));
      chrome.renderGameControls();
      row.click();
      action(refs, 'confirm-yes').click();
      expect(sent).toEqual([{ type: 'abort' }]);

      overrides.view = playingView({ status: { type: 'playing', turn: 'red' } });
      chrome.renderGameControls();
      expect(row.hidden).toBe(true);
    });

    it('a finished game nobody asked to leave stays on screen', () => {
      const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
      const { chrome, row } = inConsole(
        chromeHarness(
          {
            ...botGame,
            view: {
              ...afterMoveOne,
              status: { type: 'finished', winner: 'red', reason: 'resignation' },
            },
          },
          withUndo,
        ),
      );
      chrome.renderGameControls();
      expect(assign).not.toHaveBeenCalled();
      expect(row.hidden).toBe(true);
      assign.mockRestore();
    });
  });

  it('asks before resigning in place, focuses the check, and sends on it', () => {
    const sent: unknown[] = [];
    const { chrome, refs } = mounted(chromeHarness({ view: afterMoveOne, sent }));
    chrome.renderGameControls();
    action(refs, 'resign').click();
    expect(sent).toEqual([]);
    expect(document.querySelector('dialog')).toBeNull();
    expect(question(refs)?.textContent).toBe('Resign this game?');
    expect(labels(refs).map((b) => b.label)).toEqual(['Cancel', 'Resign']);
    expect(document.activeElement).toBe(action(refs, 'confirm-yes'));
    // A frame re-renders the row; the question and the focus survive it.
    chrome.renderGameControls();
    expect(question(refs)?.textContent).toBe('Resign this game?');
    expect(document.activeElement).toBe(action(refs, 'confirm-yes'));
    action(refs, 'confirm-yes').click();
    expect(sent).toEqual([{ type: 'resign' }]);
    expect(question(refs)).toBeNull();
  });

  it('cancels the question with the X or Escape and hands focus back', () => {
    const sent: unknown[] = [];
    const { chrome, refs } = mounted(chromeHarness({ view: afterMoveOne, sent }));
    chrome.renderGameControls();
    action(refs, 'resign').click();
    action(refs, 'confirm-no').click();
    expect(question(refs)).toBeNull();
    expect(document.activeElement).toBe(action(refs, 'resign'));
    action(refs, 'draw').click();
    question(refs)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(question(refs)).toBeNull();
    expect(document.activeElement).toBe(action(refs, 'draw'));
    expect(sent).toEqual([]);
  });

  it('asks before offering a draw, then sends draw:offer', () => {
    const sent: unknown[] = [];
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, sent });
    chrome.renderGameControls();
    action(refs, 'draw').click();
    expect(sent).toEqual([]);
    expect(question(refs)?.textContent).toBe('Offer a draw?');
    action(refs, 'confirm-yes').click();
    expect(sent).toEqual([{ type: 'draw:offer' }]);
  });

  it('asks before aborting, for the side to move only', () => {
    const sent: unknown[] = [];
    const { chrome, refs } = chromeHarness({ sent });
    chrome.renderGameControls();
    action(refs, 'abort').click();
    expect(question(refs)?.textContent).toBe('Abort this game?');
    action(refs, 'confirm-yes').click();
    expect(sent).toEqual([{ type: 'abort' }]);
    const waiting = chromeHarness({ seat: 'red' });
    waiting.chrome.renderGameControls();
    expect(labels(waiting.refs)).toEqual([]);
  });

  it('acts at once when the player turned confirmations off', () => {
    writeAccountPreference('confirmGameActions', false);
    const sent: unknown[] = [];
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, sent });
    chrome.renderGameControls();
    action(refs, 'draw').click();
    action(refs, 'resign').click();
    expect(sent).toEqual([{ type: 'draw:offer' }, { type: 'resign' }]);
    expect(question(refs)).toBeNull();
  });

  it('shows no draw button before move one or against a bot', () => {
    for (const overrides of [{}, { view: afterMoveOne, roomMode: 'pve' }]) {
      const { chrome, refs } = chromeHarness(overrides);
      chrome.renderGameControls();
      expect(refs.gameControls.querySelector('[data-game-action="draw"]')).toBeNull();
    }
  });

  it('shows no draw button before move one where Resign replaces Abort', () => {
    // A tenant with no abort renders Resign from the first move; the server
    // still refuses an offer until both sides have moved.
    const noAbort: WebVariantTenant<Color> = { ...tenant, userAbort: false };
    const { chrome, refs } = chromeHarness({ view: playingView({ moveNumber: 1 }) }, noAbort);
    chrome.renderGameControls();
    expect(labels(refs).map((b) => b.label)).toEqual(['Resign']);
  });

  it('shows no draw button in a tenant that opts out', () => {
    const optOut: WebVariantTenant<Color> = { ...tenant, drawOffers: false };
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, drawOffer: 'red' }, optOut);
    chrome.renderGameControls();
    expect(labels(refs).map((b) => b.label)).toEqual(['Resign']);
    expect(question(refs)).toBeNull();
  });

  it("puts a tenant's slot controls where ½ sits, before the flag or Abort", () => {
    const pass = document.createElement('button');
    pass.setAttribute('aria-label', 'Pass');
    const withSlot: WebVariantTenant<Color> = {
      ...tenant,
      drawOffers: false,
      gameActions: () => ({ kind: 'slot', elements: [pass] }),
    };
    const later = chromeHarness({ view: afterMoveOne }, withSlot);
    later.chrome.renderGameControls();
    expect(labels(later.refs).map((b) => b.label)).toEqual(['Pass', 'Resign']);
    const opening = chromeHarness({ view: playingView({ moveNumber: 1 }) }, withSlot);
    opening.chrome.renderGameControls();
    expect(labels(opening.refs).map((b) => b.label)).toEqual(['Pass', 'Abort']);
  });

  it("lets a tenant's panel replace the whole row, Resign included", () => {
    const panel = document.createElement('div');
    panel.dataset.testPanel = '';
    const withPanel: WebVariantTenant<Color> = {
      ...tenant,
      gameActions: () => ({ kind: 'panel', elements: [panel] }),
    };
    const { chrome, refs } = chromeHarness({ view: afterMoveOne }, withPanel);
    chrome.renderGameControls();
    expect([...refs.gameControls.children]).toEqual([panel]);
    expect(refs.gameControlsSection.hidden).toBe(false);
    expect(refs.gameControls.querySelector('[data-game-action="resign"]')).toBeNull();
  });

  it('shows the offerer a quiet pending line where ½ was, beside the flag', () => {
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, drawOffer: 'white' });
    chrome.renderGameControls();
    expect(refs.gameControls.querySelector('[data-draw-pending]')?.textContent).toBe(
      'Draw offered',
    );
    expect(labels(refs).map((b) => b.label)).toEqual(['Resign']);
  });

  it("puts the opponent's offer on one line: decline, the words, accept", () => {
    const sent: unknown[] = [];
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, drawOffer: 'red', sent });
    chrome.renderGameControls();
    expect(question(refs)?.textContent).toBe('Your opponent offers a draw');
    expect(labels(refs).map((b) => b.label)).toEqual(['Decline draw', 'Accept draw']);
    action(refs, 'accept').click();
    action(refs, 'decline').click();
    expect(sent).toEqual([{ type: 'draw:accept' }, { type: 'draw:decline' }]);
  });

  it("closes an open draw question when the opponent's offer arrives", () => {
    const overrides: CtxOverrides = { view: afterMoveOne };
    const { chrome, refs } = chromeHarness(overrides);
    chrome.renderGameControls();
    action(refs, 'draw').click();
    expect(question(refs)?.dataset.gameQuestion).toBe('draw');
    overrides.drawOffer = 'red';
    chrome.renderGameControls();
    expect(question(refs)?.dataset.gameQuestion).toBe('draw-offer');
  });

  it('disables ½ while the decline cooldown runs, and says why', () => {
    const { chrome, refs } = chromeHarness({ view: afterMoveOne, drawOfferCooldown: 4 });
    chrome.renderGameControls();
    expect(action(refs, 'draw').disabled).toBe(true);
    expect(action(refs, 'draw').title).toBe('You can offer a draw again in 4 moves');
    const one = chromeHarness({ view: afterMoveOne, drawOfferCooldown: 1 });
    one.chrome.renderGameControls();
    expect(action(one.refs, 'draw').title).toBe('You can offer a draw again after your next move');
  });

  it('names an agreed draw in the finished notice', () => {
    const { chrome, refs } = chromeHarness({
      view: {
        id: 'test_room',
        status: { type: 'finished', winner: null, reason: 'agreement' },
        moveNumber: 20,
      },
    });
    chrome.renderMeta();
    expect(refs.gameInfo.textContent).toContain('agreement');
  });
});

// #427: the room was English end to end for zh visitors with every suite green.
// Render the whole chrome in each zh locale and read it back for Latin words.
describe('restart clocks and pause', () => {
  afterEach(() => vi.useRealTimers());

  it('freezes immediately on disconnect across ticks and full renders', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const overrides: CtxOverrides = {
      connectionState: 'connected',
      timeControl: { initialMs: 180_000, incrementMs: 0 },
      clock: {
        activeColor: 'white',
        initialMs: 180_000,
        incrementMs: 0,
        remainingMs: { white: 180_000, red: 180_000 },
        runningSince: 10_000,
      },
    };
    const { chrome, refs } = chromeHarness(overrides);
    chrome.renderClocks();
    vi.advanceTimersByTime(2_000);
    overrides.connectionState = 'disconnected';
    chrome.renderClocks();
    expect(refs.clockNote.hidden).toBe(false);
    expect(refs.clockNote.textContent).toBe('Reconnecting…');
    const faces = () => [refs.clockTop.textContent, refs.clockBottom.textContent];
    const frozen = faces();
    expect(frozen).toEqual(['03:00', '02:58']);
    overrides.connectionState = 'reconnecting';
    vi.advanceTimersByTime(20_000);
    chrome.tickClocks();
    expect(faces()).toEqual(frozen);
    chrome.renderClocks();
    expect(faces()).toEqual(frozen);
    overrides.connectionState = 'connected';
    overrides.clock = {
      ...overrides.clock!,
      runningSince: Date.now(),
      remainingMs: { white: 178_000, red: 180_000 },
    };
    chrome.renderClocks();
    expect(refs.clockNote.hidden).toBe(true);
    vi.advanceTimersByTime(1_000);
    chrome.tickClocks();
    expect(faces()).toEqual(['03:00', '02:57']);
  });

  it('shows the shared paused overlay, then clears it on resume and finish', () => {
    const overrides: CtxOverrides = { paused: true, connectionState: 'reconnecting' };
    const { chrome, refs } = chromeHarness(overrides);
    refs.boardPaused.innerHTML =
      '<strong data-board-paused-title></strong><span data-board-paused-body></span>';
    chrome.renderBoardStatus();
    expect(refs.boardPaused.hidden).toBe(false);
    expect(refs.boardPaused.textContent).toContain('Game paused');
    expect(refs.boardPaused.textContent).toContain('Server is restarting');
    // Back on the new build (#1301): the restart is over, so the board says
    // so and names what the game waits on.
    overrides.connectionState = 'connected';
    chrome.renderBoardStatus();
    expect(refs.boardPaused.hidden).toBe(false);
    expect(refs.boardPaused.textContent).toContain('The server has restarted');
    expect(refs.boardPaused.textContent).not.toContain('is restarting');
    overrides.paused = false;
    chrome.renderBoardStatus();
    expect(refs.boardPaused.hidden).toBe(true);
    overrides.paused = true;
    overrides.view = playingView({
      status: { type: 'finished', winner: 'white', reason: 'checkmate' },
    });
    chrome.renderBoardStatus();
    expect(refs.boardPaused.hidden).toBe(true);
  });
});

describe('tenant room chrome in Chinese', () => {
  afterEach(() => {
    store.delete('mistboard.locale');
  });

  const timeControl = { initialMs: 300_000, incrementMs: 5000 };
  const latin = (text: string | null) => (text ?? '').match(/[A-Za-z]{3,}/g) ?? [];

  for (const locale of ['zh-Hant', 'zh-Hans']) {
    it(`renders ${locale} with no English words`, () => {
      store.set('mistboard.locale', locale);
      const texts: string[] = [];

      const playing = chromeHarness({ timeControl });
      playing.chrome.renderMeta();
      playing.chrome.renderClocks();
      playing.chrome.renderGameControls();
      playing.chrome.renderRoomActions();
      texts.push(
        playing.refs.gameInfo.textContent ?? '',
        playing.refs.playerTop.textContent ?? '',
        playing.refs.playerBottom.textContent ?? '',
        playing.refs.clockNote.textContent ?? '',
        playing.refs.gameControls.textContent ?? '',
        playing.refs.roomActions.textContent ?? '',
      );

      const resigned = chromeHarness({
        view: {
          id: 'test_room',
          status: { type: 'finished', winner: 'red', reason: 'resignation' },
          moveNumber: 9,
        },
      });
      resigned.chrome.renderMeta();
      resigned.chrome.renderActionStatus();
      resigned.chrome.renderRoomActions();
      texts.push(
        resigned.refs.gameInfo.textContent ?? '',
        resigned.refs.actionStatus.textContent ?? '',
        resigned.refs.roomActions.textContent ?? '',
      );

      for (const draw of [
        { drawOffer: 'red' as const },
        { drawOffer: 'white' as const },
        { drawOfferCooldown: 3 },
        { drawOfferCooldown: 1 },
      ]) {
        const offered = chromeHarness({ view: playingView({ moveNumber: 2 }), ...draw });
        offered.chrome.renderGameControls();
        texts.push(
          offered.refs.gameControls.textContent ?? '',
          ...[...offered.refs.gameControls.querySelectorAll('button')].flatMap((b) => [
            b.title,
            b.getAttribute('aria-label') ?? '',
          ]),
        );
      }
      // Each in-place question, and the names on its buttons.
      for (const name of ['draw', 'resign']) {
        const asking = chromeHarness({ view: playingView({ moveNumber: 2 }) });
        asking.chrome.renderGameControls();
        asking.refs.gameControls
          .querySelector<HTMLButtonElement>(`[data-game-action="${name}"]`)
          ?.click();
        texts.push(
          asking.refs.gameControls.textContent ?? '',
          ...[...asking.refs.gameControls.querySelectorAll('button')].map(
            (b) => b.getAttribute('aria-label') ?? '',
          ),
        );
      }
      const agreed = chromeHarness({
        view: {
          id: 'test_room',
          status: { type: 'finished', winner: null, reason: 'agreement' },
          moveNumber: 9,
        },
      });
      agreed.chrome.renderMeta();
      texts.push(agreed.refs.gameInfo.textContent ?? '');

      const spectator = chromeHarness({ seat: 'spectator', connectionState: 'reconnecting' });
      spectator.chrome.renderActionStatus();
      texts.push(spectator.refs.actionStatus.textContent ?? '');

      const lobby = chromeHarness({
        connectedSeats: { white: true, red: false },
        lobbyMatch: true,
        abortDeadline: Date.now() + 20_000,
      });
      lobby.chrome.renderActionStatus();
      lobby.chrome.renderGameControls();
      texts.push(
        lobby.refs.actionStatus.textContent ?? '',
        lobby.refs.gameControls.textContent ?? '',
      );

      expect(texts.flatMap(latin)).toEqual([]);
      expect(texts.join(' ')).toContain('象棋');
    });
  }
});

// The board's stage, which the invite card sits over (#1462).
function boardStage(refs: LiveRefs): HTMLElement {
  const stage = document.createElement('div');
  stage.className = 'board-stage';
  stage.append(refs.board);
  return stage;
}

function refsFixture(): LiveRefs {
  const root = document.createElement('div');
  root.innerHTML = '<button data-replay="first"></button><button data-replay="next"></button>';
  return {
    actionSection: el('section'),
    actionStatus: el('div'),
    board: el('div'),
    boardPaused: el('div'),
    boardStatus: boardStatusFixture(),
    capturesBottom: el('div'),
    capturesTop: el('div'),
    clockBottom: el('div'),
    clockNote: el('p'),
    clockTop: el('div'),
    devViews: el('div'),
    devViewsSection: el('section'),
    gameControls: el('div'),
    gameControlsSection: el('section'),
    gameInfo: el('div'),
    hiddenPool: el('div'),
    moveList: el('ol'),
    playerBottom: el('div'),
    playerTop: el('div'),
    promotion: el('div'),
    replayControls: root.querySelectorAll<HTMLButtonElement>('[data-replay]'),
    replayMeta: el('p'),
    roomActions: el('div'),
    roomMeta: el('p'),
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tagName: K): HTMLElementTagNameMap[K] {
  return document.createElement(tagName);
}

// The layout's overlay markup (live-layout.ts): a spinner and a label.
function boardStatusFixture(): HTMLDivElement {
  const status = el('div');
  status.innerHTML =
    '<div><span data-board-status-spinner></span><p data-board-status-label>Connecting</p></div>';
  return status;
}

function boardStatusLabel(refs: LiveRefs): string | null {
  return refs.boardStatus.querySelector('[data-board-status-label]')?.textContent ?? null;
}

function boardStatusSpinner(refs: LiveRefs): HTMLElement {
  const spinner = refs.boardStatus.querySelector<HTMLElement>('[data-board-status-spinner]');
  if (!spinner) throw new Error('fixture has a spinner');
  return spinner;
}

describe('a bot that failed to move', () => {
  const level = 'fairy-stockfish-xiangqi-level-4';
  const finished = (winner: Color, reason: string, seat: unknown = 'white') => {
    const harness = chromeHarness({
      roomMode: 'pve',
      seat,
      playAgainRequestBody: { gameSpecId: 'xiangqi' },
      pveEngineId: level,
      seatProfiles: { red: { botId: 'fairy-stockfish-level-4' } },
      view: playingView({ status: { type: 'finished', winner, reason } }),
    });
    harness.chrome.renderMeta();
    harness.chrome.renderRoomActions();
    return harness.refs;
  };

  it('is the reason on the result line, for the player and a spectator', () => {
    for (const seat of ['white', 'spectator']) {
      const text = finished('white', 'abandonment', seat).gameInfo.textContent;
      expect(text).toContain('The bot failed to move • White is victorious');
    }
  });

  it('earns no next level, where a win on the board does', () => {
    const key = 'mistboard:last-finished-game';
    const recordedWin = (reason: string) => {
      store.delete(key);
      finished('white', reason);
      return JSON.parse(store.get(key) ?? '{}').last?.won;
    };
    expect(recordedWin('checkmate')).toBe(true);
    expect(recordedWin('abandonment')).toBe(false);
    store.delete(key);
  });

  it('is not said of a person who abandoned the game', () => {
    expect(finished('red', 'abandonment').gameInfo.textContent).not.toContain('failed to move');
  });
});
