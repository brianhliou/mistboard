// Two players against each other, /@/<handle>/vs/<other> (#1428).
//
// One read (GET /api/users/:handle/vs/:other) carries the whole page: the
// score from the first handle's side, a running score, slices by variant, pace
// and xiangqi opening, analysis cards, three moments with a board each, the
// best-played games and milestones. The server leaves out any slice under five
// games and every analysis figure for a hidden-information variant, so this
// module only lays out what it is sent. The page is noindex (server-static-
// pages answers non-bare /@/ paths that way).

import type { FinalBoard } from '@mistboard/board-render';
import './account-profile.css';
import './rivalry.css';
import { correspondenceEnabled } from './feature-flags.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import { buildPlayerAvatar } from './player-avatar.js';
import { prependTitleBadge } from './player-titles.js';
import { el, gameVariantLabel } from './profile-dom.js';
import { buildProfileGameBoard } from './profile-game-board.js';
import { timeClassLabel } from './profile-model.js';
import { tagShareUrl } from './share-link-tags.js';
import { buildNav, buildNotice } from './site-shell.js';

export type RivalrySide = 'a' | 'b';
export type RivalryOutcome = RivalrySide | 'draw';
type Seat = 'white' | 'black';
type TimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'correspondence';

export type RivalryPlayer = {
  handle: string;
  displayName: string;
  title: string | null;
  flair: string | null;
};
export type RivalryScore = { a: number; b: number; draws: number; total: number };
type Accuracy = { a: number; b: number };
export type RivalryGame = {
  roomId: string;
  variant: string;
  timeClass: TimeClass;
  outcome: RivalryOutcome;
  endedAt: string;
  plies: number;
  aSeat: Seat | null;
  reviewUrl: string | null;
  accuracy: Accuracy | null;
};
type Slice = RivalryScore & { key: string };
type OpeningSlice = RivalryScore & { opening: string; red: RivalrySide };
type Moment = {
  kind: 'swing' | 'comeback' | 'longest';
  roomId: string;
  variant: string;
  endedAt: string;
  outcome: RivalryOutcome;
  aSeat: Seat | null;
  ply: number;
  move: number;
  by: RivalrySide | null;
  value: number | null;
  reviewUrl: string | null;
  board: FinalBoard | null;
};
type TopGame = {
  roomId: string;
  variant: string;
  endedAt: string;
  outcome: RivalryOutcome;
  accuracy: Accuracy;
  reviewUrl: string | null;
};
export type RivalryHeadline =
  | { kind: 'clock-split'; slow: RivalrySide; fast: RivalrySide }
  | { kind: 'variant-split'; a: string; b: string }
  | { kind: 'streak'; who: RivalrySide; length: number }
  | { kind: 'lead'; who: RivalrySide; margin: number }
  | { kind: 'level' };

export type Rivalry = {
  players: [RivalryPlayer, RivalryPlayer];
  viewerSide: RivalrySide | null;
  score: RivalryScore;
  firstGameAt: string | null;
  lastGameAt: string | null;
  games: RivalryGame[];
  series: Array<{ endedAt: string; diff: number }>;
  byVariant: Slice[];
  byClock: Slice[];
  openings: OpeningSlice[];
  firstMistake: {
    games: number;
    a: number | null;
    b: number | null;
    aClean: number;
    bClean: number;
  } | null;
  moments: Moment[];
  topGames: TopGame[];
  milestones: {
    games: number;
    variants: number;
    firstGameAt: string | null;
    longestStreak: { a: number; b: number };
    currentStreak: { who: RivalrySide; length: number } | null;
    marks: Array<{ count: number; endedAt: string; roomId: string }>;
  };
  headline: RivalryHeadline | null;
};

/** The score alone, from `?view=score`: the profile line and game-end subtitle. */
export type RivalryScoreOnly = Pick<
  Rivalry,
  'players' | 'viewerSide' | 'score' | 'firstGameAt' | 'lastGameAt'
