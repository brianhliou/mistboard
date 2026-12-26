import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Fanfanqi: Play the 60 HP Flip Chess Online Free | Mistboard',
    description:
      'Play Fanfanqi against the computer in your browser, free and with no sign-up. A shorter banqi with hit points: each side starts with 60 HP and loses some with every piece.',
    h1: 'Play Fanfanqi online',
    tagline: 'Banqi with hit points. Bring your opponent from 60 to zero.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'All thirty-two xiangqi pieces are shuffled onto 4 by 8 squares. Four of them start face up and the rest are covered. You play Red and move first. Each captured piece costs its owner hit points, and a player who reaches zero loses.',
        ],
        list: [
          'On your turn, flip one covered piece or move one of your face-up pieces one square.',
          'A piece captures its own rank or lower: general, advisor, elephant, chariot, horse, cannon, soldier.',
          'A soldier can take a general, and a general can never take a soldier.',
          'The cannon moves only to capture. It jumps exactly one piece and takes the next one along the line, whatever its rank.',
          'A cannon may also shoot a covered piece. If it turns out to be your own, the damage is yours.',
        ],
      },
      {
        heading: 'What each piece costs',
        body: [
          'A general costs 30 HP, an advisor 10, a soldier 2, and every other piece 5. The general is therefore half of what you start with, and the four cannons on the board are what usually threatens it.',
          'Flipping never changes your color, so a flip is a pure gamble: before you turn a piece, look at which face-up pieces stand next to it.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Misty, Mistboard’s own engine, plays all seven levels and you start on level 4. It knows which pieces are still covered, as you do, but never which piece is where.',
        ],
      },
    ],
    faq: [
      {
        q: 'How is it different from banqi?',
        a: 'In banqi you play until one side cannot move. Here you play for hit points, four pieces start face up, your color is fixed from the start, and cannons cannot step.',
      },
      {
        q: 'Can I keep chasing the same piece?',
        a: 'Four times in a row. After that the game no longer offers a chasing move, and you have to play something else.',
      },
    ],
  },
  'zh-Hans': {
    title: '翻翻棋在线玩：60 点血的暗棋，免费 | Mistboard',
    description:
      '打开网页就能和电脑下翻翻棋，免费，不用注册，也不用下载。这是带血量的暗棋：双方各 60 点血，棋子被吃就扣血，扣到零就输。棋子盖着开局，先翻后吃。电脑有七档难度，点一下棋盘就开始，手机和电脑的浏览器都能玩。',
    h1: '翻翻棋在线玩',
    tagline: '带血量的暗棋。把对方从 60 点打到零。',
    sections: [
      {
        heading: '怎么玩',
        body: [
          '三十二个象棋棋子洗乱后摆满 4×8 格，四个开局就翻开，其余盖着。你执红先走。每个被吃的棋子都会扣它那一方的血，扣到零就输。',
        ],
        list: [
          '轮到你时，翻开一个暗子，或把一个已翻开的己方棋子走一格。',
          '棋子可以吃同级或比自己小的子，顺序是将、士、象、车、马、炮、兵。',
          '兵可以吃将，将反过来吃不了兵。',
          '炮只能吃子，不能走空格。它跳过正好一个子，吃掉同一条线上的下一个，不论大小。',
          '炮也能打暗子。打中的如果是自己的子，扣的就是自己的血。',
        ],
      },
      {
        heading: '每个子值多少血',
        body: [
          '将 30 点，士 10 点，兵 2 点，其他棋子各 5 点。丢了将，就丢了开局一半的血，而最能威胁它的往往是炮。',
          '翻子不会改变你的颜色，所以每次翻子都是在赌。翻之前先看旁边站着哪些明子。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '七档都由 Mistboard 自己的引擎 Misty 来下，默认从第 4 级开始。它和你一样，只知道还有哪些子没翻开，不知道哪个在哪里。',
        ],
      },
    ],
    faq: [
      {
        q: '和暗棋有什么不同？',
        a: '暗棋下到一方无子可走为止。翻翻棋比的是血量，开局有四个明子，颜色从一开始就定好，炮也不能走空格。',
      },
      {
        q: '可以一直追着同一个子捉吗？',
        a: '最多连续四次。之后棋盘不会再提供捉子的走法，你要换别的着法。',
      },
    ],
  },
  'zh-Hant': {
    title: '翻翻棋線上玩：60 點血的暗棋，免費 | Mistboard',
    description:
      '打開網頁就能和電腦下翻翻棋，免費，不用註冊，也不用下載。這是帶血量的暗棋：雙方各 60 點血，棋子被吃就扣血，扣到零就輸。棋子蓋著開局，先翻後吃。電腦有七檔難度，點一下棋盤就開始，手機和電腦的瀏覽器都能玩。',
    h1: '翻翻棋線上玩',
    tagline: '帶血量的暗棋。把對方從 60 點打到零。',
    sections: [
      {
        heading: '怎麼玩',
        body: [
          '三十二顆象棋棋子洗亂後擺滿 4×8 格，四個開局就翻開，其餘蓋著。你執紅先走。每個被吃的棋子都會扣它那一方的血，扣到零就輸。',
        ],
        list: [
          '輪到你時，翻開一顆暗子，或把一個已翻開的己方棋子走一格。',
          '棋子可以吃同級或比自己小的子，順序是將、士、象、車、馬、炮、兵。',
          '兵可以吃將，將反過來吃不了兵。',
          '炮只能吃子，不能走空格。它跳過正好一顆子，吃掉同一條線上的下一個，不論大小。',
          '炮也能打暗子。打中的如果是自己的子，扣的就是自己的血。',
        ],
      },
      {
        heading: '每個子值多少血',
        body: [
          '將 30 點，士 10 點，兵 2 點，其他棋子各 5 點。丟了將，就丟了開局一半的血，而最能威脅它的往往是炮。',
          '翻子不會改變你的顏色，所以每次翻子都是在賭。翻之前先看旁邊站著哪些明子。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '七檔都由 Mistboard 自己的引擎 Misty 來下，預設從第 4 級開始。它和你一樣，只知道還有哪些子沒翻開，不知道哪個在哪裡。',
        ],
      },
    ],
    faq: [
      {
        q: '和暗棋有什麼不同？',
        a: '暗棋下到一方無子可走為止。翻翻棋比的是血量，開局有四顆明子，顏色從一開始就定好，炮也不能走空格。',
      },
      {
        q: '可以一直追著同一顆子捉嗎？',
        a: '最多連續四次。之後棋盤不會再提供捉子的走法，你要換別的著法。',
      },
    ],
  },
};

export default copy;
