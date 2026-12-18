import { personNameForLocale } from '@mistboard/game';
import { eccoEnglish } from '@mistboard/game/ecco-english';
import {
  type Opening,
  openingsOf,
  type Record3,
  recordByColour,
  scorePercent,
} from '@mistboard/game/player-stats';

// Server-side SEO for the player pages (#458): /players, /players/<slug>,
// /players/teams and /players/teams/<key> are client routes
// (apps/web/src/xiangqi-players.ts), so a crawler that does not run the bundle
// saw the homepage's title and an empty #app on every one of them. This module
// gives each its own title, description, canonical link and share card, a
// text body a crawler can read (name in both scripts, team, the official-list
// line, the games as links), and the sitemap section that lists them.
//
// The data is the same the page reads: the archive's derived player index
// (persistence-xiangqi-players.ts) and the CXA lists the web app bakes into
// dist/players-reference.json (player-reference.ts). The client clears the
// root on boot, so the body never shows beside the rendered page.

import { createHash } from 'node:crypto';
import { type BoardLocale, boardCopy } from './board-text-copy.js';
import { observeBackgroundJob } from './obs.js';
import * as persistence from './persistence.js';
import type {
  XiangqiPlayerBoardRecord,
  XiangqiPlayerRecord,
} from './persistence-xiangqi-players.js';
import {
  type PlayerReference,
  readPlayerReference,
  referenceTitle,
  TITLE_WORDS,
} from './player-reference.js';
import { playerPuzzleCount } from './puzzle-store.js';
import { fitTitle } from './seo-title-fit.js';
import { staleWhileRevalidate } from './stale-while-revalidate.js';
import type { PathCrumb } from './structured-data.js';
import { escapeHtml } from './study-page-body.js';

// v3 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
// v4 (2026-10-15): the international pieces with smooth edges, one line width on the straight figures.
export const PLAYER_OG_IMAGE_VERSION = 5;

/** Games listed in a player's crawler body, newest first. */
// Every game up to this many, then the latest this many: it covers every
// player in the archive today (the most is 229, read 2026-12-16) while
// holding a body to about 120 KB if one plays on for years (#1442).
const BODY_GAME_CAP = 300;

export type PlayerRoute =
  | { kind: 'index' }
  | { kind: 'teams' }
  | { kind: 'team'; key: string }
  | { kind: 'player'; slug: string };

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Which player page a path names, or null when it is not one. The same
 *  shapes isClientRoute accepts; a trailing slash reads as the bare path. */
export function parsePlayerRoute(pathname: string): PlayerRoute | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/players') return { kind: 'index' };
  if (normalized === '/players/teams') return { kind: 'teams' };
  const team = /^\/players\/teams\/([^/]+)$/.exec(normalized);
  if (team) {
    const key = decode(team[1]!);
    return key ? { kind: 'team', key } : null;
  }
  const player = /^\/players\/([^/]+)$/.exec(normalized);
  if (player) {
    const slug = decode(player[1]!);
    return slug ? { kind: 'player', slug } : null;
  }
  return null;
}

/** The Chinese URLs of the player section (#1314): the index and each player
 *  page under /zh-hans and /zh-hant. Teams stay English-only. The base is the
 *  English path, which is also the page's hreflang group. */
export function playerUrlLocale(
  pathname: string,
): { base: string; locale: 'zh-Hans' | 'zh-Hant'; prefix: string } | null {
  const match = /^\/(zh-hans|zh-hant)(\/players(?:\/(?!teams$)[^/]+)?)\/?$/.exec(pathname);
  if (!match) return null;
  return {
    base: match[2]!,
    locale: match[1] === 'zh-hans' ? 'zh-Hans' : 'zh-Hant',
    prefix: `/${match[1]}`,
  };
}

export const playerHref = (slug: string): string => `/players/${encodeURIComponent(slug)}`;
export const teamHref = (key: string): string => `/players/teams/${encodeURIComponent(key)}`;

/** A player's slug is built from the stored English name, so a corrected
 *  romanisation moves the page. Each old slug keeps one permanent hop to the
 *  new one. The hop fires only once the old slug names nobody and the new one
 *  names a player, so it can ship before the stored names are corrected and
 *  neither URL is ever a dead end. */
export const RENAMED_PLAYER_SLUGS: Readonly<Record<string, string>> = {
  // 范志 and 廖建国, North American players, 2026-11-18.
  'fan-zhi': 'fan-chi',
  'lien-quoc': 'lien-the-quoc',
};

/** Where a renamed player's old slug now lives, or null when it still names
 *  a player, was never renamed, or its new slug is not live yet. */
export function renamedPlayerSlug(
  slug: string,
  players: readonly Pick<XiangqiPlayerRecord, 'slug'>[],
): string | null {
  const renamed = Object.hasOwn(RENAMED_PLAYER_SLUGS, slug) ? RENAMED_PLAYER_SLUGS[slug] : null;
  if (!renamed) return null;
  if (players.some((entry) => entry.slug === slug)) return null;
  return players.some((entry) => entry.slug === renamed) ? renamed : null;
}

