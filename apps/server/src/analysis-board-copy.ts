// Head copy for the launched analysis boards and board editors other than
// xiangqi, in the three URL languages: /analysis/<slug>, /zh-hans/analysis/<slug>,
// /zh-hant/analysis/<slug>, and the same for /editor/<slug>. Xiangqi keeps its
// hand-written entries in SPA_ROUTE_META (象棋AI and 摆残局 are search terms of
// their own).
//
// One template per language, filled with the site's published Chinese variant
// name (apps/web/src/i18n/shell.zh-hans.ts / shell.zh-hant.ts, variant.*). A
// board names an engine only when it runs one in the browser; the fog boards,
// Duck Xiangqi, Three Kingdoms Banqi and Fanfanqi have none, so their copy says
// board, import and branching.
//
// The prerendered files carry the same text (config/prerender-routes.json,
// metaByVariant); seo-meta-length.test.ts fails when the two differ.

import { maybeGameSpecForId } from '@mistboard/game';
import {
  LOCALIZED_ANALYSIS_SLUGS,
  LOCALIZED_EDITOR_SLUGS,
  unreleasedLocalizedAnalysisSlugs,
} from './server-policy.js';

type BoardFacts = {
  'zh-hans': string;
  'zh-hant': string;
  /** True when the board runs an engine in the browser. */
  engine: boolean;
  /** What the import panel takes: moves or a FEN, a game record (Gomoku), or
   *  nothing (Chinese Checkers has no import panel; its line lives in ?moves=). */
  imports: 'fen' | 'game-record' | 'none';
};

const BOARD_FACTS: Readonly<Record<string, BoardFacts>> = {
  jieqi: { 'zh-hans': '揭棋', 'zh-hant': '揭棋', engine: true, imports: 'fen' },
  banqi: { 'zh-hans': '暗棋', 'zh-hant': '暗棋', engine: true, imports: 'fen' },
  'three-kingdoms-banqi': {
    'zh-hans': '三国暗棋',
    'zh-hant': '三國暗棋',
    engine: false,
    imports: 'fen',
  },
  'ffq-banqi': { 'zh-hans': '翻翻棋', 'zh-hant': '翻翻棋', engine: false, imports: 'fen' },
  'duck-xiangqi': {
    'zh-hans': '鸭子象棋',
    'zh-hant': '鴨子象棋',
    engine: false,
    imports: 'fen',
  },
  'crazyhouse-xiangqi': {
    'zh-hans': '疯狂屋象棋',
    'zh-hant': '瘋狂屋象棋',
    engine: true,
    imports: 'fen',
  },
  'dark-xiangqi': {
    'zh-hans': '迷雾象棋',
    'zh-hant': '迷霧象棋',
    engine: false,
    imports: 'fen',
  },
  'dark-chess': {
    'zh-hans': '迷雾国际象棋',
    'zh-hant': '迷霧西洋棋',
    engine: false,
    imports: 'fen',
  },
  jungle: { 'zh-hans': '斗兽棋', 'zh-hant': '鬥獸棋', engine: true, imports: 'fen' },
  'jungle-flip': {
    'zh-hans': '翻翻兽棋',
    'zh-hant': '翻翻獸棋',
    engine: true,
    imports: 'fen',
  },
  go: { 'zh-hans': '围棋', 'zh-hant': '圍棋', engine: true, imports: 'fen' },
  gomoku: { 'zh-hans': '五子棋', 'zh-hant': '五子棋', engine: true, imports: 'game-record' },
  'chinese-checkers': {
    'zh-hans': '中国跳棋',
    'zh-hant': '中國跳棋',
    engine: true,
    imports: 'none',
  },
};

function englishCopy(slug: string, facts: BoardFacts): { title: string; description: string } {
  const label = maybeGameSpecForId(slug)?.publicName;
  if (!label) throw new Error(`analysis board ${slug} is not a game spec`);
  const title = `${label} Analysis Board | Mistboard`;
  // Jieqi's line predates this table (its prerendered page carried it first).
  if (slug === 'jieqi') {
    return {
      title,
      description:
        'Analyse jieqi (xiangqi with face-down pieces) positions with a free engine. Import moves or a FEN, branch variations, and share any position by link.',
    };
  }
  const imports =
    facts.imports === 'game-record'
      ? 'Import a game record'
      : facts.imports === 'none'
        ? 'Play both sides'
        : 'Import a FEN';
  return {
    title,
    description: `Analyse ${label} positions on a free interactive board. ${imports}, branch variations, and share any position by link.`,
  };
}

function simplifiedCopy(facts: BoardFacts): { title: string; description: string } {
  const name = facts['zh-hans'];
  const imports =
    facts.imports === 'game-record'
      ? '可以导入对局记录，'
      : facts.imports === 'none'
        ? '可以替双方走棋，'
        : '可以粘贴 FEN 导入局面，';
  return {
    title: `${name}在线分析 · 免费${facts.engine ? '引擎' : ''}分析棋盘 | Mistboard`,
    description: `免费的${name}在线分析棋盘：在浏览器里${facts.engine ? '用引擎' : ''}在线分析任意${name}局面。${imports}摆出变化分支，用链接分享任何局面。无需下载，也无需注册账号。`,
  };
}

function traditionalCopy(facts: BoardFacts): { title: string; description: string } {
  const name = facts['zh-hant'];
  const imports =
    facts.imports === 'game-record'
      ? '可以匯入對局記錄，'
      : facts.imports === 'none'
        ? '可以替雙方走棋，'
        : '可以貼上 FEN 匯入局面，';
  return {
    title: `${name}線上分析 · 免費${facts.engine ? '引擎' : ''}分析棋盤 | Mistboard`,
    description: `免費的${name}線上分析棋盤：在瀏覽器裡${facts.engine ? '用引擎' : ''}線上分析任意${name}局面。${imports}擺出變化分支，用連結分享任何局面。無需下載，也無需註冊帳號。`,
  };
}

