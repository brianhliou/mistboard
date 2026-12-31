import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Duck Xiangqi: Duck Chess on a Xiangqi Board, Free Online',
    description:
      'Play Duck Xiangqi against the computer in your browser, free and with no sign-up. Move a piece, then put the duck where it hurts. Eight levels.',
    h1: 'Play Duck Xiangqi online',
    tagline: 'Move a piece, then move the duck. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Every turn has two halves. First you make an ordinary xiangqi move. Then you put the duck on any empty point other than the one it is on. You win by capturing the enemy general.',
        ],
        list: [
          'Nothing can capture the duck or land on it.',
          'The duck blocks like a piece: it stops a chariot, stands on a horse’s leg and fills an elephant’s eye.',
          'It also works as a screen, so a cannon can fire over it.',
          'There is no check. Nobody warns you when your general can be taken.',
          'The two generals may face each other, and the one whose turn it is can capture along the open file.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'You place the duck at the end of your turn, so it is your opponent who gets to use it first. Never put it where it gives their cannon a screen.',
          'The duck stops one threat at a time. Make two in the same turn, one with the piece you moved and one it uncovered, and the duck can only answer one of them.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Fairy-Stockfish plays all eight levels and you start on level 4. Before you place the duck, check whether either general can be taken: nothing on the board will warn you.',
        ],
      },
    ],
    faq: [
      {
        q: 'Is this Duck Chess?',
        a: 'It is Duck Chess brought to the xiangqi board. Tim Paulden invented Duck Chess in 2016, and Brian H. Liou designed this version in 2026.',
      },
      {
        q: 'Can I leave the duck where it is?',
        a: 'No. It has to move to a new empty point on every turn. The one exception is the move that captures the general, which ends the game.',
      },
    ],
  },
  'zh-Hans': {
    title: '鸭子象棋在线玩：盘上多一只鸭子，免费 | Mistboard',
    description:
      '打开网页就能和电脑下鸭子象棋，免费，不用注册，也不用下载。每一回合先走一步棋，再把一只谁也吃不掉的鸭子放到最碍事的地方，下一步轮到对方搬它。电脑有八档难度，走一步就开始，手机和电脑的浏览器都能玩，下完可以复盘。',
    h1: '鸭子象棋在线玩',
    tagline: '先走棋，再放鸭子。免费，不用注册。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '每回合分两半。先走一步普通的象棋着法，再把鸭子放到一个新的空点上。吃掉对方将帅就赢。',
        ],
        list: [
          '没有子能吃鸭子，也不能落在它上面。',
          '鸭子和棋子一样挡路：能拦车、蹩马腿、塞象眼。',
          '它也能当炮架，炮可以隔着它打。',
          '没有将军。将帅会被吃时，没有人提醒你。',
          '双方将帅可以照面，轮到走的一方可以沿着空线吃掉对方。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '鸭子是在你回合的最后放下的，所以先用上它的是对手。千万别给对方的炮架好炮架。',
          '鸭子一次只能挡住一个威胁。同一回合造出两个，一个来自走动的子，一个来自它让开的线，鸭子就只能应一个。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '八档都由 Fairy-Stockfish 来下，默认从第 4 级开始。放鸭子之前，先看双方的将帅会不会被吃，棋盘不会提醒你。',
        ],
      },
    ],
    faq: [
      {
        q: '这就是鸭子国际象棋吗？',
        a: '是把它搬到了象棋棋盘上。Tim Paulden 在 2016 年发明了鸭子国际象棋，Brian H. Liou 在 2026 年设计了这一版。',
      },
      {
        q: '鸭子可以留在原地吗？',
        a: '不可以。每回合都要移到一个新的空点。唯一的例外是吃掉将帅的那一步，对局当场结束。',
      },
    ],
  },
  'zh-Hant': {
    title: '鴨子象棋線上玩：盤上多一隻鴨子，免費 | Mistboard',
    description:
      '打開網頁就能和電腦下鴨子象棋，免費，不用註冊，也不用下載。每一回合先走一步棋，再把一隻誰也吃不掉的鴨子放到最礙事的地方，下一步輪到對方搬它。電腦有八檔難度，走一步就開始，手機和電腦的瀏覽器都能玩，下完可以復盤。',
    h1: '鴨子象棋線上玩',
    tagline: '先走棋，再放鴨子。免費，不用註冊。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '每回合分兩半。先走一步普通的象棋著法，再把鴨子放到一個新的空點上。吃掉對方將帥就贏。',
        ],
        list: [
          '沒有子能吃鴨子，也不能落在它上面。',
          '鴨子和棋子一樣擋路：能攔車、蹩馬腿、塞象眼。',
          '它也能當炮架，炮可以隔著它打。',
          '沒有將軍。將帥會被吃時，沒有人提醒你。',
          '雙方將帥可以照面，輪到走的一方可以沿著空線吃掉對方。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '鴨子是在你回合的最後放下的，所以先用上它的是對手。千萬別給對方的炮架好炮架。',
          '鴨子一次只能擋住一個威脅。同一回合造出兩個，一個來自走動的子，一個來自它讓開的線，鴨子就只能應一個。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '八檔都由 Fairy-Stockfish 來下，預設從第 4 級開始。放鴨子之前，先看雙方的將帥會不會被吃，棋盤不會提醒你。',
        ],
      },
    ],
    faq: [
      {
        q: '這就是鴨子西洋棋嗎？',
        a: '是把它搬到了象棋棋盤上。Tim Paulden 在 2016 年發明了鴨子西洋棋，Brian H. Liou 在 2026 年設計了這一版。',
      },
      {
        q: '鴨子可以留在原地嗎？',
        a: '不可以。每回合都要移到一個新的空點。唯一的例外是吃掉將帥的那一步，對局當場結束。',
      },
    ],
  },
};

export default copy;
