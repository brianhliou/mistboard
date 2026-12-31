// Phone-only homepage boxes (#1437), built only by the phone mount
// (buildLandingStage `phone`), so a desktop visitor never builds, fetches or
// paints them:
//
// - Play again: one row under Play a game, for a browser that has played the
//   computer. Same game as the desktop panel's Play again row: the last bot,
//   variant and pace (pve-memory.ts), started in one tap.
// - The day's puzzle: the real board, drawn small and inert, beside the task
//   (Mate in N), the side to move, Solve and More puzzles; the box opens the
//   puzzle the desktop widget opens. A browser that solved it today gets one
//   line instead.
// - The forum: the two latest threads, from the desktop box's own fetch: the
//   title on up to two lines, the latest post on up to two, then category,
//   replies and age. Left out when the newest is over a week old, or none.
//
// Every link here reports its click (see Click tags).
import type { TimeControlId } from '@mistboard/game';
import { isPublicGameSpec } from '@mistboard/game/game-specs';
import { TIME_CONTROLS } from '@mistboard/game/time-controls';
import { getStandardXiangqiPlayerView } from '@mistboard/game/variants-xiangqi-standard';
import { track } from './analytics.js';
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
  playPanelMarker,
} from './landing-play-panel.js';
import { lastFinishedGame, nextLevelTarget } from './last-finished-game.js';
import { loadSolvedPuzzleIds } from './puzzles/storage.js';
import { lastBotGame } from './pve-memory.js';
import { buildSiteBox } from './site-box.js';
import { localizedStudyName } from './study-i18n.js';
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
  // After a ladder win the Next level button under Play a game takes this
  // row's place (#1450): two bot buttons for the same game read as one too many.
  if (nextLevelTarget(lastFinishedGame())) return null;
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
  if (!panelBotPaces(last.gameSpecId as LandingGameSpecId, rung).ids.includes(last.tc)) return null;
  const preset = LANDING_TIME_PRESETS.find((p) => p.id === last.tc);

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'landing-phone-play-again';
  // The variant's marker at the left, as on the desktop panel's Play again row.
  const icon = playPanelMarker(last.gameSpecId, variant.label);
  icon.classList.add('landing-phone-play-again-marker');
  const text = document.createElement('span');
  text.className = 'landing-phone-play-again-text';
  const title = document.createElement('span');
  title.className = 'landing-phone-play-again-title';
  const titleText = t('lobby.panelPlayAgain', {}, locale);
  title.textContent = titleText;
  const detail = document.createElement('span');
  detail.className = 'landing-phone-play-again-detail';
  detail.textContent = `${variant.label} · ${rung.name} · ${compactPace(last.tc)}`;
  text.append(title, detail);
  button.append(icon, text);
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
 * The puzzle's task as the puzzle page states it before a move: "Mate in N"
 * for a mate (the page's own solve prompt), nothing for a best-move puzzle.
 * Its rating and themes stay off: the page hides both until it is solved.
 */
export function phonePuzzleGoal(puzzle: HomeDailyPuzzle['puzzle'], locale: Locale): string | null {
  if (puzzle.goal?.type !== 'checkmate') return null;
  return t('puzzle.mateIn', { count: Math.ceil(puzzle.solutionPlyCount / 2) }, locale);
}

// ── Click tags ──
// Autocapture is off, so a homepage link with no track() call is invisible in
// PostHog. The phone boxes report on the homepage rows' own events: a box's
// More link sends `landing_row_more_clicked` (as the blog rows' More does), and
// an item in it sends `landing_row_item_clicked` with its 1-based position.
export type PhoneHomeRow = 'phone-puzzle' | 'phone-forum';

function tagRowMore(link: HTMLAnchorElement, row: PhoneHomeRow): void {
  link.addEventListener('click', () => {
    track('landing_row_more_clicked', { row, href: link.getAttribute('href') });
  });
}

function tagRowItem(link: HTMLAnchorElement, row: PhoneHomeRow, position: number): void {
  link.addEventListener('click', () => {
    track('landing_row_item_clicked', { row, position, href: link.getAttribute('href') });
  });
}

function phonePuzzleMoreLink(locale: Locale): HTMLAnchorElement {
  const more = document.createElement('a');
  more.className = 'landing-phone-puzzle-more';
  more.href = localizedHref('/puzzles', locale);
  more.textContent = t('home.phonePuzzleMore', {}, locale);
  tagRowMore(more, 'phone-puzzle');
  return more;
}

/**
 * The puzzle box. Reads only the daily payload and the browser's solved set:
 * opening the puzzle page is what books an attempt, never this box. Solve is
 * the box's link and covers the whole box; More puzzles is its own link, an
 * outlined button under Solve, stacked above Solve's box-wide overlay.
 */
export function buildLandingPhonePuzzle(daily: HomeDailyPuzzle, locale: Locale): HTMLElement {
  const { puzzle } = daily;
  if (phonePuzzleSolved(puzzle.id)) {
    const line = document.createElement('p');
    line.className = 'landing-phone-puzzle landing-phone-puzzle-solved';
    const done = document.createElement('span');
    done.className = 'landing-phone-puzzle-solved-label';
    done.textContent = t('home.phonePuzzleSolved', {}, locale);
    line.append(done, phonePuzzleMoreLink(locale));
    return line;
  }

  const box = document.createElement('div');
  box.className = 'landing-phone-puzzle';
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
  text.append(title);
  const goal = phonePuzzleGoal(puzzle, locale);
  if (goal) {
    const goalLine = document.createElement('span');
    goalLine.className = 'landing-phone-puzzle-goal';
    goalLine.textContent = goal;
    text.append(goalLine);
  }
  const side = document.createElement('span');
  side.className = 'landing-phone-puzzle-turn';
  side.textContent = t(
    'home.phonePuzzleToMove',
    { color: turn === 'black' ? t('setup.black', {}, locale) : t('setup.red', {}, locale) },
    locale,
  );
  text.append(side);
  // Solve looks like a button and is the box's link: its ::after covers the
  // whole box (landing.css), so a tap anywhere but More puzzles opens it.
  const solve = document.createElement('a');
  solve.className = 'landing-phone-puzzle-solve';
  solve.href = `/puzzles/${encodeURIComponent(puzzle.id)}`;
  solve.textContent = t('home.phonePuzzleSolve', {}, locale);
  tagRowItem(solve, 'phone-puzzle', 1);
  text.append(solve, phonePuzzleMoreLink(locale));

  box.append(board, text);
  return box;
}

// ── Forum ──

export const PHONE_FORUM_ROWS = 2;
export const PHONE_FORUM_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

function topicActivityAt(topic: ForumTopicSummary): number {
  return new Date(topic.latestPost?.createdAt ?? topic.lastPostAt).getTime();
}

/** The two latest threads, newest first, or none when the newest is stale. */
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

// The last rows the box showed, so a return visit paints the box at once at
// its height (or knows there is none) instead of pushing News down when the
// fetch lands. Per locale: the titles and excerpts may be translations.
const PHONE_FORUM_CACHE_KEY = 'mistboard:home-phone-forum';

function isCachedTopic(value: unknown): value is ForumTopicSummary {
  if (!value || typeof value !== 'object') return false;
  const topic = value as Partial<ForumTopicSummary>;
  return (
    typeof topic.id === 'string' &&
    typeof topic.slug === 'string' &&
    typeof topic.title === 'string' &&
    typeof topic.lastPostAt === 'string' &&
    typeof topic.postCount === 'number' &&
    typeof topic.category?.name === 'string'
  );
}

/** Keep the rows this fetch gives the box (none, when nothing is recent). */
export function rememberPhoneForumTopics(
  topics: readonly ForumTopicSummary[],
  locale: Locale,
  now: number = Date.now(),
): void {
  try {
    window.localStorage.setItem(
      PHONE_FORUM_CACHE_KEY,
      JSON.stringify({ locale, topics: phoneForumTopics(topics, now) }),
    );
  } catch {
    // storage full or unavailable: the box then waits for its fetch
  }
}

/** The rows last kept for this locale, or null when there are none to trust. */
export function cachedPhoneForumTopics(locale: Locale): ForumTopicSummary[] | null {
  try {
    const raw = window.localStorage.getItem(PHONE_FORUM_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { locale?: unknown; topics?: unknown };
    if (parsed.locale !== locale || !Array.isArray(parsed.topics)) return null;
    return parsed.topics.every(isCachedTopic) ? parsed.topics : null;
  } catch {
    return null;
  }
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
    title: t('homeForum.heading', {}, locale),
    href: '/forum',
    className: 'landing-phone-forum',
  });
  rows.forEach((topic, index) => {
    body.append(phoneForumRow(topic, locale, index + 1));
  });
  const top = box.querySelector<HTMLAnchorElement>('a.site-box-top');
  if (top) tagRowMore(top, 'phone-forum');
  return box;
}

