import { promises as fs } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { type Color, GAME_SPECS } from '@mistboard/game';
import {
  analysisBoardRouteMeta,
  editorBoardRouteMeta,
  unreleasedAnalysisBoardRouteMeta,
} from './analysis-board-copy.js';
import { ARTICLE_META, articleIsIndexable, canonicalArticleBase } from './article-meta.js';
import {
  type ArticleSchedule,
  articleIsScheduledAhead,
  prerenderedIndexIsStale,
  readArticleSchedule,
} from './article-schedule.js';
import {
  boardLocale,
  botBoardPage,
  historicalBoardPage,
  profileBoardBody,
  puzzleBoardBody,
  puzzleHeading,
  puzzlePageSource,
} from './board-pages.js';
import { type BoardLocale, boardCopy, boardTimeClass } from './board-text-copy.js';
import { botPageMeta } from './bot-page-meta.js';
import { botsDirectoryBody } from './bots-page-body.js';
import { type BroadcastPage, liveBroadcastPage, parseBroadcastRoute } from './broadcast-pages.js';
import { type DataPageSources, dataRouteBody, dataRouteStructuredData } from './data-page-body.js';
import { forumExcerpt } from './forum-excerpt.js';
import { sendHtml } from './html-response.js';
import { SITEMAP_SLICE_MS, serialQueue, sliceYielder } from './loop-yield.js';
import { observeBackgroundJob } from './obs.js';
import { broadcastPageMeta } from './og-broadcast.js';
import { CORRESPONDENCE_OG_IMAGE_PATH } from './og-correspondence.js';
import {
  type TenantGameCardStore,
  type TenantGamePageMeta,
  tenantGamePageMeta,
  tenantGameRoutePage,
} from './og-game-tenant.js';
import { articleOgImageUrl, GAME_OG_IMAGE_VERSION, STUDY_OG_IMAGE_VERSION } from './og-image.js';
import {
  isPositionOgVariant,
  PAGELESS_POSITION_VARIANTS,
  POSITION_OG_IMAGE_VERSION,
  type PositionOgVariant,
  positionOgVariantLabel,
  publicPositionFen,
} from './og-position.js';
import { rivalryOgImagePath } from './og-rivalry.js';
import * as persistence from './persistence.js';
import type { BotProfilePage } from './persistence-bots.js';
import type { HistoricalXiangqiGameInput } from './persistence-historical-xiangqi.js';
import type { XiangqiPlayerRecord } from './persistence-xiangqi-players.js';
import { variantName } from './player-email.js';
import {
  cachedPlayers,
  livePlayerPage,
  type PlayerPage,
  playerSitemapEntries,
  playerSitemapVersions,
} from './player-pages.js';
import { practiceChapterPath } from './practice-chapter-redirect.js';
import { practiceRouteBody } from './practice-page-body.js';
import { puzzlePageMeta } from './puzzle-page-meta.js';
import { playerPuzzleCounts } from './puzzle-store.js';
import { isPublicRatingPool, visibleRatingTimeClasses } from './rating-buckets.js';
import { type PublicPuzzle, puzzleById } from './routes/puzzles.js';
import { loadPublicRivalryScore } from './routes/rivalry.js';
import { isNoFollowRoute, isNoindexRoute, withRequestQuery } from './server-policy.js';
import {
  type BroadcastRoundDate,
  broadcastSitemapEntries,
  listBroadcastRoundDates,
  listBroadcastTourVersions,
} from './sitemap-broadcasts.js';
import {
  localeAlternates,
  SITEMAP_STATIC_ROUTES,
  type SitemapEntry,
  sitemapContract,
  sitemapPathIsTracked,
  sitemapXml,
} from './sitemap-content.js';
import {
  archiveSitemapEntries,
  bodyMeetsSitemapFloor,
  serverBodyDates,
} from './sitemap-records.js';
import { studyMeetsSitemapFloor } from './sitemap-studies.js';
import {
  SITEMAP_RECHECK_MS,
  type SitemapVerdictCache,
  sitemapVerdictCache,
} from './sitemap-verdicts.js';
import { staleWhileRevalidate } from './stale-while-revalidate.js';
import { jsonLdScripts, pathBreadcrumbLd, studyBreadcrumbLd } from './structured-data.js';
import { studyHiddenFromCrawlers } from './study-admin-only.js';
import {
  chapterPageMeta,
  renderStudyBody,
  renderStudyIndexBody,
  STUDY_INDEX_PAGES,
  studyPageMeta,
} from './study-page-body.js';

export { ARTICLE_META, canonicalArticleBase, SITEMAP_STATIC_ROUTES };

export type PageMeta = {
  title: string;
  description: string;
  url: string;
  imageUrl?: string; // omit to keep the default OG image from index.html
};

// Per-route title/description for SPA shell routes. Without these, every client
// route serves index.html's generic homepage <title>, so /learn/xiangqi,
// /analysis and /puzzles are byte-identical to a crawler and read as duplicates
// of one another. Keyed by exact pathname; a route absent here keeps the default
// homepage meta. Only list a route in SITEMAP_STATIC_ROUTES once it has an entry
// here, or the sitemap advertises a set of identical shells.
type SpaRouteMeta = {
  title: string;
  description: string;
  /** Sets <html lang> on the served shell. Omit for English routes. */
  htmlLang?: string;
  /** The unprefixed path shared by this route's locale variants (e.g.
   *  '/videos'). Present on all three, it emits hreflang alternates so the set
   *  reads as one page in three languages rather than three near-duplicates
   *  competing with each other. */
  localeGroup?: string;
  /** An alias route's canonical target (bare /analysis names
   *  /analysis/xiangqi). Only on routes outside a locale group, which name
   *  themselves. */
  canonicalPath?: string;
  /** Path + query of the route's own share card (no host). Omit to keep the
   *  site card from index.html. */
  imagePath?: string;
};

const XIANGQI_ANALYSIS_EN = {
  title: 'Xiangqi Analysis Board | Mistboard',
  description:
    'Analyse xiangqi (Chinese chess) positions with a free engine. Import moves or a FEN, branch variations, review any game. Mistboard variants supported too.',
};

const XIANGQI_EDITOR_EN = {
  title: 'Xiangqi Board Editor | Mistboard',
  description:
    'Set up any xiangqi (Chinese chess) position by hand, get its FEN, and send it to the free analysis board. Mistboard variants supported too.',
};