// ── Teams ─────────────────────────────────────────────────────────────────────
// Mirrors teamOf/teamsOf in apps/web/src/xiangqi-players.ts (the server cannot
// import web code): a team is the players' latest federation, keyed by its
// English name slugged, else the Chinese.

export type PlayerTeam = {
  key: string;
  name: string;
  nameEn: string | null;
  players: XiangqiPlayerRecord[];
  games: number;
  wins: number;
  draws: number;
  losses: number;
};

// Taiwan is one team whatever a source calls its federation (#605): 台湾
// ("Taiwan"), 中华台北 and 中国台北 ("Chinese Taipei"), 台北. Event rows keep the
// name the source printed; only the team is merged. The crawler body is
// English, so its Chinese is the team's own 台灣.
const TAIWAN_FEDERATION = /台湾|台灣|臺灣|台北|臺北/;
const TAIWAN_TEAM = { key: 'taiwan', name: '台灣', nameEn: 'Taiwan' } as const;

/** The team a player's latest federation puts them on, or null with none. */
export function playerTeam(
  player: Pick<XiangqiPlayerRecord, 'federation' | 'federationEn'>,
): { key: string; name: string; nameEn: string | null } | null {
  if (!player.federation) return null;
  if (TAIWAN_FEDERATION.test(player.federation)) return TAIWAN_TEAM;
  const slug = (player.federationEn ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return { key: slug || player.federation, name: player.federation, nameEn: player.federationEn };
}

export function teamsOf(players: readonly XiangqiPlayerRecord[]): PlayerTeam[] {
  const teams = new Map<string, PlayerTeam>();
  for (const player of players) {
    const of = playerTeam(player);
    if (!of) continue;
    const key = of.key;
    let team = teams.get(key);
    if (!team) {
      team = {
        key,
        name: of.name,
        nameEn: of.nameEn,
        players: [],
        games: 0,
        wins: 0,
        draws: 0,
        losses: 0,
      };
      teams.set(key, team);
    }
    team.players.push(player);
    team.games += player.games;
    team.wins += player.wins;
    team.draws += player.draws;
    team.losses += player.losses;
  }
  return [...teams.values()];
}

// ── Copy helpers ──────────────────────────────────────────────────────────────

const count = (n: number): string => new Intl.NumberFormat('en-US').format(n);
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${count(n)} ${n === 1 ? one : many}`;

type Named = { name: string; nameEn: string | null; nameOwn?: string };

/** "Meng Fanrui (孟繁睿)", or the one spelling when there is only one. The
 *  Chinese is the player's own characters when they write traditional. */
export function bothScripts(entity: Named, locale = 'en'): string {
  const zh = personNameForLocale(entity, locale);
  if (locale === 'zh-Hans' || locale === 'zh-Hant') return zh;
  return entity.nameEn && entity.nameEn !== entity.name ? `${entity.nameEn} (${zh})` : zh;
}

const english = (entity: Named): string => entity.nameEn?.trim() || entity.nameOwn || entity.name;

const teamLabel = (team: Pick<PlayerTeam, 'name' | 'nameEn'>): string => team.nameEn ?? team.name;

// The script names in parentheses, which a long name loses first (#1351).
const DROP_PARENTHETICAL = (name: string): string => name.replace(/\s*[(（][^()（）]*[)）]$/u, '');

/** "Meng Fanrui (孟繁睿) · Xiangqi player · Mistboard", held to the title
 *  ceiling: a long one drops the parenthetical, then is cut at a word. */
export function playerPageTitle(player: Named): string {
  return fitTitle(
    bothScripts(player),
    [(name) => `${name} · Xiangqi player · Mistboard`],
    [DROP_PARENTHETICAL],
  );
}

/** "Taiwan (台灣) · Xiangqi team · Mistboard". A long name drops the Chinese
 *  name, then its own trailing parenthetical, then a closing "Team" (the
 *  label says it), then is cut at a word. */
export function teamPageTitle(team: Pick<PlayerTeam, 'name' | 'nameEn'>): string {
  const label = teamLabel(team);
  const full = team.nameEn && team.nameEn !== team.name ? `${label} (${team.name})` : label;
  return fitTitle(
    full,
    [(name) => `${name} · Xiangqi team · Mistboard`],
    [() => label, DROP_PARENTHETICAL, (name) => name.replace(/ Team$/u, '')],
  );
}

function recordLine(r: { wins: number; draws: number; losses: number }): string {
  return `${plural(r.wins, 'win')}, ${plural(r.draws, 'draw')}, ${plural(r.losses, 'loss', 'losses')}`;
}

/** "CXA points 3,105, #1 of 50 men (2025-12-28 list)", when the player is on
 *  the current list. */
export function pointsLine(reference: PlayerReference, name: string): string | null {
  const entry = reference.points[name];
  if (!entry) return null;
  const rank =
    entry.of !== null ? `#${entry.rank} of ${entry.of} ${entry.group}` : `#${entry.rank}`;
  const list = entry.listDate ? ` (${entry.listDate} list)` : '';
  return `CXA points ${count(entry.points)}, ${rank}${list}`;
}

