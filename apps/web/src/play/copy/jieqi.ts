import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Jieqi: Play Hidden Chinese Chess Online Free | Mistboard',
    description:
      'Play jieqi (揭棋) against the computer in your browser, free and with no sign-up. Xiangqi with fifteen pieces a side dealt face down, at levels from beginner to full-strength Pikafish.',
    h1: 'Play Jieqi online',
    tagline: 'Xiangqi with the pieces dealt face down. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'The board and the goal are those of xiangqi: checkmate the enemy general. Only the two generals start face up. Every other piece is shuffled and dealt face down onto the usual starting points.',
        ],
        list: [
          'A face-down piece makes its first move as the piece that normally starts on that point. One on a cannon point moves like a cannon.',
          'After that move it is turned over, and from then on it moves as what it really is.',
          'Advisors and elephants may leave the palace and cross the river once they are turned over.',
          'When you capture a face-down piece, only you see what it was.',
        ],
      },
      {
        heading: 'What changes from xiangqi',
        body: [
          'Openings cannot be memorised, because nobody knows where the chariots are. You weigh what is still hidden: the more of your strong pieces are unturned, the better your next flip is likely to be.',
          'The panel beside the board keeps that count for you. It lists what each side still has face down, and shows the odds before you turn a piece.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'Levels 1 to 8 are Pikafish, a xiangqi engine with a jieqi version, from a gentle first game up to full strength. After them come jqe and AB-JChess, two open-source engines built for jieqi with neural networks of their own. The computer sees only what you would see in its seat: its own face-down pieces are hidden from it too.',
        ],
      },
    ],
    faq: [
      {
        q: 'Is jieqi the same as dark chess or banqi?',
        a: 'No. Banqi is played inside the squares of half a board, with a ranking of who captures whom. Jieqi uses the whole xiangqi board and xiangqi moves.',
      },
      {
        q: 'Can a horse turn out to be on a cannon point?',
        a: 'Yes. Any of the fifteen shuffled pieces can lie on any starting point. It moves like a cannon once, turns over, and is a horse from then on.',
      },
    ],
  },
  'zh-Hans': {
    title: '揭棋：在线玩，免费人机对战 | Mistboard',
    description:
      '打开网页就能和电脑下揭棋，免费，不用注册，也不用下载。双方各十五枚暗子，洗乱后背面朝上摆好，走一步翻一个。电脑从新手级到全力的皮卡鱼都有，它和你一样看不到暗子。手机和电脑的浏览器都能玩，下完可以逐步复盘。',
    h1: '揭棋在线玩',
    tagline: '暗子开局的象棋。免费，不用注册，走一步就开始。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '棋盘和目标与象棋相同：将死对方的将帅。开局只有双方的将帅是明的，其余十五个子洗乱后，背面朝上摆在象棋的起始位置上。',
        ],
        list: [
          '暗子的第一步，按它所在位置原本的棋子走。放在炮位上的暗子，第一步就像炮一样走。',
          '走完这一步就翻开，之后按真实身份走。',
          '翻开后的士和象可以出九宫、可以过河。',
          '吃掉对方的暗子时，只有你自己看得到它是什么。',
        ],
      },
      {
        heading: '和象棋有什么不同',
        body: [
          '没有开局谱可以背，因为谁也不知道车在哪里。要算的是还剩什么没翻：强子没露面的越多，下一个翻开的就越可能是好子。',
          '棋盘旁边的面板替你记账：双方还有哪些暗子没翻，翻子之前也会显示各种棋子的概率。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '1 到 8 级是皮卡鱼的揭棋版，从轻松的第一盘一直到全力。后面还有 jqe 和 AB-JChess，两个专为揭棋写的开源引擎，各有自己的神经网络。电脑只看得到它那一方该看到的，它自己的暗子它也不知道。',
        ],
      },
    ],
    faq: [
      {
        q: '揭棋和暗棋一样吗？',
        a: '不一样。暗棋在半张棋盘的格子里下，按大小互吃。揭棋用整张象棋棋盘，走法也是象棋的走法。',
      },
      {
        q: '炮位上的暗子翻开会是马吗？',
        a: '会。十五个洗乱的子可能落在任何一个起始位置上。它先像炮一样走一步，翻开是马，以后就按马走。',
      },
    ],
  },
  'zh-Hant': {
    title: '揭棋：線上玩，免費人機對戰 | Mistboard',
    description:
      '打開網頁就能和電腦下揭棋，免費，不用註冊，也不用下載。雙方各十五枚暗子，洗亂後背面朝上擺好，走一步翻一個。電腦從新手級到全力的皮卡魚都有，它和你一樣看不到暗子。手機和電腦的瀏覽器都能玩，下完可以逐步復盤。',
    h1: '揭棋線上玩',
    tagline: '暗子開局的象棋。免費，不用註冊，走一步就開始。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '棋盤和目標與象棋相同：將死對方的將帥。開局只有雙方的將帥是明的，其餘十五顆子洗亂後，背面朝上擺在象棋的起始位置上。',
        ],
        list: [
          '暗子的第一步，按它所在位置原本的棋子走。放在砲位上的暗子，第一步就像砲一樣走。',
          '走完這一步就翻開，之後按真實身份走。',
          '翻開後的士和象可以出九宮、可以過河。',
          '吃掉對方的暗子時，只有你自己看得到它是什麼。',
        ],
      },
      {
        heading: '和象棋有什麼不同',
        body: [
          '沒有開局譜可以背，因為誰也不知道車在哪裡。要算的是還剩什麼沒翻：強子沒露面的越多，下一個翻開的就越可能是好子。',
          '棋盤旁邊的面板替你記賬：雙方還有哪些暗子沒翻，翻子之前也會顯示各種棋子的機率。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '1 到 8 級是皮卡魚的揭棋版，從輕鬆的第一盤一直到全力。後面還有 jqe 和 AB-JChess，兩個專為揭棋寫的開源引擎，各有自己的神經網絡。電腦只看得到它那一方該看到的，它自己的暗子它也不知道。',
        ],
      },
    ],
    faq: [
      {
        q: '揭棋和暗棋一樣嗎？',
        a: '不一樣。暗棋在半張棋盤的格子裡下，按大小互吃。揭棋用整張象棋棋盤，走法也是象棋的走法。',
      },
      {
        q: '砲位上的暗子翻開會是馬嗎？',
        a: '會。十五個洗亂的子可能落在任何一個起始位置上。它先像砲一樣走一步，翻開是馬，以後就按馬走。',
      },
    ],
  },
};

export default copy;