export const SPA_ROUTE_META: Record<string, SpaRouteMeta> = {
  '/play': {
    title: 'Play Chinese Chess (Xiangqi) and Variants | Mistboard',
    description:
      'Play xiangqi (Chinese chess) and its variants online. Challenge a friend, find an opponent, or play against the computer. Free, in your browser.',
  },
  // Public practice tool: preview the tool, never the URL's position or hints.
  '/practice/position': {
    title: 'Play Out a Xiangqi Position | Mistboard',
    description:
      'Practise a xiangqi (Chinese chess) position against the engine. Set up a position in the board editor, then play it out to practise winning or holding a draw.',
  },
  '/videos': {
    title: 'Xiangqi Video Library | Mistboard',
    description:
      'Curated xiangqi (Chinese chess) videos in English and Chinese: rules, openings, tactics, endgames and commented games. Search by title or author, or by topic.',
    localeGroup: '/videos',
  },
  '/zh-hans/videos': {
    title: '象棋视频库：规则、开局与残局 | Mistboard',
    description:
      '象棋视频库：精心挑选的中文与英文象棋（中国象棋）教学视频，涵盖规则、开局、战术、残局和名局讲解。可以按标题或作者搜索，也可以按主题筛选，从刚学走法的入门到进阶提高，都能找到合适的视频，都可以免费观看。',
    htmlLang: 'zh-Hans',
    localeGroup: '/videos',
  },
  '/zh-hant/videos': {
    title: '象棋影片庫：規則、開局與殘局 | Mistboard',
    description:
      '象棋影片庫：精心挑選的中文與英文象棋（中國象棋）教學影片，涵蓋規則、開局、戰術、殘局和名局講解。可以按標題或作者搜尋，也可以按主題篩選，從剛學走法的入門到進階提升，都能找到合適的影片，都可以免費觀看。',
    htmlLang: 'zh-Hant',
    localeGroup: '/videos',
  },
  // The broadcast index in three languages (#1314). With the archive loaded,
  // broadcast-pages.ts writes the same head with the live event count.
  '/broadcast/xiangqi': {
    title: 'Xiangqi broadcasts · Live tournaments in English | Mistboard',
    description:
      'Xiangqi (Chinese chess) tournaments relayed in English, each with its rounds, pairings and results, and every game to replay with an engine eval.',
    localeGroup: '/broadcast/xiangqi',
  },
  '/zh-hans/broadcast/xiangqi': {
    title: '象棋赛事直播 · 赛程、对阵与赛果 | Mistboard',
    description:
      '象棋赛事直播：象棋（中国象棋）重要赛事的轮次、对阵和赛果，正在进行的对局实时更新。每盘棋都可以在 Mistboard 在线复盘，并附引擎评估与棋手资料。免费观看，无需注册账号，赛后也能随时回看每一盘。',
    htmlLang: 'zh-Hans',
    localeGroup: '/broadcast/xiangqi',
  },
  '/zh-hant/broadcast/xiangqi': {
    title: '象棋賽事直播 · 賽程、對陣與賽果 | Mistboard',
    description:
      '象棋賽事轉播：象棋（中國象棋）重要賽事的輪次、對陣和賽果，進行中的對局即時更新。每盤棋都可以在 Mistboard 線上複盤，並附上引擎評估與棋手資料。免費觀看，不必註冊帳號，賽後也能隨時回看每一盤。',
    htmlLang: 'zh-Hant',
    localeGroup: '/broadcast/xiangqi',
  },
  // The player index in three languages (#1314). With the archive loaded,
  // player-pages.ts writes the same head with the live player count; these
  // carry it when there is no archive to read (in-memory dev).
  '/players': {
    title: 'Xiangqi players · CXA points and games · Mistboard',
    description:
      'The top xiangqi (Chinese chess) players in English and Chinese, with their current CXA tournament points, their teams, and every game of theirs in the Mistboard archive with an engine eval.',
    localeGroup: '/players',
  },
  '/zh-hans/players': {
    title: '象棋棋手 · 象协竞赛积分与对局 | Mistboard',
    description:
      '顶尖象棋棋手名录：每位棋手的中国象协竞赛积分、所属队伍，以及 Mistboard 对局库中的全部对局，每盘都附引擎评估，可以在线复盘。每位棋手一个页面，中英文名字都能查到，可以免费浏览，无需注册账号。',
    htmlLang: 'zh-Hans',
    localeGroup: '/players',
  },
  '/zh-hant/players': {
    title: '象棋棋手 · 象協競賽積分與對局 | Mistboard',
    description:
      '頂尖象棋棋手名錄：每位棋手的中國象協競賽積分、所屬隊伍，以及 Mistboard 對局庫中的全部對局，每盤都附引擎評估，可以線上複盤。每位棋手一個頁面，中英文名字都查得到，可以免費瀏覽，不必註冊帳號。',
    htmlLang: 'zh-Hant',
    localeGroup: '/players',
  },
  // The ten routes below were advertised in the sitemap while serving the
  // homepage title and description, which the note above forbids. Each
  // description is drawn from the page's own copy rather than written fresh,
  // so a search result cannot promise something the page does not say.
  // The page for "play xiangqi against the computer" (象棋人机对战, 25K Bing
  // impressions a quarter on 象棋ai alone, 2026-09-20 demand read). It served
  // the homepage title until 2026-09-25, and had no Chinese URL.
  '/bots': {
    title: 'Play Xiangqi Against the Computer · 8 Levels and Pikafish | Mistboard',
    description:
      'Play Chinese chess (xiangqi) against the computer: eight levels from beginner to strong, with Pikafish at the top. Free, in the browser, no account needed.',
    localeGroup: '/bots',
  },
  '/zh-hans/bots': {
    title: '象棋人机对战 · 八个等级与皮卡鱼 | Mistboard',
    description:
      '象棋人机对战：在浏览器里免费和电脑下中国象棋，八个难度等级从入门一直到很强，最高一级的对手是皮卡鱼。新手可以从最低级练起，高手可以挑战全力的皮卡鱼。无需下载，也无需注册账号，打开网页就能马上开始下棋。',
    htmlLang: 'zh-Hans',
    localeGroup: '/bots',
  },
  '/zh-hant/bots': {
    title: '象棋人機對戰 · 八個等級與皮卡魚 | Mistboard',
    description:
      '象棋人機對戰：在瀏覽器裡免費和電腦下中國象棋，八個難度等級從入門一路到很強，最高一級的對手是皮卡魚。新手可以從最低級練起，高手可以挑戰全力的皮卡魚。不用下載，也不必註冊帳號，打開網頁就能馬上開始下棋。',
    htmlLang: 'zh-Hant',
    localeGroup: '/bots',
  },
  '/zh-hans/about': {
    title: '关于 Mistboard | Mistboard',
    description:
      '关于 Mistboard：一个免费、开源、无广告的中国象棋对弈与学习网站，支持英文、简体中文和繁体中文。这里可以下象棋、揭棋、暗棋等棋类，也能学棋和观看赛事直播。我们希望通过象棋与世界经典策略游戏，让不同文化背景的人走到一起。',
    htmlLang: 'zh-Hans',
    localeGroup: '/about',
  },
  '/zh-hant/about': {
    title: '關於 Mistboard | Mistboard',
    description:
      '關於 Mistboard：一個免費、開源、無廣告的象棋對弈與學習網站，支援英文、簡體中文和繁體中文。這裡可以下象棋、揭棋、暗棋等棋類，也能學棋和觀看賽事轉播。我們希望透過象棋與世界經典策略遊戲，連結不同文化背景的人。',
    htmlLang: 'zh-Hant',
    localeGroup: '/about',
  },
  '/about': {
    localeGroup: '/about',
    title: 'About Mistboard | Chinese Chess for Every Player',
    description:
      "Bringing people together across cultures through Chinese chess and the world's classic strategy games. Free, open-source play, study and broadcasts.",
  },
  '/zh-hans/faq': {
    title: '常见问题：对弈、账号与计分 | Mistboard',
    description:
      'Mistboard 常见问题：网站提供哪些棋类，怎样和电脑或朋友下象棋，是否需要下载或注册账号，计分对局与防作弊如何运作，以及棋谱库里的对局来自哪里。第一次来这里下棋之前，可以先在本页找到这些问题的答案。',
    htmlLang: 'zh-Hans',
    localeGroup: '/faq',
  },
  '/zh-hant/faq': {
    title: '常見問題：對弈、帳號與計分 | Mistboard',
    description:
      'Mistboard 常見問題：網站提供哪些棋類，怎樣和電腦或朋友下象棋，是否需要下載或註冊帳號，積分對局與防作弊如何運作，以及棋譜庫裡的對局來自哪裡。第一次來這裡下棋之前，可以先在本頁找到這些問題的答案。',
    htmlLang: 'zh-Hant',
    localeGroup: '/faq',
  },
  '/faq': {
    localeGroup: '/faq',
    title: 'Frequently Asked Questions | Mistboard',
    description:
      'Which games are hosted, whether you need an account, how rated play and cheat prevention work, and where the game library comes from.',
  },
  '/developers': {
    title: 'Developers: Embeds and API | Mistboard',
    description:
      'Embed a xiangqi board with engine annotations in your own page. A public study chapter runs in an iframe with no API key, and Mistboard is an oEmbed provider.',
  },
  '/api-docs': {
    title: 'Public Read API Reference | Mistboard',
    description:
      'The public read API behind mistboard.com: games, watch feeds, puzzles, studies, ratings, the xiangqi opening explorer and the forum, as an OpenAPI 3.1 document.',
  },
  '/forum': {
    title: 'Community Forum | Mistboard',
    description:
      'The Mistboard community forum: talk about xiangqi and the other games, post a game for analysis, give feedback on the site, or chat about anything else.',
  },
  '/forum/etiquette': {
    title: 'Forum etiquette · Mistboard',
    description:
      'A clear title, the right category, readable boards, no spam and respect for other players: guidelines for posting on the Mistboard forum.',
  },
  '/coach': {
    title: 'Xiangqi Coaches | Mistboard',
    description:
      'Find a verified xiangqi or chess coach, or help shape teaching on Mistboard. Share interactive studies and work with us on what your students need.',
  },
  '/streamer': {
    title: 'Xiangqi Streamers | Mistboard',
    description:
      'Stream xiangqi or its variants with Mistboard. Bring an idea, prepare games and studies, and work directly with us as our tools for creators develop.',
  },
  '/player': {
    title: 'Xiangqi Leaderboard | Mistboard',
    description:
      'The highest rated players on Mistboard, by game and time control. Rated games are played between signed-in accounts in xiangqi, jieqi, banqi, Jungle and more.',
  },
  '/player/rating-stats': {
    title: 'Rating Distribution | Mistboard',
    description:
      'How Mistboard ratings are spread across each rated game, with player counts and averages. Ratings use Glicko-2 and count rated games between signed-in players.',
  },
  '/patron': {
    title: 'Become a Patron | Mistboard',
    description:
      'Mistboard is independent and ad-free. Core play and learning stay free. Patron is an optional monthly subscription with a profile badge.',
  },
  '/zh-hans/source': {
    title: '开放源代码与第三方组件 | Mistboard',
    description:
      'Mistboard 是一个独立的开源策略游戏项目。源代码以 AGPL-3.0-or-later 发布。托管服务与 lichess、chess.com 或任何其他棋类平台无关联。',
    htmlLang: 'zh-Hans',
    localeGroup: '/source',
  },
  '/zh-hant/source': {
    title: '開放原始碼與第三方元件 | Mistboard',
    description:
      'Mistboard 是一個獨立的開源策略遊戲專案。原始碼以 AGPL-3.0-or-later 發布。託管服務與 lichess、chess.com 或任何其他棋類平台無關。',
    htmlLang: 'zh-Hant',
    localeGroup: '/source',
  },
  '/source': {
    localeGroup: '/source',
    title: 'Open Source Code | Mistboard',
    description:
      'Mistboard is an independent open-source project, published under AGPL-3.0-or-later. Browse the repository and the license.',
  },
  '/zh-hans/contribute': {
    title: '参与贡献：玩家、教师与开发者 | Mistboard',
    description:
      '参与 Mistboard：这是一个免费、开源的象棋网站，玩家、教师、翻译者、游戏创作者和引擎作者都可以参与贡献。从一件你在意、想改进的事开始：下棋并反馈问题、审阅中文翻译、制作教学内容，或提交代码与引擎。',
    htmlLang: 'zh-Hans',
    localeGroup: '/contribute',
  },
  '/zh-hant/contribute': {
    title: '參與貢獻：玩家、教師與開發者 | Mistboard',
    description:
      '參與 Mistboard：這是一個免費、開源的象棋網站，玩家、教師、譯者、遊戲創作者和引擎作者都可以參與貢獻。從一件你在意、想改進的事開始：下棋並回報問題、審閱中文翻譯、製作教學內容，或提交程式碼與引擎。',
    htmlLang: 'zh-Hant',
    localeGroup: '/contribute',
  },
  '/contribute': {
    localeGroup: '/contribute',
    title: 'How to Contribute | Mistboard',
    description:
      'Ways to contribute to Mistboard as a player, teacher, translator, game creator or engine author, and where each one starts.',
  },
  // In-person xiangqi for Greater Seattle, starting in Bellevue; Mistboard hosts
  // its page, and washingtonxiangqi.org and .com forward here (2026-10-23).
  // Nothing is running yet, so the copy says so (private issue 19, 2026-11-03).
  '/washington-xiangqi': {
    title: 'Washington Xiangqi: Chinese chess in Greater Seattle',
    description:
      'In-person xiangqi, Chinese chess, for Greater Seattle, with meetups forming in Bellevue. Every level is welcome. Write in to play, learn, host or help organize.',
    localeGroup: '/washington-xiangqi',
  },
  '/zh-hans/washington-xiangqi': {
    title: '华州象棋 Washington Xiangqi：大西雅图地区的象棋',
    description:
      '华州象棋：大西雅图地区的线下象棋（中国象棋）聚会，目前正在贝尔维尤筹备。欢迎各种水平的棋友，无论是多年老手还是刚学走法的新手。想来下棋、学棋，或者愿意提供场地、协助组织活动，也都欢迎写信联系华州象棋。',
    htmlLang: 'zh-Hans',
    localeGroup: '/washington-xiangqi',
  },
  '/zh-hant/washington-xiangqi': {
    title: '華州象棋 Washington Xiangqi：大西雅圖地區的象棋',
    description:
      '華州象棋：大西雅圖地區的實體象棋（中國象棋）聚會，目前正在貝爾維尤籌備。歡迎各種程度的棋友，無論是多年老手還是剛學走法的新手。想來下棋、學棋，或是願意提供場地、協助籌辦活動，也都歡迎來信聯繫華州象棋。',
    htmlLang: 'zh-Hant',
    localeGroup: '/washington-xiangqi',
  },
  '/zh-hans/creators': {
    title: '与我们合作：创作者与棋手 | Mistboard',
    description:
      '与 Mistboard 合作：我们把象棋对弈和研究与赛事直播、原创游戏和引擎挑战赛连接起来，跨越语言，在线上和线下与棋手、教师、创作者及赛事主办方合作。网站免费、开源、无广告。页面说明合作方式和联系渠道。',
    htmlLang: 'zh-Hans',
    localeGroup: '/creators',
  },
  '/zh-hant/creators': {
    title: '與我們合作：創作者與棋手 | Mistboard',
    description:
      '與 Mistboard 合作：我們把象棋對弈和研究與賽事轉播、原創遊戲和引擎挑戰賽連結起來，跨越語言，在線上和線下與棋手、教師、創作者及賽事主辦單位合作。網站免費、開源、無廣告。頁面說明合作方式和聯絡管道。',
    htmlLang: 'zh-Hant',
    localeGroup: '/creators',
  },
  '/creators': {
    localeGroup: '/creators',
    title: 'Work With Us: Creators and Players | Mistboard',
    description:
      'Work with Mistboard on teaching, broadcasts, original games and engine challenges across languages, and how to get in touch.',
  },
  // One reigning champion engine per game, moved from
  // brianhliou.com/challenges/ (and its zh copies) on 2026-10-07; /challenges
  // 301s here. Locale-prefixed like /bots.
  '/champions': {
    title: 'Engine Champions | Mistboard',
    description:
      'The reigning champion engine for jieqi, banqi, Jungle Chess and Flip Jungle: the strongest bot on Mistboard, the title history, and how any engine can challenge for the title in a public match.',
    localeGroup: '/champions',
  },
  '/zh-hans/champions': {
    title: '引擎冠军与挑战赛 | Mistboard',
    description:
      '引擎冠军与挑战赛：揭棋、暗棋、斗兽棋、翻翻兽棋等棋类的现任冠军引擎，也就是 Mistboard 上最强的电脑。页面列出头衔历史，并说明任何引擎作者如何通过公开对抗赛挑战头衔。你也可以免费和冠军引擎对弈。',
    htmlLang: 'zh-Hans',
    localeGroup: '/champions',
  },
  '/zh-hant/champions': {
    title: '引擎冠軍與挑戰賽 | Mistboard',
    description:
      '引擎冠軍與挑戰賽：揭棋、暗棋、鬥獸棋、翻翻獸棋等棋類的現任冠軍引擎，也就是 Mistboard 上最強的電腦。頁面列出頭銜歷史，並說明任何引擎作者如何透過公開對抗賽挑戰頭銜。你也可以免費和冠軍引擎對弈。',
    htmlLang: 'zh-Hant',
    localeGroup: '/champions',
  },
  '/changelog': {
    title: 'Changelog: Every Change, Month by Month | Mistboard',
    description:
      'Every change to mistboard.com, month by month, newest first: playing, learning, watching, community, the site, removals and fixes, each linking its commit.',
  },
  '/learn/xiangqi': {
    title: 'Learn Chinese Chess (Xiangqi) | Mistboard',
    description:
      'A free interactive xiangqi course in English. Learn the pieces, the rules, and core tactics by playing them.',
    localeGroup: '/learn/xiangqi',
  },
  // The course ships in all three interface locales; before 2026-09-22 only the
  // English URL was routable, so the Chinese course had no indexable address.
  '/zh-hans/learn/xiangqi': {
    title: '学下象棋：免费互动入门课程 | Mistboard',
    description:
      '学下象棋：免费的互动入门课程，边下边学。从七种棋子的走法和摆棋开始，再学吃子、保护、将军、应将、将死、困毙和长将等规则与基本战术。每一课都在棋盘上动手练习，学完马上就能和电脑对弈，无需注册账号，适合完全零基础的新手。',
    htmlLang: 'zh-Hans',
    localeGroup: '/learn/xiangqi',
  },
  '/zh-hant/learn/xiangqi': {
    title: '學下象棋：免費互動入門課程 | Mistboard',
    description:
      '學下象棋：免費的互動入門課程，邊下邊學。從七種棋子的走法和擺棋開始，再學吃子、保護、將軍、應將、將死、困斃和長將等規則與基本戰術。每一課都在棋盤上動手練習，學完馬上就能和電腦對弈，不必註冊帳號，適合完全零基礎的新手。',
    htmlLang: 'zh-Hant',
    localeGroup: '/learn/xiangqi',
  },
  // The xiangqi analysis board and editor, in three languages (象棋AI and
  // 摆残局 are Chinese search terms; until 2026-10-15 both pages had one English
  // URL). /analysis/xiangqi is the page the nav links; bare /analysis opens
  // the same board and names it as canonical rather than competing with it.
  '/analysis': { ...XIANGQI_ANALYSIS_EN, canonicalPath: '/analysis/xiangqi' },
  '/analysis/xiangqi': { ...XIANGQI_ANALYSIS_EN, localeGroup: '/analysis/xiangqi' },
  '/zh-hans/analysis/xiangqi': {
    title: '象棋AI在线分析 · 皮卡鱼引擎免费分析棋盘 | Mistboard',
    description:
      '免费的象棋AI在线分析棋盘：在浏览器里用皮卡鱼引擎分析任意中国象棋局面，看评分和最佳着法。可以粘贴棋谱或 FEN 导入，摆出变着分支，复盘任何一盘对局，再用链接分享局面。也支持 Mistboard 上的象棋变体。无需下载，无需注册。',
    htmlLang: 'zh-Hans',
    localeGroup: '/analysis/xiangqi',
  },
  '/zh-hant/analysis/xiangqi': {
    title: '象棋AI線上分析 · 皮卡魚引擎免費分析棋盤 | Mistboard',
    description:
      '免費的象棋AI線上分析棋盤：在瀏覽器裡用皮卡魚引擎分析任意象棋局面，看評分和最佳著法。可以貼上棋譜或 FEN 匯入，擺出變著分支，複盤任何一盤對局，再用連結分享局面。也支援 Mistboard 上的象棋變體。不用下載，免註冊。',
    htmlLang: 'zh-Hant',
    localeGroup: '/analysis/xiangqi',
  },
  // Every other launched board, in the same three languages, generated from
  // the launched list so a gated or retired board gets no zh URL.
  ...analysisBoardRouteMeta(),
  '/editor': { ...XIANGQI_EDITOR_EN, canonicalPath: '/editor/xiangqi' },
  '/editor/xiangqi': { ...XIANGQI_EDITOR_EN, localeGroup: '/editor/xiangqi' },
  '/zh-hans/editor/xiangqi': {
    title: '象棋摆残局 · 免费棋盘编辑器 | Mistboard',
    description:
      '象棋摆残局：在免费的棋盘编辑器里摆出任意中国象棋局面或残局，逐个放置棋子，设定走棋方，实时得到局面的 FEN。再一键送到分析棋盘让皮卡鱼引擎分析，或从这个局面开始和电脑对练。也支持象棋变体，无需注册。',
    htmlLang: 'zh-Hans',
    localeGroup: '/editor/xiangqi',
  },
  '/zh-hant/editor/xiangqi': {
    title: '象棋擺殘局 · 免費棋盤編輯器 | Mistboard',
    description:
      '象棋擺殘局：在免費的棋盤編輯器裡擺出任意中國象棋局面或殘局，逐個放置棋子，設定走棋方，即時得到局面的 FEN。再一鍵送到分析棋盤讓皮卡魚引擎分析，或從這個局面開始和電腦對練。也支援象棋變體，不必註冊帳號。',
    htmlLang: 'zh-Hant',
    localeGroup: '/editor/xiangqi',
  },
  // Every other launched board's editor, generated like the analysis boards.
  ...editorBoardRouteMeta(),
  '/puzzles': {
    title: 'Xiangqi Puzzles | Mistboard',
    description:
      'Free xiangqi (Chinese chess) puzzles drawn from real games, with puzzles for Mistboard variants alongside.',
  },
  // A signed-in player's own results, noindex (isNoindexRoute). It served the
  // homepage's title and description until #1440.
  '/puzzles/dashboard': {
    title: 'Puzzle Dashboard: Your Xiangqi Puzzle Results | Mistboard',
    description:
      'Your Mistboard puzzle results over the last 1 to 90 days: how many puzzles you played, the share you solved, your performance rating, and the misses waiting to be replayed.',
  },
  '/practice': {
    title: 'Xiangqi Practice | Mistboard',
    description:
      'Practise xiangqi (Chinese chess) endgames against the engine: each position sets a goal, the engine defends, and it tells you when the win has slipped.',
    localeGroup: '/practice',
  },
  '/zh-hans/practice': {
    title: '象棋残局练习：与电脑对练 | Mistboard',
    description:
      '象棋残局练习：和电脑对练中国象棋残局。每个局面都设定一个目标，比如将死对方或守和若干回合，电脑负责防守，一旦你把胜势丢掉，它会马上提示你。从基本残局练起，直接在浏览器里免费练习，无需注册账号，随时都能开始。',
    htmlLang: 'zh-Hans',
    localeGroup: '/practice',
  },
  '/zh-hant/practice': {
    title: '象棋殘局練習：與電腦對練 | Mistboard',
    description:
      '象棋殘局練習：和電腦對練象棋殘局。每個局面都設定一個目標，比如將死對方或守和若干回合，電腦負責防守，一旦你把勝勢丟掉，它會馬上提醒你。從基本殘局練起，直接在瀏覽器裡免費練習，不必註冊帳號，隨時都能開始。',
    htmlLang: 'zh-Hant',
    localeGroup: '/practice',
  },
  // The study list in three languages; the zh lists were added 2026-10-17
  // (each study already had its /zh-hans/study/:id page, but no list linked them).
  '/study': {
    title: 'Xiangqi Studies | Mistboard',
    description:
      'Browse public xiangqi (Chinese chess) studies: annotated games, classical endgame compositions, and opening lines on an interactive board.',
    localeGroup: '/study',
  },
  '/zh-hans/study': {
    title: '象棋研习：带注解对局与古典排局 | Mistboard',
    description:
      '象棋研习：浏览公开的象棋（中国象棋）及其变体研习，包括带注解的对局、古典残局排局、开局变着和各种题目。全部在可以操作的互动棋盘上呈现，附完整着法与评注，可以一步一步回放。所有研习都可以免费浏览，无需注册账号。',
    htmlLang: 'zh-Hans',
    localeGroup: '/study',
  },
  '/zh-hant/study': {
    title: '象棋研習：帶註解對局與古典排局 | Mistboard',
    description:
      '象棋研習：瀏覽公開的象棋（中國象棋）及其變體研習，包括帶註解的對局、古典殘局排局、開局變著和各種題目。全部在可以操作的互動棋盤上呈現，附完整著法與評註，可以一步一步重播。所有研習都可以免費瀏覽，不必註冊帳號。',
    htmlLang: 'zh-Hant',
    localeGroup: '/study',
  },
  '/feed': {
    title: 'Updates and Announcements | Mistboard',
    description:
      'Every Mistboard release, article, and status update, newest first: new variants, engine work, and changes to the site.',
  },
  '/games': {
    title: 'Current Games | Mistboard',
    description:
      'Every xiangqi (Chinese chess) and variant game in progress on Mistboard right now: live games with clocks, and correspondence games waiting on a move.',
  },
  // The house correspondence offer (#1058). The page stays noindex; this head
  // and its own card (#1357, og-correspondence.ts) are what a shared link
  // previews instead of the site's default card.
  '/correspondence': {
    title: 'Play Brian H. Liou by Correspondence | Mistboard',
    description:
      'Play a casual correspondence game against Brian H. Liou at 3 days per move: xiangqi (Chinese chess) or a variant. Pick a game and a side, and it starts right away.',
    imagePath: CORRESPONDENCE_OG_IMAGE_PATH,
    localeGroup: '/correspondence',
  },
  // #1359: the same page in Chinese; noindex like the English one.
  '/zh-hans/correspondence': {
    title: '与 Brian H. Liou 下通信对局 | Mistboard',
    description:
      '与 Brian H. Liou 下一盘休闲通信对局，每步 3 天：可以下象棋（中国象棋）或其变体。他是真人，不是机器人。选择游戏和执子方，对局立即开始，不必一次下完，每一步都有充裕的时间思考。免费，不计等级分。',
    imagePath: CORRESPONDENCE_OG_IMAGE_PATH,
    htmlLang: 'zh-Hans',
    localeGroup: '/correspondence',
  },
  '/zh-hant/correspondence': {
    title: '與 Brian H. Liou 下通信對局 | Mistboard',
    description:
      '與 Brian H. Liou 下一盤休閒通信對局，每步 3 天：可以下象棋（中國象棋）或其變體。他是真人，不是機器人。選擇遊戲和執子方，對局立即開始，不必一次下完，每一步都有充裕的時間思考。免費，不計等級分。',
    imagePath: CORRESPONDENCE_OG_IMAGE_PATH,
    htmlLang: 'zh-Hant',
    localeGroup: '/correspondence',
  },
  '/games/search': {
    // Unfiltered, this route lists the most recently finished games across
    // every lane, so it is a live content page rather than a search form. That
    // is what makes it worth indexing at all.
    title: 'Xiangqi Game Database | Mistboard',
    description:
      'Search and browse xiangqi (Chinese chess) and variant games: tournament archives, live broadcasts, engine matches, and games played on Mistboard. Filter by variant, player, event, result, date, or length.',
  },
  '/data': {
    title: 'Game Data Downloads | Mistboard',
    description:
      'Download every finished game played on Mistboard, one file per variant per month, as JSON lines and PGN under CC BY 4.0: xiangqi, Fog Chess, Jungle and more, plus engine match collections.',
  },
  '/zh-hans/data/about': {
    title: '关于棋谱数据：格式与使用许可 | Mistboard',
    description:
      'Mistboard 每月对局数据说明：逐项介绍 JSONL 和 PGN 文件的字段格式、CC BY 4.0 许可与署名方式、包含和排除哪些对局，以及迷雾和暗子信息如何记录。对局数据可以免费下载，用于研究或训练引擎。',
    htmlLang: 'zh-Hans',
    localeGroup: '/data/about',
  },
  '/zh-hant/data/about': {
    title: '關於棋譜資料：格式與使用授權 | Mistboard',
    description:
      'Mistboard 每月對局資料說明：逐項介紹 JSONL 和 PGN 檔案的欄位格式、CC BY 4.0 授權與署名方式、包含和排除哪些對局，以及迷霧和暗子資訊如何記錄。對局資料可以免費下載，用於研究或訓練引擎。',
    htmlLang: 'zh-Hant',
    localeGroup: '/data/about',
  },
  '/data/about': {
    localeGroup: '/data/about',
    title: 'About the Game Data | Mistboard',
    description:
      'What the Mistboard monthly game files hold: the JSONL and PGN formats field by field, the CC BY 4.0 license, which games are included, and how fog and face-down pieces appear.',
  },
  '/import': {
    title: 'Import a Xiangqi Game | Mistboard',
    description:
      'Paste a xiangqi (Chinese chess) game and get a browsable board with free engine analysis. Reads PGN, WXF, Chinese notation, ICCS coordinates, and dpxq records.',
  },
  '/stats': {
    title: 'Site Statistics | Mistboard',
    description:
      'Live statistics for Mistboard: total xiangqi and variant games played, activity over time, and a breakdown by variant and game type.',
  },
  // Linked from every page's footer or nav, and each served the homepage title
  // and description until 2026-10-24, so Bing read them as duplicates of '/'.
  // Terms and privacy share locale groups; utility pages keep their bare canonical.
  '/zh-hans/terms': {
    title: '使用条款：对弈、计分与公平竞赛 | Mistboard',
    description:
      'Mistboard 使用条款：在 mistboard.com 下棋和使用网站的规则，包括匿名与计分对弈、账号和等级分、公平竞赛要求、已结束对局按 CC BY 4.0 公开的许可，以及赞助的扣款、取消和退款规定。',
    htmlLang: 'zh-Hans',
    localeGroup: '/terms',
  },
  '/zh-hant/terms': {
    title: '使用條款：對弈、計分與公平競賽 | Mistboard',
    description:
      'Mistboard 使用條款：在 mistboard.com 下棋和使用網站的規則，包括匿名與積分對弈、帳號和等級分、公平競賽要求、已結束對局按 CC BY 4.0 公開的授權，以及贊助的扣款、取消和退款規定。',
    htmlLang: 'zh-Hant',
    localeGroup: '/terms',
  },
  '/terms': {
    localeGroup: '/terms',
    title: 'Terms of Use: Play, Ratings and Fair Play | Mistboard',
    description:
      'The rules for using mistboard.com: anonymous and rated play, ratings and fair play, finished games published under CC BY 4.0, and patron billing and refunds.',
  },
  '/zh-hans/privacy': {
    title: '隐私政策：网站收集的数据与用途 | Mistboard',
    description:
      'Mistboard 隐私政策：说明 mistboard.com 收集的分析数据、对局记录，以及注册账号时的用户名和邮箱；介绍这些数据的用途、计分对局的公平性数据与私信的保存。网站无广告，也不出售你的数据。',
    htmlLang: 'zh-Hans',
    localeGroup: '/privacy',
  },
  '/zh-hant/privacy': {
    title: '隱私政策：網站收集的資料與用途 | Mistboard',
    description:
      'Mistboard 隱私權政策：說明 mistboard.com 收集的分析資料、對局記錄，以及註冊帳號時的使用者名稱和信箱；介紹這些資料的用途、積分對局的公平性資料與私訊的保存。網站無廣告，也不出售你的資料。',
    htmlLang: 'zh-Hant',
    localeGroup: '/privacy',
  },
  '/privacy': {
    localeGroup: '/privacy',
    title: 'Privacy: What Mistboard Collects | Mistboard',
    description:
      'What mistboard.com collects and why: analytics, the games you play, and your handle and email if you make an account. No ads, and no data sold.',
  },
  '/contact': {
    title: 'Contact: Bugs, Accounts and Billing | Mistboard',
    description:
      'A private line to the person who runs Mistboard: report a bug or a broken game, or raise an account or billing problem. Add an email if you want a reply.',
  },
  '/watch': {
    title: 'Watch Live Xiangqi Games | Mistboard',
    description:
      'Watch xiangqi (Chinese chess) and variant games live on Mistboard, move by move: humans against humans, humans against engines, and engine against engine.',
  },
  '/thanks': {
    title: 'Credits: Engines, Sources and Thanks | Mistboard',
    description:
      'The engines you play against on Mistboard, the sites whose games and photos we show, and the players who reported what was broken, each thanked by name.',
  },
};