/** "Last CXA rating 2,650 (#5 of 151, 2023-09-30 list)": the closed series. */
export function ratingLine(reference: PlayerReference, name: string): string | null {
  const entry = reference.ratings[name];
  if (!entry) return null;
  const rank = entry.rank !== null ? `#${entry.rank}${entry.of ? ` of ${entry.of}` : ''}, ` : '';
  return `Last CXA rating ${count(entry.rating)} (${rank}${entry.listLabel} list)`;
}

function pointsOf(reference: PlayerReference, player: XiangqiPlayerRecord): number | null {
  return reference.points[player.name]?.points ?? null;
}

/** The index's default order (sortPlayers 'points' on the page): points, then
 *  the closed rating, then games. */
export function byStanding(
  reference: PlayerReference,
): (a: XiangqiPlayerRecord, b: XiangqiPlayerRecord) => number {
  const desc = (a: number | null, b: number | null) =>
    a === null && b === null ? 0 : a === null ? 1 : b === null ? -1 : b - a;
  return (a, b) =>
    desc(pointsOf(reference, a), pointsOf(reference, b)) ||
    desc(reference.ratings[a.name]?.rating ?? null, reference.ratings[b.name]?.rating ?? null) ||
    b.games - a.games ||
    english(a).localeCompare(english(b));
}

// ── Meta ──────────────────────────────────────────────────────────────────────

export type PlayerPageMeta = {
  title: string;
  description: string;
  /** Canonical path (no host). */
  urlPath: string;
  /** Card path + content key (no host); absent keeps the site card. */
  imagePath?: string;
  /** The English path of a page that also has zh URLs: the shell writes the
   *  hreflang alternates from it. */
  localeGroup?: string;
  /** The page's language when its URL names one (/zh-hans/players). */
  htmlLang?: 'zh-Hans' | 'zh-Hant';
};

export type PlayerPage = {
  /** Absent for a name the archive does not know: the shell keeps the generic
   *  meta, and `noindex` keeps the unknown URL out of the index. */
  meta?: PlayerPageMeta;
  body?: string;
  noindex?: boolean;
  /** A renamed player's old path: answer with a 301 to this path instead. */
  redirect?: string;
  /** Home > players > player (#1353), as paths; the shell writes the
   *  BreadcrumbList with its host. */
  breadcrumb?: PathCrumb[];
};

export function playerDescription(player: XiangqiPlayerRecord, reference: PlayerReference): string {
  const title = referenceTitle(reference, player);
  const who = title ? `Xiangqi ${TITLE_WORDS[title].toLowerCase()}` : 'Xiangqi player';
  const of = playerTeam(player);
  const team = of ? ` for ${english(of)}` : '';
  const official = pointsLine(reference, player.name) ?? ratingLine(reference, player.name);
  return [
    `${who}${team}.`,
    official ? `${official}.` : null,
    // A CXA-listed player we have not relayed yet: say so rather than print a
    // zero record. No engine claim: the sweep is still filling the archive.
    player.games > 0
      ? `${plural(player.games, 'game')} in the Mistboard archive (${recordLine(player)}).`
      : 'No games in the Mistboard archive yet.',
    reference.sanctions[player.name] ?? null,
  ]
    .filter(Boolean)
    .join(' ');
}

const ZH_PLAYER_COPY = {
  'zh-Hans': {
    player: '象棋棋手',
    indexTitle: '象棋棋手 · 象协竞赛积分与对局 | Mistboard',
    index: (n: number) =>
      `顶尖象棋棋手名录，共 ${count(n)} 名棋手：每位棋手的象协竞赛积分、所属队伍，以及 Mistboard 对局库中的全部对局，每盘都附引擎评估，可在线复盘。`,
    team: (team: string) => `，所属队伍：${team}`,
    points: (rank: number, points: string) => `象协竞赛积分第 ${rank} 名，${points} 分。`,
    games: (n: number, w: number, d: number, l: number) =>
      `Mistboard 对局库收录其 ${count(n)} 盘对局（${w}胜${d}和${l}负），每盘都附引擎评估。`,
    noGames: 'Mistboard 对局库暂未收录其对局。',
    tail: '可在线复盘每盘棋，并按对手、开局和执子方筛选。',
  },
  'zh-Hant': {
    player: '象棋棋手',
    indexTitle: '象棋棋手 · 象協競賽積分與對局 | Mistboard',
    index: (n: number) =>
      `頂尖象棋棋手名錄，共 ${count(n)} 名棋手：每位棋手的象協競賽積分、所屬隊伍，以及 Mistboard 對局庫中的全部對局，每盤都附引擎評估，可線上覆盤。`,
    team: (team: string) => `，所屬隊伍：${team}`,
    points: (rank: number, points: string) => `象協競賽積分第 ${rank} 名，${points} 分。`,
    games: (n: number, w: number, d: number, l: number) =>
      `Mistboard 對局庫收錄其 ${count(n)} 盤對局（${w}勝${d}和${l}負），每盤都附引擎評估。`,
    noGames: 'Mistboard 對局庫暫未收錄其對局。',
    tail: '可線上覆盤每盤棋，並按對手、開局和執子方篩選。',
  },
} as const;