>;

/** Below this many games the page shows the score and list only. */
export const RIVALRY_MIN_CARD_GAMES = 5;
const GAMES_SHOWN = 12;

const OPENING_NAME: Readonly<Record<string, I18nKey>> = {
  'central-cannon': 'profile.openingCentralCannon',
  'elephant-opening': 'profile.openingElephant',
  'horse-opening': 'profile.openingHorse',
  'pawn-opening': 'profile.openingPawn',
};

export function rivalryHref(handle: string, other: string): string {
  return `/@/${encodeURIComponent(handle)}/vs/${encodeURIComponent(other)}`;
}

/** "13 : 9": wins only; draws are said beside it. */
export function rivalryScoreText(score: RivalryScore): string {
  return `${score.a} : ${score.b}`;
}

function nameOf(rivalry: Pick<Rivalry, 'players'>, side: RivalrySide): string {
  const player = rivalry.players[side === 'a' ? 0 : 1];
  return player.displayName || player.handle;
}

/** The headline sentence, in the viewer's own voice when they are one of the two. */
export function rivalryHeadlineText(
  rivalry: Pick<Rivalry, 'players' | 'viewerSide' | 'headline'>,
  locale: Locale = currentLocale(),
): string | null {
  const { headline, viewerSide } = rivalry;
  if (!headline) return null;
  const mine = (side: RivalrySide) => viewerSide !== null && side === viewerSide;
  const name = (side: RivalrySide) => nameOf(rivalry, side);
  switch (headline.kind) {
    case 'clock-split':
      if (viewerSide)
        return t(
          mine(headline.slow) ? 'rivalry.headlineYouSlow' : 'rivalry.headlineYouFast',
          {},
          locale,
        );
      return t(
        'rivalry.headlineClockSplit',
        { slow: name(headline.slow), fast: name(headline.fast) },
        locale,
      );
    case 'variant-split': {
      const va = gameVariantLabel(headline.a, locale);
      const vb = gameVariantLabel(headline.b, locale);
      if (viewerSide) {
        const [own, theirs] = viewerSide === 'a' ? [va, vb] : [vb, va];
        return t('rivalry.headlineYouVariantSplit', { own, theirs }, locale);
      }
      return t('rivalry.headlineVariantSplit', { a: name('a'), b: name('b'), va, vb }, locale);
    }
    case 'streak': {
      const params = { count: headline.length, name: name(headline.who) };
      if (viewerSide)
        return t(
          mine(headline.who) ? 'rivalry.headlineYouStreak' : 'rivalry.headlineTheyStreak',
          params,
          locale,
        );
      return t('rivalry.headlineStreak', params, locale);
    }
    case 'lead': {
      const params = { count: headline.margin, name: name(headline.who) };
      if (viewerSide)
        return t(
          mine(headline.who) ? 'rivalry.headlineYouLead' : 'rivalry.headlineTheyLead',
          params,
          locale,
        );
      return t('rivalry.headlineLead', params, locale);
    }
    case 'level':
      return t('rivalry.headlineLevel', {}, locale);
  }
}

/** "You lead Ana 13 : 9", from the viewer's side: the profile line and the
 *  game-end subtitle. Null when the viewer is not one of the two or they have
 *  no counted game. */
export function rivalryViewerLine(
  rivalry: RivalryScoreOnly,
  locale: Locale = currentLocale(),
): string | null {
  const side = rivalry.viewerSide;
  if (!side || rivalry.score.total === 0) return null;
  const other: RivalrySide = side === 'a' ? 'b' : 'a';
  const own = rivalry.score[side];
  const theirs = rivalry.score[other];
  const key: I18nKey =
    own > theirs
      ? 'rivalry.viewerLead'
      : own < theirs
        ? 'rivalry.viewerTrail'
        : 'rivalry.viewerLevel';
  return t(key, { name: nameOf(rivalry, other), score: `${own} : ${theirs}` }, locale);
}

