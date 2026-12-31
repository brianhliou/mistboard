import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Jungle Chess: Play Animal Chess (Dou Shou Qi) Online Free',
    description:
      'Play Jungle Chess, also called Dou Shou Qi or Animal Chess, against the computer in your browser. Free, no sign-up, from an easy first game up to KataGo.',
    h1: 'Play Jungle Chess online',
    tagline: 'Animal Chess, or Dou Shou Qi. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Each side has eight animals on a board of 7 by 9 squares with two rivers. Red moves first. Walk any animal into the enemy den and you win; so do you if your opponent has no legal move.',
        ],
        list: [
          'An animal moves one square up, down, left or right, and captures an enemy of the same rank or lower.',
          'From strongest to weakest: elephant, lion, tiger, leopard, wolf, dog, cat, rat.',
          'The rat captures the elephant. The elephant cannot capture the rat, except in a trap on its own side.',
          'Only the rat can swim. Lions and tigers leap straight across a river unless a rat in the water is in the way.',
          'An animal standing in a trap beside your den has lost its rank: any of yours can capture it.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'This is a race as much as a fight. An animal three steps from an unguarded den is worth more than one that has just won a cat, so count steps before you go hunting.',
          'Keep your rat on the side of the enemy elephant. In the water it also stops every leap that would pass over it, theirs and yours.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Misty, Mistboard’s own engine, plays levels 1 to 7. The last opponent is KataGo, in the version built for this game: in a 200-game match on Mistboard it beat our own engine 82 times, lost none and drew the rest.',
        ],
      },
    ],
    faq: [
      {
        q: 'Can the tiger jump sideways across the river?',
        a: 'Yes. Some English rule sets let only the lion do that. Mistboard follows the Chinese rules, where the lion and the tiger both leap lengthwise and sideways.',
      },
      {
        q: 'Which is stronger, the wolf or the dog?',
        a: 'The wolf. Some rule sets swap them. Here the order is wolf, then dog, then cat.',
      },
    ],
  },
  'zh-Hans': {
    title: '斗兽棋在线玩：免费人机对战，不用下载 | Mistboard',
    description:
      '打开网页就能和电脑下斗兽棋，免费，不用注册，也不用下载。象狮虎豹狼狗猫鼠，每方八只动物，狮虎能跳河，老鼠能下水吃象，先进入对方兽穴就赢。难度从轻松的第一盘一直到 KataGo，走一步就开始，手机也能玩。',
    h1: '斗兽棋在线玩',
    tagline: '象狮虎豹狼狗猫鼠。免费，不用注册，走一步就开始。',
    sections: [
      {
        heading: '怎么玩',
        body: [
          '双方各有八只动物，棋盘宽 7 格、深 9 格，中间有两条河，红方先走。任何一只动物走进对方兽穴就赢，对方无棋可走也算你赢。',
        ],
        list: [
          '每只动物每次上下左右走一格，可以吃同级或比自己小的敌子。',
          '从大到小是象、狮、虎、豹、狼、狗、猫、鼠。',
          '鼠可以吃象。象不能吃鼠，除非鼠站在象方的陷阱上。',
          '只有鼠能下水。狮和虎可以直线跳河，水路上有鼠就跳不过去。',
          '踏进你兽穴旁边陷阱的敌子会失去等级，你的任何动物都能吃掉它。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '斗兽棋既是打架，也是赛跑。离无人看守的兽穴只差三步的动物，比刚吃到一只猫更值钱，所以追子之前先数步数。',
          '鼠最好守在对方大象那一侧。它在水里时，经过它的跳河都会被挡住，对方的和你自己的都一样。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '1 到 7 级是 Mistboard 自己的引擎 Misty。最后一个对手是专为斗兽棋训练的 KataGo：在本站的 200 盘对抗中，它对我们自己的引擎 82 胜 118 和，一盘没输。',
        ],
      },
    ],
    faq: [
      {
        q: '老虎可以横着跳河吗？',
        a: '可以。部分英文规则只让狮子横跳，Mistboard 采用中文通行规则，狮和虎横跳、纵跳都行。',
      },
      {
        q: '狼和狗谁大？',
        a: '狼大。有些规则把两者对调，这里的顺序是狼、狗、猫。',
      },
    ],
  },
  'zh-Hant': {
    title: '鬥獸棋線上玩：免費人機對戰，不用下載 | Mistboard',
    description:
      '打開網頁就能和電腦下鬥獸棋，免費，不用註冊，也不用下載。象獅虎豹狼狗貓鼠，每方八隻動物，獅虎能跳河，老鼠能下水吃象，先進入對方獸穴就贏。難度從輕鬆的第一盤一直到 KataGo，走一步就開始，手機也能玩。',
    h1: '鬥獸棋線上玩',
    tagline: '象獅虎豹狼狗貓鼠。免費，不用註冊，走一步就開始。',
    sections: [
      {
        heading: '怎麼玩',
        body: [
          '雙方各有八隻動物，棋盤寬 7 格、深 9 格，中間有兩條河，紅方先走。任何一隻動物走進對方獸穴就贏，對方無棋可走也算你贏。',
        ],
        list: [
          '每只動物每次上下左右走一格，可以吃同級或比自己小的敵子。',
          '從大到小是象、獅、虎、豹、狼、狗、貓、鼠。',
          '鼠可以吃象。象不能吃鼠，除非鼠站在象方的陷阱上。',
          '只有鼠能下水。獅和虎可以直線跳河，水路上有鼠就跳不過去。',
          '踏進你獸穴旁邊陷阱的敵子會失去等級，你的任何動物都能吃掉它。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '鬥獸棋既是打架，也是賽跑。離無人看守的獸穴只差三步的動物，比剛吃到一隻貓更值錢，所以追子之前先數步數。',
          '鼠最好守在對方大象那一側。它在水裡時，經過它的跳河都會被擋住，對方的和你自己的都一樣。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '1 到 7 級是 Mistboard 自己的引擎 Misty。最後一個對手是專為鬥獸棋訓練的 KataGo：在本站的 200 盤對抗中，它對我們自己的引擎 82 勝 118 和，一盤沒輸。',
        ],
      },
    ],
    faq: [
      {
        q: '老虎可以橫著跳河嗎？',
        a: '可以。部分英文規則只讓獅子橫跳，Mistboard 採用中文通行規則，獅和虎橫跳、縱跳都行。',
      },
      {
        q: '狼和狗誰大？',
        a: '狼大。有些規則把兩者對調，這裡的順序是狼、狗、貓。',
      },
    ],
  },
};

export default copy;