// Position routes: /analysis[/<variant>] and /editor[/<variant>], the same
// catalog as apps/web/src/analysis-catalog.ts (bare paths open xiangqi). Each
// variant gets its own title so the eight boards do not read as duplicates of
// one another, and a link carrying a valid ?fen= gets a card of that position
// (og-position.ts) plus an og:url of the shared link itself.
//
// Hidden-deal variants: the link may carry the deal in a sixth FEN field. The
// og:image URL carries the PUBLIC five-field spelling only, so the image URL
// itself never names a hidden identity; og:url keeps the link as shared, since
// that is the page the preview is for.
// The launched analysis boards also answer under /zh-hans and /zh-hant (a
// route entry in SPA_ROUTE_META is what makes a prefixed path one); of the
// editors, only xiangqi's does.
const POSITION_ROUTE = /^(?:\/(zh-hans|zh-hant))?\/(analysis|editor)(?:\/([a-z0-9-]+))?$/;

type RoutePageMeta = {
  title: string;
  description: string;
  /** Path + query of the canonical link (no host). */
  urlPath: string;
  /** Path + query of the position card (no host); absent without a valid FEN. */
  imagePath?: string;
};

function positionPageCopy(
  surface: 'analysis' | 'editor',
  variant: PositionOgVariant,
  localePrefix: '' | '/zh-hans' | '/zh-hant',
): { title: string; description: string } {
  // A board with a route entry takes its copy from it, in the locale of the URL.
  const entry = SPA_ROUTE_META[`${localePrefix}/${surface}/${variant}`];
  if (entry) return entry;
  const label = positionOgVariantLabel(variant);
  return surface === 'analysis'
    ? {
        title: `${label} Analysis Board | Mistboard`,
        description: `Analyse ${label} positions on a free interactive board. Import a FEN, branch variations, and share any position by link.`,
      }
    : {
        title: `${label} Board Editor | Mistboard`,
        description: `Set up any ${label} position by hand, get its FEN, and send it to the free ${label} analysis board.`,
      };
}

export function positionRouteMeta(pathname: string, search: string): RoutePageMeta | null {
  const match = POSITION_ROUTE.exec(pathname);
  if (!match) return null;
  const localePrefix: '' | '/zh-hans' | '/zh-hant' =
    match[1] === 'zh-hans' ? '/zh-hans' : match[1] === 'zh-hant' ? '/zh-hant' : '';
  const surface = match[2] as 'analysis' | 'editor';
  const slug = match[3] ?? 'xiangqi';
  // Unknown slugs get the plain shell (the client 404s them); never another
  // variant's meta.
  if (!isPositionOgVariant(slug) || PAGELESS_POSITION_VARIANTS.has(slug)) return null;
  // A locale prefix is a route only on a spelled-out board with a zh entry.
  if (localePrefix && (!match[3] || !SPA_ROUTE_META[pathname])) return null;
  const copy = positionPageCopy(surface, slug, localePrefix);
  const fen = new URLSearchParams(search).get('fen')?.trim();
  const publicFen = fen ? publicPositionFen(slug, fen) : null;
  if (!fen || !publicFen) return { ...copy, urlPath: pathname };
  return {
    ...copy,
    urlPath: `${pathname}?fen=${encodeURIComponent(fen)}`,
    imagePath: `/og/position/${slug}.png?fen=${encodeURIComponent(publicFen)}&v=${POSITION_OG_IMAGE_VERSION}`,
  };
}

export const ARTICLES_INDEX_META: Record<
  'en' | 'zh-hans' | 'zh-hant',
  { title: string; description: string; htmlLang: string }
> = {
  en: {
    title: 'Xiangqi and Variant Articles | Mistboard',
    description:
      'Long-form articles on xiangqi (Chinese chess) and its variants: rules explained, champions and players, engine research, puzzles, and how Mistboard is built.',
    htmlLang: 'en',
  },
  'zh-hans': {
    title: '象棋与变体文章 | Mistboard',
    description:
      '象棋与变体文章：关于象棋（中国象棋）及其变体的长文，包括规则详解、历届冠军与顶尖棋手、引擎研究、残局与题目，以及 Mistboard 是怎样做出来的。文中的棋局都可以在棋盘上逐步回放，免费阅读，无需注册。',
    htmlLang: 'zh-Hans',
  },
  'zh-hant': {
    title: '象棋與變體文章 | Mistboard',
    description:
      '象棋與變體文章：關於象棋（中國象棋）及其變體的長文，包括規則詳解、歷屆冠軍與頂尖棋手、引擎研究、殘局與題目，以及 Mistboard 是怎樣做出來的。文中的棋局都可以在棋盤上逐步重播，免費閱讀，不必註冊。',
    htmlLang: 'zh-Hant',
  },
};

// /blog/community, apart from the post index since #1440. Matches
// COMMUNITY_INDEX_PRERENDER_META in apps/web/src/pages-static.ts.
export const COMMUNITY_INDEX_META: Record<
  'en' | 'zh-hans' | 'zh-hant',
  { title: string; description: string }
