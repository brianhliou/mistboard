// Phone-only homepage boxes (#1437), built only by the phone mount
// (buildLandingStage `phone`), so a desktop visitor never builds, fetches or
// paints them:
//
// - Play again: one row under Play a game, for a browser that has played the
//   computer. Same game as the desktop panel's Play again row: the last bot,
//   variant and pace (pve-memory.ts), started in one tap.
// - The day's puzzle: the real board, drawn small and inert, beside the side to
//   move and a Solve button; the whole box opens the puzzle the desktop widget
//   opens. A browser that solved it today gets one line instead.
// - The forum: the three latest threads, one line each, from the desktop box's
//   own fetch. Left out when the newest is over a week old, or there is none.
import type { TimeControlId } from '@mistboard/game';
import { isPublicGameSpec } from '@mistboard/game/game-specs';
import { TIME_CONTROLS } from '@mistboard/game/time-controls';
import { getStandardXiangqiPlayerView } from '@mistboard/game/variants-xiangqi-standard';
import { bindBotPlayControl } from './bot-play.js';
import { ffqBanqiEngineOptions } from './ffq-banqi-access.js';
import type { HomeDailyPuzzle } from './home-puzzle-widget.js';
import { t } from './i18n/catalog.js';
import { type Locale, localizedHref } from './i18n/locale.js';
import { landingBotLadder, landingBotLadderIndex } from './landing-bot-policy.js';
import {
  type ForumTopicSummary,
  formatTimeAgo,
  topicActivityHref,
} from './landing-forum-preview.js';
import {
  enabledLandingVariantGameSpecs,
  LANDING_TIME_PRESETS,
  type LandingGameSpecId,
  type PlayableEngine,
} from './landing-play.js';
import {
  HOMEPAGE_HERO_EXCLUDED_GAME_SPEC_IDS,
  panelBotPaces,
  playAgainPick,
} from './landing-play-panel.js';
import { loadSolvedPuzzleIds } from './puzzles/storage.js';
import { lastBotGame } from './pve-memory.js';
import { buildSiteBox } from './site-box.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import { threeKingdomsBanqiEngineOptions } from './three-kingdoms-banqi-access.js';
import { jungleEngineOptions, jungleFlipEngineOptions } from './variant-tenant/registry.js';
import { renderXiangqiBoardSvg } from './xiangqi-board.js';

// ── Play again ──

function compactPace(id: TimeControlId): string {
  return TIME_CONTROLS.find((tc) => tc.id === id)?.label.replace(/\s+/g, '') ?? id;
}

/**
 * The Play again row, or null when this browser has no last bot game the
 * homepage can start again. `rostersKnown` is false until the server's engine
 * roster has answered: until then a rung gated on it (Banqi and Jungle Flip
 * Level 8, Jungle levels, Three Kingdoms and Fanfanqi tiers) resolves to no
 * row, so the phone never offers a bot that cannot move. Named gated bots (jqe,
 * KataGo for Jungle) need GET /api/bots, which the phone does not fetch, so
 * they never get the row here; the desktop panel still offers them.
 */
export function buildLandingPhonePlayAgain(
  locale: Locale,
  engines: readonly PlayableEngine[],
  opts: { rostersKnown: boolean },
): HTMLElement | null {
  const last = playAgainPick(lastBotGame(), undefined);
  if (!last) return null;
  const variants = enabledLandingVariantGameSpecs('pvp', locale).filter(
    ({ gameSpecId }) =>
      isPublicGameSpec(gameSpecId) && !HOMEPAGE_HERO_EXCLUDED_GAME_SPEC_IDS.includes(gameSpecId),
  );
  const variant = variants.find((v) => v.gameSpecId === last.gameSpecId);
  if (!variant) return null;
  const playable = new Set<string>(
    opts.rostersKnown
      ? [
          ...engines,
          ...jungleEngineOptions(),
          ...jungleFlipEngineOptions(),
          ...(ffqBanqiEngineOptions() ?? []),
          ...(threeKingdomsBanqiEngineOptions() ?? []),
        ].map((engine) => engine.id)
      : [],
  );
  const ladder = landingBotLadder(last.gameSpecId, undefined, playable);
  const rung = ladder[landingBotLadderIndex(ladder, last.botId)];
  if (!rung) return null;
  if (!panelBotPaces(last.gameSpecId as LandingGameSpecId).ids.includes(last.tc)) return null;
  const preset = LANDING_TIME_PRESETS.find((p) => p.id === last.tc);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'landing-phone-play-again';
  const title = document.createElement('span');
  title.className = 'landing-phone-play-again-title';
  const titleText = t('lobby.panelPlayAgain', {}, locale);
  title.textContent = titleText;
  const detail = document.createElement('span');
  detail.className = 'landing-phone-play-again-detail';
  detail.textContent = `${variant.label} · ${rung.name} · ${compactPace(last.tc)}`;
  button.append(title, detail);
  bindBotPlayControl(
    button,
    () => ({
      ...rung,
      gameSpecId: last.gameSpecId,
      ...(preset
        ? { timeControl: { initialMs: preset.initialMs, incrementMs: preset.incrementMs } }
        : {}),
      preferredColor: 'random',
    }),
    {
      // Only the first line changes, so the second keeps naming the game.
      onStateChange: (state) => {
        title.textContent =
          state === 'pending'
            ? t('lobby.botStarting', {}, locale)
            : state === 'error'
              ? t('lobby.botStartFailed', {}, locale)
              : titleText;
      },
      source: 'panel-play-again',
    },
  );
  return button;
}

