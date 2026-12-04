// Head copy for the launched analysis boards other than xiangqi, in the three
// URL languages: /analysis/<slug>, /zh-hans/analysis/<slug>,
// /zh-hant/analysis/<slug>. Xiangqi keeps its hand-written entries in
// SPA_ROUTE_META (象棋AI is a search term of its own).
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
import { LOCALIZED_ANALYSIS_SLUGS } from './server-policy.js';

type BoardFacts = {
  'zh-hans': string;
  'zh-hant': string;
  /** True when the board runs an engine in the browser. */
  engine: boolean;
  /** What the import panel takes: moves or a FEN, or a game record (Gomoku). */
  imports: 'fen' | 'game-record';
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
  gomoku: { 'zh-hans': '五子棋', 'zh-hant': '五子棋', engine: true, imports: 'game-record' },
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
  const imports = facts.imports === 'game-record' ? 'Import a game record' : 'Import a FEN';
  return {
    title,
    description: `Analyse ${label} positions on a free interactive board. ${imports}, branch variations, and share any position by link.`,
  };
}

function simplifiedCopy(facts: BoardFacts): { title: string; description: string } {
  const name = facts['zh-hans'];
  const imports =
    facts.imports === 'game-record' ? '可以导入对局记录，' : '可以粘贴 FEN 导入局面，';
  return {
    title: `${name}在线分析 · 免费${facts.engine ? '引擎' : ''}分析棋盘 | Mistboard`,
    description: `免费的${name}在线分析棋盘：在浏览器里${facts.engine ? '用引擎' : ''}在线分析任意${name}局面。${imports}摆出变化分支，用链接分享任何局面。无需下载，也无需注册账号。`,
  };
}

function traditionalCopy(facts: BoardFacts): { title: string; description: string } {
  const name = facts['zh-hant'];
  const imports =
    facts.imports === 'game-record' ? '可以匯入對局記錄，' : '可以貼上 FEN 匯入局面，';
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