> = {
  en: {
    title: 'Community Xiangqi Articles and Contributors | Mistboard',
    description:
      'Posts by players who write for Mistboard, and how to join them: a game you learned from, opening notes, a player or a tournament, the case for a variant. Each post runs in English and both Chinese scripts, with boards readers can play through.',
  },
  'zh-hans': {
    title: '象棋社区文章与撰稿人招募 | Mistboard',
    description:
      '由棋手为 Mistboard 撰写的社区文章，以及成为撰稿人的方法：讲一盘让你学到东西的对局、整理你研究过的布局、介绍一位棋手或一场比赛，或者为一种变体说几句话。每篇文章都会以英文、简体中文和繁体中文发布，文中的着法会做成读者可以逐步走的互动棋盘，并在发布前用引擎核对。欢迎发来一篇你写过的样稿。',
  },
  'zh-hant': {
    title: '象棋社群文章與撰稿人招募 | Mistboard',
    description:
      '由棋手為 Mistboard 撰寫的社群文章，以及成為撰稿人的方法：講一盤讓你學到東西的對局、整理你研究過的佈局、介紹一位棋手或一場比賽，或者為一種變體說幾句話。每篇文章都會以英文、簡體中文和繁體中文發布，文中的著法會做成讀者可以逐步走的互動棋盤，並在發布前用引擎核對。歡迎寄來一篇你寫過的樣稿。',
  },
};

// Each content language's list page (#1332), /blog/<slug>. A copy of
// CONTENT_LANGUAGE_INDEXES in apps/web/src/articles/content-language-index.ts
// for the shell fallback (the server cannot import web code); the web
// seo-meta-length test fails when the two disagree.
export const CONTENT_LANGUAGE_INDEX_META: Record<
  string,
  { title: string; description: string; htmlLang: 'vi' | 'pt' }
> = {
  'co-tuong': {
    title: 'Bài viết tiếng Việt về cờ tướng và cờ úp | Mistboard',
    description:
      'Các bài viết của Mistboard bằng tiếng Việt về cờ tướng và cờ úp: luật chơi cho người mới học, khai cuộc, tàn cuộc, kỳ thủ nổi tiếng và chơi cờ với máy.',
    htmlLang: 'vi',
  },
  'xadrez-chines': {
    title: 'Artigos em português sobre xadrez chinês | Mistboard',
    description:
      'Os artigos do Mistboard em português sobre xadrez chinês (xiangqi): as regras explicadas para quem está começando e como jogar contra o computador no navegador.',
    htmlLang: 'pt',
  },
};

export const RULES_INDEX_META: Record<
  'en' | 'zh-hans' | 'zh-hant',
  { title: string; description: string; htmlLang: string }
> = {
  en: {
    title: 'Xiangqi and Variant Rules | Mistboard',
    description:
      'Full rules for every game on Mistboard: xiangqi (Chinese chess), jieqi, banqi, Jungle and chess, plus Fog of War, Duck Xiangqi and other xiangqi variants.',
    htmlLang: 'en',
  },
  'zh-hans': {
    title: '象棋与变体规则 | Mistboard',
    description:
      '象棋与变体规则：Mistboard 上每一种棋的完整规则，包括象棋（中国象棋）、揭棋、暗棋、斗兽棋、围棋、五子棋和国际象棋，以及迷雾、鸭子等象棋变体。规则写得清楚易懂，学会后就能在线免费对弈，无需注册。',
    htmlLang: 'zh-Hans',
  },
  'zh-hant': {
    title: '象棋與變體規則 | Mistboard',
    description:
      '象棋與變體規則：Mistboard 上每一種棋類的完整規則，包括象棋（中國象棋）、揭棋、暗棋、鬥獸棋、圍棋、五子棋和西洋棋，以及迷霧、鴨子等象棋變體。規則寫得清楚易懂，學會後就能線上免費對弈，不必註冊。',
    htmlLang: 'zh-Hant',
  },
};

// Articles renamed for cleaner URLs (old slug -> new clean slug). serveArticlePage
// 301s these to the new slug's canonical base so previously-published links and
// crawler-cached URLs don't 404. The rules docs also moved from /articles/<slug>
// to /rules/<slug>, so every legacy rules slug redirects here too.
const RENAMED_ARTICLE_SLUGS: Record<string, string> = {
  'chess-rules-primer': 'chess',
  'xiangqi-rules-primer': 'xiangqi',
  'chess-rules': 'chess',
  'dark-chess-rules': 'fog-chess',
  'xiangqi-rules': 'xiangqi',
  'dark-xiangqi-rules': 'fog-xiangqi',
  'flip-xiangqi': 'banqi',
  'dark-chess': 'fog-chess',
  'dark-xiangqi': 'fog-xiangqi',
  'reveal-xiangqi': 'jieqi',
  // Retitled from the launch post to a strategy guide on 2026-09-25.
  'duck-xiangqi-build': 'duck-xiangqi-strategy',
  // The rules slug carries the tile count (32); the plain name is the one
  // people type.
  'xiangqi-mahjong': 'xiangqi-mahjong-32',
};

const ROBOTS_META = /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/;

/** Sets the page's one robots tag. The shell carries `max-image-preview:large`
 *  for indexable pages; a noindex page REPLACES that tag rather than adding a
 *  second one, because crawlers merge every robots tag they find and two tags
 *  is a page whose directives nobody wrote down in one place. */
export function setRobotsMeta(html: string, content: string): string {
  const tag = `<meta name="robots" content="${content}">`;
  return ROBOTS_META.test(html)
    ? html.replace(ROBOTS_META, tag)
    : html.replace('</head>', `${tag}</head>`);
}

