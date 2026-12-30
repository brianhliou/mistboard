// Postgame bot-ladder congratulations and next-level challenge nudge.
//
// Shown ONLY when a seated human player wins a completed PvE game against a
// ladder bot (never on losses, draws, aborts, PvP, EvE, or off-ladder bots):
// - Signed-in players who unlocked a new highest rung on this game see a calm
//   metallic congratulations strip linking to /@/<handle>/achievements, and
//   the nav bell refreshes immediately.
// - Both signed-in players and guests see a one-click "Challenge <Next Bot> →"
//   button whenever a stronger rung sits above the bot they just beat.
// - Signed-out guests also see a subtle one-line sign-in link to save future
//   bot-ladder progress.

import {
  type AchievementMetal,
  type BotLadderRung,
  botLadderByFamilyId,
  getAchievementLevel,
  nextBotLadderRung,
} from '@mistboard/game';
import { track } from './analytics.js';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { ladderEngineOffered, ladderEngineOfferPending } from './duck-xiangqi-engine-access.js';
import { variantDisplayLabel } from './game-display.js';
import { showBotGameInProgressIfRefused } from './game-in-progress.js';
import { recordGuestBotLadderWin } from './guest-bot-ladder.js';
import { t } from './i18n/catalog.js';
import { rememberFinishedGame } from './last-finished-game.js';
import { refreshGuestNotificationBells, refreshNotifications } from './notification-nav.js';
import { loadRuntimeEngineRosters } from './playable-engines-fetch.js';
import { rememberBotRoomRequest } from './pve-memory.js';
import { nextRoomHref } from './room-url.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildUiIcon } from './ui-icon.js';
import { isVariantMarkerId, renderVariantMarker } from './variant-markers.js';

export type UnlockedBotLadderBanner = {
  handle: string;
  gameSpecId: string;
  rung: BotLadderRung;
  metal: AchievementMetal;
  mastered: boolean;
};

type GameUnlockedResponse = {
  handle?: string;
  recorded?: boolean;
  unlocked?: Array<{ id?: string; awardedAt?: string }>;
};

export type PostGameBotLadderInput = {
  roomId: string;
  variant: string | undefined;
  mode: string;
  seated: boolean;
  playerWon: boolean;
  engineId: string | null | undefined;
  /** A move was taken back: the win earns no rung (server: deriveBotLadderWins). */
  usedUndo?: boolean;
  /** Builds the POST /api/rooms payload for challenging `nextEngineId`. */
  buildChallengeBody(nextEngineId: string): Record<string, unknown> | null;
  /** Sends the POST /api/rooms request (allows tenant / chess stack retry wrappers). */
  postRoom(body: Record<string, unknown>): Promise<Response>;
  /** Called whenever async state (unlock check, creating/failed button state) changes. */
  onChange(): void;
};

export type PostGameBotLadderElements = {
  banner: HTMLElement | null;
  nextBotButton: HTMLButtonElement | null;
  guestSignInNote: HTMLElement | null;
};

const RETRY_DELAYS_MS = [250, 600] as const;

// Every seated finish lands here, win or not, bot or person, so the homepage's
// Next level button (#1450) reads the latest result from one place. The pace
// comes from the room's own play-again body, the one its rematch would use.
function recordFinishedGame(input: PostGameBotLadderInput, variant: string): void {
  const bot = input.mode === 'pve' && input.engineId ? input.engineId : null;
  const body = bot ? input.buildChallengeBody(bot) : null;
  const tc = body?.timeControl as { initialMs?: unknown; incrementMs?: unknown } | undefined;
  rememberFinishedGame({
    roomId: input.roomId,
    gameSpecId: variant,
    mode: input.mode,
    won: input.playerWon,
    engineId: bot,
    ...(tc && typeof tc.initialMs === 'number' && typeof tc.incrementMs === 'number'
      ? { timeControl: { initialMs: tc.initialMs, incrementMs: tc.incrementMs } }
      : {}),
  });
}

