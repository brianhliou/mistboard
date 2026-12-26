import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Flip Jungle: Play Flip Animal Chess Online Free | Mistboard',
    description:
      'Play Flip Jungle against the computer in your browser, free and with no sign-up. Sixteen face-down animals on a 4 by 4 board, eight levels, a game in a few minutes.',
    h1: 'Play Flip Jungle online',
    tagline: 'Flip Animal Chess on a 4 by 4 board. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'The sixteen animals of Jungle Chess lie face down on a 4 by 4 board, with no rivers, traps or dens. The first flip decides which color you play. You win by capturing every enemy animal, or by leaving your opponent with nothing to flip or move.',
        ],
        list: [
          'On your turn, flip one tile or move one of your face-up animals one square.',
          'The order is elephant, lion, tiger, leopard, wolf, dog, cat, rat, and the higher animal captures the lower.',
          'Two animals of the same rank remove each other, and the square stays empty.',
          'The rat captures the elephant, and the elephant can never capture the rat.',
          'Nothing can move onto a face-down tile.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'With sixteen squares every flip lands next to something. Before you turn a tile, count which animals are still face down: if the only one that beats your lion is their elephant, and it is already gone, your lion can walk anywhere.',
          'Equal trades matter late. When you are ahead, trading your cat for theirs shortens the game; when you are behind, it gives away your last chances.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Misty, Mistboard’s own engine, plays all eight levels and you start on level 4. The flips decide some games at every level: in our tests an engine given 512 times more search still lost 23% of the time.',
        ],
      },
    ],
    faq: [
      {
        q: 'How is it different from Jungle Chess?',
        a: 'Jungle Chess starts with every animal face up on a 7 by 9 board, and you win by reaching the den. Here nothing is known at the start, there is no den, and equal animals trade off instead of one capturing the other.',
      },
      {
        q: 'Why did my game end in a draw with two animals left?',
        a: 'On this small board one animal often cannot corner another. When it is proved that neither side can win, Mistboard ends the game as a draw at once.',
      },
    ],
  },
  'zh-Hans': {
    title: '翻翻兽棋在线玩：暗兽棋人机对战，免费 | Mistboard',
    description:
      '打开网页就能玩翻翻兽棋，也叫暗兽棋，免费，不用注册，也不用下载。双方共十六只动物洗乱后盖在 4×4 的小棋盘上，翻开、移动、吃子，老鼠能吃大象。电脑有八档难度，几分钟就能下完一盘，手机和电脑的浏览器都能玩。',
    h1: '翻翻兽棋在线玩',
    tagline: '十六只动物盖在 4×4 棋盘上。免费，不用注册。',
    sections: [
      {
        heading: '怎么玩',
        body: [
          '斗兽棋的十六只动物全部盖在 4×4 的棋盘上，没有河、陷阱和兽穴。第一次翻子决定你执哪一色。吃光对方的动物，或让对方既不能翻也不能走，就赢了。',
        ],
        list: [
          '轮到你时，翻开一个暗子，或把一只已翻开的己方动物走一格。',
          '从大到小是象、狮、虎、豹、狼、狗、猫、鼠，大的吃小的。',
          '同级相遇，两只一起离开棋盘，格子变空。',
          '鼠可以吃象，象永远不能吃鼠。',
          '不能走到暗子上。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '只有十六格，每次翻子都会翻在别的子旁边。翻之前先数还有谁盖着：如果只有对方的象能吃你的狮，而那只象已经没了，你的狮就可以到处走。',
          '到了后面，同级互换很重要。领先时用猫换猫能更快结束，落后时这样换就是把最后的机会送掉。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '八档都由 Mistboard 自己的引擎 Misty 来下，默认从第 4 级开始。每一档都有靠翻子决定的对局：在我们的测试里，多给 512 倍的搜索量，引擎仍会输掉 23% 的对局。',
        ],
      },
    ],
    faq: [
      {
        q: '和斗兽棋有什么不同？',
        a: '斗兽棋开局全是明子，棋盘是 7×9，走进兽穴就赢。翻翻兽棋开局什么都不知道，没有兽穴，同级相遇是一起离盘，不是一方吃掉另一方。',
      },
      {
        q: '只剩两只动物时，为什么直接判和？',
        a: '在这么小的棋盘上，一只动物常常困不住另一只。能证明双方都赢不了时，Mistboard 会马上判和。',
      },
    ],
  },
  'zh-Hant': {
    title: '翻翻獸棋線上玩：暗獸棋人機對戰，免費 | Mistboard',
    description:
      '打開網頁就能玩翻翻獸棋，也叫暗獸棋，免費，不用註冊，也不用下載。雙方共十六隻動物洗亂後蓋在 4×4 的小棋盤上，翻開、移動、吃子，老鼠能吃大象。電腦有八檔難度，幾分鐘就能下完一盤，手機和電腦的瀏覽器都能玩。',
    h1: '翻翻獸棋線上玩',
    tagline: '十六隻動物蓋在 4×4 棋盤上。免費，不用註冊。',
    sections: [
      {
        heading: '怎麼玩',
        body: [
          '鬥獸棋的十六隻動物全部蓋在 4×4 的棋盤上，沒有河、陷阱和獸穴。第一次翻子決定你執哪一色。吃光對方的動物，或讓對方既不能翻也不能走，就贏了。',
        ],
        list: [
          '輪到你時，翻開一顆暗子，或把一隻已翻開的己方動物走一格。',
          '從大到小是象、獅、虎、豹、狼、狗、貓、鼠，大的吃小的。',
          '同級相遇，兩只一起離開棋盤，格子變空。',
          '鼠可以吃象，象永遠不能吃鼠。',
          '不能走到暗子上。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '只有十六格，每次翻子都會翻在別的子旁邊。翻之前先數還有誰蓋著：如果只有對方的象能吃你的獅，而那只象已經沒了，你的獅就可以到處走。',
          '到了後面，同級互換很重要。領先時用貓換貓能更快結束，落後時這樣換就是把最後的機會送掉。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '八檔都由 Mistboard 自己的引擎 Misty 來下，預設從第 4 級開始。每一檔都有靠翻子決定的對局：在我們的測試裡，多給 512 倍的搜尋量，引擎仍會輸掉 23% 的對局。',
        ],
      },
    ],
    faq: [
      {
        q: '和鬥獸棋有什麼不同？',
        a: '鬥獸棋開局全是明子，棋盤是 7×9，走進獸穴就贏。翻翻獸棋開局什麼都不知道，沒有獸穴，同級相遇是一起離盤，不是一方吃掉另一方。',
      },
      {
        q: '只剩兩只動物時，為什麼直接判和？',
        a: '在這麼小的棋盤上，一隻動物常常困不住另一隻。能證明雙方都贏不了時，Mistboard 會馬上判和。',
      },
    ],
  },
};

export default copy;