export async function fetchRivalry(handle: string, other: string): Promise<Rivalry | null> {
  const response = await fetch(
    `/api/users/${encodeURIComponent(handle)}/vs/${encodeURIComponent(other)}`,
    { credentials: 'same-origin' },
  );
  if (response.status === 404 || response.status === 400) return null;
  if (!response.ok) throw new Error(`rivalry ${response.status}`);
  return ((await response.json()) as { rivalry: Rivalry }).rivalry;
}

/** The score-only read; null on any failure, so a caller just leaves its line out. */
export async function fetchRivalryScore(
  handle: string,
  other: string,
): Promise<RivalryScoreOnly | null> {
  try {
    const response = await fetch(
      `/api/users/${encodeURIComponent(handle)}/vs/${encodeURIComponent(other)}?view=score`,
      { credentials: 'same-origin' },
    );
    if (!response.ok) return null;
    return ((await response.json()) as { rivalry: RivalryScoreOnly }).rivalry;
  } catch {
    return null;
  }
}

export async function mountRivalry(
  root: HTMLElement,
  handle: string,
  other: string,
): Promise<void> {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'profile-route');
  const shell = el('main', 'profile-shell rivalry-shell');
  root.replaceChildren(buildNav(locale), shell);
  let rivalry: Rivalry | null;
  try {
    rivalry = await fetchRivalry(handle, other);
  } catch (err) {
    console.warn(err);
    shell.append(
      buildNotice(
        t('profile.loadFailedTitle', {}, locale),
        t('profile.loadFailedBody', {}, locale),
      ),
    );
    return;
  }
  if (!rivalry) {
    document.title = `${t('profile.notFoundTitle', {}, locale)} · Mistboard`;
    shell.append(
      buildNotice(t('profile.notFoundTitle', {}, locale), t('profile.notFoundBody', {}, locale)),
    );
    return;
  }
  document.title = `${t('rivalry.tabTitle', { a: nameOf(rivalry, 'a'), b: nameOf(rivalry, 'b') }, locale)} · Mistboard`;
  shell.append(buildRivalryPage(rivalry, locale));
}

export function buildRivalryPage(rivalry: Rivalry, locale: Locale = currentLocale()): HTMLElement {
  const page = el('div', 'rivalry-page');
  page.append(buildHeader(rivalry, locale));
  if (rivalry.score.total === 0) {
    page.append(
      el(
        'section',
        'rivalry-empty',
        el('p', 'rivalry-empty-title', t('rivalry.noGames', {}, locale)),
        el('p', 'rivalry-note', t('rivalry.noGamesHint', {}, locale)),
      ),
    );
    return page;
  }
  if (rivalry.series.length >= 2) page.append(buildChart(rivalry, locale));
  if (rivalry.score.total < RIVALRY_MIN_CARD_GAMES) {
    page.append(el('p', 'rivalry-note rivalry-small', t('rivalry.smallSample', {}, locale)));
  }
  const cards = buildCards(rivalry, locale);
  if (cards) page.append(cards);
  if (rivalry.moments.length > 0) page.append(buildMoments(rivalry, locale));
  if (rivalry.topGames.length > 0) page.append(buildTopGames(rivalry, locale));
  page.append(buildMilestones(rivalry, locale));
  page.append(buildGames(rivalry, locale));
  return page;
}

// ---------------------------------------------------------------- header

