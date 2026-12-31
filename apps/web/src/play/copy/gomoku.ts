import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Gomoku: Play Five in a Row Online Free | Mistboard',
    description:
      'Play gomoku (five in a row) on a 15x15 board against the computer in your browser. Free, no sign-up, eight levels, and every game starts from an even position.',
    h1: 'Play Gomoku online',
    tagline: 'Five in a row on a 15x15 board. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Black and White take turns placing one stone on any empty point. Stones never move and are never captured. The first player with five of their stones in an unbroken line wins.',
        ],
        list: [
          'The line can run across, down or along either diagonal.',
          'Six or more in a row also wins, for both colors.',
          'There are no forbidden moves for Black, unlike in renju.',
          'A full board with no line of five is a draw.',
        ],
      },
      {
        heading: 'Why a few stones are already there',
        body: [
          'From an empty board the first player has a proven win, so every game here starts from a short opening that an engine has judged close to even. Tap the board and one is dealt. The turn marker shows whose move it is.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'Four in a row with both ends open cannot be stopped, so three in a row with open ends has to be answered now. The way to win is to make two threats with one stone: a three and a four, or two threes that cross.',
          'Look for your opponent’s crossings before your own. The point where two of their lines meet is often the best point for your stone too.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'All eight levels are Rapfi, an open-source gomoku engine, and you start on level 1. The top levels read long chains of forced moves, so a loose three can already be a lost game.',
        ],
      },
    ],
    faq: [
      {
        q: 'Is gomoku the same as tic-tac-toe or Connect Four?',
        a: 'It is the same idea on a bigger board. You need five instead of three or four, and a stone can go on any empty point, not only at the bottom of a column.',
      },
      {
        q: 'What is the difference between gomoku and renju?',
        a: 'Renju forbids Black some strong moves, such as making two open threes at once, to balance the first move. Here nothing is forbidden, and the dealt opening does the balancing.',
      },
    ],
  },
  'zh-Hans': {
    title: '五子棋在线玩：免费人机对战，不用下载 | Mistboard',
    description:
      '打开网页就能和电脑下五子棋，免费，不用注册，也不用下载。棋盘是标准的 15×15，先连成五子的一方获胜。每盘都从一个接近均势的开局开始，先手不会白占便宜。电脑有八档难度，点一下棋盘就开始，手机和电脑的浏览器都能玩。',
    h1: '五子棋在线玩',
    tagline: '15×15 棋盘，先连五子获胜。免费，不用注册。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '黑白双方轮流在空的交叉点上放一子。棋子不移动，也不会被吃。谁先把自己的五个子连成一条线，谁就赢。',
        ],
        list: [
          '横、竖、两条斜线都算。',
          '连成六个或更多也算赢，黑白都一样。',
          '黑方没有禁手，这一点和连珠不同。',
          '棋盘下满还没有人连五，就是和棋。',
        ],
      },
      {
        heading: '为什么棋盘上已经有几个子',
        body: [
          '从空棋盘开始，先手已被证明必胜，所以这里的每一盘都从一个简短的开局开始，由引擎判断过接近均势。点一下棋盘就会发一个开局，回合标记会显示轮到谁下。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '两头都空的四个子已经挡不住了，所以两头都空的三个子现在就得应。赢棋的办法是一子造出两个威胁：一个三加一个四，或两个交叉的活三。',
          '先找对方的交叉点，再找自己的。对方两条线相交的那一点，往往也是你最该下的一点。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '八档都是开源五子棋引擎 Rapfi，默认从第 1 级开始。高级别会算很长的连续冲四，一个没应好的活三可能就已经输了。',
        ],
      },
    ],
    faq: [
      {
        q: '有禁手吗？',
        a: '没有。这里下的是无禁手五子棋，靠发放的开局来平衡先手优势。',
      },
      {
        q: '五子棋和连珠有什么区别？',
        a: '连珠禁止黑方下出双活三之类的强手，用来限制先手。这里双方都没有限制。',
      },
    ],
  },
  'zh-Hant': {
    title: '五子棋線上玩：免費人機對戰，不用下載 | Mistboard',
    description:
      '打開網頁就能和電腦下五子棋，免費，不用註冊，也不用下載。棋盤是標準的 15×15，先連成五子的一方獲勝。每盤都從一個接近均勢的開局開始，先手不會白佔便宜。電腦有八檔難度，點一下棋盤就開始，手機和電腦的瀏覽器都能玩。',
    h1: '五子棋線上玩',
    tagline: '15×15 棋盤，先連五子獲勝。免費，不用註冊。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '黑白雙方輪流在空的交叉點上放一子。棋子不移動，也不會被吃。誰先把自己的五顆子連成一條線，誰就贏。',
        ],
        list: [
          '橫、竪、兩條斜線都算。',
          '連成六個或更多也算贏，黑白都一樣。',
          '黑方沒有禁手，這一點和連珠不同。',
          '棋盤下滿還沒有人連五，就是和棋。',
        ],
      },
      {
        heading: '為什麼棋盤上已經有幾顆子',
        body: [
          '從空棋盤開始，先手已被證明必勝，所以這裡的每一盤都從一個簡短的開局開始，由引擎判斷過接近均勢。點一下棋盤就會發一個開局，回合標記會顯示輪到誰下。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '兩頭都空的四顆子已經擋不住了，所以兩頭都空的三顆子現在就得應。贏棋的辦法是一子造出兩個威脅：一個三加一個四，或兩個交叉的活三。',
          '先找對方的交叉點，再找自己的。對方兩條線相交的那一點，往往也是你最該下的一點。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '八檔都是開源五子棋引擎 Rapfi，預設從第 1 級開始。高等級會算很長的連續衝四，一個沒應好的活三可能就已經輸了。',
        ],
      },
    ],
    faq: [
      {
        q: '有禁手嗎？',
        a: '沒有。這裡下的是無禁手五子棋，靠發放的開局來平衡先手優勢。',
      },
      {
        q: '五子棋和連珠有什麼區別？',
        a: '連珠禁止黑方下出雙活三之類的強手，用來限制先手。這裡雙方都沒有限制。',
      },
    ],
  },
};

export default copy;