/** A player's Chinese description (#1314): the same facts as the English one,
 *  from the stored record. A sanction note is English text and stays on the
 *  English page and in the body. */
export function playerDescriptionZh(
  player: XiangqiPlayerRecord,
  reference: PlayerReference,
  locale: 'zh-Hans' | 'zh-Hant',
): string {
  const copy = ZH_PLAYER_COPY[locale];
  const team = playerTeam(player);
  const points = reference.points[player.name];
  return [
    `${bothScripts(player, locale)}，${copy.player}${team ? copy.team(bothScripts(team, locale)) : ''}。`,
    points ? copy.points(points.rank, count(points.points)) : '',
    player.games > 0
      ? copy.games(player.games, player.wins, player.draws, player.losses)
      : copy.noGames,
    copy.tail,
  ].join('');
}

/** What the player's card shows, and the key its immutable URL carries: the
 *  card changes when any of it does (a new game, a new points list). */
export type PlayerCardContent = {
  title: string[];
  subtitle: string;
  /** The game whose final position is drawn: the player's latest. */
  boardId: string | null;
  plies: number;
};

export function playerCardContent(
  player: XiangqiPlayerRecord,
  boards: readonly XiangqiPlayerBoardRecord[],
  reference: PlayerReference,
): PlayerCardContent {
  // English only: the card rasterizer bundles Noto Sans and no CJK face
  // (og-raster.ts), so a Chinese line draws as empty boxes. The page's title
  // and description carry the Chinese name. A name with no romanisation gets
  // a generic headline rather than boxes.
  const title = [player.nameEn?.trim() || 'Xiangqi player'];
  const points = reference.points[player.name];
  const rating = reference.ratings[player.name];
  // The strongest fact first; a player we have not relayed never leads with
  // "0 games".
  const team = playerTeam(player);
  const subtitle = points
    ? `CXA #${points.rank} · ${count(points.points)} points`
    : team
      ? english(team)
      : rating
        ? `CXA rating ${count(rating.rating)}${rating.rank ? ` · #${rating.rank}` : ''} (${rating.listLabel.slice(0, 4)})`
        : player.games > 0
          ? plural(player.games, 'game')
          : 'Xiangqi player';
  const latest = boards[0];
  return { title, subtitle, boardId: latest?.boardId ?? null, plies: latest?.plyCount ?? 0 };
}

export function playerCardKey(content: PlayerCardContent): string {
  return createHash('sha1').update(JSON.stringify(content)).digest('hex').slice(0, 12);
}

export function playerCardPath(slug: string, content: PlayerCardContent): string {
  return `/og/player/${encodeURIComponent(slug)}.png?v=${PLAYER_OG_IMAGE_VERSION}&k=${playerCardKey(content)}`;
}

// ── Bodies ────────────────────────────────────────────────────────────────────

function nameHtml(entity: Named): string {
  const en = english(entity);
  const zh = escapeHtml(entity.nameOwn ?? entity.name);
  return entity.nameEn && entity.nameEn !== entity.name
    ? `${escapeHtml(en)} <span lang="zh">${zh}</span>`
    : `<span lang="zh">${zh}</span>`;
}

function playerLink(player: XiangqiPlayerRecord): string {
  return `<a href="${escapeHtml(playerHref(player.slug))}">${nameHtml(player)}</a>`;
}

/** A catalog string with its {placeholders} filled, HTML-escaped. */
function copy(
  locale: BoardLocale,
  key: Parameters<typeof boardCopy>[1],
  params: Record<string, string | number> = {},
): string {
  return escapeHtml(
    boardCopy(locale, key).replace(/\{(\w+)\}/g, (whole, name: string) =>
      name in params ? String(params[name]) : whole,
    ),
  );
}

/** The player's name as the page writes it in a sentence: English on an
 *  English page, the Chinese in the page's script on a Chinese one. */
function sentenceName(player: Named, locale: BoardLocale): string {
  return locale === 'en' ? english(player) : personNameForLocale(player, locale);
}

/** The photo's caption, as the page's portrait carries it. */
function photoCaption(
  player: XiangqiPlayerRecord,
  reference: PlayerReference,
  locale: BoardLocale,
): string | null {
  const sourced = reference.photoCredits?.[player.slug];
  if (sourced) {
    const link = `<a href="${escapeHtml(sourced.sourceUrl)}">${escapeHtml(sourced.credit)}</a>`;
    return `<p>${copy(locale, 'broadcast.playerPhotoCredit').replace('{source}', link)}</p>`;
  }
  const credit = reference.profiles?.[player.slug]?.photoCredit;
  return credit ? `<p>${copy(locale, 'broadcast.playerCredit', { source: credit })}</p>` : null;
}

