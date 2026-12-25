import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Banqi: Play Chinese Dark Chess Online Free | Mistboard',
    description:
      'Play banqi (Chinese dark chess, blind chess) against the computer in your browser, free and with no sign-up. Thirty-two face-down pieces, half a board, eight levels. Flip one to start.',
    h1: 'Play Banqi online',
    tagline: 'Chinese dark chess on half a board. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'All thirty-two xiangqi pieces lie face down on a board of 4 by 8 squares. The first flip decides the colors: whoever flips plays the color that turns up. You win when your opponent has nothing left to move.',
        ],
        list: [
          'On your turn, flip one piece or move one of your own face-up pieces one square up, down, left or right.',
          'A piece captures an enemy of the same rank or lower. The order is general, advisor, elephant, chariot, horse, cannon, soldier.',
          'The soldier captures the general, and the general cannot capture a soldier.',
          'The cannon captures by jumping exactly one piece, face up or face down, and then rank does not matter.',
          'Face-down pieces cannot be captured or moved onto.',
        ],
      },
      {
        heading: 'What to think about',
        body: [
          'Your general is safe from everything except a soldier, a cannon and the other general, so an early general can clear a corner of the board while the enemy soldiers are still face down.',
          'Before you flip, look at what stands next to that square and along its row and column. The piece you turn may belong to your opponent, and it may land in front of a cannon.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Misty, Mistboard’s own engine, plays all eight levels and you start on level 4. It sees the same board as you do: a face-down piece is as unknown to Misty as it is to you.',
        ],
      },
    ],
    faq: [
      {
        q: 'Can a piece capture twice in one turn?',
        a: 'Not here. Chain capture is a well-known house rule in Taiwan. Mistboard plays the standard game, one flip or one move a turn.',
      },
      {
        q: 'When is a game drawn?',
        a: 'After 60 turns in a row, counting both players, with no flip and no capture. A position that comes up three times is also a draw, unless one side is chasing: a chase may not repeat that often.',
      },
    ],
  },
  'zh-Hans': {
    title: '暗棋在线玩：免费和电脑下，不用下载 | Mistboard',
    description:
      '打开网页就能和电脑下暗棋，免费，不用注册，也不用下载。半张象棋盘上盖着三十二个棋子，先翻后吃，兵能吃将，炮要隔子打。电脑有八档难度，翻开一个棋子就开始，手机和电脑的浏览器都能玩，下完还可以一步一步复盘。',
    h1: '暗棋在线玩',
    tagline: '半张棋盘，三十二个暗子。免费，不用注册。',
    sections: [
      {
        heading: '怎么玩',
        body: [
          '三十二个象棋棋子全部盖着，摆满 4×8 的半张棋盘。第一次翻子决定颜色：谁翻的，谁就执翻出来的那一色。对手无子可走时，你就赢了。',
        ],
        list: [
          '轮到你时，翻开一个暗子，或把一个已翻开的己方棋子上下左右走一格。',
          '一个子可以吃同级或更小的敌子，由大到小是将、士、象、车、马、炮、兵。',
          '兵可以吃将，将不能吃兵。',
          '炮隔着正好一个子吃子，明子暗子都能当炮架，这时不看大小。',
          '暗子不能吃，也不能走上去。',
        ],
      },
      {
        heading: '下的时候想什么',
        body: [
          '将只怕兵、炮和对方的将。对方的兵还盖着的时候，早早翻出来的将可以先清掉一片。',
          '翻子之前，先看那一格的旁边和它所在的横线、直线。翻出来的可能是对方的子，也可能正好落在炮口上。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '八档都由 Mistboard 自己的引擎 Misty 来下，默认从第 4 级开始。它看到的棋盘和你一样，盖着的子它也不知道是什么。',
        ],
      },
    ],
    faq: [
      {
        q: '可以连吃吗？',
        a: '这里不行。连吃是台湾常见的家规，Mistboard 采用标准玩法，一回合只能翻一个子或走一步。',
      },
      {
        q: '什么时候算和棋？',
        a: '双方合计连续 60 步没有翻子也没有吃子，判和。同一局面出现三次也是和棋，但捉子的一方不能靠重复来求和。',
      },
    ],
  },
  'zh-Hant': {
    title: '暗棋線上玩：免費和電腦下，不用下載 | Mistboard',
    description:
      '打開網頁就能和電腦下暗棋，免費，不用註冊，也不用下載。半張象棋盤上蓋著三十二顆棋子，先翻後吃，兵能吃將，炮要隔子打。電腦有八檔難度，翻開一顆棋子就開始，手機和電腦的瀏覽器都能玩，下完還可以一步一步復盤。',
    h1: '暗棋線上玩',
    tagline: '半張棋盤，三十二顆暗子。免費，不用註冊。',
    sections: [
      {
        heading: '怎麼玩',
        body: [
          '三十二顆象棋棋子全部蓋著，擺滿 4×8 的半張棋盤。第一次翻子決定顏色：誰翻的，誰就執翻出來的那一色。對手無子可走時，你就贏了。',
        ],
        list: [
          '輪到你時，翻開一顆暗子，或把一個已翻開的己方棋子上下左右走一格。',
          '一顆子可以吃同級或更小的敵子，由大到小是將、士、象、車、馬、炮、兵。',
          '兵可以吃將，將不能吃兵。',
          '炮隔著正好一顆子吃子，明子暗子都能當炮架，這時不看大小。',
          '暗子不能吃，也不能走上去。',
        ],
      },
      {
        heading: '下的時候想什麼',
        body: [
          '將只怕兵、炮和對方的將。對方的兵還蓋著的時候，早早翻出來的將可以先清掉一片。',
          '翻子之前，先看那一格的旁邊和它所在的橫線、直線。翻出來的可能是對方的子，也可能正好落在炮口上。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '八檔都由 Mistboard 自己的引擎 Misty 來下，預設從第 4 級開始。它看到的棋盤和你一樣，蓋著的子它也不知道是什麼。',
        ],
      },
    ],
    faq: [
      {
        q: '可以連吃嗎？',
        a: '這裡不行。連吃是台灣常見的家規，Mistboard 採用標準玩法，一回合只能翻一顆子或走一步。',
      },
      {
        q: '什麼時候算和棋？',
        a: '雙方合計連續 60 步沒有翻子也沒有吃子，判和。同一局面出現三次也是和棋，但捉子的一方不能靠重複來求和。',
      },
    ],
  },
};

export default copy;
