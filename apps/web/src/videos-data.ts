import { personNamesInText } from '@mistboard/game';
// Curated video library data for /videos. Every YouTube entry was verified
// against YouTube's oembed endpoint (https://www.youtube.com/oembed?url=...) on
// the date in `addedAt`; `title` and `author` are the exact oembed values, so
// they stay verbatim even where they break house copy style (that covers the
// CJK titles below). English-language xiangqi is still the spine of this list;
// the zh section gives the site's Chinese locales a catalog of their own instead
// of Chinese chrome over English-only content.
//
// The library catalogs on four axes: topic (`tags`), difficulty (`level`), game
// (`variant`), and spoken `language`. Each entry declares its `source` — an
// external YouTube/Bilibili video or a first-party Mistboard-hosted one — as a
// discriminated union, so the render layer derives the watch URL and thumbnail
// per source rather than assuming YouTube everywhere. Add Mistboard how-tos and
// deep dives to MISTBOARD_VIDEOS.

// ORDER IS THE RANKING. The array is written best-first, and /videos opens on
// it (the `featured` sort in videos.ts is a no-op that preserves array order).
// So re-ranking the library means moving entries in this file, and every
// filtered view inherits the ranking: the facets slice the list, the order
// survives the slice. Keep the English block first and the Chinese block second
// — the language facet preselects from the site locale, so each block is what
// most visitors actually see, and each is ordered within itself.
//
// The 2026-08-28 order was seeded from measured reach rather than taste, since
// nobody here has watched all 61: views per day since publication (recency-fair,
// unlike lifetime views), with anything two minutes or under weighted at half a
// slot — a one-minute clip and a ten-minute lesson with the same daily reach are
// not the same thing to someone deciding what to watch — and nothing scored on
// fewer than 90 days of history, or a fresh upload wins on its divisor alone.
// `scripts/videos-audit.mjs --json` reproduces those numbers.
//
// Three English entries are placed by hand above their score, because the top of
// the list is the one place reach is the wrong question: someone who lands there
// wants to be taught the game, and a rate cannot tell a lesson from a reaction
// video. That override is the whole reason this is an array and not a sort key.
// Use it. A hand move made after actually watching something beats the metric
// everywhere, not only at the top.
//
// The catalogue is swept for new entries by `npm run videos:mine`, which ranks
// candidates on the same measure so a proposal is comparable to the entries it
// would sit between, and skips anything in scripts/data/videos-declined.json.
//
// THIS SHELF IS AN ENDORSEMENT SURFACE, so it does not headline a player banned
// for match-fixing — currently Wang Tianyi (王天一), lifetime-banned in the 2024
// sweep. The historical games DB is a RECORD surface and is deliberately left
// untouched; scrubbing records is a different and worse precedent.
//
// Enforcing that by reading titles is not enough and never was. The 2026-07-21
// pass (386e9256) removed three English entries by name, and by 2026-09-05 three
// more were live: one the miner re-proposed and a session accepted back the same
// day the miner was written (73cc8104), and two in the Chinese block, which that
// pass never swept because the ban is not legible in a 中文 title to whoever is
// doing the reading. The ledger is the durable half of the fix: a declined id is
// skipped by the sweep AND asserted absent from this array by videos.test.ts, so
// a deliberate cut cannot quietly come back. Add to the ledger, not just here.

import { isBlockedForViewer, YOUTUBE_BLOCKED_IN } from './viewer-geo.js';

export type VideoTag =
  | 'basics'
  | 'openings'
  | 'tactics'
  | 'endgames'
  | 'strategy'
  | 'games'
  | 'culture';

export const VIDEO_TAGS: readonly VideoTag[] = [
  'basics',
  'openings',
  'tactics',
  'endgames',
  'strategy',
  'games',
  'culture',
];

// Difficulty axis, ordered easiest to hardest (the order drives the facet row).
export type VideoLevel = 'intro' | 'intermediate' | 'advanced';

export const VIDEO_LEVELS: readonly VideoLevel[] = ['intro', 'intermediate', 'advanced'];

// The variant facet only renders when more than one game is present.
export type VideoVariant = 'xiangqi' | 'jieqi' | 'fog';

// Spoken language of the video. Deliberately NOT the site `Locale`: speech and
// script are different axes, so one 'zh' covers Mandarin video for both the
// Simplified and Traditional locales. Locale to language is a mapping, never
// identity; it lives in videos.ts as an exhaustive switch. A new member here is
// a catalog decision first: it needs enough curated entries to earn a facet chip
// (see the language test in videos.test.ts), not just a union entry.
export type VideoLanguage = 'en' | 'zh';

// English first, then by catalog depth. The order drives the facet row.
export const VIDEO_LANGUAGES: readonly VideoLanguage[] = ['en', 'zh'];

