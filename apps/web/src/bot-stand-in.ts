import { JIEQI_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game/game-specs';
import {
  compactPaceLabel,
  defaultEngineTimeControl,
  isAllowedEngineTimeControl,
} from '@mistboard/game/time-controls';
import { localizedBotName } from './game-display.js';
import { loadGamesInProgress } from './game-in-progress.js';
import { t } from './i18n/catalog.js';
import { type Locale, localizedHref } from './i18n/locale.js';
import { landingBotOffer, pveEngineIdForRememberedPick } from './landing-bot-policy.js';
import { rememberedPveEngine } from './pve-memory.js';

// The bot that sits down when a live xiangqi or jieqi search finds nobody in
// 15 seconds (decided 2026-12-31). A casual search says so from the start,
// counts down, and starts the bot game by itself; a rated search, or a clock
// the bot cannot play, only offers one. This module owns the bot, the states
// and the box; joinLobbyFromPlay owns the seek and hands over `take`.

const STAND_IN_GAME_SPECS: ReadonlySet<string> = new Set([XIANGQI_SPEC_ID, JIEQI_SPEC_ID]);
const RETRY_MS = 2_000;
const MAX_WITHDRAW_FAILURES = 3;
const IN_PROGRESS_TIMEOUT_MS = 2_000;

type Clock = { initialMs: number; incrementMs: number };

export type StandInBot = {
  name: string;
  /** Always sent: a jieqi room without one gets the strongest engine. */
  engineId: string;
  gameSpecId: string;
  timeControl: Clock;
  /** The bot plays the clock being searched for. Off, it is only offered. */
  samePace: boolean;
};

/** The bot for a search: the level this device last played, else the first-game level. */
export function standInBotFor(gameSpecId: string, clock: Clock): StandInBot | null {
  if (!STAND_IN_GAME_SPECS.has(gameSpecId)) return null;
  const offer = landingBotOffer(gameSpecId, {
    rememberedXiangqiBotId: rememberedPveEngine(XIANGQI_SPEC_ID),
    rememberedJieqiBotId: rememberedPveEngine(JIEQI_SPEC_ID),
  });
  if (!offer) return null;
  const engineId = pveEngineIdForRememberedPick(gameSpecId, offer.botId);
  const samePace = isAllowedEngineTimeControl(gameSpecId, clock, engineId);
  const { initialMs, incrementMs } = samePace ? clock : defaultEngineTimeControl(gameSpecId);
  return {
    name: offer.botName,
    engineId,
    gameSpecId,
    timeControl: { initialMs, incrementMs },
    samePace,
  };
}

export type StandInState =
  /** Nobody yet; the bot sits down when this reaches zero. */
  | { kind: 'countdown'; secondsLeft: number }
  | { kind: 'starting' }
  /** Only a person from here on: the player asked for that. */
  | { kind: 'waiting' }
  /** A rated search before its 15 seconds are up: nothing to say yet. */
  | { kind: 'quiet' }
  | { kind: 'offer' }
  /** One bot game at a time: the unfinished one is offered instead. */
  | { kind: 'busy'; url: string }
  | { kind: 'failed' };

/** What came of withdrawing the seek for a bot game. */
export type StandInResult =
  /** The page is on its way to a room (a person's or the bot's), or the search ended. */
  | { kind: 'done' }
  /** The seek is not posted yet, or a person is being seated right now. */
  | { kind: 'not-yet' }
  /** The withdraw got no answer, so a person may have matched: search on. */
  | { kind: 'withdraw-failed' }
  /** Withdrawn, but no bot game: the seek is posted again. */
  | { kind: 'bot-failed' }
  | { kind: 'busy'; url: string };

export type StandInControls = { keepWaiting(): void; playNow(): void };

export type StandIn = StandInControls & {
  state(): StandInState;
  /** Counting down or starting: the bot may still sit down by itself. */
  pending(): boolean;
  stop(): void;
};

async function unfinishedBotGameUrl(): Promise<string | null> {
  const games = await Promise.race([
    loadGamesInProgress(),
    // The server refuses a second bot game anyway, so a slow answer is a no.
    new Promise<[]>((resolve) => window.setTimeout(() => resolve([]), IN_PROGRESS_TIMEOUT_MS)),
  ]);
  return games.find((game) => game.opponents.some((seat) => seat.isEngine))?.url ?? null;
}

export function startStandIn(options: {
  bot: StandInBot;
  rated: boolean;
  /** When nobody having joined means a bot. */
  deadline: number;
  take(how: 'bot_filled' | 'bot_accepted'): Promise<StandInResult>;
  /** Runs on every change, and each second of the countdown. */
  onChange(state: StandInState): void;
}): StandIn {
  const { deadline } = options;
  const fills = !options.rated && options.bot.samePace;
  const secondsLeft = (): number => Math.max(0, Math.ceil((deadline - Date.now()) / 1_000));
  let state: StandInState = fills
    ? { kind: 'countdown', secondsLeft: secondsLeft() }
    : { kind: 'quiet' };
  let timer: number | undefined;
  let stopped = false;
  let busyUrl: string | null = null;
  let withdrawFailures = 0;

  const pending = (): boolean =>
    !stopped && (state.kind === 'countdown' || (fills && state.kind === 'starting'));
  const set = (next: StandInState): void => {
    if (stopped) return;
    state = next;
    options.onChange(next);
  };
  const later = (run: () => void, ms: number): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(run, ms);
  };
  const onVisible = (): void => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', onVisible);
    if (state.kind === 'countdown') tick();
  };
  const stop = (): void => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
  };

  const settle = (result: StandInResult): void => {
    if (result.kind === 'busy') set({ kind: 'busy', url: result.url });
    else if (result.kind !== 'done') set({ kind: 'failed' });
  };
  const fill = async (): Promise<void> => {
    const url = await unfinishedBotGameUrl();
    if (stopped || state.kind !== 'starting') return;
    if (url) {
      set({ kind: 'busy', url });
      return;
    }
    const result = await options.take('bot_filled');
    if (stopped) return;
    if (result.kind === 'withdraw-failed') withdrawFailures += 1;
    if (
      result.kind === 'not-yet' ||
      (result.kind === 'withdraw-failed' && withdrawFailures < MAX_WITHDRAW_FAILURES)
    ) {
      later(() => void fill(), RETRY_MS);
      return;
    }
    settle(result);
  };
  const tick = (): void => {
    if (stopped) return;
    const left = secondsLeft();
    if (left === 0) {
      // Nobody is looking at a hidden tab, and the bot's clock would run: the
      // game waits for the player to come back.
      if (fills && document.hidden) {
        document.addEventListener('visibilitychange', onVisible);
        return;
      }
      if (fills) {
        set({ kind: 'starting' });
        void fill();
      } else set(busyUrl ? { kind: 'busy', url: busyUrl } : { kind: 'offer' });
      return;
    }
    if (state.kind === 'countdown' && state.secondsLeft !== left) {
      set({ kind: 'countdown', secondsLeft: left });
    }
    later(tick, deadline - Date.now() - (left - 1) * 1_000);
  };
  tick();

  void unfinishedBotGameUrl().then((url) => {
    if (!url || stopped) return;
    busyUrl = url;
    if (state.kind !== 'countdown') return;
    window.clearTimeout(timer);
    set({ kind: 'busy', url });
  });

  return {
    state: () => state,
    pending,
    stop,
    keepWaiting: () => {
      if (state.kind !== 'countdown') return;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      set({ kind: 'waiting' });
    },
    playNow: () => {
      if (state.kind !== 'offer') return;
      set({ kind: 'starting' });
      void options.take('bot_accepted').then((result) => {
        // A person is being seated: the next poll opens that room.
        if (result.kind === 'not-yet') set({ kind: 'offer' });
        else settle(result);
      });
    },
  };
}

