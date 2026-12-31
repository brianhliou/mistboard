import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Xiangqi: Play Chinese Chess Online Free | Mistboard',
    description:
      'Play xiangqi (Chinese chess) against the computer in your browser, free and with no sign-up. Pick a level, from a bot that tries to lose up to Pikafish, and move a piece to start.',
    h1: 'Play Xiangqi online',
    tagline: 'Chinese chess against the computer. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Red and Black each have sixteen pieces, standing on the points where the lines cross. Red moves first. You win by checkmating the enemy general, and a player with no legal move loses.',
        ],
        list: [
          'The chariot moves any distance along a line, like a rook in chess.',
          'The horse moves one point straight, then one point diagonally outward. A piece on that first point blocks it.',
          'The cannon moves like the chariot, but it captures by jumping exactly one piece.',
          'The elephant moves two points diagonally and never crosses the river.',
          'The general and the advisors never leave the palace, the box with the diagonal lines.',
          'The soldier moves one point forward. Once it has crossed the river it may also step sideways.',
          'The two generals may never face each other on a file with nothing between them.',
        ],
      },
      {
        heading: 'Your first games',
        body: [
          'Bring your horses and chariots out early. The chariots are the strongest pieces and they start shut in the corners. A well-known first move slides a cannon to the middle file, where it bears down on the soldier in front of the enemy general.',
          'Watch the file your own general stands on. With one piece between it and an enemy cannon, that piece is the screen and the cannon is giving check.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'General Blunder is a strong engine trying its hardest to lose, so most turns there is a free piece to find. Fairy-Stockfish has eight levels, and a new player here starts on level 2. Pikafish, at the end of the list, plays at full strength.',
        ],
      },
    ],
    faq: [
      {
        q: 'Is xiangqi the same as Chinese chess?',
        a: 'Yes. Xiangqi is the Chinese name of the game most English speakers call Chinese chess. Chinese checkers is a different game.',
      },
      {
        q: 'Do I have to read the Chinese characters?',
        a: 'No. The English pages use pieces with figures on them. You can change to the traditional characters in the settings.',
      },
    ],
  },
  'zh-Hans': {
    title: '象棋在线玩：中国象棋人机对弈，免费 | Mistboard',
    description:
      '打开网页就能和电脑下中国象棋，免费，不用注册，也不用下载。难度从会故意走错的入门电脑一直到全力的皮卡鱼，选好一档，走一步就开始。手机和电脑的浏览器都能玩，下完可以逐步复盘，看看是从哪一步开始出了问题。',
    h1: '中国象棋在线玩',
    tagline: '和电脑下象棋。免费，不用注册，走一步就开始。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '红黑双方各有十六个棋子，摆在线与线的交叉点上，红方先走。将死对方的将帅就赢，轮到走棋却无棋可走的一方也判负。',
        ],
        list: [
          '车沿直线走，距离不限。',
          '马走「日」字，直走那一步的点上有子，就会蹩马腿。',
          '炮走法和车一样，吃子时必须正好隔一个子，这个子叫炮架。',
          '象走「田」字，不能过河，田字中心有子就塞象眼。',
          '将帅和士不能离开九宫。',
          '兵卒每次向前走一步，过河后还可以横走。',
          '双方将帅不能在同一条直线上无子相隔地照面。',
        ],
      },
      {
        heading: '头几盘怎么走',
        body: [
          '先把马和车走出来。车是最强的子，开局却关在角上。最常听说的第一步是中炮，也就是炮二平五，直接瞄着对方将帅前面的中卒。',
          '多看自己将帅所在的那条直线。它和对方的炮之间正好隔一个子时，这个子就是炮架，炮已经在将军了。',
        ],
      },
      {
        heading: '和皮卡鱼下，还是从入门级开始',
        body: [
          '「General Blunder」是一个专门想办法输棋的强引擎，几乎每一步都有白吃的子等你找。Fairy-Stockfish 有八档，新棋手默认从第 2 级开始。列表最后是皮卡鱼（Pikafish），全力对弈。',
        ],
      },
    ],
    faq: [
      {
        q: '要下载软件吗？',
        a: '不用。手机和电脑的浏览器都能直接下，棋盘会跟着屏幕大小调整。',
      },
      {
        q: '下完可以复盘吗？',
        a: '可以。对局结束后有复盘按钮，可以一步步回看，也可以把局面放到分析棋盘上继续研究。',
      },
    ],
  },
  'zh-Hant': {
    title: '象棋線上玩：中國象棋人機對弈，免費 | Mistboard',
    description:
      '打開網頁就能和電腦下中國象棋，免費，不用註冊，也不用下載。難度從會故意走錯的入門電腦一直到全力的皮卡魚，選好一檔，走一步就開始。手機和電腦的瀏覽器都能玩，下完可以逐步復盤，看看是從哪一步開始出了問題。',
    h1: '中國象棋線上玩',
    tagline: '和電腦下象棋。免費，不用註冊，走一步就開始。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '紅黑雙方各有十六顆棋子，擺在線與線的交叉點上，紅方先走。將死對方的將帥就贏，輪到走棋卻無棋可走的一方也判負。',
        ],
        list: [
          '車沿直線走，距離不限。',
          '馬走「日」字，直走那一步的點上有子，就會蹩馬腿。',
          '砲走法和車一樣，吃子時必須正好隔一顆子，這個子叫砲架。',
          '象走「田」字，不能過河，田字中心有子就塞象眼。',
          '將帥和士不能離開九宮。',
          '兵卒每次向前走一步，過河後還可以橫走。',
          '雙方將帥不能在同一條直線上無子相隔地照面。',
        ],
      },
      {
        heading: '頭幾盤怎麼走',
        body: [
          '先把馬和車走出來。車是最強的子，開局卻關在角上。最常聽說的第一步是中砲，也就是砲二平五，直接瞄著對方將帥前面的中卒。',
          '多看自己將帥所在的那條直線。它和對方的砲之間正好隔一顆子時，這個子就是砲架，砲已經在將軍了。',
        ],
      },
      {
        heading: '和皮卡魚下，還是從入門級開始',
        body: [
          '「General Blunder」是一個專門想辦法輸棋的強引擎，幾乎每一步都有白吃的子等你找。Fairy-Stockfish 有八檔，新棋手預設從第 2 級開始。列表最後是皮卡魚（Pikafish），全力對弈。',
        ],
      },
    ],
    faq: [
      {
        q: '要下載軟體嗎？',
        a: '不用。手機和電腦的瀏覽器都能直接下，棋盤會跟著螢幕大小調整。',
      },
      {
        q: '下完可以復盤嗎？',
        a: '可以。對局結束後有復盤按鈕，可以一步步回看，也可以把局面放到分析棋盤上繼續研究。',
      },
    ],
  },
};

export default copy;