function buildHeader(rivalry: Rivalry, locale: Locale): HTMLElement {
  const header = el('header', 'rivalry-header');
  const faceoff = el('div', 'rivalry-faceoff');
  const score = el('div', 'rivalry-score');
  score.setAttribute(
    'aria-label',
    t(
      'rivalry.scoreAria',
      {
        a: nameOf(rivalry, 'a'),
        b: nameOf(rivalry, 'b'),
        aw: rivalry.score.a,
        bw: rivalry.score.b,
        draws: rivalry.score.draws,
      },
      locale,
    ),
  );
  const aWins = el('span', 'rivalry-score-num rivalry-a', String(rivalry.score.a));
  const bWins = el('span', 'rivalry-score-num rivalry-b', String(rivalry.score.b));
  const draws = el(
    'span',
    'rivalry-score-draws',
    t(
      rivalry.score.draws === 1 ? 'rivalry.drawsOne' : 'rivalry.drawsMany',
      { count: rivalry.score.draws },
      locale,
    ),
  );
  score.append(
    el('span', 'rivalry-score-line', aWins, el('span', 'rivalry-score-sep', ':'), bWins),
    draws,
  );
  faceoff.append(buildPlayer(rivalry, 'a', locale), score, buildPlayer(rivalry, 'b', locale));
  header.append(faceoff);

  const headline = rivalryHeadlineText(rivalry, locale);
  if (headline) header.append(el('p', 'rivalry-headline', headline));
  if (rivalry.firstGameAt) {
    header.append(
      el(
        'p',
        'rivalry-since',
        t(
          rivalry.score.total === 1 ? 'rivalry.sinceOne' : 'rivalry.sinceMany',
          { count: rivalry.score.total, date: formatDay(rivalry.firstGameAt, locale) },
          locale,
        ),
      ),
    );
  }
  header.append(buildActions(rivalry, locale));
  return header;
}

function buildPlayer(rivalry: Rivalry, side: RivalrySide, locale: Locale): HTMLElement {
  const player = rivalry.players[side === 'a' ? 0 : 1];
  const holder = el('div', `rivalry-player rivalry-player-${side}`);
  const avatar = buildPlayerAvatar({
    flair: player.flair,
    handle: player.handle,
    displayName: player.displayName,
    size: 56,
    locale,
  });
  const link = el('a', 'rivalry-player-name');
  link.href = localizedHref(`/@/${encodeURIComponent(player.handle)}`, locale);
  prependTitleBadge(link, player.title, locale);
  link.append(el('span', 'rivalry-player-text', player.displayName || player.handle));
  const handle = el('span', 'rivalry-player-handle', `@${player.handle}`);
  holder.append(avatar, link, handle);
  if (rivalry.viewerSide === side) {
    holder.append(el('span', 'rivalry-you', t('rivalry.you', {}, locale)));
  }
  return holder;
}

function buildActions(rivalry: Rivalry, locale: Locale): HTMLElement {
  const row = el('div', 'rivalry-actions');
  // Challenge the other player when the viewer is one of the two (the server
  // sets viewerSide only from a signed-in session).
  const opponent =
    rivalry.viewerSide === 'a'
      ? rivalry.players[1]
      : rivalry.viewerSide === 'b'
        ? rivalry.players[0]
        : null;
  if (opponent && correspondenceEnabled()) {
    const challenge = el(
      'button',
      'rivalry-btn rivalry-btn-primary',
      t('challenge.button', {}, locale),
    );
    challenge.type = 'button';
    challenge.addEventListener('click', () => {
      void import('./challenge-dialog.js').then((m) =>
        m.openChallengeDialog({
          handle: opponent.handle,
          displayName: opponent.displayName,
          locale,
        }),
      );
    });
    row.append(challenge);
  }
  const share = el('button', 'rivalry-btn', t('rivalry.share', {}, locale));
  share.type = 'button';
  share.addEventListener('click', () => {
    const url = tagShareUrl(
      `${location.origin}${rivalryHref(rivalry.players[0].handle, rivalry.players[1].handle)}`,
      'rivalry',
    );
    void shareOrCopy(url, share, locale);
  });
  row.append(share);
  return row;
}