// ── The day's puzzle ──

/** Whether this browser has solved the given puzzle (the puzzle page's own record). */
export function phonePuzzleSolved(puzzleId: string): boolean {
  return loadSolvedPuzzleIds().has(puzzleId);
}

/**
 * The puzzle box. Reads only the daily payload and the browser's solved set:
 * opening the puzzle page is what books an attempt, never this box.
 */
export function buildLandingPhonePuzzle(daily: HomeDailyPuzzle, locale: Locale): HTMLElement {
  const { puzzle } = daily;
  if (phonePuzzleSolved(puzzle.id)) {
    const line = document.createElement('p');
    line.className = 'landing-phone-puzzle landing-phone-puzzle-solved';
    const done = document.createElement('span');
    done.className = 'landing-phone-puzzle-solved-label';
    done.textContent = t('home.phonePuzzleSolved', {}, locale);
    const more = document.createElement('a');
    more.className = 'landing-phone-puzzle-more';
    more.href = localizedHref('/puzzles', locale);
    more.textContent = t('home.phonePuzzleMore', {}, locale);
    line.append(done, more);
    return line;
  }

  const link = document.createElement('a');
  link.className = 'landing-phone-puzzle';
  link.href = `/puzzles/${encodeURIComponent(puzzle.id)}`;
  link.setAttribute('aria-label', t('homePuzzle.ariaLabel', { title: puzzle.title }, locale));
  const turn = puzzle.sideToMove ?? 'red';

  const board = document.createElement('div');
  board.className = 'landing-phone-puzzle-board';
  board.setAttribute('aria-hidden', 'true');
  const paintBoard = (): void => {
    // The vector board at its drawn size (no raster), no coordinate gutter.
    board.innerHTML = renderXiangqiBoardSvg(
      getStandardXiangqiPlayerView(puzzle.initial, turn),
      turn,
      { coordinates: false },
    );
    board.querySelector('svg')?.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  };
  paintBoard();
  // Repaint on a piece-set or theme change; a box swapped out drops its listener.
  const onAppearance = (): void => {
    if (!board.isConnected) {
      window.removeEventListener(xiangqiAppearanceChangedEvent, onAppearance);
      return;
    }
    paintBoard();
  };
  window.addEventListener(xiangqiAppearanceChangedEvent, onAppearance);

  const text = document.createElement('div');
  text.className = 'landing-phone-puzzle-text';
  const title = document.createElement('span');
  title.className = 'landing-phone-puzzle-title';
  title.textContent = t('home.phonePuzzleTitle', {}, locale);
  const side = document.createElement('span');
  side.className = 'landing-phone-puzzle-turn';
  side.textContent = t(
    'home.phonePuzzleToMove',
    { color: turn === 'black' ? t('setup.black', {}, locale) : t('setup.red', {}, locale) },
    locale,
  );
  // Looks like a button; the whole box is the one link.
  const solve = document.createElement('span');
  solve.className = 'landing-phone-puzzle-solve';
  solve.textContent = t('home.phonePuzzleSolve', {}, locale);
  text.append(title, side, solve);

  link.append(board, text);
  return link;
}

// ── Forum ──

export const PHONE_FORUM_ROWS = 3;
export const PHONE_FORUM_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

function topicActivityAt(topic: ForumTopicSummary): number {
  return new Date(topic.latestPost?.createdAt ?? topic.lastPostAt).getTime();
}

/** The three latest threads, newest first, or none when the newest is stale. */
export function phoneForumTopics(
  topics: readonly ForumTopicSummary[],
  now: number = Date.now(),
): ForumTopicSummary[] {
  const dated = topics
    .map((topic) => ({ topic, at: topicActivityAt(topic) }))
    .filter(({ at }) => Number.isFinite(at))
    .sort((a, b) => b.at - a.at);
  const newest = dated[0];
  if (!newest || now - newest.at > PHONE_FORUM_FRESH_MS) return [];
  return dated.slice(0, PHONE_FORUM_ROWS).map(({ topic }) => topic);
}

/** The forum box, or null when there is nothing recent to show. */
export function buildLandingPhoneForum(
  topics: readonly ForumTopicSummary[],
  locale: Locale,
  now: number = Date.now(),
): HTMLElement | null {
  const rows = phoneForumTopics(topics, now);
  if (rows.length === 0) return null;
  const { box, body } = buildSiteBox({
    title: t('nav.forum', {}, locale),
    href: '/forum',
    className: 'landing-phone-forum',
  });
  for (const topic of rows) {
    const row = document.createElement('a');
    row.className = 'site-box-row landing-phone-forum-topic hover-row';
    row.href = topicActivityHref(topic);
    const title = document.createElement('span');
    title.className = 'landing-phone-forum-title hover-title';
    title.textContent = topic.translated?.title ?? topic.title;
    const replies = Math.max(0, topic.postCount - 1);
    const count = document.createElement('span');
    count.className = 'landing-phone-forum-replies';
    count.textContent =
      replies === 1
        ? t('homeForum.repliesOne', {}, locale)
        : t('homeForum.replies', { count: replies }, locale);
    const age = document.createElement('span');
    age.className = 'landing-phone-forum-age';
    age.textContent = formatTimeAgo(topic.latestPost?.createdAt ?? topic.lastPostAt);
    row.append(title, count, age);
    body.append(row);
  }
  return box;
}
