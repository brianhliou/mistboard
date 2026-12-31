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
import {
  landingBotLadder,
  landingBotOffer,
  pveEngineIdForRememberedPick,
  rungEngineId,
} from './landing-bot-policy.js';
import { loadMatchedRung } from './matched-bot.js';
import { rememberedPveEngine } from './pve-memory.js';

// The bot offered when a live xiangqi or jieqi search has found nobody for a
// while (decided 2026-12-31). It never sits down by itself: the search runs on
// until the player presses for the bot, and a person who joins first wins. This
// module owns the bot, the states and the box; joinLobbyFromPlay owns the seek
// and hands over `take`.

/** How long a search waits for a person before a bot is offered. */
export const STAND_IN_OFFER_AFTER_MS = 20_000;
const STAND_IN_GAME_SPECS: ReadonlySet<string> = new Set([XIANGQI_SPEC_ID, JIEQI_SPEC_ID]);
const IN_PROGRESS_TIMEOUT_MS = 2_000;

type Clock = { initialMs: number; incrementMs: number };

export type StandInBot = {
  name: string;
  /** Always sent: a jieqi room without one gets the strongest engine. */
  engineId: string;
  gameSpecId: string;
  timeControl: Clock;
  /** The bot plays the clock being searched for. */
  samePace: boolean;
};

function standInBot(gameSpecId: string, clock: Clock, name: string, engineId: string): StandInBot {
  const samePace = isAllowedEngineTimeControl(gameSpecId, clock, engineId);
  const { initialMs, incrementMs } = samePace ? clock : defaultEngineTimeControl(gameSpecId);
  return { name, engineId, gameSpecId, timeControl: { initialMs, incrementMs }, samePace };
}

/** The bot for a search until the player's results are known, and for a player with
 *  none: the level this device last played, else the first-game level. */
export function standInBotFor(gameSpecId: string, clock: Clock): StandInBot | null {
  if (!STAND_IN_GAME_SPECS.has(gameSpecId)) return null;
  const offer = landingBotOffer(gameSpecId, {
    rememberedXiangqiBotId: rememberedPveEngine(XIANGQI_SPEC_ID),
    rememberedJieqiBotId: rememberedPveEngine(JIEQI_SPEC_ID),
  });
  if (!offer) return null;
  return standInBot(
    gameSpecId,
    clock,
    offer.botName,
    pveEngineIdForRememberedPick(gameSpecId, offer.botId),
  );
}

/** The bot of the player's own level (matched-bot.ts), or null to keep the one above. */
export async function matchedStandInBot(
  gameSpecId: string,
  clock: Clock,
): Promise<StandInBot | null> {
  if (!STAND_IN_GAME_SPECS.has(gameSpecId)) return null;
  const rung = await loadMatchedRung(gameSpecId, landingBotLadder(gameSpecId));
  const engineId = rung ? rungEngineId(gameSpecId, rung) : undefined;
  return rung && engineId ? standInBot(gameSpecId, clock, rung.name, engineId) : null;
}

export type StandInState =
  /** Still looking for a person, and too early to offer anything else. */
  | { kind: 'quiet' }
  /** The player pressed for the bot. */
  | { kind: 'starting' }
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

export type StandInControls = { playNow(): void };

export type StandIn = StandInControls & {
  state(): StandInState;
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
  /** When the bot is offered, if nobody has joined. */
  offerAt: number;
  take(): Promise<StandInResult>;
  onChange(state: StandInState): void;
}): StandIn {
  let state: StandInState = { kind: 'quiet' };
  let stopped = false;
  let busyUrl: string | null = null;
  const set = (next: StandInState): void => {
    if (stopped) return;
    state = next;
    options.onChange(next);
  };
  const timer = window.setTimeout(
    () => set(busyUrl ? { kind: 'busy', url: busyUrl } : { kind: 'offer' }),
    Math.max(0, options.offerAt - Date.now()),
  );
  void unfinishedBotGameUrl().then((url) => {
    busyUrl = url;
    if (url && state.kind === 'offer') set({ kind: 'busy', url });
  });

  return {
    state: () => state,
    stop: () => {
      stopped = true;
      window.clearTimeout(timer);
    },
    playNow: () => {
      if (state.kind !== 'offer') return;
      set({ kind: 'starting' });
      void options.take().then((result) => {
        if (result.kind === 'busy') set({ kind: 'busy', url: result.url });
        // A person is being seated: the next poll opens that room.
        else if (result.kind === 'not-yet') set({ kind: 'offer' });
        else if (result.kind !== 'done') set({ kind: 'failed' });
      });
    },
  };
}

/** What the waiting box says, or null where the search's own words stand. */
export function standInText(state: StandInState, bot: StandInBot, locale: Locale): string | null {
  const name = localizedBotName(bot.name, locale);
  switch (state.kind) {
    case 'starting':
      return t('lobby.standInStarting', { bot: name }, locale);
    case 'offer':
      return t('lobby.standInOffer', { bot: name }, locale);
    case 'busy':
      return t('lobby.standInBusy', {}, locale);
    case 'failed':
      return t('lobby.standInFailed', {}, locale);
    case 'quiet':
      return null;
  }
}

/** "Play the bot", saying what differs from the search: casual, or its clock. */
export function standInPlayLabel(bot: StandInBot, rated: boolean, locale: Locale): string {
  const pace = compactPaceLabel(bot.timeControl.initialMs, bot.timeControl.incrementMs);
  if (bot.samePace) return t(rated ? 'lobby.standInPlayCasual' : 'lobby.standInPlay', {}, locale);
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
 *  line. `onCancel` adds a Stop searching button where the caller has none of its own. */
export function createStandInBox(options: {
  status: HTMLElement;
  bot: () => StandInBot;
  rated: boolean;
  locale: Locale;
  controls: () => StandInControls;
  onCancel?: () => void;
}): { draw(state: StandInState): void; remove(): void } {
  const { status, rated, locale } = options;
  const box = document.createElement('div');
  box.className = 'landing-engine-offer landing-stand-in';
  const line = document.createElement('p');
  line.className = 'landing-engine-offer-prompt';
  line.setAttribute('role', 'status');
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
      // Before the offer the box is only there for its Stop searching button.
      if (state.kind === 'quiet' && !options.onCancel) return;
      line.textContent =
        standInText(state, options.bot(), locale) ?? t('setup.waitingForOpponent', {}, locale);
      if (drawn !== state.kind) {
        drawn = state.kind;
        const hadFocus = actions.contains(document.activeElement);
        const buttons: HTMLElement[] = [];
        if (state.kind === 'offer') {
          buttons.push(
            action(standInPlayLabel(options.bot(), rated, locale), 'landing-setup-start', () =>
              options.controls().playNow(),
            ),
          );
        } else if (state.kind === 'busy') {
          buttons.push(standInBusyLink(state.url, 'landing-setup-back', locale));
        }
        if (options.onCancel) {
          buttons.push(
            action(t('lobby.standInStop', {}, locale), 'landing-setup-back', options.onCancel),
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