export function buildBotLadderUnlockBanner(info: UnlockedBotLadderBanner): HTMLElement {
  const banner = document.createElement('div');
  banner.className = 'postgame-ladder-banner';
  banner.dataset.metal = info.metal;
  if (info.mastered) banner.dataset.mastered = 'true';

  const iconWrap = document.createElement('span');
  iconWrap.className = 'postgame-ladder-banner__icon';
  iconWrap.setAttribute('aria-hidden', 'true');
  if (isVariantMarkerId(info.gameSpecId)) {
    iconWrap.innerHTML = renderVariantMarker(info.gameSpecId, { size: 28, label: '' });
  } else {
    iconWrap.append(buildUiIcon('achievement-wins'));
  }

  const body = document.createElement('div');
  body.className = 'postgame-ladder-banner__body';

  const variant = variantDisplayLabel(info.gameSpecId);
  const title = document.createElement('strong');
  title.className = 'postgame-ladder-banner__title';
  title.append(
    buildUiIcon('achievement-wins', 'postgame-ladder-banner__trophy'),
    document.createTextNode(
      info.mastered
        ? t('live.botLadderMastered', { variant })
        : t('live.botLadderCleared', { variant, bot: info.rung.shortLabel }),
    ),
  );

  const link = document.createElement('a');
  link.className = 'postgame-ladder-banner__link';
  link.href = `/@/${encodeURIComponent(info.handle)}/achievements`;
  link.textContent = t('live.botLadderViewAchievements');
  link.addEventListener('click', () => {
    track('postgame_action', {
      action: 'view_achievements',
      variant: info.gameSpecId,
      mode: 'pve',
    });
  });

  body.append(title, link);
  banner.append(iconWrap, body);
  return banner;
}

export function buildGuestBotLadderSignInNote(): HTMLElement {
  const note = document.createElement('div');
  note.className = 'postgame-actions__guest-note';
  const link = document.createElement('a');
  link.className = 'postgame-actions__guest-link';
  link.href = loginHrefForCurrentPage();
  link.textContent = t('live.botLadderGuestSignIn');
  note.append(link);
  return note;
}

export type PostGameBotLadderController = {
  build(input: PostGameBotLadderInput): PostGameBotLadderElements;
  reset(): void;
};

