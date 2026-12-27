// Shared localized chrome for the article replay steppers (the banqi/jungle
// steppers carry their own richer tables with flip vocabulary; everything else
// uses this one). Copy rides per stepper family: the intro line names who moves
// first and the mover labels match that family's sides.
import type { ArticleLang } from './article-i18n.js';
import { currentLocale, type Locale } from './i18n/locale.js';

export type ReplayStepperFamily = 'xiangqi' | 'chess' | 'jieqi';

export type ReplayStepperCopy = {
  firstRole: string;
  secondRole: string;
  firstMove: string;
  previousMove: string;
  nextMove: string;
  lastMove: string;
  sliderLabel: string;
  start: string;
  intro: string;
  /** Intro when the line starts from a position with the second side to move. */
  introSecond: string;
  movePrefix: (moveNumber: number) => string;
  /** Labels the engine's preferred line under a move it faulted. */
  betterWas: string;
  /**
   * Labels a sideline under a move nobody faulted: a second key, an equally
   * fast mate, a book's alternative. "Better was" there claims a verdict the
   * line does not carry.
   */
  alsoWas: string;
  /**
   * Hover text for a judged move: the verdict, then what it cost.
   *
   * This is generated from the stored note by a regex rather than held as
   * prose, so the article translation-coverage gate structurally cannot see it
   * missing. It read 100% while every board on a Chinese page said "Blunder"
   * and "win chance given up" in English, which is the same shape as the
   * seoTitle gap: a checker measuring the wrong surface reports green.
   */
  judgment: Record<'??' | '?' | '?!' | '!!' | '!' | '!?', string>;
  /** "23.7% win chance given up" — the cost half of that hover text. */
  winChanceGivenUp: (percent: string) => string;
  /** Prefix on the numeric evaluation in the same hover text. */
  evalPrefix: string;
  /** "Red wins" from the side's own name; `draw` for the split point. */
  wins: (side: string) => string;
  draw: string;
  first: string;
  second: string;
  /** Suffix for the hand/reserve strip label ("Red reserve", "Sente hand"). */
  pocket: string;
  noPieces: string;
  /** The link under an article board whose game is in the broadcast archive. */
  fullAnalysis: string;
  /** Accessible name of the advantage chart under an article board. */
  advantageChart: string;
  /** The board menu's switch for the graph, one setting for every board. */
  hideEvalGraph: string;
  showEvalGraph: string;
  /** The chart's phase dividers, in the page's language. */
  phases: { opening: string; middlegame: string; endgame: string };
  /** The annotated board's ⋮ menu: its accessible name and its three items. */
  moreActions: string;
  flipBoard: string;
  backToStart: string;
  jumpToEnd: string;
};

type FamilyStrings = {
  intro: string;
  /** Intro for a line that starts from a position with the second side to move. */
  introSecond: string;
  first: string;
  second: string;
  pocket: string;
};

const COMMON: Record<
  ArticleLang | 'en',
  Omit<ReplayStepperCopy, keyof FamilyStrings | 'firstRole' | 'secondRole'>