export type VideoSource = 'youtube' | 'bilibili' | 'mistboard';

interface VideoBase {
  /** Exact title (YouTube oembed value, or Mistboard's own title). */
  title: string;
  /** Channel / author name. */
  author: string;
  durationMinutes?: number;
  tags: readonly VideoTag[];
  level: VideoLevel;
  variant: VideoVariant;
  /** Spoken language, not subtitles: what a viewer has to understand to follow. */
  language: VideoLanguage;
  /** ISO date the entry was curated (and, for YouTube, oembed-verified). */
  addedAt: string;
  /** Ours. Orthogonal to `source`, which says where a video is HOSTED: our own
   *  episodes live on YouTube too, so hosting cannot identify them. First-party
   *  entries lead the library, because a page that sends every visitor to
   *  someone else's channel is not promotion. */
  firstParty?: boolean;
  /** Serve the card image from our own domain instead of deriving it. Our own
   *  episodes use this: a YouTube-derived thumbnail is a third-party request
   *  that ad and privacy blockers routinely drop, and our card is the one on
   *  this page that must never fail to render.
   *
   *  VERSION THE FILENAME when the art changes. These are served with a
   *  four-hour max-age, so re-uploading the same path leaves the CDN handing
   *  out the old bytes long after the deploy reports success. */
  thumbnailUrl?: string;
  /** ISO instant the video goes public. Before it the entry is hidden, so a
   *  Short scheduled on YouTube can be entered the day it is uploaded and shows
   *  up here on its own when YouTube publishes it. */
  publishAt?: string;
}

/** An external YouTube video. Watch URL + thumbnail derive from `id`. */
export interface YoutubeVideo extends VideoBase {
  source: 'youtube';
  /** YouTube video id (the `v` query parameter). */
  id: string;
  /** A vertical Short: watched at /shorts/<id>, carded at 9:16. */
  short?: true;
}

/** A curated Bilibili video. Art is recorded at curation time, not derived. */
export interface BilibiliVideo extends VideoBase {
  source: 'bilibili';
  bvid: string;
  thumbnailUrl: string;
}

/** A first-party Mistboard-hosted video. Watch URL + thumbnail are explicit. */
export interface MistboardVideo extends VideoBase {
  source: 'mistboard';
  /** Stable slug: the entry key and (by convention) the /video/<slug> route. */
  slug: string;
  /** Where the card links (site-relative like `/video/<slug>`, or absolute). */
  url: string;
  /** 16:9 thumbnail image URL. */
  thumbnailUrl: string;
}

export type VideoEntry = YoutubeVideo | BilibiliVideo | MistboardVideo;

/** A mainland nav destination needs a useful catalogue before promotion. */
export const BILIBILI_NAV_MIN_ENTRIES = 12;

export function bilibiliCatalogueIsDeep(videos: readonly VideoEntry[]): boolean {
  return videos.filter((video) => video.source === 'bilibili').length >= BILIBILI_NAV_MIN_ENTRIES;
}

/** Stable, source-namespaced key for dedupe and list rendering. */
export function videoKey(video: VideoEntry): string {
  switch (video.source) {
    case 'youtube':
      return `yt:${video.id}`;
    case 'bilibili':
      return `bb:${video.bvid}`;
    case 'mistboard':
      return `mb:${video.slug}`;
  }
}

/** Applied before creating cards, so blocked thumbnails never start loading. */
export function isVideoAvailableForViewer(video: VideoEntry): boolean {
  switch (video.source) {
    case 'youtube':
      return !isBlockedForViewer(YOUTUBE_BLOCKED_IN);
    case 'bilibili':
    case 'mistboard':
      return true;
  }
}

// Kept here rather than in videos.ts so a surface that only needs a card's URL
// (the homepage learn row) does not pull the whole /videos page and its CSS
// into its chunk graph; videos.ts stays a clean dynamic route entry.
//
// The card links out (YouTube) or in (first-party). Both URL and thumbnail are
// derived per source; the exhaustive switch has no default, so adding a source
// to the union is a compile error here until it is handled (fail-closed).
export function videoWatchUrl(video: VideoEntry): string {
  switch (video.source) {
    case 'youtube':
      return video.short
        ? `https://www.youtube.com/shorts/${encodeURIComponent(video.id)}`
        : `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`;
    case 'bilibili':
      return `https://www.bilibili.com/video/${encodeURIComponent(video.bvid)}/`;
    case 'mistboard':
      return video.url;
  }
}