export function createPostGameBotLadderController(): PostGameBotLadderController {
  let challengeStatus: 'idle' | 'creating' | 'failed' = 'idle';
  let challengeUrl: { roomId: string; engineId: string; url: string } | null = null;
  let checkedRoomId: string | null = null;
  let unlockedBanner: UnlockedBotLadderBanner | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let rosterAsked = false;

  function clearRetry(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function reset(): void {
    generation += 1;
    clearRetry();
    challengeStatus = 'idle';
    challengeUrl = null;
    checkedRoomId = null;
    unlockedBanner = null;
  }

  function startUnlockCheck(
    roomId: string,
    expectedLadderId: string,
    onChange: () => void,
    attempt = 0,
  ): void {
    const token = generation;
    void fetch(`/api/achievements/game/${encodeURIComponent(roomId)}`)
      .then(async (resp) => {
        if (token !== generation || !resp.ok) return;
        const data = (await resp.json().catch(() => null)) as GameUnlockedResponse | null;
        if (token !== generation || !data || typeof data.handle !== 'string' || !data.handle) {
          return;
        }
        const unlocked = Array.isArray(data.unlocked) ? data.unlocked : [];
        let matched: UnlockedBotLadderBanner | null = null;
        for (const item of unlocked) {
          const level = getAchievementLevel(item?.id ?? '');
          if (!level || level.family.id !== expectedLadderId) continue;
          const ladder = botLadderByFamilyId(level.family.id);
          const rung = ladder?.rungs[level.index];
          if (!ladder || !rung) continue;
          matched = {
            handle: data.handle,
            gameSpecId: ladder.gameSpecId,
            rung,
            metal: rung.metal,
            mastered: level.index === ladder.rungs.length - 1,
          };
          break;
        }
        if (matched) {
          unlockedBanner = matched;
          onChange();
          void refreshNotifications();
          return;
        }
        // recordGameEnd persists asynchronously after the WS frame; retry briefly
        // until the completed game row is committed.
        if (!data.recorded && attempt < RETRY_DELAYS_MS.length) {
          const delay = RETRY_DELAYS_MS[attempt]!;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (token === generation)
              startUnlockCheck(roomId, expectedLadderId, onChange, attempt + 1);
          }, delay);
        }
      })
      .catch(() => undefined);
  }

  async function launchNextBot(input: PostGameBotLadderInput, next: BotLadderRung): Promise<void> {
    if (challengeStatus === 'creating') return;
    if (
      challengeUrl &&
      challengeUrl.roomId === input.roomId &&
      challengeUrl.engineId === next.engineId
    ) {
      window.location.assign(nextRoomHref(challengeUrl.url));
      return;
    }
    const body = input.buildChallengeBody(next.engineId);
    if (!body) return;
    challengeStatus = 'creating';
    input.onChange();
    try {
      const response = await input.postRoom(body);
      // One bot game at a time (#1459): the ask links the game in progress.
      if (!response.ok && (await showBotGameInProgressIfRefused(response))) {
        challengeStatus = 'idle';
        input.onChange();
        return;
      }
      if (!response.ok) throw new Error(`next-bot challenge failed: ${response.status}`);
      const data = (await response.json()) as { url?: string };
      if (!data.url) throw new Error('next-bot challenge did not return a URL');
      rememberBotRoomRequest(body);
      track('postgame_action', {
        action: 'next_bot',
        variant: input.variant ?? null,
        mode: input.mode,
        engineId: next.engineId,
      });
      challengeUrl = { roomId: input.roomId, engineId: next.engineId, url: data.url };
      challengeStatus = 'idle';
      input.onChange();
      window.location.assign(nextRoomHref(data.url));
    } catch (err) {
      console.warn(err);
      challengeStatus = 'failed';
      input.onChange();
    }
  }

  function build(input: PostGameBotLadderInput): PostGameBotLadderElements {
    const empty: PostGameBotLadderElements = {
      banner: null,
      nextBotButton: null,
      guestSignInNote: null,
    };
    if (input.seated && input.variant) recordFinishedGame(input, input.variant);
    if (!input.seated || input.mode !== 'pve' || !input.playerWon) return empty;
    const progression = nextBotLadderRung(input.variant, input.engineId);
    if (!progression) return empty;

    const signedIn = isLikelySignedIn();
    const earns = input.usedUndo !== true;
    if (earns && signedIn && checkedRoomId !== input.roomId) {
      checkedRoomId = input.roomId;
      unlockedBanner = null;
      clearRetry();
      startUnlockCheck(input.roomId, progression.ladder.id, input.onChange);
    }

    const banner =
      signedIn && checkedRoomId === input.roomId && unlockedBanner
        ? buildBotLadderUnlockBanner(unlockedBanner)
        : null;

    // A next rung this server may not have is named only once its roster says so;
    // a room page has not read the roster yet, so ask once.
    const nextEngineId = progression.next?.engineId;
    if (nextEngineId && ladderEngineOfferPending(nextEngineId) && !rosterAsked) {
      rosterAsked = true;
      void loadRuntimeEngineRosters().then(() => {
        if (ladderEngineOffered(nextEngineId)) input.onChange();
      });
    }

    let nextBotButton: HTMLButtonElement | null = null;
    if (progression.next && ladderEngineOffered(progression.next.engineId)) {
      const next = progression.next;
      const button = document.createElement('button');
      button.type = 'button';
      button.className =
        challengeStatus === 'failed'
          ? 'postgame-actions__next-bot danger'
          : 'postgame-actions__next-bot';
      button.dataset.nextEngineId = next.engineId;
      button.disabled = challengeStatus === 'creating';
      button.textContent =
        challengeStatus === 'creating'
          ? t('setup.creating')
          : challengeStatus === 'failed'
            ? t('live.tryPlayAgain')
            : t('live.botLadderChallengeNext', { bot: next.name });
      button.addEventListener('click', () => {
        void launchNextBot(input, next);
      });
      nextBotButton = button;
    }

    // A guest's win is kept for this session only, and the nav grows a guest
    // bell pointing at the next rung (decided 2026-12-07). Recording is
    // idempotent, so rebuilding the panel does not re-raise the badge.
    if (!signedIn && earns && recordGuestBotLadderWin(input.variant, input.engineId)) {
      refreshGuestNotificationBells();
    }
    const guestSignInNote = !signedIn && earns ? buildGuestBotLadderSignInNote() : null;
    return { banner, nextBotButton, guestSignInNote };
  }

  return { build, reset };
}