function textSpan(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * One thread: its title in bold, up to two lines; then the latest post in
 * muted text, up to two lines, led by who wrote it ("Ana: I think the
 * cannon…"); then the category, reply count and age of the latest post.
 */
function phoneForumRow(topic: ForumTopicSummary, locale: Locale, position: number): HTMLElement {
  const row = document.createElement('a');
  row.className = 'site-box-row landing-phone-forum-topic hover-row';
  row.href = topicActivityHref(topic);
  tagRowItem(row, 'phone-forum', position);
  row.append(
    textSpan('landing-phone-forum-title hover-title', topic.translated?.title ?? topic.title),
  );

  const excerpt = (topic.translated?.excerpt ?? topic.latestPost?.excerpt)?.trim() ?? '';
  if (excerpt) {
    const name = topic.latestPost?.author?.displayName;
    row.append(
      textSpan(
        'landing-phone-forum-excerpt',
        name ? t('home.phoneForumPostBy', { name, text: excerpt }, locale) : excerpt,
      ),
    );
  }

  const replies = Math.max(0, topic.postCount - 1);
  const meta = document.createElement('span');
  meta.className = 'landing-phone-forum-meta';
  const parts = [
    textSpan(
      'landing-phone-forum-category',
      localizedStudyName(topic.category.name, topic.category.i18n, locale),
    ),
    textSpan(
      'landing-phone-forum-replies',
      replies === 1
        ? t('homeForum.repliesOne', {}, locale)
        : t('homeForum.replies', { count: replies }, locale),
    ),
    textSpan(
      'landing-phone-forum-age',
      formatTimeAgo(topic.latestPost?.createdAt ?? topic.lastPostAt),
    ),
  ];
  parts.forEach((part, index) => {
    if (index > 0) meta.append(' · ');
    meta.append(part);
  });
  row.append(meta);
  return row;
}
