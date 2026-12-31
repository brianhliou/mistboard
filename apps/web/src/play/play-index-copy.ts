import type { PlayPageSlug } from '@mistboard/game/play-pages';
import type { Locale } from '../i18n/locale.js';

// The words of /play: a heading, and one line saying what each game is.

type PlayIndexCopy = {
  title: string;
  description: string;
  h1: string;
  tagline: string;
  groups: readonly { heading: string; games: readonly PlayPageSlug[] }[];
  lines: Readonly<Record<PlayPageSlug, string>>;
  people: {
    heading: string;
    lobby: string;
    lobbySub: string;
    friend: string;
    friendSub: string;
    rules: string;
    rulesSub: string;
  };
};

const XIANGQI_GAMES = [
  'xiangqi',
  'jieqi',
  'fog-xiangqi',
  'crazyhouse-xiangqi',
  'duck-xiangqi',
] as const;
const FLIP_GAMES = ['banqi', 'jungle-flip', 'three-kingdoms-banqi', 'fanfanqi'] as const;
const MORE_GAMES = [
  'jungle',
  'go',
  'gomoku',
  'chinese-checkers',
  'fog-chess',
  'xiangqi-mahjong',
] as const;

export const PLAY_INDEX_COPY: Readonly<Record<Locale, PlayIndexCopy>> = {
  en: {
    title: 'Play Chinese Chess, Go and More Online Free | Mistboard',
    description:
      'Play xiangqi, jieqi, banqi, jungle chess, Go, gomoku and more against the computer in your browser. Free, with no download and no sign-up. Pick a game and the board opens.',
    h1: 'Play a board game',
    tagline: 'Pick one and the board opens, with the computer ready. Free, no sign-up.',
    groups: [
      { heading: 'Chinese chess', games: XIANGQI_GAMES },
      { heading: 'Flip games', games: FLIP_GAMES },
      { heading: 'More board games', games: MORE_GAMES },
    ],
    lines: {
      xiangqi: 'The game most people mean by Chinese chess.',
      jieqi: 'Xiangqi with the pieces dealt face down.',
      'fog-xiangqi': 'Xiangqi where you see only what your pieces can reach.',
      'crazyhouse-xiangqi': 'Pieces you capture come back on your side.',
      'duck-xiangqi': 'Move a piece, then put the duck in the way.',
      banqi: 'Face-down pieces on half a board. Flip, then capture.',
      'jungle-flip': 'Sixteen hidden animals on a 4 by 4 board.',
      'three-kingdoms-banqi': 'Flip, capture, and be first to 100 points.',
      fanfanqi: 'Banqi with hit points. Bring your opponent from 60 to zero.',
      jungle: 'Eight animals a side race for the enemy den.',
      go: 'Go on a 9x9 board, against KataGo.',
      gomoku: 'Five stones in a row on a 15x15 board.',
      'chinese-checkers': 'Hop your ten pieces across the board.',
      'fog-chess': 'Chess with the enemy pieces hidden in fog.',
      'xiangqi-mahjong': 'Five-tile mahjong with a xiangqi set.',
    },
    people: {
      heading: 'More on Mistboard',
      lobby: 'Find an opponent',
      lobbySub: 'Post a game in the lobby, or take one',
      friend: 'Play a friend',
      friendSub: 'Send them a link. They need no account',
      rules: 'Read the rules',
      rulesSub: 'Every game explained, with diagrams',
    },
  },
  'zh-Hans': {
    title: '在线下棋：象棋、揭棋、暗棋、斗兽棋、围棋，免费 | Mistboard',
    description:
      '在浏览器里和电脑下棋：象棋、揭棋、暗棋、翻翻棋、三国暗棋、斗兽棋、围棋、五子棋、跳棋、迷雾象棋、象棋麻将，一共十五种。全部免费，不用下载，也不用注册。选一种棋，棋盘马上打开，走一步就开始，手机和电脑的浏览器都能玩。',
    h1: '在线下棋',
    tagline: '选一种棋，打开就能下，电脑随时奉陪。免费，不用注册。',
    groups: [
      { heading: '象棋类', games: XIANGQI_GAMES },
      { heading: '翻子类', games: FLIP_GAMES },
      { heading: '更多棋类', games: MORE_GAMES },
    ],
    lines: {
      xiangqi: '中国象棋，标准规则。',
      jieqi: '棋子背面朝上摆好的象棋，走一步翻一个。',
      'fog-xiangqi': '只看得到自己棋子能走到的地方。',
      'crazyhouse-xiangqi': '吃掉的子归你，可以再放回棋盘。',
      'duck-xiangqi': '走一步棋，再放一只挡路的鸭子。',
      banqi: '半张棋盘，全是暗子，先翻后吃。',
      'jungle-flip': '4×4 棋盘上十六只盖着的动物。',
      'three-kingdoms-banqi': '翻子、吃子，先到 100 分获胜。',
      fanfanqi: '带血量的暗棋，把对方从 60 打到零。',
      jungle: '每方八只动物，抢先进入对方兽穴。',
      go: '九路围棋，对手是 KataGo。',
      gomoku: '15×15 棋盘，先连成五子获胜。',
      'chinese-checkers': '把自己的十枚棋子跳到对面。',
      'fog-chess': '对方棋子藏在迷雾里的国际象棋。',
      'xiangqi-mahjong': '用象棋子打的五张麻将。',
    },
    people: {
      heading: '更多玩法',
      lobby: '找对手',
      lobbySub: '在大厅开一局，或者应战',
      friend: '和朋友下',
      friendSub: '发个链接就行，对方不用注册',
      rules: '看规则',
      rulesSub: '每种棋都有图解',
    },
  },
  'zh-Hant': {
    title: '線上下棋：象棋、暗棋、揭棋、鬥獸棋、圍棋，免費 | Mistboard',
    description:
      '在瀏覽器裡和電腦下棋：象棋、暗棋、揭棋、翻翻棋、三國暗棋、鬥獸棋、圍棋、五子棋、跳棋、迷霧象棋、象棋麻將，一共十五種。全部免費，不用下載，也不用註冊。選一種棋，棋盤馬上打開，走一步就開始，手機和電腦的瀏覽器都能玩。',
    h1: '線上下棋',
    tagline: '選一種棋，打開就能下，電腦隨時奉陪。免費，不用註冊。',
    groups: [
      { heading: '象棋類', games: XIANGQI_GAMES },
      { heading: '翻子類', games: FLIP_GAMES },
      { heading: '更多棋類', games: MORE_GAMES },
    ],
    lines: {
      xiangqi: '中國象棋，標準規則。',
      jieqi: '棋子背面朝上擺好的象棋，走一步翻一顆。',
      'fog-xiangqi': '只看得到自己棋子能走到的地方。',
      'crazyhouse-xiangqi': '吃掉的子歸你，可以再放回棋盤。',
      'duck-xiangqi': '走一步棋，再放一隻擋路的鴨子。',
      banqi: '半張棋盤，全是暗子，先翻後吃。',
      'jungle-flip': '4×4 棋盤上十六隻蓋著的動物。',
      'three-kingdoms-banqi': '翻子、吃子，先到 100 分獲勝。',
      fanfanqi: '帶血量的暗棋，把對方從 60 打到零。',
      jungle: '每方八隻動物，搶先進入對方獸穴。',
      go: '九路圍棋，對手是 KataGo。',
      gomoku: '15×15 棋盤，先連成五子獲勝。',
      'chinese-checkers': '把自己的十顆棋子跳到對面。',
      'fog-chess': '對方棋子藏在迷霧裡的西洋棋。',
      'xiangqi-mahjong': '用象棋子打的五張麻將。',
    },
    people: {
      heading: '更多玩法',
      lobby: '找對手',
      lobbySub: '在大廳開一局，或者應戰',
      friend: '和朋友下',
      friendSub: '傳個連結就行，對方不用註冊',
      rules: '看規則',
      rulesSub: '每種棋都有圖解',
    },
  },
};