/** What the waiting box says, or null where the search's own words stand. */
export function standInText(state: StandInState, bot: StandInBot, locale: Locale): string | null {
  const name = localizedBotName(bot.name, locale);
  switch (state.kind) {
    case 'countdown':
      return state.secondsLeft === 1
        ? t('lobby.standInCountdownOne', { bot: name }, locale)
        : t(
            'lobby.standInCountdown',
            { bot: name, seconds: Math.max(1, state.secondsLeft) },
            locale,
          );
    case 'starting':
      return t('lobby.standInStarting', { bot: name }, locale);
    case 'offer':
      return t('lobby.standInOffer', { bot: name }, locale);
    case 'busy':
      return t('lobby.standInBusy', {}, locale);
    case 'failed':
      return t('lobby.standInFailed', {}, locale);
    case 'waiting':
    case 'quiet':
      return null;
  }
}

/** "Play a bot now", saying what differs from the search: casual, or its clock. */
export function standInPlayLabel(bot: StandInBot, rated: boolean, locale: Locale): string {
  const pace = compactPaceLabel(bot.timeControl.initialMs, bot.timeControl.incrementMs);
  if (bot.samePace) return t('lobby.standInPlayCasual', {}, locale);
  return rated
    ? t('lobby.standInPlayCasualPace', { pace }, locale)
    : t('lobby.standInPlayPace', { pace }, locale);
}