export type AnalysisBoardRouteMeta = {
  title: string;
  description: string;
  htmlLang?: string;
  localeGroup: string;
};

/** The route entries for every launched board but xiangqi, keyed by path.
 *  Fail-closed: a launched slug with no facts above throws at load, so a newly
 *  launched board cannot serve a zh URL with English or empty copy. */
export function analysisBoardRouteMeta(
  slugs: readonly string[] = LOCALIZED_ANALYSIS_SLUGS,
): Record<string, AnalysisBoardRouteMeta> {
  const entries: Record<string, AnalysisBoardRouteMeta> = {};
  for (const slug of slugs) {
    if (slug === 'xiangqi') continue;
    const facts = BOARD_FACTS[slug];
    if (!facts) throw new Error(`analysis board ${slug} has a zh URL but no head copy`);
    const localeGroup = `/analysis/${slug}`;
    entries[localeGroup] = { ...englishCopy(slug, facts), localeGroup };
    entries[`/zh-hans/analysis/${slug}`] = {
      ...simplifiedCopy(facts),
      htmlLang: 'zh-Hans',
      localeGroup,
    };
    entries[`/zh-hant/analysis/${slug}`] = {
      ...traditionalCopy(facts),
      htmlLang: 'zh-Hant',
      localeGroup,
    };
  }
  return entries;
}

/** The head copy of an unreleased board's three URLs, only while its flag is
 *  on (server-policy.ts UNRELEASED_LOCALIZED_ANALYSIS). Read per request, not
 *  folded into SPA_ROUTE_META, so a flag-off server names no hidden board. */
export function unreleasedAnalysisBoardRouteMeta(
  pathname: string,
): AnalysisBoardRouteMeta | undefined {
  const match = /^(?:\/(?:zh-hans|zh-hant))?\/analysis\/([a-z0-9-]+)$/.exec(pathname);
  if (!match || !unreleasedLocalizedAnalysisSlugs().includes(match[1])) return undefined;
  return analysisBoardRouteMeta([match[1]])[pathname];
}

/** Editors whose men are stones, not pieces. */
const STONE_EDITORS = new Set(['go', 'gomoku']);
/** Editors whose position has no FEN: they copy the variant's own position code. */
const POSITION_CODE_EDITORS = new Set(['chinese-checkers']);

function editorEnglishCopy(slug: string): { title: string; description: string } {
  const label = maybeGameSpecForId(slug)?.publicName;
  if (!label) throw new Error(`board editor ${slug} is not a game spec`);
  return {
    title: `${label} Board Editor | Mistboard`,
    description: STONE_EDITORS.has(slug)
      ? `Set up any ${label} position by hand: place black and white stones, choose the side to move, copy its position, and send it to the free ${label} analysis board.`
      : `Set up any ${label} position by hand: place the pieces, choose the side to move, copy its ${POSITION_CODE_EDITORS.has(slug) ? 'position' : 'FEN'}, and send it to the free ${label} analysis board.`,
  };
}

function editorSimplifiedCopy(
  slug: string,
  facts: BoardFacts,
): { title: string; description: string } {
  const name = facts['zh-hans'];
  return {
    title: `${name}摆局 · 免费棋盘编辑器 | Mistboard`,
    description: `在棋盘编辑器里摆出任意${name}局面：逐个放置棋子，设定走棋方，实时得到${POSITION_CODE_EDITORS.has(slug) ? '局面代码' : '局面的 FEN'}，再一键送到${name}分析棋盘${facts.engine ? '让引擎分析' : '继续研究'}。免费，无需注册。`,
  };
}

function editorTraditionalCopy(
  slug: string,
  facts: BoardFacts,
): { title: string; description: string } {
  const name = facts['zh-hant'];
  return {
    title: `${name}擺局 · 免費棋盤編輯器 | Mistboard`,
    description: `在棋盤編輯器裡擺出任意${name}局面：逐個放置棋子，設定走棋方，即時得到${POSITION_CODE_EDITORS.has(slug) ? '局面代碼' : '局面的 FEN'}，再一鍵送到${name}分析棋盤${facts.engine ? '讓引擎分析' : '繼續研究'}。免費，無需註冊。`,
  };
}

/** The route entries for every launched board editor but xiangqi, keyed by
 *  path. Fail-closed like analysisBoardRouteMeta: a launched editor with no
 *  board facts throws at load. */
export function editorBoardRouteMeta(
  slugs: readonly string[] = LOCALIZED_EDITOR_SLUGS,
): Record<string, AnalysisBoardRouteMeta> {
  const entries: Record<string, AnalysisBoardRouteMeta> = {};
  for (const slug of slugs) {
    if (slug === 'xiangqi') continue;
    const facts = BOARD_FACTS[slug];
    if (!facts) throw new Error(`board editor ${slug} has a zh URL but no head copy`);
    const localeGroup = `/editor/${slug}`;
    entries[localeGroup] = { ...editorEnglishCopy(slug), localeGroup };
    entries[`/zh-hans/editor/${slug}`] = {
      ...editorSimplifiedCopy(slug, facts),
      htmlLang: 'zh-Hans',
      localeGroup,
    };
    entries[`/zh-hant/editor/${slug}`] = {
      ...editorTraditionalCopy(slug, facts),
      htmlLang: 'zh-Hant',
      localeGroup,
    };
  }
  return entries;
}