> = {
  en: {
    firstMove: 'First move',
    previousMove: 'Previous move',
    nextMove: 'Next move',
    lastMove: 'Last move',
    sliderLabel: 'Move',
    start: 'Start',
    movePrefix: (moveNumber) => `Move ${moveNumber}`,
    noPieces: 'No pieces',
    betterWas: 'better was',
    alsoWas: 'also',
    judgment: {
      '??': 'Blunder',
      '?': 'Mistake',
      '?!': 'Inaccuracy',
      '!!': 'Brilliant',
      '!': 'Great',
      '!?': 'Speculative',
    },
    winChanceGivenUp: (percent) => `${percent}% win chance given up`,
    evalPrefix: 'eval',
    wins: (side) => `${side} wins`,
    draw: 'Draw',
    fullAnalysis: 'Full game analysis',
    advantageChart: 'Engine evaluation over the game. Click to jump to a move.',
    hideEvalGraph: 'Hide eval graph',
    showEvalGraph: 'Show eval graph',
    moreActions: 'More',
    flipBoard: 'Flip the board',
    backToStart: 'Back to the start',
    jumpToEnd: 'Jump to the end',
    phases: { opening: 'Opening', middlegame: 'Middlegame', endgame: 'Endgame' },
  },
  'zh-Hans': {
    firstMove: '第一步',
    previousMove: '上一步',
    nextMove: '下一步',
    lastMove: '最后一步',
    sliderLabel: '着法',
    start: '开始',
    movePrefix: (moveNumber) => `第 ${moveNumber} 回合`,
    noPieces: '无持子',
    betterWas: '更好的走法',
    alsoWas: '另一着法',
    judgment: {
      '??': '漏着',
      '?': '错着',
      '?!': '不精确',
      '!!': '妙手',
      '!': '好棋',
      '!?': '有趣之着',
    },
    winChanceGivenUp: (percent) => `胜率损失 ${percent}%`,
    evalPrefix: '评估',
    wins: (side) => `${side}胜`,
    draw: '和棋',
    fullAnalysis: '全局引擎分析',
    advantageChart: '优势图，点击可跳到该步',
    hideEvalGraph: '隐藏优势图',
    showEvalGraph: '显示优势图',
    moreActions: '更多',
    flipBoard: '翻转棋盘',
    backToStart: '回到开始',
    jumpToEnd: '跳到最后一步',
    phases: { opening: '开局', middlegame: '中局', endgame: '残局' },
  },
  'zh-Hant': {
    firstMove: '第一步',
    previousMove: '上一步',
    nextMove: '下一步',
    lastMove: '最後一步',
    sliderLabel: '著法',
    start: '開始',
    movePrefix: (moveNumber) => `第 ${moveNumber} 回合`,
    noPieces: '無持子',
    betterWas: '更好的走法',
    alsoWas: '另一著法',
    judgment: {
      '??': '漏著',
      '?': '錯著',
      '?!': '不精確',
      '!!': '妙手',
      '!': '好棋',
      '!?': '有趣之著',
    },
    winChanceGivenUp: (percent) => `勝率損失 ${percent}%`,
    evalPrefix: '評估',
    wins: (side) => `${side}勝`,
    draw: '和棋',
    fullAnalysis: '全局引擎分析',
    advantageChart: '優勢圖，點擊可跳到該步',
    hideEvalGraph: '隱藏優勢圖',
    showEvalGraph: '顯示優勢圖',
    moreActions: '更多',
    flipBoard: '翻轉棋盤',
    backToStart: '回到開始',
    jumpToEnd: '跳到最後一步',
    phases: { opening: '開局', middlegame: '中局', endgame: '殘局' },
  },
};

const FAMILIES: Record<ReplayStepperFamily, Record<ArticleLang | 'en', FamilyStrings>> = {
  xiangqi: {
    en: {
      intro: 'Step through the moves. Red moves first.',
      introSecond: 'Step through the moves. Black moves first.',
      first: 'Red',
      second: 'Black',
      pocket: ' reserve',
    },
    'zh-Hans': {
      intro: '逐步回放这盘棋。红方先走。',
      introSecond: '逐步回放这盘棋。黑方先走。',
      first: '红方',
      second: '黑方',
      pocket: '手牌',
    },
    'zh-Hant': {
      intro: '逐步回放這盤棋。紅方先走。',
      introSecond: '逐步回放這盤棋。黑方先走。',
      first: '紅方',
      second: '黑方',
      pocket: '手牌',
    },
  },
  chess: {
    en: {
      intro: 'Step through the moves. White moves first.',
      introSecond: 'Step through the moves. Black moves first.',
      first: 'White',
      second: 'Black',
      pocket: ' reserve',
    },
    'zh-Hans': {
      intro: '逐步回放这盘棋。白方先走。',
      introSecond: '逐步回放这盘棋。黑方先走。',
      first: '白方',
      second: '黑方',
      pocket: '手牌',
    },
    'zh-Hant': {
      intro: '逐步回放這盤棋。白方先走。',
      introSecond: '逐步回放這盤棋。黑方先走。',
      first: '白方',
      second: '黑方',
      pocket: '手牌',
    },
  },
  jieqi: {
    en: {
      intro: 'Step through the game. Red moves first; dark pieces flip as they move.',
      introSecond: 'Step through the game. Black moves first; dark pieces flip as they move.',
      first: 'Red',
      second: 'Black',
      pocket: ' reserve',
    },
    'zh-Hans': {
      intro: '逐步回放这盘棋。红方先走；暗子走动时翻开亮明身份。',
      introSecond: '逐步回放这盘棋。黑方先走；暗子走动时翻开亮明身份。',
      first: '红方',
      second: '黑方',
      pocket: '手牌',
    },
    'zh-Hant': {
      intro: '逐步回放這盤棋。紅方先走；暗子走動時翻開亮明身分。',
      introSecond: '逐步回放這盤棋。黑方先走；暗子走動時翻開亮明身分。',
      first: '紅方',
      second: '黑方',
      pocket: '手牌',
    },
  },
};

/** The article language for the page's interface language, for a board drawn
 *  outside an article (a study embed), which is handed no language of its own. */
export function pageArticleLang(locale: Locale = currentLocale()): ArticleLang | undefined {
  return locale === 'en' ? undefined : locale;
}

export function replayStepperCopy(
  lang: ArticleLang | undefined,
  family: ReplayStepperFamily,
): ReplayStepperCopy {
  const key = lang ?? 'en';
  const strings = FAMILIES[family][key];
  return {
    ...COMMON[key],
    ...strings,
    firstRole: ` (${strings.first})`,
    secondRole: ` (${strings.second})`,
  };
}