/** The way back to the unfinished bot game. */
export function standInBusyLink(url: string, className: string, locale: Locale): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = className;
  link.href = localizedHref(url, locale);
  link.textContent = t('lobby.standInBusyLink', {}, locale);
  return link;
}

/** The box a setup window or the quick-pair grid shows in place of its status
 *  line. `onCancel` adds a Cancel button where the caller has none of its own. */
export function createStandInBox(options: {
  status: HTMLElement;
  bot: StandInBot;
  rated: boolean;
  locale: Locale;
  controls: () => StandInControls;
  onCancel?: () => void;
}): { draw(state: StandInState): void; remove(): void } {
  const { status, bot, rated, locale } = options;
  const box = document.createElement('div');
  box.className = 'landing-engine-offer landing-stand-in';
  const line = document.createElement('p');
  line.className = 'landing-engine-offer-prompt';
  const actions = document.createElement('div');
  actions.className = 'landing-stand-in-actions';
  box.append(line, actions);
  let drawn: StandInState['kind'] | null = null;

  const action = (label: string, className: string, act: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', act);
    return button;
  };
  return {
    draw: (state) => {
      if (state.kind === 'quiet') return;
      line.textContent =
        standInText(state, bot, locale) ?? t('setup.waitingForOpponent', {}, locale);
      // The buttons change with the state, never with the second, so a press or
      // the keyboard focus is not lost to the countdown.
      if (drawn !== state.kind) {
        drawn = state.kind;
        // Read once per state; a countdown read out every second is noise.
        line.setAttribute('role', state.kind === 'countdown' ? 'timer' : 'status');
        const hadFocus = actions.contains(document.activeElement);
        const buttons: HTMLElement[] = [];
        if (state.kind === 'countdown') {
          buttons.push(
            action(t('lobby.standInKeep', {}, locale), 'landing-setup-back', () =>
              options.controls().keepWaiting(),
            ),
          );
        } else if (state.kind === 'offer') {
          buttons.push(
            action(standInPlayLabel(bot, rated, locale), 'landing-setup-start', () =>
              options.controls().playNow(),
            ),
          );
        } else if (state.kind === 'busy') {
          buttons.push(standInBusyLink(state.url, 'landing-setup-back', locale));
        }
        if (options.onCancel) {
          buttons.push(
            action(t('setup.cancel', {}, locale), 'landing-setup-back', options.onCancel),
          );
        }
        actions.replaceChildren(...buttons);
        if (hadFocus) buttons[0]?.focus({ preventScroll: true });
      }
      if (!box.isConnected && status.isConnected) {
        status.insertAdjacentElement('afterend', box);
        status.hidden = true;
      }
    },
    remove: () => {
      if (!box.isConnected) return;
      box.remove();
      status.hidden = false;
    },
  };
}