/** The record overall and by colour, the page's Record table. */
function recordTable(boards: readonly XiangqiPlayerBoardRecord[], locale: BoardLocale): string {
  const byColour = recordByColour(boards);
  const head = [
    '',
    copy(locale, 'broadcast.games'),
    copy(locale, 'broadcast.playerWon'),
    copy(locale, 'broadcast.playerDrawn'),
    copy(locale, 'broadcast.playerLost'),
    copy(locale, 'broadcast.playerScorePct'),
  ]
    .map((label) => `<th>${label}</th>`)
    .join('');
  const rows: [string, Record3][] = [
    [copy(locale, 'broadcast.playerOverall'), byColour.all],
    [copy(locale, 'broadcast.playerAsRed'), byColour.red],
    [copy(locale, 'broadcast.playerAsBlack'), byColour.black],
  ];
  const body = rows
    .map(
      ([label, r]) =>
        `<tr><th scope="row">${label}</th><td>${r.games}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td><td>${r.games > 0 ? `${scorePercent(r)}%` : ''}</td></tr>`,
    )
    .join('');
  return `<h2>${copy(locale, 'broadcast.playerRecord')}</h2><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** An opening as the page names it: English on an English page when the
 *  glossary names every term, else the source's Chinese. */
function openingName(opening: Opening, locale: BoardLocale): string {
  if (locale !== 'en') return opening.name;
  const full = opening.code ? `${opening.code} ${opening.name}` : opening.name;
  return eccoEnglish(full).en ?? opening.name;
}

/** Openings by colour, every row the page lists (it folds those past the
 *  sixth behind a button). Null when no game names an opening. */
function openingsBlock(
  boards: readonly XiangqiPlayerBoardRecord[],
  locale: BoardLocale,
): string | null {
  const columns = (['red', 'black'] as const).map((colour) => ({
    colour,
    rows: openingsOf(boards, colour),
  }));
  if (columns.every((c) => c.rows.length === 0)) return null;
  const lists = columns.map(({ colour, rows }) => {
    const items = rows
      .map((row) => {
        const name = escapeHtml(openingName(row, locale));
        const code = row.code ? `${escapeHtml(row.code)} ` : '';
        return `<li>${code}${name} <span>${row.record.games} · ${scorePercent(row.record)}%</span></li>`;
      })
      .join('');
    const label = copy(
      locale,
      colour === 'red' ? 'broadcast.playerAsRed' : 'broadcast.playerAsBlack',
    );
    return `<h3>${label}</h3><ol>${items}</ol>`;
  });
  return `<h2>${copy(locale, 'broadcast.playerOpenings')}</h2><p>${copy(locale, 'broadcast.playerOpeningsNote')}</p>${lists.join('')}`;
}

const SECTION_LINKS =
  '<p><a href="/players">All players</a> · <a href="/players/teams">All teams</a> · <a href="/broadcast/xiangqi">Broadcasts</a></p>';

function gameLine(board: XiangqiPlayerBoardRecord, player: XiangqiPlayerRecord): string {
  const me = escapeHtml(english(player));
  const them = board.opponent.slug
    ? `<a href="${escapeHtml(playerHref(board.opponent.slug))}">${escapeHtml(english(board.opponent))}</a>`
    : escapeHtml(english(board.opponent));
  const pairing = board.colour === 'red' ? `${me} (red) vs ${them}` : `${them} vs ${me} (black)`;
  const outcome = board.outcome === 'win' ? 'won' : board.outcome === 'loss' ? 'lost' : 'drawn';
  const meta = [
    english({ name: board.tourName, nameEn: board.tourNameEn }),
    board.roundNameEn ?? board.roundName,
    board.playedOn,
    plural(Math.ceil(board.plyCount / 2), 'move'),
  ]
    .filter(Boolean)
    .map((part) => escapeHtml(String(part)))
    .join(' · ');
  const href = `/broadcast/xiangqi/board/${encodeURIComponent(board.boardId)}`;
  return `<tr><td>${escapeHtml(board.playedOn ?? '')}</td><td>${pairing}</td><td><a href="${escapeHtml(href)}">${escapeHtml(board.result)}, ${outcome}</a></td><td>${meta}</td></tr>`;
}

export function renderPlayerBody(
  player: XiangqiPlayerRecord,
  boards: readonly XiangqiPlayerBoardRecord[],
  reference: PlayerReference,
  puzzleCount = 0,
  locale: BoardLocale = 'en',
): string {
  const title = referenceTitle(reference, player);
  const profile = reference.profiles?.[player.slug];
  const parts = [
    `<h1>${title ? `<abbr title="${escapeHtml(TITLE_WORDS[title])}">${title}</abbr> ` : ''}${nameHtml(player)}</h1>`,
  ];
  const caption = photoCaption(player, reference, locale);
  if (caption) parts.push(caption);
  if (puzzleCount > 0)
    parts.push(
      `<p><a href="/puzzles?player=${escapeHtml(encodeURIComponent(player.slug))}">Puzzles from this player</a></p>`,
    );
  if (profile?.profileHref) {
    const href =
      locale === 'en' ? profile.profileHref : `/${locale.toLowerCase()}${profile.profileHref}`;
    parts.push(
      `<p><a href="${escapeHtml(href)}">${copy(locale, 'broadcast.playerReadProfile')}</a></p>`,
    );
  }
  const sanction = reference.sanctions[player.name];
  if (sanction) {
    parts.push(
      `<p>${escapeHtml(sanction)} <a href="/blog/xiangqi-match-fixing">About the case</a></p>`,
    );
  }
  const team = playerTeam(player);
  if (team) {
    parts.push(`<p>Team: <a href="${escapeHtml(teamHref(team.key))}">${nameHtml(team)}</a></p>`);
  }
  const points = pointsLine(reference, player.name);
  const rating = ratingLine(reference, player.name);
  if (points) parts.push(`<p>${escapeHtml(points)}.</p>`);
  if (rating) parts.push(`<p>${escapeHtml(rating)}.</p>`);
  // The list a listed player with no archive games is on, as the page's facts
  // name it (cxaGroupFor on the web: the points list's group, else men).
  const group = reference.points[player.name]?.group ?? (rating ? 'men' : null);
  if (player.cxaOnly && group) {
    parts.push(
      `<dl><dt>${copy(locale, 'broadcast.playerListLabel')}</dt><dd>${copy(locale, group === 'women' ? 'broadcast.playerListWomen' : 'broadcast.playerListMen')}</dd></dl>`,
    );
  }
  if (profile?.born)
    parts.push(
      `<dl><dt>${copy(locale, 'broadcast.playerFactBorn')}</dt><dd>${escapeHtml(profile.born)}</dd></dl>`,
    );
  parts.push(
    `<p>Archive: ${escapeHtml(plural(player.games, 'game'))}, ${escapeHtml(recordLine(player))}, score ${scorePercent(player)}%${
      player.firstPlayedOn && player.lastPlayedOn
        ? `, ${escapeHtml(player.firstPlayedOn)} to ${escapeHtml(player.lastPlayedOn)}`
        : ''
    }.</p>`,
  );
  if (boards.length > 0) {
    parts.push(recordTable(boards, locale));
    const openings = openingsBlock(boards, locale);
    if (openings) parts.push(openings);
  }
  if (player.events.length > 0) {
    const events = player.events.map((event) => {
      const href = `/broadcast/xiangqi/${encodeURIComponent(event.tourSlug)}`;
      return `<li><a href="${escapeHtml(href)}">${escapeHtml(english({ name: event.tourName, nameEn: event.tourNameEn }))}</a> · ${escapeHtml(plural(event.games, 'game'))}, ${event.wins}-${event.draws}-${event.losses}</li>`;
    });
    parts.push(`<h2>${copy(locale, 'broadcast.playerEvents')}</h2><ul>${events.join('')}</ul>`);
  }
  if (boards.length > 0) {
    const shown = boards.slice(0, BODY_GAME_CAP);
    const heading =
      shown.length < boards.length
        ? escapeHtml(`Latest ${shown.length} of ${plural(boards.length, 'game')}`)
        : copy(locale, 'broadcast.playerGamesHeading', { n: boards.length });
    parts.push(
      `<h2>${heading}</h2><table><thead><tr><th>${boardCopy(locale, 'study.gameDate')}</th><th>${boardCopy(locale, 'play.opponentLabel')}</th><th>${boardCopy(locale, 'study.gameResult')}</th><th>${boardCopy(locale, 'study.gameEvent')}</th></tr></thead><tbody>${shown.map((b) => gameLine(b, player)).join('')}</tbody></table>`,
    );
  }
  if (boards.length === 0) {
    // The page's empty state for a player the archive has not seen play.
    parts.push(
      `<h2>${copy(locale, 'broadcast.playerGamesHeading', { n: 0 })}</h2><p>${copy(locale, 'broadcast.playerNoGames')}</p><p>${copy(locale, 'broadcast.playerNoGamesBody', { name: sentenceName(player, locale) })}</p>`,
    );
  }
  parts.push(SECTION_LINKS);
  return `<main>${parts.join('')}</main>`;
}

function playerRow(player: XiangqiPlayerRecord, reference: PlayerReference, showTeam: boolean) {
  const title = referenceTitle(reference, player);
  const team = showTeam ? playerTeam(player) : null;
  const bits = [
    team ? english(team) : null,
    reference.points[player.name]
      ? `CXA points ${count(reference.points[player.name]!.points)}`
      : null,
    plural(player.games, 'game'),
  ].filter((bit): bit is string => bit !== null);
  return `<li>${title ? `${title} ` : ''}${playerLink(player)} · ${escapeHtml(bits.join(' · '))}</li>`;
}

export function renderIndexBody(
  players: readonly XiangqiPlayerRecord[],
  reference: PlayerReference,
): string {
  const ordered = [...players].sort(byStanding(reference));
  return `<main><h1>Xiangqi players</h1><p>${escapeHtml(indexDescription(players.length))}</p><ol>${ordered
    .map((p) => playerRow(p, reference, true))
    .join('')}</ol>${SECTION_LINKS}</main>`;
}

function teamStrength(team: PlayerTeam, reference: PlayerReference): number | null {
  const best = team.players
    .map((p) => pointsOf(reference, p))
    .filter((x): x is number => x !== null)
    .sort((a, b) => b - a)
    .slice(0, 5);
  return best.length === 0 ? null : best.reduce((a, b) => a + b, 0);
}

export function renderTeamsBody(
  players: readonly XiangqiPlayerRecord[],
  reference: PlayerReference,
): string {
  const teams = teamsOf(players).sort(
    (a, b) =>
      (teamStrength(b, reference) ?? -1) - (teamStrength(a, reference) ?? -1) ||
      b.players.length - a.players.length,
  );
  const rows = teams.map(
    (team) =>
      `<li><a href="${escapeHtml(teamHref(team.key))}">${nameHtml(team)}</a> · ${escapeHtml(
        `${plural(team.players.length, 'player')} · ${plural(team.games, 'game')}`,
      )}</li>`,
  );
  return `<main><h1>Xiangqi teams</h1><p>${escapeHtml(teamsDescription(teams.length))}</p><ol>${rows.join('')}</ol>${SECTION_LINKS}</main>`;
}

export function renderTeamBody(team: PlayerTeam, reference: PlayerReference): string {
  const players = [...team.players].sort(byStanding(reference));
  return `<main><h1>${nameHtml(team)}</h1><p>${escapeHtml(
    `${plural(team.players.length, 'player')}, ${plural(team.games, 'game')}: ${recordLine(team)}.`,
  )}</p><ol>${players.map((p) => playerRow(p, reference, false)).join('')}</ol>${SECTION_LINKS}</main>`;
}

function indexDescription(players: number): string {
  return `The top xiangqi (Chinese chess) players in English and Chinese: ${plural(players, 'player')} with their current CXA tournament points, their teams, and every game of theirs in the Mistboard archive with an engine eval.`;
}

function teamsDescription(teams: number): string {
  return `The clubs and provinces the top xiangqi (Chinese chess) players play for: ${plural(teams, 'team')}, each with its players, their CXA points and their games in the Mistboard archive.`;
}

export function teamDescription(team: PlayerTeam, reference: PlayerReference): string {
  const top = [...team.players]
    .sort(byStanding(reference))
    .slice(0, 3)
    .map((p) => english(p));
  const names =
    top.length <= 1 ? (top[0] ?? '') : `${top.slice(0, -1).join(', ')} and ${top[top.length - 1]}`;
  return [
    `Xiangqi team: ${plural(team.players.length, 'player')} and ${plural(team.games, 'game')} in the Mistboard archive (${recordLine(team)}).`,
    names ? `Players include ${names}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}