export function injectPageMeta(html: string, meta: PageMeta): string {
  let out = html
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(meta.title)}</title>`)
    .replace(
      /(<meta\s+name="description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    )
    .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.title)}$2`)
    .replace(
      /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    )
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.url)}$2`)
    .replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.title)}$2`)
    .replace(
      /(<meta\s+name="twitter:description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    );
  if (meta.imageUrl) {
    out = out
      .replace(
        /(<meta\s+property="og:image"\s+content=")[^"]*(")/,
        `$1${escapeHtml(meta.imageUrl)}$2`,
      )
      .replace(
        /(<meta\s+name="twitter:image"\s+content=")[^"]*(")/,
        `$1${escapeHtml(meta.imageUrl)}$2`,
      );
  }
  return out;
}

// --- per-route modulepreload hints (issue #31) ---------------------------------
// The SPA shell (dist/index.html) declares only the entry script, so a cold
// navigation to a non-prerendered route loads entry -> route chunk -> data as a
// serial staircase. The web build emits dist/route-preload-manifest.json
// (apps/web/scripts/prerender-articles.mjs): route patterns mapped to the hashed
// chunk + CSS files that route needs, generated from the Vite build manifest so
// the hrefs always point at really-emitted files. When the server serves the
// shell for a known route it injects those links into <head>, collapsing one
// full round-trip layer off the cold-load critical path. Vite's runtime preload
// helper dedupes by href, so nothing double-loads. A missing/older-build
// manifest, an unmatched route, or a malformed file all degrade to the plain
// shell.
// dnsPrefetch: origins a route's page dials that are not the page's own, so the
// browser resolves them while the head parses rather than when the page first
// connects. The room lists the game socket host (socket.mistboard.com in prod,
// apps/web/scripts/route-dns-prefetch.mjs), which a cold room otherwise looks
// up only when the socket opens, 3 to 4 s in.
type RoutePreloadEntry = {
  pattern: string;
  css?: string[];
  js?: string[];
  dnsPrefetch?: string[];
};

/** A dns-prefetch link for an http(s) origin; null for anything else, so a
 *  malformed manifest value never reaches the HTML. */
function dnsPrefetchLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return `<link rel="dns-prefetch" href="${escapeHtml(url.origin)}">`;
}

export async function routePreloadLinksForPath(params: {
  staticDir: string;
  pathname: string;
}): Promise<string | null> {
  let routes: RoutePreloadEntry[];
  try {
    const raw = await fs.readFile(
      resolve(params.staticDir, 'route-preload-manifest.json'),
      'utf-8',
    );
    const parsed = JSON.parse(raw) as { routes?: RoutePreloadEntry[] };
    if (!Array.isArray(parsed.routes)) return null;
    routes = parsed.routes;
  } catch {
    return null;
  }
  // Same normalization as isClientRoute, so /watch/ matches ^/watch$.
  const normalized = params.pathname.replace(/\/+$/, '') || '/';
  for (const route of routes) {
    if (typeof route?.pattern !== 'string') continue;
    let matches = false;
    try {
      matches = new RegExp(route.pattern).test(normalized);
    } catch {
      continue; // one bad pattern must not take out the rest
    }
    if (!matches) continue;
    const links = [
      ...(Array.isArray(route.dnsPrefetch) ? route.dnsPrefetch : [])
        .map(dnsPrefetchLink)
        .filter((link): link is string => link !== null),
      ...(route.css ?? []).map((file) => `<link rel="stylesheet" crossorigin href="/${file}">`),
      ...(route.js ?? []).map((file) => `<link rel="modulepreload" crossorigin href="/${file}">`),
    ];
    return links.length > 0 ? links.join('') : null;
  }
  return null;
}

// Routes whose query string picks what the page shows but not which page it is:
// /watch?channel=…&game=… is the one watch page tuned to a channel or game, and
// each combination crawled as its own URL (SEO backlog D8). They canonicalise to
// the bare path. /contact?about=<page> prefills the form with the page a message
// is about; every player, team and broadcast page links one, and Search Console
// filed 43 of them as duplicates without a canonical (validation failed
// 2026-10-19). /contact has no locale-prefixed form.
const QUERY_FREE_CANONICAL_ROUTES: ReadonlySet<string> = new Set([
  '/stats',
  '/data',
  '/coach',
  '/streamer',
  '/forum',
  '/player/rating-stats',
  '/watch',
  '/games',
  '/contact',
  '/terms',
  '/privacy',
  '/thanks',
  '/faq',
]);

// Client routes whose list is live (it changes by the minute, so nothing in it
// is worth baking) but whose page still needs a heading and its links for a
// crawler that does not run the bundle. The client clears the root on mount.
const STATIC_ROUTE_BODIES: Readonly<Record<string, string>> = {
  '/games':
    '<main><h1>Current games</h1><p>Every xiangqi (Chinese chess) and variant game in progress on Mistboard right now: live games with clocks, and correspondence games waiting on a move.</p><ul><li><a href="/watch">Watch live games</a></li><li><a href="/games/search">Search finished games</a></li><li><a href="/broadcast/xiangqi">Xiangqi tournament broadcasts</a></li><li><a href="/">Play a game</a></li></ul></main>',
  '/watch':
    '<main><h1>Watch live games</h1><p>Watch xiangqi (Chinese chess) and variant games on Mistboard as they are played, move by move with both clocks: people against people, people against the bots, and engine matches.</p><ul><li><a href="/games">Current games</a></li><li><a href="/broadcast/xiangqi">Xiangqi tournament broadcasts</a></li><li><a href="/games/search">Search finished games</a></li><li><a href="/">Play a game</a></li></ul></main>',
};

const PUZZLE_DEEP_LINK = /^\/puzzles\/([^/]+)$/;

// Use the public forum reads, never a request's account or pagination. A
// hidden topic reads as null; a hidden opening post keeps its position in the
// list with its text blanked. Neither may acquire a preview from a later reply.
async function forumRoutePage(
  pathname: string,
  lookupTopic: typeof persistence.getForumTopic,
  listCategories: typeof persistence.listForumCategories,
): Promise<{ meta?: RoutePageMeta; noindex: boolean } | null> {
  const normalized = pathname.replace(/\/+$/, '');
  if (
    !normalized.startsWith('/forum/') ||
    normalized === '/forum/etiquette' ||
    normalized === '/forum/reports'
  )
    return null;
  try {
    const thread = /^\/forum\/t\/([^/]+)(?:\/[^/]+)?$/.exec(normalized);
    const category = /^\/forum\/([^/]+)$/.exec(normalized);
    const encodedId = thread?.[1] ?? category?.[1];
    if (!encodedId) return { noindex: true };
    const id = decodeURIComponent(encodedId);
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return { noindex: true };
    if (thread) {
      const topic = await lookupTopic(id, { postLimit: 1, postOffset: 0, viewerAccountId: null });
      const opening = topic?.posts[0];
      if (!topic || !opening || opening.hiddenAt !== null) return { noindex: true };
      return {
        noindex: false,
        meta: {
          title: `${topic.title} · ${topic.category.name} · Mistboard forum`,
          description: forumExcerpt(opening.bodyText),
          urlPath: `/forum/t/${encodeURIComponent(topic.id)}/${encodeURIComponent(topic.slug)}`,
        },
      };
    }
    const entry = (await listCategories()).find((entry) => entry.slug === id);
    if (!entry) return { noindex: true };
    return {
      noindex: false,
      meta: {
        title: `${entry.name} · Mistboard forum`,
        description: entry.description,
        urlPath: `/forum/${encodeURIComponent(entry.slug)}`,
      },
    };
  } catch {
    return { noindex: true };
  }
}

// Like the public profile API, always read as an anonymous visitor. Account
// play locks and stats exclusions do not hide profiles; profile visibility
// does. The body whitelists public game summaries, never replay state or account-only fields.
async function profileRoutePage(
  pathname: string,
  lookupProfile: typeof persistence.getUserProfileByHandle,
  locale: BoardLocale,
  lookupRivalry: typeof loadPublicRivalryScore = loadPublicRivalryScore,
): Promise<{ meta?: RoutePageMeta; body?: string; noindex: boolean } | null> {
  if (!pathname.startsWith('/@/')) return null;
  const rivalry = /^\/@\/([^/]+)\/vs\/([^/]+)$/.exec(pathname.replace(/\/+$/, ''));
  if (rivalry) return rivalryRoutePage(rivalry[1]!, rivalry[2]!, locale, lookupRivalry);
  const match = /^\/@\/([^/]+)$/.exec(pathname.replace(/\/+$/, ''));
  if (!match) return { noindex: true };
  let profile: persistence.UserProfile | null;
  try {
    const handle = decodeURIComponent(match[1]!);
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(handle)) return { noindex: true };
    profile = await lookupProfile(handle, null);
  } catch {
    return { noindex: true };
  }
  if (!profile) return { noindex: true };
  const visibleClasses = visibleRatingTimeClasses();
  const facts = GAME_SPECS.flatMap((spec) => {
    if (!spec.rated || spec.publicSurface === 'hidden' || !isPublicRatingPool(spec.ratingPoolBase))
      return [];
    const buckets = profile.ratings.filter(
      (rating) =>
        rating.variant === spec.ratingPoolBase &&
        visibleClasses.includes(rating.timeClass) &&
        (rating.totalGamesPlayed > 0 || rating.ratedGamesPlayed > 0),
    );
    if (buckets.length === 0) return [];
    const ratings = buckets
      .filter((rating) => rating.eloRating !== null && rating.ratedGamesPlayed > 0)
      .map(
        (rating) =>
          `${locale === 'en' ? `${rating.timeClass} rating` : `${boardTimeClass(rating.timeClass, locale)} ${boardCopy(locale, 'bots.ratings')}`} ${rating.eloRating}${rating.provisional ? '?' : ''}`,
      );
    return [
      `${locale === 'en' ? spec.publicName : variantName(spec.id, locale)}${ratings.length ? ` (${ratings.join(', ')})` : ''}`,
    ];
  });
  return {
    noindex: false,
    meta: {
      title: `${profile.user.displayName} (@${profile.user.handle}) · Mistboard`,
      // A zh profile with no rated facts falls back to the name and the
      // catalog's "Player profile" label, never an empty description tag.
      description:
        locale !== 'en'
          ? facts.length
            ? facts.join(' · ')
            : `${profile.user.displayName} · ${boardCopy(locale, 'profile.playerProfile')}`
          : facts.length
            ? `Plays ${facts.join(', ')} on Mistboard.`
            : `View ${profile.user.displayName}'s public profile on Mistboard.`,
      urlPath: `/@/${encodeURIComponent(profile.user.handle)}`,
    },
    body: profileBoardBody(profile, facts, locale),
  };
}

// The rivalry page (#1428) stays out of the index, but a shared link previews
// with both names, the public score and its card. Read as an anonymous
// visitor, like a profile, so private games never reach the preview.
async function rivalryRoutePage(
  rawA: string,
  rawB: string,
  locale: BoardLocale,
  lookupRivalry: typeof loadPublicRivalryScore,
): Promise<{ meta?: RoutePageMeta; noindex: boolean }> {
  let rivalry: Awaited<ReturnType<typeof loadPublicRivalryScore>>;
  try {
    rivalry = await lookupRivalry(decodeURIComponent(rawA), decodeURIComponent(rawB));
  } catch {
    return { noindex: true };
  }
  if (!rivalry) return { noindex: true };
  const [a, b] = rivalry.players;
  const { score } = rivalry;
  const nameA = a.displayName || a.handle;
  const nameB = b.displayName || b.handle;
  const result = `${score.a} : ${score.b}`;
  const description =
    locale === 'zh-Hans'
      ? `${nameA} 对 ${nameB}：${result}，共 ${score.total} 局`
      : locale === 'zh-Hant'
        ? `${nameA} 對 ${nameB}：${result}，共 ${score.total} 局`
        : score.total === 0
          ? `${nameA} and ${nameB} have not played each other on Mistboard yet.`
          : `${nameA} and ${nameB} on Mistboard: ${result} in ${score.total} ${score.total === 1 ? 'game' : 'games'}.`;
  return {
    noindex: true,
    meta: {
      title: `${nameA} vs ${nameB} · Mistboard`,
      description,
      urlPath: rivalryUrlPath(a.handle, b.handle),
      imagePath: rivalryOgImagePath(a.handle, b.handle, score),
    },
  };
}

function rivalryUrlPath(handleA: string, handleB: string): string {
  return `/@/${encodeURIComponent(handleA)}/vs/${encodeURIComponent(handleB)}`;
}

// Resolve through the public API's serving set: withheld/retired puzzles never
// get meta or a canonical. One read supplies both the preview and the full-id
// canonical shared by short-code links. The head names the puzzle by its short
// code and says where its position comes from (puzzle-page-meta.ts, #1440); no
// editorial title, motifs, rating, board or solution moves enter it. The body
// gates the solution in details.
async function puzzleRoutePage(
  pathname: string,
  lookupPuzzle: (idOrShortCode: string) => Promise<PublicPuzzle | null>,
  locale: BoardLocale,
): Promise<{ meta?: RoutePageMeta; body?: string; noindex: boolean } | null> {
  const match = PUZZLE_DEEP_LINK.exec(pathname.replace(/\/+$/, ''));
  if (!match) return null;
  let puzzle: PublicPuzzle | null;
  try {
    puzzle = await lookupPuzzle(decodeURIComponent(match[1]!));
  } catch {
    return { noindex: true };
  }
  if (!puzzle) return { noindex: true };
  // Explicit allowlist: a future hidden-information variant must not silently
  // acquire public previews merely by joining the puzzle store.
  if (puzzle.variant !== 'xiangqi' && puzzle.variant !== 'jungle') return { noindex: true };
  const source = await puzzlePageSource(puzzle);
  const meta = puzzlePageMeta(puzzle, source, locale);
  if (!meta) return { noindex: true };
  return {
    noindex: false,
    meta: { ...meta, urlPath: `/puzzles/${encodeURIComponent(puzzle.id)}` },
    body: await puzzleBoardBody(puzzle, puzzleHeading(puzzle, locale), locale),
  };
}

function queryFreeCanonicalPath(pathname: string): string | null {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  // /play mounts the home lobby and replaces its URL with / on the client, but
  // it is noindex (isNoindexRoute), so it carries no canonical: noindex plus a
  // canonical to another page is a conflicting pair, and a crawler may carry
  // the noindex over to the homepage.
  return QUERY_FREE_CANONICAL_ROUTES.has(normalized) ? normalized : null;
}

/** hreflang links for a route that exists at '', '/zh-hans' and '/zh-hant',
 *  with the English URL as x-default (the page for a reader whose language is
 *  none of the three), as the prerendered blog and rules pages do. */
function localeAlternateLinks(publicHost: string, basePath: string): string {
  return localeAlternates(basePath)
    .map(
      ({ lang, path }) => `<link rel="alternate" hreflang="${lang}" href="${publicHost}${path}">`,
    )
    .join('');
}

// Serves the SPA shell with the matched route's preload hints baked into <head>.
// Returns false without touching the response when the route has no hints (or
// the manifest is absent), so the caller can fall back to the plain static
// shell exactly as before.
async function liveGameMeta(pathname: string): Promise<TenantGamePageMeta | null> {
  if (!persistence.isInitialized()) return null;
  // A bot profile page names its bot the way a finished game names its
  // players (bot-page-meta.ts); both ride the same slot.
  // A broadcast game, round or event (og-broadcast.ts, #454) names its game.
  return (
    (await botPageMeta(pathname)) ??
    (await tenantGamePageMeta(pathname)) ??
    broadcastPageMeta(pathname)
  );
}

// Text the server writes into #app for a crawler that runs no script (/players,
// /bots, /study/:id). It is plain markup with none of the page's classes, and
// the client replaces it on mount, so painted it read as a bare text page that
// then snapped into the real one (Brian, 2026-10-17, on /players). The wrapper
// keeps it in the HTML but out of the first paint (app-base.css); the reveal
// after a few seconds covers a script that never runs.
export function crawlerCopyRoot(body: string): string {
  return `<div id="app"><div class="crawler-copy">${body}</div></div>`;
}

export async function serveSpaShellWithRoutePreloads(params: {
  response: ServerResponse;
  staticDir: string;
  pathname: string;
  /** The request's query string ('?…' or ''), read by the position routes. */
  search?: string;
  publicHost?: string;
  /** Override the study list's public studies (tests); the default is the
   *  sitemap's own read, so the list page and sitemap-studies.xml agree. */
  listPublicStudies?: () => Promise<persistence.PublicStudySummary[]>;
  /** Override the finished-game meta lookup (tests); the default reads persistence. */
  gameMeta?: (pathname: string) => Promise<TenantGamePageMeta | null>;
  /** Override tenant game reads (tests); live previews never load a board card. */
  tenantGameStore?: TenantGameCardStore;
  /** Override the server-rendered route body (tests); the default reads persistence. */
  routeBody?: (pathname: string) => Promise<string | null>;
  /** Existing public API reads for the data directories (socketless fixtures). */
  dataPages?: DataPageSources;
  /** The practice API's single public shelf read. */
  practiceStudies?: typeof persistence.getPracticeStudiesBySlug;
  /** Override the player-page lookup (tests); the default reads persistence. */
  playerPage?: (pathname: string, locale?: BoardLocale) => Promise<PlayerPage | null>;
  /** Override the broadcast-page lookup (tests); the default reads persistence. */
  broadcastPage?: (pathname: string, locale?: BoardLocale) => Promise<BroadcastPage | null>;
  /** Override the public puzzle lookup (tests); the default is the one
   *  /api/puzzles/:id uses, excluding unpublished/withheld puzzles. */
  puzzle?: (idOrShortCode: string) => Promise<PublicPuzzle | null>;
  /** Override the profile API's anonymous, visibility-gated read (tests). */
  profile?: typeof persistence.getUserProfileByHandle;
  /** Override the rivalry page's anonymous score read (tests). */
  rivalryScore?: typeof loadPublicRivalryScore;
  historicalGame?: (id: string) => Promise<HistoricalXiangqiGameInput | null>;
  bot?: (id: string) => Promise<BotProfilePage | null>;
  /** Override the public forum reads (tests); previews always read anonymously. */
  forumTopic?: typeof persistence.getForumTopic;
  forumCategories?: typeof persistence.listForumCategories;
  /** Override the shelf deep-link lookup (tests); the default reads persistence. */
  practiceChapterPath?: (pathname: string) => Promise<string | null>;
}): Promise<boolean> {
  // A shelf deep link (/practice/endgames-horse/horse-vs-advisor) names a
  // chapter the client would bounce to anyway: answer with the move itself, so
  // a crawler follows it rather than indexing a shell that reads as '/'. A day
  // of max-age, not forever: the ids are per database and a reseed of a fresh
  // one could move them.
  const practiceTarget = await (params.practiceChapterPath ?? practiceChapterPath)(
    params.pathname,
  ).catch(() => null);
  if (practiceTarget) {
    params.response.writeHead(301, {
      location: `${practiceTarget}${params.search ?? ''}`,
      'cache-control': 'public, max-age=86400',
    });
    params.response.end();
    return true;
  }
  const locale = boardLocale(params.search);
  const links = await routePreloadLinksForPath(params);
  // A player, team or the players index (#458, player-pages.ts): its own meta,
  // a canonical link and a crawler body, from one read of the archive. A name
  // the archive does not know keeps the generic meta and is kept out of the
  // index, the way an unlisted study is.
  const playerPage = await (
    params.playerPage ??
    ((pathname: string, pageLocale?: BoardLocale) =>
      livePlayerPage(pathname, params.staticDir, pageLocale))
  )(params.pathname, locale).catch(() => null);
  // A renamed player's old slug (RENAMED_PLAYER_SLUGS): one permanent hop to
  // the page under the corrected name, query kept.
  if (playerPage?.redirect) {
    params.response.writeHead(301, { location: `${playerPage.redirect}${params.search ?? ''}` });
    params.response.end();
    return true;
  }
  // A broadcast index, event, round or game (broadcast-pages.ts) rides the same
  // slot: before 2026-10-17 all 195 sitemap-broadcasts URLs served an empty
  // #app with no canonical, and Google folded them as duplicates.
  const player =
    playerPage ??
    (await (params.broadcastPage ?? liveBroadcastPage)(params.pathname, locale).catch(() => null));
  // Tenant review pages distinguish missing ids from live names-only previews
  // and finished cards. Keep the existing override for callers supplying meta.
  const tenantGame =
    params.gameMeta && !params.tenantGameStore
      ? null
      : await tenantGameRoutePage(params.pathname, params.tenantGameStore);
  if (tenantGame?.notFound) {
    await serveNotFoundShell(params);
    return true;
  }
  const historical = await historicalBoardPage(params.pathname, locale, params.historicalGame);
  const bot = await botBoardPage(params.pathname, locale, params.bot);
  const lookupGameMeta = params.gameMeta ?? liveGameMeta;
  const gameMeta =
    player?.meta || bot?.meta
      ? null
      : tenantGame
        ? tenantGame.meta
        : await lookupGameMeta(params.pathname).catch(() => null);
  const puzzle = await puzzleRoutePage(params.pathname, params.puzzle ?? puzzleById, locale);
  const profile = await profileRoutePage(
    params.pathname,
    params.profile ?? persistence.getUserProfileByHandle,
    locale,
    params.rivalryScore,
  );
  const forum = await forumRoutePage(
    params.pathname,
    params.forumTopic ?? persistence.getForumTopic,
    params.forumCategories ?? persistence.listForumCategories,
  );
  const positionMeta =
    player?.meta ??
    historical?.meta ??
    bot?.meta ??
    gameMeta ??
    puzzle?.meta ??
    profile?.meta ??
    forum?.meta ??
    positionRouteMeta(params.pathname, params.search ?? '');
  // Read separately from routeMeta: that one is a union with the position-route
  // shape, which carries no locale of its own (a FEN is not a language).
  const spaMeta =
    SPA_ROUTE_META[params.pathname] ?? unreleasedAnalysisBoardRouteMeta(params.pathname);
  const routeMeta = positionMeta ?? spaMeta;
  const noindex =
    isNoindexRoute(params.pathname) ||
    tenantGame?.noindex === true ||
    player?.noindex === true ||
    historical?.noindex === true ||
    bot?.noindex === true ||
    puzzle?.noindex === true ||
    profile?.noindex === true ||
    forum?.noindex === true;
  const canonicalPath =
    historical?.meta?.urlPath ??
    bot?.meta?.urlPath ??
    puzzle?.meta?.urlPath ??
    profile?.meta?.urlPath ??
    forum?.meta?.urlPath ??
    queryFreeCanonicalPath(params.pathname);
  // Any one signal alone is worth serving the shell ourselves: a route can have
  // meta but no preload manifest entry, or vice versa, or neither but still need
  // the robots tag. Only bail when we would add nothing over the plain static
  // file. Leaving noindex out of this condition would silently do nothing for
  // exactly the private routes that have no meta and no preloads.
  if (!links && !routeMeta && !noindex && !canonicalPath) return false;
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  if (routeMeta && params.publicHost) {
    html = injectPageMeta(html, {
      title: routeMeta.title,
      description: routeMeta.description,
      url: `${params.publicHost}${positionMeta?.urlPath ?? params.pathname}`,
      imageUrl: routeMeta.imagePath ? `${params.publicHost}${routeMeta.imagePath}` : undefined,
    });
  }
  const dataBody = await dataRouteBody(
    params.pathname,
    locale,
    params.search,
    params.dataPages,
  ).catch(() => null);
  if (locale !== 'en' && (historical || puzzle || profile || bot || dataBody))
    html = html.replace('<html lang="en">', `<html lang="${locale}">`);
  if (spaMeta?.htmlLang) {
    html = html.replace('<html lang="en">', `<html lang="${spaMeta.htmlLang}">`);
  } else if (player?.meta?.htmlLang) {
    html = html.replace('<html lang="en">', `<html lang="${player.meta.htmlLang}">`);
  }
  if (spaMeta?.localeGroup && params.publicHost) {
    // A self canonical beside the alternates: each member of the group is its
    // own page, and hreflang without a canonical left a crawler to pick which
    // URL (query-string or trailing-slash copies included) each one is. Until
    // 2026-10-02 the zh videos, bots and course URLs had alternates only.
    html = html.replace(
      '</head>',
      `<link rel="canonical" href="${params.publicHost}${params.pathname}">` +
        `${localeAlternateLinks(params.publicHost, spaMeta.localeGroup)}</head>`,
    );
  } else if (spaMeta?.canonicalPath && params.publicHost) {
    html = html.replace(
      '</head>',
      `<link rel="canonical" href="${params.publicHost}${spaMeta.canonicalPath}"></head>`,
    );
  }
  // The route entry's locale group above already wrote the self canonical and
  // the alternates for the player and broadcast indexes; a player or event page
  // writes its own (#1314: each also answers under /zh-hans and /zh-hant).
  if (player?.meta && params.publicHost && !spaMeta?.localeGroup) {
    html = html.replace(
      '</head>',
      `<link rel="canonical" href="${escapeHtml(`${params.publicHost}${player.meta.urlPath}`)}">${
        player.meta.localeGroup
          ? localeAlternateLinks(params.publicHost, escapeHtml(player.meta.localeGroup))
          : ''
      }</head>`,
    );
  }
  if (canonicalPath && params.publicHost && !player?.meta && !spaMeta?.localeGroup) {
    html = html.replace(
      '</head>',
      `<link rel="canonical" href="${params.publicHost}${canonicalPath}"></head>`,
    );
  }
  // The study list, in each locale: its locale group above writes the self
  // canonical with no query (?tab= and ?q= pick a view of the one list) and the
  // alternates; the body links every study sitemap-studies.xml lists.
  const studyIndexPage = STUDY_INDEX_PAGES[params.pathname];
  if (studyIndexPage) {
    const studies = await (params.listPublicStudies ?? listEveryPublicStudy)().catch(() => []);
    html = html.replace(
      '<div id="app"></div>',
      crawlerCopyRoot(renderStudyIndexBody(studies, studyIndexPage)),
    );
  }
  const nofollow = isNoFollowRoute(params.pathname);
  if (noindex) {
    html = setRobotsMeta(html, nofollow ? 'noindex, nofollow' : 'noindex, follow');
  }
  if (links) html = html.replace('</head>', `${links}</head>`);
  const structuredData = [
    ...(playerPage?.breadcrumb && params.publicHost
      ? [pathBreadcrumbLd(params.publicHost, playerPage.breadcrumb)]
      : []),
    ...(dataBody && params.publicHost
      ? await dataRouteStructuredData(params.pathname, locale, params.publicHost, params.dataPages)
      : []),
  ];
  if (structuredData.length > 0) {
    html = html.replace('</head>', `${jsonLdScripts(structuredData)}</head>`);
  }
  // A client route that exists to answer a search (/bots) also carries its text
  // in the HTML, for a crawler that does not run the bundle. The client clears
  // the root on mount, so the two never show together.
  const body =
    player?.body ??
    historical?.body ??
    puzzle?.body ??
    profile?.body ??
    bot?.body ??
    (await practiceRouteBody(params.pathname, params.practiceStudies).catch(() => null)) ??
    dataBody ??
    STATIC_ROUTE_BODIES[params.pathname.replace(/\/+$/, '') || '/'] ??
    (await (params.routeBody ?? botsDirectoryBody)(params.pathname).catch(() => null));
  if (body) html = html.replace('<div id="app"></div>', crawlerCopyRoot(body));
  await sendHtml(
    params.response,
    200,
    html,
    nofollow
      ? { 'x-robots-tag': 'noindex, nofollow' }
      : noindex
        ? { 'x-robots-tag': 'noindex, follow' }
        : {},
  );
  return true;
}

export async function serveGamePage(params: {
  roomId: string;
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  /** Override the game lookup (tests); the default reads persistence. */
  getGame?: (roomId: string) => Promise<persistence.RecentEveGameRecord | null>;
}): Promise<void> {
  const game = await (params.getGame ?? persistence.getGameSummary)(params.roomId);
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');

  if (game) {
    const white = gamePageParticipantName(game, 'white');
    const black = gamePageParticipantName(game, 'black');
    const title = `${white} vs ${black} · Fog Chess replay | Mistboard`;
    const description = 'Replay this Fog Chess game from both player views on Mistboard.';
    const url = `${params.publicHost}/game/${encodeURIComponent(params.roomId)}`;
    const imageUrl = `${params.publicHost}/og/game/${encodeURIComponent(params.roomId)}.png?v=${GAME_OG_IMAGE_VERSION}`;
    html = injectPageMeta(html, { title, description, url, imageUrl });
  }
  // Every bare /game/:id is a Fog Chess replay, and most of them are the
  // site's own testing games under one repeated title; they served indexable
  // (SEO backlog D8, 2026-09-17 Search Console read). The page still serves and
  // still previews when shared. Tenant games live at /<variant>/game/:id and go
  // through serveSpaShellWithRoutePreloads, which noindexes them the same way
  // since 2026-10-17 (isNoindexRoute).
  html = setRobotsMeta(html, 'noindex, follow');

  // /game/:id bypasses the isClientRoute shell path, so bake the route's chunk
  // preloads here too (the replay/board graph is the heaviest cold load).
  const preloadLinks = await routePreloadLinksForPath({
    staticDir: params.staticDir,
    pathname: `/game/${encodeURIComponent(params.roomId)}`,
  });
  if (preloadLinks) html = html.replace('</head>', `${preloadLinks}</head>`);

  await sendHtml(params.response, 200, html);
}

// /study/:id — a public study gets its own title/description (the study name is
// the content; without this every study serves the generic homepage shell and
// reads as a duplicate to a crawler). Unlisted/private studies get the plain
// shell: their names must not leak into a shared-link preview or the index.
/** URL slug -> the Locale code a study's `i18n` overlay is keyed by. */
const STUDY_LOCALE_BY_SLUG = {
  en: 'en',
  'zh-hans': 'zh-Hans',
  'zh-hant': 'zh-Hant',
} as const;

/** One study render per turn of the event loop (#1470). Requests whose database
 *  reads land together used to render back to back in one turn, and live games
 *  waited for all of them; now moves and clocks run between two renders. */
const studyRenderTurns = serialQueue();
const nextLoopTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function serveStudyPage(params: {
  studyId: string;
  /** Present on a chapter permalink (/study/:id/:chapterId). An unknown id falls
   *  back to the study page rather than 404ing: the client resolves chapters too
   *  and a stale link should still land somewhere useful. */
  chapterId?: string;
  localeSlug?: 'en' | 'zh-hans' | 'zh-hant';
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  /** Override the study lookup (tests); the default reads persistence. */
  getStudy?: (studyId: string) => Promise<persistence.StudyWithChapters | null>;
}): Promise<void> {
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');

  const slug = params.localeSlug ?? 'en';
  const localePath = slug === 'en' ? '' : `/${slug}`;
  const locale = STUDY_LOCALE_BY_SLUG[slug];
  // The served language follows the prefix, published or not: /zh-hans/study/:id
  // said lang="en" until 2026-10-15, to crawlers and screen readers alike.
  if (locale !== 'en') html = html.replace('<html lang="en">', `<html lang="${locale}">`);
  const study = await (params.getStudy ?? persistence.getStudyById)(params.studyId).catch(
    () => null,
  );
  // An admin-only variant's study (#628) gets the bare shell: its meta and
  // card would publish it to crawlers, which are never admins.
  if (study && study.visibility === 'public' && !studyHiddenFromCrawlers(study)) {
    await studyRenderTurns(nextLoopTurn);
    const chapter = params.chapterId
      ? study.chapters.find((c) => c.id === params.chapterId)
      : undefined;
    const pathSuffix = chapter ? `/${encodeURIComponent(chapter.id)}` : '';
    // A chapter permalink carries the CHAPTER's title and prose. Without this,
    // every chapter of a 66-composition study serves the study's own meta and
    // the set reads as near-duplicates. Both builders extend a description
    // under the SEO floor with facts the page already shows.
    const meta = chapter
      ? chapterPageMeta({ study, chapter, locale })
      : studyPageMeta({ study, locale });
    html = injectPageMeta(html, {
      title: meta.title,
      description: meta.description,
      url: `${params.publicHost}${localePath}/study/${encodeURIComponent(params.studyId)}${pathSuffix}`,
      // The card is the chapter's own starting diagram, so a shared composition
      // previews as that composition. Locale-independent: it is a board.
      imageUrl: `${params.publicHost}/og/study/${encodeURIComponent(params.studyId)}${pathSuffix}.png?v=${STUDY_OG_IMAGE_VERSION}`,
    });
    const studyPath = `/study/${encodeURIComponent(params.studyId)}`;
    if (chapter) {
      // A chapter is about forty server-rendered words on the study's shell,
      // and Google folded them as duplicates without a canonical (SEO backlog
      // D8: 1,373 of 1,492 sitemap URLs were chapters). Each one names its
      // study, in the same locale, as the page to index; the chapter still
      // serves, links and previews as itself. Reversible on purpose: no
      // noindex, so a chapter that earns on its own can be given back its own
      // canonical. hreflang stays on the study root only, since alternates of
      // a page that canonicalises elsewhere would contradict it.
      html = html.replace(
        '</head>',
        `<link rel="canonical" href="${params.publicHost}${localePath}${studyPath}"></head>`,
      );
    } else {
      // A self canonical plus hreflang alternates, so the locale variants read
      // as one page in three languages rather than three competing
      // near-duplicates. The root had alternates and no canonical until
      // 2026-10-15, which left a crawler to pick between query-string copies.
      html = html.replace(
        '</head>',
        `<link rel="canonical" href="${params.publicHost}${localePath}${studyPath}">` +
          `${localeAlternateLinks(params.publicHost, studyPath)}</head>`,
      );
    }
    // oEmbed discovery. A consumer that speaks oEmbed (WordPress, Ghost,
    // Discourse) finds the provider by reading this link off the page someone
    // pasted; without it the endpoint exists but nothing knows to ask. Only on
    // a chapter permalink, because a chapter is the embeddable unit: a whole
    // study is a set, and there is no single board to put in a frame.
    if (chapter) {
      const permalink = `${params.publicHost}/study/${encodeURIComponent(params.studyId)}${pathSuffix}`;
      const discovery =
        `<link rel="alternate" type="application/json+oembed" ` +
        `href="${params.publicHost}/api/oembed?url=${encodeURIComponent(permalink)}" ` +
        `title="Mistboard study chapter">`;
      html = html.replace('</head>', `${discovery}</head>`);
    }
    const crumbs = studyBreadcrumbLd({
      host: params.publicHost,
      study,
      chapter,
      locale,
      localePath,
    });
    html = html.replace('</head>', `${jsonLdScripts([crumbs])}</head>`);
    // Bake the text into the shell so a crawler gets real content instead of
    // an empty #app. mountStudy() replaceChildren()s the root
    // on boot, so this markup never coexists with the client render.
    html = html.replace(
      '<div id="app"></div>',
      crawlerCopyRoot(renderStudyBody({ study, chapter, locale, localePath })),
    );
  } else {
    // An unlisted study (or one that is gone) gets none of the above, so the
    // shell keeps the HOME PAGE's title and description and is otherwise
    // indexable. Google had eleven chapters of an unlisted manual in its index
    // that way, all reading "Free Online Chinese Chess (Xiangqi) | Mistboard".
    // Unlisted means anyone with the link, not anyone with a search box: the
    // page still serves, it just stops advertising itself. `follow` because the
    // links on it are ordinary site links.
    html = setRobotsMeta(html, 'noindex, follow');
    // An unlisted study is shared by link (a teaching kit sent to the player
    // it is about), so the preview names it: title and description only, the
    // same words the page shows anyone holding the link. No canonical, crawler
    // copy or board card (og-image.ts serves none for a non-public study).
    if (study && study.visibility === 'unlisted' && !studyHiddenFromCrawlers(study)) {
      const meta = studyPageMeta({ study, locale });
      html = injectPageMeta(html, {
        title: meta.title,
        description: meta.description,
        url: `${params.publicHost}${localePath}/study/${encodeURIComponent(params.studyId)}`,
      });
    }
  }

  const preloadLinks = await routePreloadLinksForPath({
    staticDir: params.staticDir,
    pathname: `/study/${encodeURIComponent(params.studyId)}`,
  });
  if (preloadLinks) html = html.replace('</head>', `${preloadLinks}</head>`);

  await sendHtml(params.response, 200, html);
}

// Serves the SPA shell with a 404 status for an unknown page navigation, so the
// client boots and renders its branded not-found page (nav + panel) instead of
// serve-handler's bare default 404. The status is a real 404 (crawlers must not
// index junk paths as 200); noindex is belt-and-suspenders for the no-JS crawl.
// Missing *assets* never reach here — server-http routes only extensionless page
// navigations to this handler; extensioned paths fall through to serve-handler's
// real asset 404.
export async function serveNotFoundShell(params: {
  response: ServerResponse;
  staticDir: string;
}): Promise<void> {
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  html = setRobotsMeta(
    html.replace(/<title>[^<]*<\/title>/, '<title>Page not found · Mistboard</title>'),
    'noindex, follow',
  );
  await sendHtml(params.response, 404, html);
}

// 410 for a page that existed and is not coming back (a retired variant's
// rules page): the shell boots and renders the not-found panel, and the
// status tells crawlers to drop the URL instead of retrying a 404.
export async function serveGoneShell(params: {
  response: ServerResponse;
  staticDir: string;
}): Promise<void> {
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  html = setRobotsMeta(
    html.replace(/<title>[^<]*<\/title>/, '<title>Page retired · Mistboard</title>'),
    'noindex, nofollow',
  );
  await sendHtml(params.response, 410, html);
}

function gamePageParticipantName(game: persistence.GameRecord, color: Color): string {
  return (
    game.participants.find((participant) => participant.color === color)?.displayName ??
    (color === 'white' ? game.whiteName : game.blackName) ??
    (color === 'white' ? 'White' : 'Black')
  );
}

// Serves a prerendered page file from dist (home.html for `/`,
// player.html for `/player`, learn-xiangqi.html for `/learn/xiangqi`), so
// crawlers, no-JS clients, and first
// paint get real content instead of the empty SPA shell. Throws when the file
// is absent (e.g. an older build) so the caller can fall back to serving
// index.html (the bare shell), and for the feed once a scheduled post or
// announcement has gone live since the build: the baked list predates it, and
// the shell renders a current one client-side until the next deploy
// (article-schedule.ts).
//
// The three home pages are not on the list (2026-10-03). Their only dated part
// is the News box, which the client redraws current anyway, and the shell they
// used to fall back to is the English one: /zh-hans answered with an English
// title, lang="en" and no content from 09:00 PT on any announcement day until
// the next release, while it ranks on Bing for 象棋在线. One stale News line
// in the baked page is the better trade.
const SCHEDULE_DATED_PAGES: ReadonlySet<string> = new Set(['feed.html']);

export async function servePrerenderedPage(params: {
  response: ServerResponse;
  staticDir: string;
  file: string;
  pathname?: string;
  practiceStudies?: typeof persistence.getPracticeStudiesBySlug;
}): Promise<void> {
  if (
    (SCHEDULE_DATED_PAGES.has(params.file) || params.file.startsWith('feed-')) &&
    prerenderedIndexIsStale(await readArticleSchedule(params.staticDir))
  ) {
    throw new Error(`${params.file} predates a scheduled entry that is now live`);
  }
  let html = await fs.readFile(resolve(params.staticDir, params.file), 'utf-8');
  const practice = await practiceRouteBody(params.pathname ?? '', params.practiceStudies).catch(
    () => null,
  );
  if (practice) {
    // Replace the hidden, baked sidebar with today's complete hidden shelf.
    // Keep the built head and all its stylesheet links intact.
    html = html.replace(
      /(<div id="app"[^>]*>)[\s\S]*(<\/div>)/,
      (_match, root, end) => `${root}<div class="crawler-copy">${practice}</div>${end}`,
    );
  }
  await sendHtml(params.response, 200, html);
}

// The sitemap is an index of sections rather than one list, so Search
// Console and Bing Webmaster report submitted-vs-indexed per section. Measured
// 2026-09-25 over a week of proxy logs: 94% of Googlebot's page fetches went to
// study chapters (98% of a single 6,362-URL sitemap), while 8 of 36 rules URLs
// and 19 of 66 blog URLs were fetched at all. One list could not say which of
// those the index actually kept.
// Players and broadcasts (#458) are their own sections for the same reason:
// they are dynamic pages dated from their latest game, and the index should
// report on them apart from the hand-listed routes.
//
// Study chapters had a section of their own until SEO backlog D8 (2026-10-01):
// 1,373 of the sitemap's 1,492 URLs, each about forty words on the study's
// shell, mostly folded as duplicates. A chapter now canonicalises to its study
// (serveStudyPage) and only the study roots are listed. The per-study chapter
// selection that section used is in git history if a chapter set earns its way
// back.
//
// Individual puzzle pages had a section (sitemap-puzzles.xml, from #962) until
// 2026-12-15: about 70% of the URLs submitted, one search click in 28 days.
// They are noindex now (isNoindexRoute) and the old file path 404s.
export const SITEMAP_SECTIONS = [
  'pages',
  'studies',
  'players',
  'broadcasts',
  'historical',
] as const;
export type SitemapSection = (typeof SITEMAP_SECTIONS)[number];

export function sitemapSectionFromPath(pathname: string): SitemapSection | null {
  const match = /^\/sitemap-([a-z]+)\.xml$/.exec(pathname);
  const section = match?.[1];
  return SITEMAP_SECTIONS.find((known) => known === section) ?? null;
}

// Sitemaps change when content lands, a few times a day at most, and a crawler
// fetching one should not wait on the server: an hour at the edge and in the
// crawler's cache (#1347). A section whose read failed is sent no-store.
export const SITEMAP_CACHE_CONTROL = 'public, max-age=3600';

export function serveSitemapIndex(params: { response: ServerResponse; publicHost: string }): void {
  const body = SITEMAP_SECTIONS.map(
    (section) => `  <sitemap><loc>${params.publicHost}/sitemap-${section}.xml</loc></sitemap>`,
  ).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
  params.response.writeHead(200, {
    'content-type': 'application/xml; charset=utf-8',
    'cache-control': SITEMAP_CACHE_CONTROL,
  });
  params.response.end(xml);
}

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

// Every public study. listTopPublicStudies clamps a page to 50, and the sitemap
// once asked it for 100 in one call: past the fiftieth study the oldest would
// have dropped out of the sitemap one by one, silently, as new ones landed.
async function listEveryPublicStudy(): Promise<persistence.PublicStudySummary[]> {
  const pageSize = 50;
  const seen = new Map<string, persistence.PublicStudySummary>();
  for (let offset = 0; offset < 5_000; offset += pageSize) {
    const page = await persistence.listTopPublicStudies(pageSize, undefined, offset);
    for (const summary of page) seen.set(summary.id, summary);
    if (page.length < pageSize) break;
  }
  return [...seen.values()];
}

// Each study URL is listed once per interface language. serveStudyPage
// already renders a localized name, description and body at the prefixed
// path AND emits hreflang naming all three, so listing only the English URL
// told a crawler the alternates existed and then never pointed at them.
export type StudySectionSources = {
  studies(): Promise<persistence.PublicStudySummary[]>;
  chapterVersions(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  study(id: string): Promise<persistence.StudyWithChapters | null>;
};

const liveStudySectionSources: StudySectionSources = {
  studies: listEveryPublicStudy,
  chapterVersions: persistence.listStudyChapterVersions,
  study: persistence.getStudyById,
};

const STUDY_SITEMAP_PAGES = Object.entries(STUDY_LOCALE_BY_SLUG).map(([slug, locale]) => ({
  locale,
  localePath: slug === 'en' ? '' : `/${slug}`,
}));

/** The studies section. A study is read and rendered only when its version
 *  moved (#1453): the summary row (the study's updated_at, its chapter count,
 *  owner and names) plus its chapters' count and latest change, which every
 *  study and chapter writer moves. */
export async function studySitemapEntries(
  verdicts: SitemapVerdictCache<boolean>,
  sources: StudySectionSources = liveStudySectionSources,
): Promise<SitemapEntry[]> {
  const entries: SitemapEntry[] = [];
  const yieldSlice = sliceYielder(SITEMAP_SLICE_MS);
  const summaries = await sources.studies();
  const chapterVersions = await sources.chapterVersions(summaries.map((summary) => summary.id));
  const walk = verdicts.walk();
  for (const summary of summaries) {
    await yieldSlice();
    const version = `${JSON.stringify(summary)}|${chapterVersions.get(summary.id) ?? ''}`;
    const listed = await walk.judge(summary.id, version, async () => {
      const study = await sources.study(summary.id);
      if (study?.visibility !== 'public' || studyHiddenFromCrawlers(study)) return false;
      // A page's head advertises the complete group; every member must have a body.
      return studyMeetsSitemapFloor(study, STUDY_SITEMAP_PAGES, yieldSlice);
    });
    if (!listed) continue;
    const basePath = `/study/${encodeURIComponent(summary.id)}`;
    const alternates = localeAlternates(basePath);
    for (const slug of Object.keys(STUDY_LOCALE_BY_SLUG)) {
      const localePath = slug === 'en' ? '' : `/${slug}`;
      entries.push({
        path: `${localePath}${basePath}`,
        lastmod: isoDate(summary.updatedAt),
        alternates,
      });
    }
  }
  walk.finish();
  return entries;
}

// One section of the sitemap. 'pages' is the static content routes plus every
// pre-rendered article (discovered from dist/blog/*.html, so the published set
// stays the single source of truth in articles-data -> prerender output).
// Public studies are indexable dynamic content (each serves real per-study meta
// AND a server-rendered body via serveStudyPage); absent persistence (in-memory
// dev) the study sections are empty.
export async function serveSitemap(params: {
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  section: SitemapSection;
}): Promise<void> {
  let entries: SitemapEntry[];
  let cacheControl = SITEMAP_CACHE_CONTROL;
  if (params.section === 'pages') {
    entries = await pageSitemapEntries(params.staticDir);
  } else {
    let failed = false;
    entries = await cachedSectionEntries(params.section, params.staticDir).catch(() => {
      failed = true;
      return [] as SitemapEntry[];
    });
    // An empty section standing in for a failed read must not sit at the edge
    // for an hour; the next fetch should try again.
    if (failed) cacheControl = 'no-store';
  }
  const xml = sitemapXml(
    entries.filter((entry) => sitemapPathIsTracked(entry.path)),
    params.publicHost,
  );
  params.response.writeHead(200, {
    'content-type': 'application/xml; charset=utf-8',
    'cache-control': cacheControl,
  });
  params.response.end(xml);
}

// Every section but 'pages' renders each of its pages to check it against the
// body floor, inside the request: on prod (2026-12-08, #1347) players took
// 18-20 s even with the player index warm, broadcasts 9.4 s, puzzles 3.0 s,
// studies 2.6 s, historical 1.1 s. Each section is built once per process (at
// boot, by warmSitemaps), then served from the last good copy while one
// rebuild runs behind it; a failed rebuild keeps the old copy. Only a section
// that has never built makes a request wait, and only its failure goes out
// no-store. Sitemaps change when content lands, and the response itself is
// cached for an hour, so half an hour before a rebuild is due costs nothing.
export const SITEMAP_SECTION_FRESH_MS = 30 * 60_000;

type DynamicSitemapSection = Exclude<SitemapSection, 'pages'>;

// The order warmSitemaps builds them in: slowest first, since players and
// broadcasts are what a crawler fetching straight after a deploy would wait on.
export const DYNAMIC_SITEMAP_SECTIONS: readonly DynamicSitemapSection[] = [
  'players',
  'broadcasts',
  'studies',
  'historical',
];

// Each loader keeps its own floor verdicts (sitemap-verdicts.ts, #1453), so a
// refresh renders only the pages whose version moved since the last one.
function sectionLoader(
  section: DynamicSitemapSection,
  staticDir: string,
): () => Promise<SitemapEntry[]> {
  switch (section) {
    case 'studies': {
      const verdicts = sitemapVerdictCache<boolean>();
      return () => studySitemapEntries(verdicts);
    }
    case 'players': {
      // A player's version misses board-only edits; see playerSitemapVersions.
      const verdicts = sitemapVerdictCache<SitemapPageVerdict>({ recheckMs: SITEMAP_RECHECK_MS });
      return async () =>
        persistence.isInitialized()
          ? playerSectionEntries(verdicts, livePlayerSectionSources(staticDir))
          : [];
    }
    case 'broadcasts': {
      const verdicts = sitemapVerdictCache<SitemapPageVerdict>();
      return async () =>
        persistence.isInitialized()
          ? broadcastSectionEntries(verdicts, liveBroadcastSectionSources)
          : [];
    }
    case 'historical':
      return () => archiveSitemapEntries('historical', undefined, staticDir);
  }
}

// Section rebuilds take turns. Each is half an hour fresh, so after a boot they
// all fall stale together, and on prod (2026-12-13, #1379) four ran at once.
// Every loader hands the loop back after a slice, but four yielding together
// resume in the same loop turn and run their slices back to back; one at a
// time keeps a turn to one slice of sitemap work.
const oneSectionAtATime = serialQueue();

/** One section's stale-while-revalidate cache. serveSitemap keeps one per
 *  section and staticDir; tests pass their own loader and clock. */
export function sitemapSectionCache(
  section: DynamicSitemapSection,
  staticDir: string,
  opts: { load?: () => Promise<SitemapEntry[]>; now?: () => number } = {},
): () => Promise<SitemapEntry[]> {
  const load = opts.load ?? sectionLoader(section, staticDir);
  // A refresh outlives the request that found the copy stale (#1379). The job
  // names its section, so a stall logged beside it says which one ran (#1447).
  const refresh = () =>
    oneSectionAtATime(() => observeBackgroundJob(`sitemap_section_refresh:${section}`, load));
  return staleWhileRevalidate(refresh, {
    freshMs: SITEMAP_SECTION_FRESH_MS,
    staleMs: Number.POSITIVE_INFINITY,
    ...(opts.now ? { now: opts.now } : {}),
  });
}

const sitemapSectionCaches = new Map<string, () => Promise<SitemapEntry[]>>();

function cachedSectionEntries(
  section: DynamicSitemapSection,
  staticDir: string,
): Promise<SitemapEntry[]> {
  // Absent persistence there is nothing to cache, and a test that initializes
  // it later in the same process must not get an empty copy.
  if (!persistence.isInitialized()) return Promise.resolve([]);
  const key = `${section}\n${staticDir}`;
  let read = sitemapSectionCaches.get(key);
  if (!read) {
    read = sitemapSectionCache(section, staticDir);
    sitemapSectionCaches.set(key, read);
  }
  return read();
}

/** Build every dynamic section once, off the boot path, so the first crawler
 *  fetch after a deploy reads a warm copy. One section at a time, so boot is
 *  not hit with five page-rendering walks at once; a failure is left for the
 *  first request to retry and the next section still builds. The timer is
 *  unref'd so it never holds a process open. Returns the timer and the chain's
 *  completion, so a caller can clear the one or await the other. */
export function warmSitemaps(
  staticDir: string,
  opts: {
    delayMs?: number;
    read?: (section: DynamicSitemapSection) => Promise<SitemapEntry[]>;
  } = {},
): { timer: NodeJS.Timeout; done: Promise<void> } {
  const read = opts.read ?? ((section) => cachedSectionEntries(section, staticDir));
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const done = started.then(() =>
    observeBackgroundJob('sitemap_warmup', async () => {
      for (const section of DYNAMIC_SITEMAP_SECTIONS) await read(section).catch(() => {});
    }),
  );
  const timer = setTimeout(start, opts.delayMs ?? 10_000);
  timer.unref();
  return { timer, done };
}

/** A player or broadcast page's floor verdict: null when it stays out of the
 *  sitemap, else the locale group its hreflang alternates come from. */
export type SitemapPageVerdict = { localeGroup?: string } | null;

type RenderedSitemapPage = {
  body?: string;
  noindex?: boolean;
  meta?: { localeGroup?: string };
};

function pageVerdict(path: string, page: RenderedSitemapPage | null): SitemapPageVerdict {
  if (!page?.body || page.noindex || !bodyMeetsSitemapFloor(path, page.body)) return null;
  return page.meta?.localeGroup ? { localeGroup: page.meta.localeGroup } : {};
}

// The walk both sections share: each tracked entry is rendered and judged
// only when its version moved (an entry with no version is judged every time).
async function judgedPageEntries(
  candidates: readonly { path: string; lastmod?: string }[],
  versions: ReadonlyMap<string, string>,
  verdicts: SitemapVerdictCache<SitemapPageVerdict>,
  page: (path: string) => Promise<RenderedSitemapPage | null>,
): Promise<SitemapEntry[]> {
  const entries: SitemapEntry[] = [];
  const yieldSlice = sliceYielder(SITEMAP_SLICE_MS);
  const walk = verdicts.walk();
  for (const entry of candidates) {
    await yieldSlice();
    if (!sitemapPathIsTracked(entry.path)) continue;
    const judge = async () => pageVerdict(entry.path, await page(entry.path));
    const version = versions.get(entry.path);
    const verdict =
      version === undefined ? await judge() : await walk.judge(entry.path, version, judge);
    if (!verdict) continue;
    // The index and each player or event page also answer under /zh-hans and
    // /zh-hant (#1314).
    entries.push(
      verdict.localeGroup ? { ...entry, alternates: localeAlternates(verdict.localeGroup) } : entry,
    );
  }
  walk.finish();
  return entries;
}

export type PlayerSectionSources = {
  players(): Promise<readonly XiangqiPlayerRecord[]>;
  puzzleCounts(): Promise<ReadonlyMap<string, number>>;
  page(path: string): Promise<PlayerPage | null>;
};

function livePlayerSectionSources(staticDir: string): PlayerSectionSources {
  return {
    players: cachedPlayers,
    puzzleCounts: () => playerPuzzleCounts(),
    page: (path) => livePlayerPage(path, staticDir),
  };
}

// Absent persistence (in-memory dev) there is no archive and both are empty.
export async function playerSectionEntries(
  verdicts: SitemapVerdictCache<SitemapPageVerdict>,
  sources: PlayerSectionSources,
): Promise<SitemapEntry[]> {
  const players = await sources.players();
  const versions = playerSitemapVersions(players, await sources.puzzleCounts());
  return judgedPageEntries(playerSitemapEntries(players), versions, verdicts, sources.page);
}

export type BroadcastSectionSources = {
  rounds(): Promise<BroadcastRoundDate[]>;
  tourVersions(): Promise<ReadonlyMap<string, string>>;
  page(path: string): Promise<BroadcastPage | null>;
};

const liveBroadcastSectionSources: BroadcastSectionSources = {
  rounds: listBroadcastRoundDates,
  tourVersions: listBroadcastTourVersions,
  page: (path) => liveBroadcastPage(path),
};

export async function broadcastSectionEntries(
  verdicts: SitemapVerdictCache<SitemapPageVerdict>,
  sources: BroadcastSectionSources,
): Promise<SitemapEntry[]> {
  const candidates = broadcastSitemapEntries(await sources.rounds());
  const tourVersions = await sources.tourVersions();
  // An event or round page is built from its event's rows; the index from
  // every listed event's.
  const index = [...tourVersions].map(([slug, version]) => `${slug}=${version}`).join('\n');
  const versions = new Map<string, string>();
  for (const entry of candidates) {
    const route = parseBroadcastRoute(entry.path);
    const version =
      route?.kind === 'index'
        ? index
        : route?.kind === 'tour' || route?.kind === 'round'
          ? tourVersions.get(route.slug)
          : undefined;
    if (version !== undefined) versions.set(entry.path, version);
  }
  return judgedPageEntries(candidates, versions, verdicts, sources.page);
}

export async function pageSitemapEntries(staticDir: string): Promise<SitemapEntry[]> {
  const baked = await fs
    .readFile(resolve(staticDir, 'prerender-sitemap.json'), 'utf8')
    .then((json) => JSON.parse(json) as Array<SitemapEntry & { contentChars?: number }>)
    .catch(() => []);
  const bakedPaths = new Set(baked.map((record) => record.path));
  const dates = await serverBodyDates().catch(() => new Map<string, string>());
  const staleIndex = prerenderedIndexIsStale(await readArticleSchedule(staticDir));
  const entries: SitemapEntry[] = SITEMAP_STATIC_ROUTES.flatMap((path) => {
    const record = baked.find((entry) => entry.path === path);
    const contract = sitemapContract(path)!;
    // Server-body routes use the build for dates and alternates, not body copy.
    if (
      contract.source === 'prerender' &&
      !contract.knownGap &&
      record?.contentChars !== undefined &&
      record.contentChars <
        Math.max(150, contract.minChars, Math.floor(contract.baselineChars * 0.6))
    )
      return [];
    // A build with no repository history records pages without dates; they stay
    // listed without <lastmod>. A route with neither a build record nor a server
    // body date has no evidence of a body and stays out.
    const lastmod = dates.get(path) ?? record?.lastmod;
    return record || lastmod ? [{ path, lastmod, alternates: record?.alternates }] : [];
  });
  for (const record of baked) {
    const article = /^\/(?:zh-han[st]\/)?(?:blog|rules)\/([^/]+)$/.exec(record.path);
    if (article && articleIsIndexable(decodeURIComponent(article[1]!))) entries.push(record);
  }
  return entries.filter(
    (entry) =>
      !(staleIndex && /^\/(?:zh-han[st]\/)?(?:blog|feed)(?:\/\d{4}-\d{2})?$/.test(entry.path)) &&
      sitemapPathIsTracked(entry.path) &&
      (entry.alternates ?? []).every(
        (alternate) =>
          sitemapPathIsTracked(alternate.path) &&
          (bakedPaths.has(alternate.path) || !!sitemapContract(alternate.path)?.knownGap),
      ),
  );
}

export async function serveArticlePage(params: {
  slug: string;
  // Which URL space the request arrived on. Rules docs are canonical under
  // /rules/<slug>, everything else under /blog/<slug>; a mismatch 301s. The
  // legacy 'articles' base is never canonical, so a request on /articles/<slug>
  // always 301s to its /blog (or /rules) home.
  base: 'blog' | 'rules' | 'articles';
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  langPrefix?: string;
  // The request's raw '?...' query, carried onto any redirect so a tagged link
  // keeps its utm_* parameters through the hop.
  search?: string;
}): Promise<void> {
  // Resolve any renamed legacy slug, then 301 if the slug was renamed or the URL
  // space doesn't match the article's canonical base (rules vs blog), preserving
  // the language prefix. This single redirect covers legacy /articles/<slug> ->
  // /blog (or /rules), the old *-rules / *-rules-primer slugs, and the reverse
  // /rules/<article> -> /blog/<article>.
  const resolved = Object.hasOwn(RENAMED_ARTICLE_SLUGS, params.slug)
    ? RENAMED_ARTICLE_SLUGS[params.slug]!
    : params.slug;
  if (!Object.hasOwn(ARTICLE_META, resolved)) {
    await serveNotFoundShell({ response: params.response, staticDir: params.staticDir });
    return;
  }
  const canonicalBase = canonicalArticleBase(resolved);
  const prefix = params.langPrefix ? `/${params.langPrefix}` : '';
  if (resolved !== params.slug || params.base !== canonicalBase) {
    params.response.writeHead(301, {
      location: withRequestQuery(`${prefix}/${canonicalBase}/${resolved}`, params.search ?? ''),
    });
    params.response.end();
    return;
  }

  // A scheduled post (article-schedule.ts) is not public before its moment:
  // no prerendered file exists, and the shell fallback below would hand a
  // crawler a 200 with real meta for a page the client then 404s.
  if (articleIsScheduledAhead(await readArticleSchedule(params.staticDir), params.slug)) {
    await serveNotFoundShell({ response: params.response, staticDir: params.staticDir });
    return;
  }

  // Published articles are pre-rendered at build time (apps/web/scripts/
  // prerender-articles.mjs): prose + meta baked into the document so crawlers
  // and LLMs see real content, not an empty #app. Translated variants live under
  // dist/<lang>/<base>/<slug>.html. Serve the file when present; the client SPA
  // still boots and rebuilds #app on takeover. Slug + lang are charset-validated
  // so a decoded path can't escape the dist root.
  if (
    /^[a-z0-9-]+$/.test(params.slug) &&
    (params.langPrefix === undefined || /^zh-han[st]$/.test(params.langPrefix))
  ) {
    const segments = params.langPrefix
      ? [params.staticDir, params.langPrefix, canonicalBase, `${params.slug}.html`]
      : [params.staticDir, canonicalBase, `${params.slug}.html`];
    const prerendered = await fs.readFile(resolve(...segments), 'utf-8').catch(() => null);
    if (prerendered !== null) {
      await sendHtml(params.response, 200, prerendered);
      return;
    }

    // A published English prerender with no matching localized file means the
    // translation has not crossed its review gate. Redirect to the complete
    // English article instead of booting the SPA into a mixed-language page.
    // Keep this temporary so a future reviewed translation can claim the URL.
    if (params.langPrefix) {
      const englishPath = resolve(params.staticDir, canonicalBase, `${params.slug}.html`);
      const englishPrerender = await fs.readFile(englishPath, 'utf-8').catch(() => null);
      if (englishPrerender !== null) {
        params.response.writeHead(302, {
          location: withRequestQuery(`/${canonicalBase}/${params.slug}`, params.search ?? ''),
        });
        params.response.end();
        return;
      }
    }
  }

  // Fallback for draft/outline articles (not pre-rendered): shell + meta only.
  // Published language-prefixed routes without a reviewed translation redirect
  // above; drafts can still use the shell in development.
  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  const article = ARTICLE_META[params.slug];
  if (article) {
    const url = `${params.publicHost}/${canonicalBase}/${encodeURIComponent(params.slug)}`;
    html = injectPageMeta(html, {
      title: `${article.title} | Mistboard`,
      description: article.description,
      url,
      imageUrl: articleOgImageUrl(params.publicHost, params.slug, params.langPrefix),
    });
    html = html.replace('</head>', `<link rel="canonical" href="${escapeHtml(url)}"></head>`);
    if (!articleIsIndexable(params.slug)) {
      html = setRobotsMeta(html, 'noindex, follow');
    }
  }
  await sendHtml(params.response, 200, html);
}

// Preserve the baked index and all its styles when a schedule advances. The
// supplement is replaced on client mount and never adds a first-paint panel.
export function articleIndexUpdates(
  schedule: ArticleSchedule,
  kind: 'article' | 'rules',
  locale: 'en' | 'zh-hans' | 'zh-hant',
  view: 'mistboard' | 'community' = 'mistboard',
  now: number = Date.now(),
): string {
  const items: string[] = [];
  for (const [slug, liveAt] of [...schedule.scheduled].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  )) {
    if (liveAt <= schedule.builtAt || liveAt > now) continue;
    const entry = schedule.indexEntries.get(slug);
    if (entry === null) continue;
    const meta = ARTICLE_META[slug];
    if (
      entry
        ? entry.kind !== kind || (kind === 'article' && entry.publisher !== view)
        : !meta || !articleIsIndexable(slug) || meta.kind !== kind || view === 'community'
    )
      continue;
    // Older schedules have no card data. Their posts are Mistboard-authored;
    // reuse the generated title, never an English summary on a Chinese page.
    const copy =
      entry?.locales[locale] ??
      (meta
        ? {
            title: locale === 'en' ? meta.title : (meta.zhTitles?.[locale] ?? meta.title),
            summary: locale === 'en' && kind === 'article' ? meta.description : '',
            href: `${locale !== 'en' && meta.zhTitles ? `/${locale}` : ''}/${kind === 'rules' ? 'rules' : 'blog'}/${slug}`,
          }
        : null);
    if (!copy) continue;
    items.push(
      `<li><a href="${escapeHtml(copy.href)}">${escapeHtml(copy.title)}</a>${copy.summary ? `<p>${escapeHtml(copy.summary)}</p>` : ''}</li>`,
    );
  }
  return items.length
    ? `<div class="crawler-copy" data-article-index-updates><ul>${items.join('')}</ul></div>`
    : '';
}

async function supplementArticleIndex(
  html: string,
  staticDir: string,
  kind: 'article' | 'rules',
  locale: 'en' | 'zh-hans' | 'zh-hant',
  view: 'mistboard' | 'community' = 'mistboard',
): Promise<string> {
  const copy = articleIndexUpdates(await readArticleSchedule(staticDir), kind, locale, view);
  // A callback keeps literal dollar signs in catalog strings out of replace's
  // replacement syntax. Existing baked markup and head links stay intact.
  // These built templates end #app at the body's last div. Hide the whole
  // stale render together: a hidden list alone would reserve space above a
  // visible index and shift it when the app removes that list.
  return copy
    ? html.replace(
        /(<div id="app"[^>]*>)([\s\S]*)(<\/div>)/,
        (_match, root, body, end) =>
          `${root}<div class="crawler-copy" data-article-index-fallback>${copy}${body}</div>${end}`,
      )
    : html;
}

export async function serveArticlesIndexPage(params: {
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  langPrefix?: string;
  view?: 'community' | 'mistboard';
}): Promise<void> {
  const langKey =
    params.langPrefix === 'zh-hans' || params.langPrefix === 'zh-hant' ? params.langPrefix : 'en';

  {
    const file = params.view === 'community' ? 'blog/community.html' : 'blog.html';
    const bakedFile = langKey === 'en' ? file : `${langKey}/${file}`;
    const prerendered = await fs
      .readFile(resolve(params.staticDir, bakedFile), 'utf-8')
      .catch(() => null);
    if (prerendered !== null) {
      await sendHtml(
        params.response,
        200,
        await supplementArticleIndex(
          prerendered,
          params.staticDir,
          'article',
          langKey,
          params.view,
        ),
      );
      return;
    }
  }

  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  const meta = ARTICLES_INDEX_META[langKey];
  const copy = params.view === 'community' ? COMMUNITY_INDEX_META[langKey] : meta;
  if (langKey !== 'en') {
    html = html.replace('<html lang="en">', `<html lang="${meta.htmlLang}">`);
  }
  html = injectPageMeta(html, {
    title: copy.title,
    description: copy.description,
    url: `${params.publicHost}${langKey === 'en' ? '' : `/${langKey}`}/blog${
      params.view === 'community' ? '/community' : ''
    }`,
  });
  await sendHtml(
    params.response,
    200,
    await supplementArticleIndex(html, params.staticDir, 'article', langKey, params.view),
  );
}

/**
 * /blog/co-tuong and /blog/xadrez-chines (#1332). The baked file is served as
 * it is: the client re-renders the list on mount with its own clock, so a page
 * that went live since the build shows to readers at once and to crawlers from
 * the next build. Without a baked file, the shell in the page's language with
 * its meta and a self-referencing canonical; no hreflang, as baked.
 */
export async function serveContentLanguageIndexPage(params: {
  slug: string;
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
}): Promise<void> {
  const meta = CONTENT_LANGUAGE_INDEX_META[params.slug];
  if (!meta) throw new Error(`not a content-language index: ${params.slug}`);
  const prerendered = await fs
    .readFile(resolve(params.staticDir, `blog/${params.slug}.html`), 'utf-8')
    .catch(() => null);
  if (prerendered !== null) {
    await sendHtml(params.response, 200, prerendered);
    return;
  }
  const url = `${params.publicHost}/blog/${params.slug}`;
  let html = await fs.readFile(resolve(params.staticDir, 'index.html'), 'utf-8');
  html = html.replace('<html lang="en">', `<html lang="${meta.htmlLang}">`);
  html = injectPageMeta(html, { title: meta.title, description: meta.description, url });
  html = html.replace('</head>', `<link rel="canonical" href="${url}"></head>`);
  await sendHtml(params.response, 200, html);
}

export async function serveRulesIndexPage(params: {
  response: ServerResponse;
  publicHost: string;
  staticDir: string;
  langPrefix?: string;
}): Promise<void> {
  const langKey =
    params.langPrefix === 'zh-hans' || params.langPrefix === 'zh-hant' ? params.langPrefix : 'en';

  // Each locale's rules index is prerendered (rules.html, zh-hans/rules.html,
  // zh-hant/rules.html) with its own canonical and the locale group's
  // hreflang; until 2026-10-02 all three answered with the bare shell. The
  // tile list keeps its baked content and gains newly live entries below.
  {
    const bakedFile = langKey === 'en' ? 'rules.html' : `${langKey}/rules.html`;
    const prerendered = await fs
      .readFile(resolve(params.staticDir, bakedFile), 'utf-8')
      .catch(() => null);
    if (prerendered !== null) {
      await sendHtml(
        params.response,
        200,
        await supplementArticleIndex(prerendered, params.staticDir, 'rules', langKey),
      );
      return;
    }
  }

  const indexPath = resolve(params.staticDir, 'index.html');
  let html = await fs.readFile(indexPath, 'utf-8');
  const meta = RULES_INDEX_META[langKey];
  if (langKey !== 'en') {
    html = html.replace('<html lang="en">', `<html lang="${meta.htmlLang}">`);
  }
  const url = `${params.publicHost}${langKey === 'en' ? '' : `/${langKey}`}/rules`;
  html = injectPageMeta(html, {
    title: meta.title,
    description: meta.description,
    url,
  });
  // The fallback names the same canonical and alternates as the baked file, so
  // a crawler that lands on it sees one page in three languages either way.
  html = html.replace(
    '</head>',
    `<link rel="canonical" href="${url}">${localeAlternateLinks(params.publicHost, '/rules')}</head>`,
  );
  await sendHtml(
    params.response,
    200,
    await supplementArticleIndex(html, params.staticDir, 'rules', langKey),
  );
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
