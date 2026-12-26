import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Fog Xiangqi: Play Fog of War Chinese Chess Free | Mistboard',
    description:
      'Play Fog of War xiangqi against the computer in your browser, free and with no sign-up. You see only what your own pieces can reach, and so does the computer.',
    h1: 'Play Fog Xiangqi online',
    tagline: 'Xiangqi under fog. You see only what your pieces can reach.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Pieces move exactly as in xiangqi, but the enemy is hidden. You see your own pieces and the points they could move to on this turn. Capture the enemy general to win.',
        ],
        list: [
          'Your view is worked out again after every move, so a chariot that turns a corner lights up a new line and loses the old one.',
          'Nobody announces check. If your general can be taken, you have to notice it yourself.',
          'When something you cannot see blocks a horse’s leg or an elephant’s eye, that point shows a question mark.',
          'If the two generals see each other along an empty file, one may capture the other.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'Chariots and cannons are your eyes as well as your guns. Keep one on an open file and you will see an attack before it arrives.',
          'An empty view is information too. If your chariot suddenly sees less of a line than last turn, something has moved in front of it.',
        ],
      },
      {
        heading: 'The computer',
        body: [
          'Misty, Mistboard’s own engine, plays in the same fog. Each turn it is sent only what its own pieces can see, and it has to guess the rest from what it has watched you do. The server that enforces this is open source.',
        ],
      },
    ],
    faq: [
      {
        q: 'Do I need to know xiangqi first?',
        a: 'It helps. The moves are the same, and under fog nobody shows you what is attacked. If the pieces are new to you, play a few ordinary games first.',
      },
      {
        q: 'Where does this game come from?',
        a: 'Dark chess was invented in 1989 by Jens Bæk Nielsen and Torben Osted. Brian H. Liou brought its fog to the xiangqi board for Mistboard in 2026.',
      },
    ],
  },
  'zh-Hans': {
    title: '迷雾象棋在线玩：战争迷雾下的象棋，免费 | Mistboard',
    description:
      '打开网页就能和电脑下迷雾象棋，免费，不用注册，也不用下载。棋盘上蒙着一层雾，你只看得到自己的棋子能走到的地方，电脑也受同样的限制，不会偷看。没有将军提示，吃掉对方的将帅就赢。走一步就开始，手机和电脑的浏览器都能玩。',
    h1: '迷雾象棋在线玩',
    tagline: '迷雾中的象棋，只看得到自己的子能走到的地方。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '走法和象棋完全一样，但对方是隐藏的。你能看到自己的棋子，以及它们这一回合能走到的点。吃掉对方将帅就赢。',
        ],
        list: [
          '每走一步，视野都会重新计算。车换一条线，新的线亮起来，旧的线就暗下去。',
          '没有人报将军。自己的将帅会不会被吃，要自己发现。',
          '看不见的子蹩了马腿或塞了象眼时，那个点会显示问号。',
          '双方将帅在空线上互相看见时，可以直接吃掉对方。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '车和炮既是火力，也是眼睛。留一个在通畅的直线上，进攻到来之前你就能看见。',
          '看不到东西也是信息。如果你的车看到的线比上一回合短了，就是有子挡到了前面。',
        ],
      },
      {
        heading: '电脑对手',
        body: [
          'Mistboard 自己的引擎 Misty 也在同样的迷雾里下棋。每一步它只收到自己的棋子能看到的内容，其余要靠观察你的走法来猜。负责这条规则的服务器是开源的。',
        ],
      },
    ],
    faq: [
      {
        q: '要先会下象棋吗？',
        a: '最好会。走法是一样的，而在迷雾里没有人告诉你哪里被攻击。还不熟悉棋子的话，先下几盘普通象棋。',
      },
      {
        q: '这个玩法是怎么来的？',
        a: '迷雾国际象棋由 Jens Bæk Nielsen 和 Torben Osted 在 1989 年发明。Brian H. Liou 在 2026 年为 Mistboard 把迷雾带到了象棋棋盘上。',
      },
    ],
  },
  'zh-Hant': {
    title: '迷霧象棋線上玩：戰爭迷霧下的象棋，免費 | Mistboard',
    description:
      '打開網頁就能和電腦下迷霧象棋，免費，不用註冊，也不用下載。棋盤上蒙著一層霧，你只看得到自己的棋子能走到的地方，電腦也受同樣的限制，不會偷看。沒有將軍提示，吃掉對方的將帥就贏。走一步就開始，手機和電腦的瀏覽器都能玩。',
    h1: '迷霧象棋線上玩',
    tagline: '迷霧中的象棋，只看得到自己的子能走到的地方。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '走法和象棋完全一樣，但對方是隱藏的。你能看到自己的棋子，以及它們這一回合能走到的點。吃掉對方將帥就贏。',
        ],
        list: [
          '每走一步，視野都會重新計算。車換一條線，新的線亮起來，舊的線就暗下去。',
          '沒有人報將軍。自己的將帥會不會被吃，要自己發現。',
          '看不見的子蹩了馬腿或塞了象眼時，那個點會顯示問號。',
          '雙方將帥在空線上互相看見時，可以直接吃掉對方。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '車和砲既是火力，也是眼睛。留一個在通暢的直線上，進攻到來之前你就能看見。',
          '看不到東西也是資訊。如果你的車看到的線比上一回合短了，就是有子擋到了前面。',
        ],
      },
      {
        heading: '電腦對手',
        body: [
          'Mistboard 自己的引擎 Misty 也在同樣的迷霧裡下棋。每一步它只收到自己的棋子能看到的內容，其餘要靠觀察你的走法來猜。負責這條規則的伺服器是開源的。',
        ],
      },
    ],
    faq: [
      {
        q: '要先會下象棋嗎？',
        a: '最好會。走法是一樣的，而在迷霧裡沒有人告訴你哪裡被攻擊。還不熟悉棋子的話，先下幾盤普通象棋。',
      },
      {
        q: '這個玩法是怎麼來的？',
        a: '迷霧西洋棋由 Jens Bæk Nielsen 和 Torben Osted 在 1989 年發明。Brian H. Liou 在 2026 年為 Mistboard 把迷霧帶到了象棋棋盤上。',
      },
    ],
  },
};

export default copy;