// ── Loading ───────────────────────────────────────────────────────────────────

export type PlayerPageSources = {
  listPlayers(): Promise<XiangqiPlayerRecord[]>;
  listBoards(
    player: XiangqiPlayerRecord,
    players: readonly XiangqiPlayerRecord[],
  ): Promise<XiangqiPlayerBoardRecord[]>;
  reference(): Promise<PlayerReference>;
  puzzleCount?(slug: string): Promise<number>;
};

// The index folds every stored board, and player pages, broadcast pages, the
// board API and the player sitemap all read it. It used to be rebuilt inside
// the request whenever a 60 s TTL had lapsed (#1347). Now only the first read
// of the process waits: after that the last good index is served at once while
// one refresh runs behind it, and a failed refresh keeps it. New players arrive
// only when a broadcast imports, so five minutes before a refresh is due only
// delays a brand-new player's link.
export const PLAYERS_FRESH_MS = 5 * 60_000;

/** The player index cache over any loader and clock (tests pass their own). */
export function playerIndexCache(
  load: () => Promise<XiangqiPlayerRecord[]>,
  now?: () => number,
): () => Promise<XiangqiPlayerRecord[]> {
  return staleWhileRevalidate(load, {
    freshMs: PLAYERS_FRESH_MS,
    staleMs: Number.POSITIVE_INFINITY,
    ...(now ? { now } : {}),
  });
}

