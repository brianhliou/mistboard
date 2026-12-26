import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Fog of War Chess: Play Dark Chess Online Free | Mistboard',
    description:
      'Play Fog of War chess (dark chess) against the computer in your browser, free and with no sign-up. You see only the squares your own pieces can reach.',
    h1: 'Play Fog of War Chess online',
    tagline: 'Dark chess against the computer. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'The pieces move as in chess. What changes is what you see: your own pieces, and the squares they could move to on this turn. Everything else is fog. You win by capturing the enemy king.',
        ],
        list: [
          'There is no check and no checkmate, and no warning when your king can be taken.',
          'Your view changes with every move. A bishop that leaves a diagonal takes its light with it.',
          'A pawn sees the square ahead if it is empty, and a diagonal square only when there is something on it to capture.',
          'You may castle out of, through or into an attack.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'An early queen move is stronger than in chess, because the other side may not see it coming, and riskier, because you may not see what guards the target.',
          'Keep a pawn or a knight in front of your king even when nothing seems to be there. An open file to your king is an attack you will only find out about once.',
        ],
      },
      {
        heading: 'The computer',
        body: [
          'Misty, Mistboard’s own engine, plays under the same fog. Each move it receives only what its own pieces can see, and it treats the rest as a set of boards that could all be true. The server that enforces this is open source.',
        ],
      },
    ],
    faq: [
      {
        q: 'Is Fog of War the same as dark chess?',
        a: 'Yes. Dark chess is the older name, from its inventors Jens Bæk Nielsen and Torben Osted in 1989. Fog of War is the name most chess sites use now.',
      },
      {
        q: 'Is it the same as kriegspiel?',
        a: 'No. In kriegspiel a referee tells you when a move is impossible or gives check. Here there is no referee: you simply see what your pieces see.',
      },
    ],
  },
  'zh-Hans': {
    title: '迷雾国际象棋在线玩：战争迷雾，免费 | Mistboard',
    description:
      '打开网页就能和电脑下迷雾国际象棋，也叫战争迷雾（Fog of War），免费，不用注册，也不用下载。你只看得到自己的棋子能走到的格子，电脑也看不到你的棋子。没有将军提示，吃掉对方的王就赢。手机和电脑的浏览器都能玩。',
    h1: '迷雾国际象棋在线玩',
    tagline: '战争迷雾下的国际象棋，和电脑对弈。免费，不用注册。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '棋子走法和国际象棋一样，变的是你能看到什么：自己的棋子，以及它们这一回合能走到的格子，其余都是迷雾。吃掉对方的王就赢。',
        ],
        list: [
          '没有将军，也没有将死，王会被吃时不会有提醒。',
          '视野随着每一步改变。象离开一条斜线，那条线就暗下去。',
          '兵能看到前面的空格，斜前方只有在有子可吃时才看得到。',
          '王车易位可以在受攻击时进行，也可以穿过或走进受攻击的格子。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '早出后比普通国际象棋更有威力，因为对方可能看不到它来；也更冒险，因为你可能看不到目标有谁保护。',
          '就算看起来没有危险，也要在王前面留一个兵或马。通向王的空线一旦被利用，你只有一次机会发现。',
        ],
      },
      {
        heading: '电脑对手',
        body: [
          'Mistboard 自己的引擎 Misty 在同样的迷雾里下棋。每一步它只收到自己的棋子能看到的内容，其余当作许多种可能的局面来考虑。负责这条规则的服务器是开源的。',
        ],
      },
    ],
    faq: [
      {
        q: '战争迷雾和 dark chess 是同一种棋吗？',
        a: '是。dark chess 是更早的名字，来自 1989 年的发明者 Jens Bæk Nielsen 和 Torben Osted。现在多数国际象棋网站叫它 Fog of War。',
      },
      {
        q: '和 kriegspiel 一样吗？',
        a: '不一样。kriegspiel 有裁判告诉你某步走不通或正在将军。这里没有裁判，棋子看到什么，你就看到什么。',
      },
    ],
  },
  'zh-Hant': {
    title: '迷霧西洋棋線上玩：戰爭迷霧，免費 | Mistboard',
    description:
      '打開網頁就能和電腦下迷霧西洋棋，也叫戰爭迷霧（Fog of War），免費，不用註冊，也不用下載。你只看得到自己的棋子能走到的格子，電腦也看不到你的棋子。沒有將軍提示，吃掉對方的王就贏。手機和電腦的瀏覽器都能玩。',
    h1: '迷霧西洋棋線上玩',
    tagline: '戰爭迷霧下的西洋棋，和電腦對弈。免費，不用註冊。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '棋子走法和西洋棋一樣，變的是你能看到什麼：自己的棋子，以及它們這一回合能走到的格子，其餘都是迷霧。吃掉對方的王就贏。',
        ],
        list: [
          '沒有將軍，也沒有將死，王會被吃時不會有提醒。',
          '視野隨著每一步改變。象離開一條斜線，那條線就暗下去。',
          '兵能看到前面的空格，斜前方只有在有子可吃時才看得到。',
          '王車易位可以在受攻擊時進行，也可以穿過或走進受攻擊的格子。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '早出後比普通西洋棋更有威力，因為對方可能看不到它來；也更冒險，因為你可能看不到目標有誰保護。',
          '就算看起來沒有危險，也要在王前面留一個兵或馬。通向王的空線一旦被利用，你只有一次機會發現。',
        ],
      },
      {
        heading: '電腦對手',
        body: [
          'Mistboard 自己的引擎 Misty 在同樣的迷霧裡下棋。每一步它只收到自己的棋子能看到的內容，其餘當作許多種可能的局面來考慮。負責這條規則的伺服器是開源的。',
        ],
      },
    ],
    faq: [
      {
        q: '戰爭迷霧和 dark chess 是同一種棋嗎？',
        a: '是。dark chess 是更早的名字，來自 1989 年的發明者 Jens Bæk Nielsen 和 Torben Osted。現在多數西洋棋網站叫它 Fog of War。',
      },
      {
        q: '和 kriegspiel 一樣嗎？',
        a: '不一樣。kriegspiel 有裁判告訴你某步走不通或正在將軍。這裡沒有裁判，棋子看到什麼，你就看到什麼。',
      },
    ],
  },
};

export default copy;