export function videoThumbUrl(video: VideoEntry): string {
  switch (video.source) {
    case 'youtube':
      // no-cors image load: img.youtube.com sends CORP: cross-origin, so it
      // passes dev's site-wide COEP require-corp and a review page's (the SPA
      // keeps that COEP across pushState). hqdefault ships 4:3 letterboxed.
      return (
        video.thumbnailUrl ??
        `https://img.youtube.com/vi/${encodeURIComponent(video.id)}/hqdefault.jpg`
      );
    case 'bilibili':
    case 'mistboard':
      return video.thumbnailUrl;
  }
}

const YOUTUBE_VIDEOS: readonly YoutubeVideo[] = [
  {
    source: 'youtube',
    id: 'vklqOLf6mtU',
    title: 'A Chess Player’s Guide to Xiangqi | How to Play Chinese Chess',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 6,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'fUQXSj5jVUk',
    title: 'Chess Player Tries Xianqi (Chinese Chess)',
    author: 'iwantcheckmate',
    durationMinutes: 28,
    tags: ['basics', 'culture'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'nApZihrdQGo',
    title: 'How to play Chinese Chess',
    author: 'Triple S Games',
    durationMinutes: 3,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'Ggown7YN_qs',
    title: 'Xiangqi (Chinese Chess) for Absolute Beginners — Step-by-Step in English (Lesson 1)',
    author: 'Chinese Chess Out Loud',
    durationMinutes: 44,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'MyLXgkL4C5A',
    title: 'The Most Popular Openings in Xiangqi | An Intro to the Chinese Chess Opening',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 11,
    tags: ['openings'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'kSL7JErRMx8',
    title: 'Introduction to Chinese Chess (Xiangqi) How to Play - Rick Knowlton - AncientChess.com',
    author: 'AncientChess',
    durationMinutes: 17,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: '_UTswVyBJSs',
    title: 'Learn to play CHINESE CHESS (XIANGQI) in 18 minutes!',
    author: 'Chess with Mustreader',
    durationMinutes: 18,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'qbbFuWyx0XI',
    title: 'How To Play Chinese Chess (Xiangqi) In 60 Seconds!',
    author: 'Sam Copeland',
    durationMinutes: 1,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'Sy4xpZVFn5c',
    title: 'Chinese Chess (xiangqi) Lesson #1',
    author: 'Michael G',
    durationMinutes: 3,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'HOGPpwMyjoU',
    title: 'Xiangqi opening: How to utilize the Cannons?',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 1,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: '950nyyjOirU',
    title: 'Basic Xiangqi Checkmate Strategies | Chinese Chess game tips for beginners',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 11,
    tags: ['tactics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'WCJZj6szAJk',
    title: 'Xiangqi Opening Principles - and why they differ from chess',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 33,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'fxqnvOj7Zdk',
    title: 'How To Play Chinese Chess (Xiangqi)',
    author: 'Gather Together Games',
    durationMinutes: 3,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'kptxJgEEF5A',
    title: 'Chess vs. Xiangqi | A Comparison of Game Pieces and Moves',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 10,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'z0RsC-zr1qQ',
    title:
      '1997 Chinese National Xiangqi Championship Individual Final | Chinese Chess Game Commentary',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 28,
    tags: ['games'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'yZaxsHf2iaM',
    title: 'Legendary 1974 Xiangqi Match Xu vs Yang | Chinese Chess Game Commentary',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 14,
    tags: ['games', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: '1iGpWlMcH0Y',
    title: 'Hu Rong Hua Amazing Sacrifice Horse - Xiangqi Match - Learning Chinese Chess',
    author: 'Learning Chinese Chess',
    durationMinutes: 7,
    tags: ['games', 'tactics'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: '_OTmXKa6JJ0',
    title: 'Central Cannon vs Screening Horses 101 | Chinese Chess Opening Strategies',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 17,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'RzGPLnQgsIE',
    title: 'xiangqi(chinese chess) lesson-discard knight to 13 moves checkmate',
    author: 'chengdi shen',
    durationMinutes: 6,
    tags: ['tactics'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'uF3-KrlXprE',
    title: "2023 Xiangqi World Championship Men's Individual Final | Chinese Chess Game Commentary",
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 24,
    tags: ['games'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'gN6Tlud8Z6A',
    title: 'POISON HORSE - Chinese Chess Trap: Same Direction Canon Strategy',
    author: 'Learning Chinese Chess',
    durationMinutes: 8,
    tags: ['openings', 'tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'StU57NGwfi4',
    title: 'Same Direction Cannon 101 | Chinese Chess Opening Strategies',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 11,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'BdICTRAn-z8',
    title: 'My Favourite Way of Studying Xiangqi | Chinese Chess Tutorial',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 40,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 't9qar8u6KIQ',
    title: 'Every Basic Kill in Xiangqi Explained',
    author: 'Chinese Chess Out Loud',
    durationMinutes: 234,
    tags: ['endgames', 'tactics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: '-DHY3xhB0aE',
    title:
      "European Grandmaster Joep Nabuurs' #1 Tip for Chess Players Trying to Improve at Xiangqi",
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 13,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: '7cX3IPO3lQk',
    title: "2023 Asian Games Xiangqi Men's Individual Final | Chinese Chess Game Commentary",
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 15,
    tags: ['games', 'strategy'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: '3nX_4GoSwLo',
    title:
      "1990 Chinese National Individual Xiangqi Championship Men's Final | Chinese Chess Game Commentary",
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 24,
    tags: ['games', 'strategy'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'ZFy-Elwscbo',
    title: 'Advanced Xiangqi Checkmate Strategies | Chinese Chess game tips for beginners',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 10,
    tags: ['tactics'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'MfwS9w0U47M',
    title: 'How to Play Xiangqi 象棋 (Chinese Chess) - in One Minute! - AncientChess.com',
    author: 'AncientChess',
    durationMinutes: 1,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'oU-QtZ4pcGI',
    title: 'Looking for a Better Move | Chinese Chess Tutorial',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 40,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'H-0jLSIMLvM',
    title: 'Xiangqi Chinese Chess Analysis - Breaking slowly into the position',
    author: 'XiChess',
    durationMinutes: 9,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'y-zY-16mlpM',
    title: 'Hu Rong Hua Best Xiangqi Match #2 - Learning Chinese Chess',
    author: 'Learning Chinese Chess',
    durationMinutes: 12,
    tags: ['games'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'xZEf0UZSvi0',
    title: 'Traditional Text Notation System | Chinese Chess Tutorial',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 14,
    tags: ['basics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'VMvry99QA-I',
    // Double space after the dash is verbatim from oembed (re-checked 2026-07-22).
    title: 'Hu Rong Hua Best Xiangqi Match #1 -  Learning Chinese Chess',
    author: 'Learning Chinese Chess',
    durationMinutes: 5,
    tags: ['games'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'JVEZtlgiKDs',
    title: 'How Westerners Can Start Xiangqi (Best English Resources) w/ Foolish Commander',
    author: 'Chinese Chess Out Loud',
    durationMinutes: 28,
    tags: ['culture', 'basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'gkD29aQW3Vw',
    title: 'The Four Types of Chinese Chess Players | Xiang Qi 101',
    author: 'Foolish Commander',
    durationMinutes: 22,
    tags: ['culture'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'W0gSVWceSuc',
    title: 'New Frontiers - Ancient Chinese games - Go and Chinese Chess 1/3',
    author: 'semedori',
    durationMinutes: 9,
    tags: ['culture'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'VpnbZU1z3Lg',
    title: 'Xiangqi Openings: Central Cannon',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 1,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: '-JcDYKAH26Q',
    title:
      'Xiangqi (Chinese Chess) Introduction: Part 1 Basic Introduction, Simple History, the Xiangqi Board',
    author: 'www.xqinenglish.com',
    durationMinutes: 13,
    tags: ['culture', 'basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'MZkYM-QQDlw',
    title: 'This Xiangqi Endgame Looks Like a Draw. It’s Not (Chinese Chess)',
    author: 'Hao to Xiangqi',
    durationMinutes: 6,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'IlPoqOnM02c',
    title: 'Xiangqi Checkmate Strategies: Double Chariot',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 1,
    tags: ['tactics', 'endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'fUa2AcXKAWc',
    title: 'Xiangqi opening: Why not capture the Soldiers immediately?',
    author: 'Xiangqi Chinese Chess',
    durationMinutes: 1,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'JPtQY8YZIro',
    title: 'Xiangqi Lesson 1 -  Rules and Strategy for Chinese Chess',
    author: 'Xiangqi for Chess Players',
    durationMinutes: 43,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'YH2RAJo6Z-4',
    title: 'Xiangqi Grand Master Profile Hu Ronghua with ENGLISH Subtitles',
    author: "Snail's Wild World of Xiangqi Chinese Chess",
    durationMinutes: 26,
    tags: ['culture', 'games'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'dmSDt1VQNfs',
    title: 'Xiangqi (Chinese Chess) Basic Introduction to Endgame Compositions',
    author: 'www.xqinenglish.com',
    durationMinutes: 27,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },
  {
    source: 'youtube',
    id: 'coleAbKpFIg',
    title: '[Chinese Chess + Xiangqi] Endgame: Two Pawns Checkmate the General',
    author: 'Gà Cờ Tướng',
    durationMinutes: 8,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-21',
  },
  {
    source: 'youtube',
    id: 'HNEvmd6MVy4',
    title: 'Win by Stalemate in Xiangqi (71)',
    author: 'Xiangqi for Chess Players',
    durationMinutes: 5,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-07-10',
  },

  // ── Chinese (Mandarin) ────────────────────────────────────────────────────
  // For /zh-hans and /zh-hant visitors, who until now got Chinese page chrome
  // over an all-English catalog. Curated to cover every topic tag rather than to
  // be exhaustive: the Chinese-language shelf is effectively bottomless, so the
  // bar here is a clear teaching frame and a channel with a track record, not
  // view count. `language` is 'zh' for both scripts (see VideoLanguage).
  {
    source: 'youtube',
    id: 'wf8mniSrafw',
    title: '【象棋合集】小朋友这都哪学的怪招，开局弃双炮！',
    author: '象棋小宝',
    durationMinutes: 37,
    tags: ['games', 'tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'hBljfkvvLxs',
    title: '教你下棋核心技巧，不用背棋谱，抢占这5个位置，基本就赢了一半',
    author: '吾爱象棋',
    durationMinutes: 18,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: '1TFC43cAkrg',
    title: '【象棋教學】中國象棋的必殺技：象棋殺棋方法｜Beginneros',
    author: '網上學習平台Beginneros',
    durationMinutes: 11,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'vE1TGi6QAWo',
    title:
      '【象棋教学】2分钟从零学象棋！初学者必看的影片！象棋vlog #7 Learn Chinese Chess in just 2 MINUTES!! Chinese Chess Vlog #7',
    author: 'KC Thien锦聪象棋',
    durationMinutes: 4,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'eGe52Bcp08g',
    title:
      '【象棋教学】象棋布局秘密！象棋开局前面三步走什么？象棋vlog #43 XiangQi / Chinese Chess Opening Technique and Secret Vlog#43',
    author: 'KC Thien锦聪象棋',
    durationMinutes: 15,
    tags: ['openings'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: '90vfBo4J3fc',
    title: '【七分钟学会中国象棋】中国象棋规则、棋子、基本技巧及马、象走法限制教学',
    author: 'Zenden Goh',
    durationMinutes: 7,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'f0TszcBeWWg',
    title:
      '象棋玩法|從零開始|快來跟著老師認識有趣的棋盤與棋子！孩子的象棋入門課第01堂（趙奕帆象棋教學）',
    author: '趙奕帆象棋教學',
    durationMinutes: 34,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'PReloKy7DqI',
    title:
      '象棋玩法|從零開始|快來跟著老師認識帥與車的走法吃法！孩子的象棋入門課第02堂（趙奕帆象棋教學）',
    author: '趙奕帆象棋教學',
    durationMinutes: 32,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'u0-YMk1ndqI',
    title: '胡榮華：象棋開局要領一',
    author: '雲淡風輕',
    durationMinutes: 57,
    tags: ['openings', 'strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: '42a3KZcXISs',
    title: '花钱难买的象棋高级教程，全是棋理，看完棋艺提升两个档次',
    author: '吾爱象棋',
    durationMinutes: 18,
    tags: ['strategy'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'e_8iAlhvtt0',
    title: '【象棋教學】象棋初學者必看：棋子基本走法、棋盤、棋譜記錄｜Beginneros',
    author: '網上學習平台Beginneros',
    durationMinutes: 10,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'eKSf61tnqhI',
    title: '中國象棋VS國際象棋：誰才是棋盤王者？Chinese Chess VS International Chess:Who wins?',
    author: 'MrYang楊家成',
    durationMinutes: 2,
    tags: ['culture', 'basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-28',
  },
  {
    source: 'youtube',
    id: 'Sw2NmD0KE2M',
    title: '象棋必修课：顺炮开局要领第1讲，牢记这些棋理，棋力暴涨',
    author: '吾爱象棋',
    durationMinutes: 24,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  // Master Zhang Qiang at a demonstration board, opening theory in Mandarin with
  // English subtitles (fan upload). Part 1 of each series; placed by hand as the
  // reference for an authentic lesson (docs-private/youtube/reference-examples.md).
  {
    source: 'youtube',
    id: 'T_klw-P7EW4',
    title: 'Xiangqi Openings Series 01 part 1',
    author: 'hk92jimmy',
    durationMinutes: 9,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-10-17',
  },
  {
    source: 'youtube',
    id: 'vYRGl811U2I',
    title: 'Xiangqi Openings Series 02 part 1',
    author: 'hk92jimmy',
    durationMinutes: 11,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-10-17',
  },
  {
    source: 'youtube',
    id: 'QZieZfhYHOM',
    title: 'Xiangqi Openings Series 03 part 1',
    author: 'hk92jimmy',
    durationMinutes: 17,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-10-17',
  },
  {
    source: 'youtube',
    id: 'ZHta2o0NOTw',
    title: '千古名局弃双车 象棋大师郭中基的代表作 太震撼了',
    author: '四郎讲棋',
    durationMinutes: 11,
    tags: ['games'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'Fc-nKojaoI8',
    title:
      '【象棋教学】长盛不衰的象棋布局开局！五九炮对屏风马平炮兑车！象棋vlog #44 XiangQi/ Chinese Chess Opening Technique and Secret Vlog#44',
    author: 'KC Thien锦聪象棋',
    durationMinutes: 30,
    tags: ['openings'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'ZxUA7c5xKWc',
    title: '象棋25大基本杀法，一条视频全覆盖！',
    author: '小斌说棋',
    durationMinutes: 17,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'hfKeNdcugRo',
    title: '【象棋教学合集】古代象棋高手，教你提高计算能力，打破常规思维走一步看三步棋',
    author: '象棋王小叨',
    durationMinutes: 62,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'Cc4Kl4e8-7I',
    title: '老梁看象：象棋的起源和江湖残局',
    author: '老梁',
    durationMinutes: 7,
    tags: ['culture'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'jGUT7ohrYIM',
    title: '史上子力最少的江湖残局《力敌万众》就一个車 诱惑力却惊人',
    author: '从宽象棋',
    durationMinutes: 4,
    tags: ['endgames', 'culture'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'DUv0OS1n1L4',
    title: '4、中国象棋入门快易精（4）实用残局',
    author: '雲淡風輕',
    durationMinutes: 60,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'C5E0pATutso',
    title: '车炮绝妙配合，主宰残局风云，下象棋尽显这般洒脱风范',
    author: '象棋酒馆',
    durationMinutes: 6,
    tags: ['endgames'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
  {
    source: 'youtube',
    id: 'UMmwd_bfmfg',
    title: '3、中国象棋入门快易精（3）实用残局基本杀法',
    author: '雲淡風輕',
    durationMinutes: 60,
    tags: ['endgames', 'tactics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-08-15',
  },
  {
    source: 'youtube',
    id: 'rxpizWyvYBQ',
    title: '精妙残局的佼佼者 旷世疑难杂症 讲解都19分钟 #象棋 #象棋残局',
    author: '悟空象棋',
    durationMinutes: 20,
    tags: ['endgames'],
    level: 'advanced',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-09-05',
  },
];

// First-party Mistboard videos (how-tos, game deep dives). Empty until the first
// one is produced; the render path is source-dispatched and unit-tested, so a new
// entry here shows up on /videos immediately with an internal link + its own
// thumbnail + a "Made by Mistboard" badge. Shape, for reference:
//   {
//     source: 'mistboard',
//     slug: 'fog-of-war-first-game',
//     url: '/video/fog-of-war-first-game',
//     thumbnailUrl: '/img/videos/fog-of-war-first-game.jpg',
//     title: 'Your first Fog of War game',
//     author: 'Mistboard',
//     tags: ['basics'],
//     level: 'intro',
//     variant: 'fog',
//     language: 'en',
//     addedAt: '2026-07-21',
//   }
const MISTBOARD_VIDEOS: readonly MistboardVideo[] = [];

/** Mistboard's own episodes. On YouTube (so the card and thumbnail derive the
 *  same way any YouTube entry does), flagged first-party so they lead the list.
 *  Titles are the exact oembed values, same rule as the curated entries. */
const MISTBOARD_CHANNEL_VIDEOS: readonly YoutubeVideo[] = [
  {
    source: 'youtube',
    id: 'aWxafeWsncQ',
    thumbnailUrl: '/video-thumbs/ep01-chess-players-guide-v2.png',
    title: 'Chinese Chess (Xiangqi) for Chess Players: All the Rules in 6 Minutes',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 6,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-08-18',
  },
];

/** Our puzzle Shorts (Elegant Pastime problems), oldest first. Each is entered
 *  when it is scheduled on YouTube, with its own 9:16 thumbnail and the
 *  `publishAt` YouTube will publish it at; the shelf shows it from then on. */
const MISTBOARD_SHORTS: readonly YoutubeVideo[] = [
  {
    source: 'youtube',
    id: 'Ga9OIOzhiNM',
    short: true,
    thumbnailUrl: '/video-thumbs/short-01-western-passes-v1.png',
    title: 'A 450-Year-Old Chinese Chess Puzzle: Give Up Both Chariots, Mate in Six Checks',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-10-17',
    publishAt: '2026-10-21T16:00:00Z',
  },
  {
    source: 'youtube',
    id: 'iHJtAa9C2OI',
    short: true,
    thumbnailUrl: '/video-thumbs/short-02-ram-hedge-v1.png',
    title: 'The Ram Butts the Hedge: A Chinese Chess Puzzle in Nine Checks',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-10-17',
    publishAt: '2026-10-24T16:00:00Z',
  },
  {
    source: 'youtube',
    id: 'YtXPkQbtgsc',
    short: true,
    thumbnailUrl: '/video-thumbs/short-03-war-bell-v1.png',
    title: 'Deftly Shaking the War Bell: Four Pieces Given Up in a Chinese Chess Mate',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-10-28',
    publishAt: '2026-10-29T02:35:00Z',
  },
  {
    source: 'youtube',
    id: 'sG3ydJcuQ8w',
    short: true,
    thumbnailUrl: '/video-thumbs/short-04-six-directions-v1.png',
    title: 'Released to the Six Directions: A Ming Dynasty Chinese Chess Mate in Five',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-11-01',
    publishAt: '2026-11-01T17:00:00Z',
  },
  {
    source: 'youtube',
    id: 'a-GkTjVzHpc',
    short: true,
    thumbnailUrl: '/video-thumbs/short-05-open-the-window-and-invite-the-moon-v1.png',
    title: 'Open the Window and Invite the Moon: A Chinese Chess Mate in Four Checks',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-11-05',
    publishAt: '2026-11-05T17:00:00Z',
  },
  {
    source: 'youtube',
    id: 'sxS_CqSsNh4',
    short: true,
    thumbnailUrl: '/video-thumbs/short-06-the-bold-commander-submits-v1.png',
    title: 'The Bold Commander Submits: A Chinese Chess Mate in Five Checks',
    author: 'Mistboard',
    firstParty: true,
    durationMinutes: 1,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'en',
    addedAt: '2026-11-07',
    publishAt: '2026-11-07T17:00:00Z',
  },
];

// First curation pass, 2026-11-05: read by hand from Bilibili's public search
// and each video's own page. Original uploads only (repost mark checked per
// video), no sanctioned player in the title or uploader, no engine install
// guides. Jieqi first, then xiangqi teaching.
const BILIBILI_VIDEOS: readonly BilibiliVideo[] = [
  {
    source: 'bilibili',
    bvid: 'BV1vQ4y1E7BC',
    title: '揭棋 保姆级教学（上篇）',
    author: '次元人柱力',
    durationMinutes: 20,
    tags: ['basics'],
    level: 'intro',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/0477323e5469bd90e4cf5a64088873c9bb2f7c45.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1iN4y1q7Rf',
    title: '揭棋 保姆级教学（中篇）',
    author: '次元人柱力',
    durationMinutes: 12,
    tags: ['basics'],
    level: 'intro',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/04dc9881e3999da9cb0d1d23a1e3a8ed049e5d4a.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1dmYmzhE6k',
    title: '揭棋玩法讲解',
    author: '波斯猫ABC',
    durationMinutes: 5,
    tags: ['basics'],
    level: 'intro',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/885a85bba103aa6797690b23d18fa2e790534953.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1VE411g7Hc',
    title: '揭棋开局全规律个人总结（新手入门必学）',
    author: '无规矩不成方源',
    durationMinutes: 68,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/f188ace7f508695c6f296cac3612a58b492dbf1f.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1Qs6YB1EfR',
    title: '[揭棋开局]边兵开局的常见应对技巧',
    author: '恬澈澄安',
    durationMinutes: 10,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i0.hdslb.com/bfs/archive/3eb4aa6f91dd62eb2b42d25800ef30a27b828cb7.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1z8w1z7ERj',
    title: '[揭棋开局]开局抢占河口的重要性',
    author: '恬澈澄安',
    durationMinutes: 4,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i0.hdslb.com/bfs/archive/9690d4679e913e97b5cdb583fa015e2557c6807d.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1f3ey6GE6h',
    title: '【揭棋】一套理论告诉你如何正确使用暗炮打暗马。',
    author: '金银铜绿水',
    durationMinutes: 15,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i0.hdslb.com/bfs/archive/fa1a9a4e971baf60c126a83249662209190526d5.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1nH4y1C7vx',
    title: '[揭棋]不走无意义之棋',
    author: '叶子Y小叶',
    durationMinutes: 8,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/1e88a1d68e41618de0f609a400594333d8bbb340.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV14zH8e5ERS',
    title: '揭棋里第三恶心的招数',
    author: '卞孝先',
    durationMinutes: 11,
    tags: ['tactics'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/5e800f8ebf113b1338df5223235d767ae887a1b8.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1qq7czZECi',
    title: '【揭棋】出完所有的暗子就立于不败之地',
    author: '叶子Y小叶',
    durationMinutes: 5,
    tags: ['strategy'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/0b08bfc203704f1fe58d94a34870796b39815ffd.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV16P9jYXEcq',
    title: '揭棋坚持炮打马开局',
    author: '改个好昵称',
    durationMinutes: 7,
    tags: ['openings', 'games'],
    level: 'intermediate',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/5fb8075003af1240b86e50df2f89e4c71fb34451.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1bNpJeDEXg',
    title: '【揭棋】有关单相擒王的残局',
    author: '金银铜绿水',
    durationMinutes: 10,
    tags: ['endgames'],
    level: 'advanced',
    variant: 'jieqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/cf03c17e845e6dcf41de839355366642166d95aa.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1da411S7Vf',
    title: '【中国象棋】零基础学棋 | 入门篇（全集）',
    author: '象棋研究者',
    durationMinutes: 241,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/934429fb05867c2a361cdc6909018272b7311d63.png@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1PN4zzqErY',
    title: '象棋入门 如何走子以及记录方法 零基础学象棋第一集',
    author: '板鸭象棋',
    durationMinutes: 41,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/918750e6a2c09bded1c3866f883bd18205beb118.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1NM4y137GJ',
    title: '【中国象棋】入门教程：棋子的基本走法',
    author: '祝尧讲棋',
    durationMinutes: 6,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/81f4bdd4949b93cab8eb9ba7fc43c60a25c83d71.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1AV4y147LA',
    title: '【中国象棋】初级篇 | 基础开局和基本杀法',
    author: '象棋研究者',
    durationMinutes: 596,
    tags: ['openings', 'tactics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i1.hdslb.com/bfs/archive/87c9afbed7c87ab7a83989c91823215d1f166793.png@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1dg411c7cj',
    title:
      '【兰天象棋•象棋初级教程】象棋基本杀法～铁门闩，象棋入门必备课程，国家象棋大师带你象棋入门。',
    author: '象棋大师张兰天',
    durationMinutes: 6,
    tags: ['tactics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/5e8cdd2d8fe66d95b6a01761dbd297594b0155a7.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1xp4y1V7sx',
    title: '面向纯小白 象棋规则新手教程',
    author: '黄桐树下黄桐过',
    durationMinutes: 5,
    tags: ['basics'],
    level: 'intro',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/823ed5975129243dfafe2690ee278b5426fe7838.jpg@672w_378h_1c.jpg',
  },
  {
    source: 'bilibili',
    bvid: 'BV1QrASzEExP',
    title: '中国象棋古谱天花板梅花谱全局谱 下象棋必学课程布局精髓教程',
    author: '不凡棋局',
    durationMinutes: 8,
    tags: ['openings'],
    level: 'intermediate',
    variant: 'xiangqi',
    language: 'zh',
    addedAt: '2026-11-05',
    thumbnailUrl:
      'https://i2.hdslb.com/bfs/archive/69a42a0f233234c2d7f1b1e7f2517a257ad9305e.jpg@672w_378h_1c.jpg',
  },
];

/** The curated catalogue: other people's videos, filtered and faceted by the
 *  page. Deliberately does NOT include our own episodes — they have their own
 *  shelf above it, and mixing them in would double-render every card and shift
 *  every count and facet the page derives from this list. */
export const VIDEOS: readonly VideoEntry[] = [
  ...YOUTUBE_VIDEOS,
  ...BILIBILI_VIDEOS,
  ...MISTBOARD_VIDEOS,
];

/** Whether /videos shows the "From Mistboard" shelf (our episodes, Shorts and
 *  the Subscribe link). Off since 2026-12-13: the channel's videos are not up to
 *  the catalogue's bar, so the page no longer promotes them. They stay public on
 *  YouTube. Turn it back on when the channel has videos worth leading with. */
export const OUR_CHANNEL_SHELF_ON = false;

/** Ours: the episodes, then the Shorts. Rendered above the catalogue, never
 *  inside it; the shelf splits them by `short`. */
export const FIRST_PARTY_VIDEOS: readonly VideoEntry[] = [
  ...MISTBOARD_CHANNEL_VIDEOS,
  ...MISTBOARD_SHORTS,
];

/** Whether a video is public at `now` (no `publishAt` means it always is). */
export function isVideoLive(video: VideoEntry, now: number = Date.now()): boolean {
  return video.publishAt === undefined || Date.parse(video.publishAt) <= now;
}

export const isShort = (video: VideoEntry): boolean =>
  video.source === 'youtube' && video.short === true;

/** Page-script display copy; the catalog retains the source's exact strings. */
export function videoDisplayCopy(
  video: Pick<VideoEntry, 'title' | 'author'>,
  locale: string,
): { title: string; author: string } {
  return {
    title: personNamesInText(video.title, locale),
    author: personNamesInText(video.author, locale),
  };
}