export const cachedPlayers = playerIndexCache(() =>
  observeBackgroundJob('player_pages_refresh', () => persistence.listXiangqiPlayers()),
);

export function livePlayerSources(staticDir: string): PlayerPageSources {
  return {
    listPlayers: cachedPlayers,
    puzzleCount: playerPuzzleCount,
    listBoards: (player, players) =>
      persistence.listXiangqiPlayerBoards(
        player,
        (name) => players.find((p) => p.name === name)?.slug ?? null,
      ),
    reference: () => readPlayerReference(staticDir),
  };
}

/** Meta and body for a player page, or null when the path is not one (or
 *  there is no archive to read). */
export async function playerPageFor(
  pathname: string,
  sources: PlayerPageSources,
  locale: BoardLocale = 'en',
): Promise<PlayerPage | null> {
  // A /zh-hans or /zh-hant URL (#1314) is the English page with a Chinese head
  // and lang; the names and records in the body stay as stored.
  const localized = playerUrlLocale(pathname);
  const route = parsePlayerRoute(localized?.base ?? pathname);
  if (!route) return null;
  const zh = localized?.locale ?? null;
  const prefix = localized?.prefix ?? '';
  const bodyLocale = zh ?? locale;
  const [players, reference] = await Promise.all([sources.listPlayers(), sources.reference()]);
  switch (route.kind) {
    case 'index':
      return {
        meta: {
          title: zh
            ? ZH_PLAYER_COPY[zh].indexTitle
            : 'Xiangqi players · CXA points and games · Mistboard',
          description: zh
            ? ZH_PLAYER_COPY[zh].index(players.length)
            : indexDescription(players.length),
          urlPath: `${prefix}/players`,
          localeGroup: '/players',
          ...(zh ? { htmlLang: zh } : {}),
        },
        body: renderIndexBody(players, reference),
      };
    case 'teams': {
      const teams = teamsOf(players);
      return {
        meta: {
          title: 'Xiangqi teams · Mistboard',
          description: teamsDescription(teams.length),
          urlPath: '/players/teams',
        },
        body: renderTeamsBody(players, reference),
      };
    }
    case 'team': {
      const team = teamsOf(players).find((entry) => entry.key === route.key);
      if (!team) return { noindex: true };
      return {
        meta: {
          title: teamPageTitle(team),
          description: teamDescription(team, reference),
          urlPath: teamHref(team.key),
        },
        body: renderTeamBody(team, reference),
      };
    }
    case 'player': {
      const player = players.find((entry) => entry.slug === route.slug);
      if (!player) {
        const renamed = renamedPlayerSlug(route.slug, players);
        return renamed ? { redirect: `${prefix}${playerHref(renamed)}` } : { noindex: true };
      }
      const boards = await sources.listBoards(player, players);
      return {
        meta: {
          title: zh
            ? fitTitle(bothScripts(player, zh), [
                (name) => `${name} · ${ZH_PLAYER_COPY[zh].player} | Mistboard`,
              ])
            : playerPageTitle(player),
          description: zh
            ? playerDescriptionZh(player, reference, zh)
            : playerDescription(player, reference),
          urlPath: `${prefix}${playerHref(player.slug)}`,
          imagePath: playerCardPath(player.slug, playerCardContent(player, boards, reference)),
          localeGroup: playerHref(player.slug),
          ...(zh ? { htmlLang: zh } : {}),
        },
        // Home > players index > player, named as the index page and this
        // page's own title name them, in the URL's locale.
        breadcrumb: [
          { name: 'Mistboard', path: prefix || '/' },
          { name: zh ? ZH_PLAYER_COPY[zh].player : 'Xiangqi players', path: `${prefix}/players` },
          {
            name: zh ? bothScripts(player, zh) : bothScripts(player),
            path: `${prefix}${playerHref(player.slug)}`,
          },
        ],
        body: renderPlayerBody(
          player,
          boards,
          reference,
          (await sources.puzzleCount?.(player.slug)) ?? 0,
          bodyLocale,
        ),
      };
    }
  }
}