async function shareOrCopy(url: string, button: HTMLButtonElement, locale: Locale): Promise<void> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ url });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = t('rivalry.copied', {}, locale);
  } catch {
    button.textContent = url;
  }
  window.setTimeout(() => {
    button.textContent = label;
  }, 2500);
}

// ---------------------------------------------------------------- chart

const CHART_W = 600;
const CHART_H = 160;

/** The running score's points in the chart's viewBox: x by game, y by lead. */
export function rivalryChartPoints(series: ReadonlyArray<{ diff: number }>): {
  points: Array<[number, number]>;
  max: number;
  zeroY: number;
} {
  const max = Math.max(1, ...series.map((point) => Math.abs(point.diff)));
  const pad = 8;
  const usable = CHART_H - pad * 2;
  const yOf = (diff: number) => pad + usable / 2 - (diff / max) * (usable / 2);
  // A leading zero: the score before the first game.
  const all = [0, ...series.map((point) => point.diff)];
  const step = CHART_W / Math.max(1, all.length - 1);
  return {
    points: all.map((diff, i) => [round(i * step), round(yOf(diff))]),
    max,
    zeroY: round(yOf(0)),
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

function buildChart(rivalry: Rivalry, locale: Locale): HTMLElement {
  const section = el('section', 'rivalry-section rivalry-chart');
  section.append(el('h2', 'rivalry-h2', t('rivalry.chartTitle', {}, locale)));
  const { points, max, zeroY } = rivalryChartPoints(rivalry.series);
  const frame = el('div', 'rivalry-chart-frame');
  const plot = svg('svg', {
    viewBox: `0 0 ${CHART_W} ${CHART_H}`,
    preserveAspectRatio: 'none',
    class: 'rivalry-chart-svg',
    role: 'img',
    'aria-label': t('rivalry.chartAria', { count: rivalry.series.length }, locale),
  });
  const id = `rv-clip-${Math.random().toString(36).slice(2, 8)}`;
  const defs = svg('defs', {});
  const above = svg('clipPath', { id: `${id}-a` });
  above.append(svg('rect', { x: 0, y: 0, width: CHART_W, height: zeroY }));
  const below = svg('clipPath', { id: `${id}-b` });
  below.append(svg('rect', { x: 0, y: zeroY, width: CHART_W, height: CHART_H - zeroY }));
  defs.append(above, below);
  const line = points.map(([x, y]) => `${x},${y}`).join(' ');
  const area = `0,${zeroY} ${line} ${CHART_W},${zeroY}`;
  plot.append(
    defs,
    svg('polygon', { points: area, class: 'rivalry-area-a', 'clip-path': `url(#${id}-a)` }),
    svg('polygon', { points: area, class: 'rivalry-area-b', 'clip-path': `url(#${id}-b)` }),
    svg('line', { x1: 0, x2: CHART_W, y1: zeroY, y2: zeroY, class: 'rivalry-zero' }),
    svg('polyline', { points: line, class: 'rivalry-line' }),
  );
  const top = el('span', 'rivalry-chart-label rivalry-chart-top rivalry-a');
  top.textContent = t('rivalry.chartAhead', { name: nameOf(rivalry, 'a'), count: max }, locale);
  const bottom = el('span', 'rivalry-chart-label rivalry-chart-bottom rivalry-b');
  bottom.textContent = t('rivalry.chartAhead', { name: nameOf(rivalry, 'b'), count: max }, locale);
  frame.append(top, plot, bottom);
  const axis = el('div', 'rivalry-chart-axis');
  const first = rivalry.series[0]!;
  const last = rivalry.series[rivalry.series.length - 1]!;
  axis.append(
    el('span', '', formatDay(first.endedAt, locale)),
    el('span', '', formatDay(last.endedAt, locale)),
  );
  section.append(frame, axis);
  return section;
}

// ---------------------------------------------------------------- cards

function buildCards(rivalry: Rivalry, locale: Locale): HTMLElement | null {
  const cards: HTMLElement[] = [];
  if (rivalry.openings.length > 0) {
    cards.push(
      card(
        t('rivalry.cardOpenings', {}, locale),
        rivalry.openings.map((slice) => {
          const key = OPENING_NAME[slice.opening];
          const opening = key ? t(key, {}, locale) : slice.opening;
          return sliceRow(
            t('rivalry.openingRow', { opening, name: nameOf(rivalry, slice.red) }, locale),
            slice,
          );
        }),
        t('rivalry.cardOpeningsNote', {}, locale),
      ),
    );
  }
  if (rivalry.firstMistake) cards.push(buildFirstMistake(rivalry, locale));
  if (rivalry.byClock.length > 0) {
    cards.push(
      card(
        t('rivalry.cardClock', {}, locale),
        rivalry.byClock.map((slice) => sliceRow(timeClassLabel(slice.key as never, locale), slice)),
      ),
    );
  }
  if (rivalry.byVariant.length > 0) {
    cards.push(
      card(
        t('rivalry.cardVariant', {}, locale),
        rivalry.byVariant.map((slice) => sliceRow(gameVariantLabel(slice.key, locale), slice)),
      ),
    );
  }
  if (cards.length === 0) return null;
  return el('section', 'rivalry-cards', ...cards);
}

function card(title: string, rows: HTMLElement[], note?: string): HTMLElement {
  const box = el('article', 'rivalry-card');
  box.append(el('h3', 'rivalry-card-title', title), ...rows);
  if (note) box.append(el('p', 'rivalry-note', note));
  return box;
}

function sliceRow(label: string, slice: RivalryScore): HTMLElement {
  const row = el('div', 'rivalry-slice');
  const text = el(
    'div',
    'rivalry-slice-text',
    el('span', 'rivalry-slice-label', label),
    el('span', 'rivalry-slice-score', rivalryScoreText(slice)),
  );
  row.append(text, scoreBar(slice));
  return row;
}

function scoreBar(score: RivalryScore): HTMLElement {
  const bar = el('span', 'rivalry-bar');
  bar.setAttribute('aria-hidden', 'true');
  for (const [part, count] of [
    ['a', score.a],
    ['draw', score.draws],
    ['b', score.b],
  ] as const) {
    if (count === 0) continue;
    const segment = el('span', `rivalry-bar-${part}`);
    segment.style.flexGrow = String(count);
    bar.append(segment);
  }
  return bar;
}

function buildFirstMistake(rivalry: Rivalry, locale: Locale): HTMLElement {
  const stats = rivalry.firstMistake!;
  const rows = (['a', 'b'] as const).map((side) => {
    const move = stats[side];
    const clean = side === 'a' ? stats.aClean : stats.bClean;
    const value =
      move === null
        ? t('rivalry.firstMistakeNone', {}, locale)
        : t('rivalry.firstMistakeMove', { move: Math.round(move) }, locale);
    const row = el(
      'div',
      `rivalry-stat rivalry-stat-${side}`,
      el('span', `rivalry-stat-name rivalry-${side}`, nameOf(rivalry, side)),
      el('span', 'rivalry-stat-value', value),
    );
    if (clean > 0) {
      row.append(
        el(
          'span',
          'rivalry-stat-sub',
          t(clean === 1 ? 'rivalry.cleanOne' : 'rivalry.cleanMany', { count: clean }, locale),
        ),
      );
    }
    return row;
  });
  return card(
    t('rivalry.cardFirstMistake', {}, locale),
    rows,
    t('rivalry.analysedNote', { count: stats.games }, locale),
  );
}

// ---------------------------------------------------------------- moments

const MOMENT_TITLE: Record<Moment['kind'], I18nKey> = {
  swing: 'rivalry.momentSwing',
  comeback: 'rivalry.momentComeback',
  longest: 'rivalry.momentLongest',
};

function momentBody(rivalry: Rivalry, moment: Moment, locale: Locale): string {
  if (moment.kind === 'swing' && moment.by && moment.value !== null) {
    return t(
      'rivalry.momentSwingBody',
      { name: nameOf(rivalry, moment.by), value: Math.round(moment.value), move: moment.move },
      locale,
    );
  }
  if (moment.kind === 'comeback' && moment.by && moment.value !== null) {
    return t(
      'rivalry.momentComebackBody',
      { name: nameOf(rivalry, moment.by), value: Math.round(moment.value) },
      locale,
    );
  }
  return t('rivalry.momentLongestBody', { count: moment.move }, locale);
}

function buildMoments(rivalry: Rivalry, locale: Locale): HTMLElement {
  const section = el('section', 'rivalry-section');
  section.append(el('h2', 'rivalry-h2', t('rivalry.moments', {}, locale)));
  const grid = el('div', 'rivalry-moments');
  for (const moment of rivalry.moments) {
    const item = el(moment.reviewUrl ? 'a' : 'div', `rivalry-moment rivalry-moment-${moment.kind}`);
    if (item instanceof HTMLAnchorElement && moment.reviewUrl) {
      item.href = localizedHref(moment.reviewUrl, locale);
    }
    const board = el('div', 'rivalry-moment-board', buildProfileGameBoard(moment.board));
    const text = el(
      'div',
      'rivalry-moment-text',
      el('span', 'rivalry-moment-title', t(MOMENT_TITLE[moment.kind], {}, locale)),
      el('span', 'rivalry-moment-body', momentBody(rivalry, moment, locale)),
      el(
        'span',
        'rivalry-moment-meta',
        `${gameVariantLabel(moment.variant, locale)} · ${formatDay(moment.endedAt, locale)} · ${outcomeText(rivalry, moment.outcome, locale)}`,
      ),
    );
    item.append(board, text);
    grid.append(item);
  }
  section.append(grid);
  return section;
}

// ---------------------------------------------------------------- top games

function buildTopGames(rivalry: Rivalry, locale: Locale): HTMLElement {
  const section = el('section', 'rivalry-section');
  section.append(
    el('h2', 'rivalry-h2', t('rivalry.topGames', {}, locale)),
    el('p', 'rivalry-note', t('rivalry.topGamesNote', {}, locale)),
  );
  const list = el('ol', 'rivalry-top-games');
  for (const game of rivalry.topGames) {
    const item = el('li', 'rivalry-top-game');
    const link = el(game.reviewUrl ? 'a' : 'span', 'rivalry-top-game-link');
    if (link instanceof HTMLAnchorElement && game.reviewUrl) {
      link.href = localizedHref(game.reviewUrl, locale);
    }
    link.append(
      el(
        'span',
        'rivalry-top-game-meta',
        `${gameVariantLabel(game.variant, locale)} · ${formatDay(game.endedAt, locale)}`,
      ),
      el('span', 'rivalry-top-game-outcome', outcomeText(rivalry, game.outcome, locale)),
      el(
        'span',
        'rivalry-top-game-acc',
        el('span', 'rivalry-a', `${Math.round(game.accuracy.a)}%`),
        ' / ',
        el('span', 'rivalry-b', `${Math.round(game.accuracy.b)}%`),
      ),
    );
    item.append(link);
    list.append(item);
  }
  section.append(list);
  return section;
}

// ---------------------------------------------------------------- milestones

function buildMilestones(rivalry: Rivalry, locale: Locale): HTMLElement {
  const ms = rivalry.milestones;
  const section = el('section', 'rivalry-section');
  section.append(el('h2', 'rivalry-h2', t('rivalry.milestones', {}, locale)));
  const grid = el('dl', 'rivalry-milestones');
  const fact = (label: string, value: Node | string) =>
    grid.append(el('div', 'rivalry-fact', el('dt', '', label), el('dd', '', value)));
  fact(t('rivalry.msGames', {}, locale), String(ms.games));
  fact(t('rivalry.msVariants', {}, locale), String(ms.variants));
  fact(
    t('rivalry.msLongestStreak', {}, locale),
    el(
      'span',
      '',
      el('span', 'rivalry-a', `${nameOf(rivalry, 'a')} ${ms.longestStreak.a}`),
      ' · ',
      el('span', 'rivalry-b', `${nameOf(rivalry, 'b')} ${ms.longestStreak.b}`),
    ),
  );
  if (ms.currentStreak && ms.currentStreak.length >= 2) {
    fact(
      t('rivalry.msCurrentStreak', {}, locale),
      t(
        'rivalry.msCurrentStreakValue',
        { name: nameOf(rivalry, ms.currentStreak.who), count: ms.currentStreak.length },
        locale,
      ),
    );
  }
  section.append(grid);
  if (ms.marks.length > 0) {
    const marks = el('ul', 'rivalry-marks');
    for (const mark of ms.marks) {
      marks.append(
        el(
          'li',
          '',
          t('rivalry.msMark', { count: mark.count, date: formatDay(mark.endedAt, locale) }, locale),
        ),
      );
    }
    section.append(marks);
  }
  return section;
}

// ---------------------------------------------------------------- games

function buildGames(rivalry: Rivalry, locale: Locale): HTMLElement {
  const section = el('section', 'rivalry-section');
  section.append(el('h2', 'rivalry-h2', t('rivalry.games', {}, locale)));
  const list = el('ul', 'rivalry-games');
  const rows = rivalry.games.map((game) => gameRow(rivalry, game, locale));
  rows.forEach((row, i) => {
    if (i >= GAMES_SHOWN) row.hidden = true;
    list.append(row);
  });
  section.append(list);
  if (rows.length > GAMES_SHOWN) {
    const more = el(
      'button',
      'rivalry-btn rivalry-more',
      t('rivalry.showAll', { count: rows.length }, locale),
    );
    more.type = 'button';
    more.addEventListener('click', () => {
      for (const row of rows) row.hidden = false;
      more.remove();
    });
    section.append(more);
  }
  if (rivalry.score.total > rivalry.games.length) {
    section.append(
      el(
        'p',
        'rivalry-note',
        t(
          'rivalry.gamesCapped',
          { count: rivalry.games.length, total: rivalry.score.total },
          locale,
        ),
      ),
    );
  }
  return section;
}

function gameRow(rivalry: Rivalry, game: RivalryGame, locale: Locale): HTMLLIElement {
  const row = el('li', `rivalry-game rivalry-game-${game.outcome}`);
  const link = el(game.reviewUrl ? 'a' : 'span', 'rivalry-game-link');
  if (link instanceof HTMLAnchorElement && game.reviewUrl) {
    link.href = localizedHref(game.reviewUrl, locale);
  }
  link.append(
    el('span', 'rivalry-game-dot', ''),
    el(
      'span',
      'rivalry-game-meta',
      `${gameVariantLabel(game.variant, locale)} · ${timeClassLabel(game.timeClass as never, locale)}`,
    ),
    el('span', 'rivalry-game-outcome', outcomeText(rivalry, game.outcome, locale)),
    el('span', 'rivalry-game-date', formatDay(game.endedAt, locale)),
  );
  if (game.accuracy) {
    link.append(
      el(
        'span',
        'rivalry-game-acc',
        `${Math.round(game.accuracy.a)}% / ${Math.round(game.accuracy.b)}%`,
      ),
    );
  }
  row.append(link);
  return row;
}

function outcomeText(rivalry: Rivalry, outcome: RivalryOutcome, locale: Locale): string {
  if (outcome === 'draw') return t('rivalry.draw', {}, locale);
  return t('rivalry.won', { name: nameOf(rivalry, outcome) }, locale);
}

function formatDay(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(LOCALE_META[locale].dateLocale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
