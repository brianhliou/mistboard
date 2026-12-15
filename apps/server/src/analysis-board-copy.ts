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
// board, import and branching. Each zh description also carries one sentence
// on what the game is (BoardFacts.about), so it clears the 100-character zh
// floor in seo-meta-length.ts.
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
  /** One sentence on what the game is, per script, so a zh description says
   *  something about the game and clears the 100-character floor (#1441). */
  about: Readonly<{ 'zh-hans': string; 'zh-hant': string }>;
};

const BOARD_FACTS: Readonly<Record<string, BoardFacts>> = {
  jieqi: {
    'zh-hans': '揭棋',
    'zh-hant': '揭棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '揭棋除将帅外的棋子开局都背面朝上，第一次走动后才翻开。',
      'zh-hant': '揭棋除將帥外的棋子開局都背面朝上，第一次走動後才翻開。',
    },
  },
  banqi: {
    'zh-hans': '暗棋',
    'zh-hant': '暗棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '暗棋在半张象棋盘上进行，三十二枚棋子全部盖着，靠翻子和吃子定胜负。',
      'zh-hant': '暗棋在半張象棋盤上進行，三十二枚棋子全部蓋著，靠翻子和吃子定勝負。',
    },
  },
  'three-kingdoms-banqi': {
    'zh-hans': '三国暗棋',
    'zh-hant': '三國暗棋',
    engine: false,
    imports: 'fen',
    about: {
      'zh-hans': '三国暗棋用象棋走法，任何棋子都能吃任何棋子，先得 100 分者胜。',
      'zh-hant': '三國暗棋用象棋走法，任何棋子都能吃任何棋子，先得 100 分者勝。',
    },
  },
  'ffq-banqi': {
    'zh-hans': '翻翻棋',
    'zh-hant': '翻翻棋',
    engine: false,
    imports: 'fen',
    about: {
      'zh-hans': '翻翻棋在 4×8 棋盘上暗子对局，双方各有 60 点血，吃子扣血。',
      'zh-hant': '翻翻棋在 4×8 棋盤上暗子對局，雙方各有 60 點血，吃子扣血。',
    },
  },
  'duck-xiangqi': {
    'zh-hans': '鸭子象棋',
    'zh-hant': '鴨子象棋',
    engine: false,
    imports: 'fen',
    about: {
      'zh-hans': '鸭子象棋每走一步后，还要把双方共用的鸭子放到一个空点上。',
      'zh-hant': '鴨子象棋每走一步後，還要把雙方共用的鴨子放到一個空點上。',
    },
  },
  'crazyhouse-xiangqi': {
    'zh-hans': '疯狂屋象棋',
    'zh-hant': '瘋狂屋象棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '疯狂屋象棋里吃掉的棋子归你所有，可以打入空点。',
      'zh-hant': '瘋狂屋象棋裡吃掉的棋子歸你所有，可以打入空點。',
    },
  },
  'dark-xiangqi': {
    'zh-hans': '迷雾象棋',
    'zh-hant': '迷霧象棋',
    engine: false,
    imports: 'fen',
    about: {
      'zh-hans': '迷雾象棋按象棋规则行棋，但你只能看到己方棋子视野内的点。',
      'zh-hant': '迷霧象棋依象棋規則行棋，但你只能看到己方棋子視野內的點。',
    },
  },
  'dark-chess': {
    'zh-hans': '迷雾国际象棋',
    'zh-hant': '迷霧西洋棋',
    engine: false,
    imports: 'fen',
    about: {
      'zh-hans': '迷雾国际象棋里你只能看到己方棋子走得到的格子。',
      'zh-hant': '迷霧西洋棋裡你只能看到己方棋子走得到的格子。',
    },
  },
  jungle: {
    'zh-hans': '斗兽棋',
    'zh-hant': '鬥獸棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '斗兽棋在 7×9 棋盘上进行，八种动物按大小吃子，走进对方兽穴即胜。',
      'zh-hant': '鬥獸棋在 7×9 棋盤上進行，八種動物依大小吃子，走進對方獸穴即勝。',
    },
  },
  'jungle-flip': {
    'zh-hans': '翻翻兽棋',
    'zh-hant': '翻翻獸棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '翻翻兽棋是 4×4 的斗兽棋，所有动物开局都背面朝上。',
      'zh-hant': '翻翻獸棋是 4×4 的鬥獸棋，所有動物開局都背面朝上。',
    },
  },
  go: {
    'zh-hans': '围棋',
    'zh-hant': '圍棋',
    engine: true,
    imports: 'fen',
    about: {
      'zh-hans': '这里的围棋下 9 路小棋盘，按中国规则落子、提子和数子。',
      'zh-hant': '這裡的圍棋下 9 路小棋盤，依中國規則落子、提子和數子。',
    },
  },
  gomoku: {
    'zh-hans': '五子棋',
    'zh-hant': '五子棋',
    engine: true,
    imports: 'game-record',
    about: {
      'zh-hans': '五子棋在 15×15 棋盘上轮流落子，先在横竖斜任一方向连成五子者胜。',
      'zh-hant': '五子棋在 15×15 棋盤上輪流落子，先在橫直斜任一方向連成五子者勝。',
    },
  },
  'chinese-checkers': {
    'zh-hans': '中国跳棋',
    'zh-hant': '中國跳棋',
    engine: true,
    imports: 'none',
    about: {
      'zh-hans': '中国跳棋可以一步一走，也可以连跳，先把十枚棋子走进对面角落者胜。',
      'zh-hant': '中國跳棋可以一步一走，也可以連跳，先把十枚棋子走進對面角落者勝。',
    },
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
    description: `免费的${name}在线分析棋盘：在浏览器里${facts.engine ? '用引擎' : ''}在线分析任意${name}局面。${imports}摆出变化分支，用链接分享任何局面。${facts.about['zh-hans']}无需下载，也无需注册账号。`,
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
    description: `免費的${name}線上分析棋盤：在瀏覽器裡${facts.engine ? '用引擎' : ''}線上分析任意${name}局面。${imports}擺出變化分支，用連結分享任何局面。${facts.about['zh-hant']}無需下載，也無需註冊帳號。`,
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
    description: `在棋盘编辑器里摆出任意${name}局面：逐个放置棋子，设定走棋方，实时得到${POSITION_CODE_EDITORS.has(slug) ? '局面代码' : '局面的 FEN'}，再一键送到${name}分析棋盘${facts.engine ? '让引擎分析' : '继续研究'}。${facts.about['zh-hans']}在浏览器里免费使用，无需注册账号。`,
  };
}

function editorTraditionalCopy(
  slug: string,
  facts: BoardFacts,
): { title: string; description: string } {
  const name = facts['zh-hant'];
  return {
    title: `${name}擺局 · 免費棋盤編輯器 | Mistboard`,
    description: `在棋盤編輯器裡擺出任意${name}局面：逐個放置棋子，設定走棋方，即時得到${POSITION_CODE_EDITORS.has(slug) ? '局面代碼' : '局面的 FEN'}，再一鍵送到${name}分析棋盤${facts.engine ? '讓引擎分析' : '繼續研究'}。${facts.about['zh-hant']}在瀏覽器裡免費使用，不必註冊帳號。`,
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