/** The live lookup: null without persistence (in-memory dev has no archive). */
export async function livePlayerPage(
  pathname: string,
  staticDir: string,
  locale: BoardLocale = 'en',
): Promise<PlayerPage | null> {
  if (!parsePlayerRoute(playerUrlLocale(pathname)?.base ?? pathname)) return null;
  if (!persistence.isInitialized()) return null;
  return playerPageFor(pathname, livePlayerSources(staticDir), locale);
}

// ── Sitemap ───────────────────────────────────────────────────────────────────

export type PlayerSitemapEntry = { path: string; lastmod?: string };

const latest = (dates: readonly (string | null | undefined)[]): string | undefined =>
  dates
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1);

/** sitemap-players.xml: the index, the teams index, every player and every
 *  team, each dated from its latest game (a player's last round start). */
export function playerSitemapEntries(
  players: readonly XiangqiPlayerRecord[],
): PlayerSitemapEntry[] {
  const newest = latest(players.map((p) => p.lastPlayedOn));
  const entries: PlayerSitemapEntry[] = [
    { path: '/players', lastmod: newest },
    { path: '/players/teams', lastmod: newest },
  ];
  for (const player of players) {
    entries.push({ path: playerHref(player.slug), lastmod: player.lastPlayedOn ?? undefined });
  }
  for (const team of teamsOf(players)) {
    entries.push({
      path: teamHref(team.key),
      lastmod: latest(team.players.map((p) => p.lastPlayedOn)),
    });
  }
  return entries;
}

const digest = (value: unknown): string =>
  createHash('sha1').update(JSON.stringify(value)).digest('hex');

/** Each sitemap page's version for the sitemap's verdict cache (#1453): what
 *  its body is built from, short of rendering it. The index, the teams index
 *  and a team page are built from player records alone (and the reference
 *  file, fixed per deploy). A player page also reads its boards, so a board
 *  edit that leaves the record as it was (an opening named later, an English
 *  name added) is missed here and left to the cache's recheck. */
export function playerSitemapVersions(
  players: readonly XiangqiPlayerRecord[],
  puzzleCounts: ReadonlyMap<string, number>,
): Map<string, string> {
  const all = digest(players);
  const versions = new Map<string, string>([
    ['/players', all],
    ['/players/teams', all],
  ]);
  for (const player of players) {
    versions.set(
      playerHref(player.slug),
      `${digest(player)}:${puzzleCounts.get(player.slug) ?? 0}`,
    );
  }
  for (const team of teamsOf(players)) versions.set(teamHref(team.key), digest(team));
  return versions;
}
