import type { PlayPageCopy } from '../play-copy.js';

const copy: PlayPageCopy = {
  en: {
    title: 'Go 9x9: Play Go Online Free Against KataGo | Mistboard',
    description:
      'Play Go on a 9x9 board against KataGo in your browser, free and with no sign-up. Eight levels, the first one for people playing their first game.',
    h1: 'Play Go online',
    tagline: 'Go on a 9x9 board, against KataGo. Free, no sign-up.',
    sections: [
      {
        heading: 'How to play',
        body: [
          'Black and White take turns placing a stone on a point where the lines cross. Black plays first, and a stone never moves. You are trying to surround more of the board than your opponent.',
        ],
        list: [
          'The empty points right next to a stone are its liberties. Stones of one color that touch along the lines share them.',
          'A group with no liberties left is captured and comes off the board.',
          'You may not place a stone that would have no liberties, unless it captures something.',
          'You may not bring back a position the board has already had. That is the ko rule.',
          'When nothing useful is left, both players pass. Each side counts its stones and the empty points they surround, White adds 7, and the higher total wins.',
        ],
      },
      {
        heading: 'Your first games',
        body: [
          'On a 9x9 board the fighting starts at once, which makes it the usual size to learn on. Open near the middle, and keep your stones connected: two groups that can be cut apart have to be saved one at a time.',
          'A group with two separate empty points inside it, called eyes, can never be captured. When you are surrounded, look for a way to make two.',
        ],
      },
      {
        heading: 'The computer levels',
        body: [
          'All eight levels are KataGo, an open-source Go engine. Levels 1 to 5 use a version of it trained to play like people of a given strength, so they make human mistakes. Levels 6 to 8 are KataGo itself.',
        ],
      },
    ],
    faq: [
      {
        q: 'Who decides which stones are dead?',
        a: 'When both players have passed, the site suggests which stones are dead and you can change it by tapping a group. If you disagree with the marking, you can resume play once and settle it on the board.',
      },
      {
        q: 'Is there a 19x19 board?',
        a: 'Not for now. Mistboard plays 9x9, where a game takes minutes rather than an hour.',
      },
    ],
  },
  'zh-Hans': {
    title: '围棋在线玩：9 路围棋对 KataGo，免费 | Mistboard',
    description:
      '打开网页就能下 9 路围棋，对手是 KataGo，免费，不用注册，也不用下载。九路棋盘比十九路小得多，一盘棋不用花很久。难度分八档，第 1 级适合第一次下围棋的人，越往上越难赢。落一子就开始，手机和电脑的浏览器都能玩，下完可以复盘。',
    h1: '围棋在线玩',
    tagline: '9 路棋盘，对手是 KataGo。免费，落一子就开始。',
    sections: [
      {
        heading: '怎么下',
        body: [
          '黑白双方轮流把棋子下在交叉点上，黑方先下，棋子落下后不再移动。目标是比对手围住更多的地盘。',
        ],
        list: [
          '棋子上下左右相邻的空点叫气。同色棋子沿线相连，气是共用的。',
          '一块棋没有气了，就被提掉，离开棋盘。',
          '不能下在没有气的地方，除非这一手能提子。',
          '不能让棋盘回到之前出现过的局面，这就是打劫的规则。',
          '没有有用的棋可下时，双方停一手。各自数棋子和围住的空点，白方再加 7 点，多者获胜。',
        ],
      },
      {
        heading: '头几盘怎么下',
        body: [
          '9 路棋盘一开始就会碰上，所以常用来入门。先下在中间附近，并让自己的棋连在一起：两块会被切开的棋，得一块一块去救。',
          '里面有两个分开的空点（两只眼）的棋，永远不会被提掉。被围住时，先想办法做出两只眼。',
        ],
      },
      {
        heading: '电脑的难度',
        body: [
          '八档都是开源围棋引擎 KataGo。1 到 5 级用的是模仿人类棋手训练的版本，会犯人会犯的错。6 到 8 级是 KataGo 本身。',
        ],
      },
    ],
    faq: [
      {
        q: '死子由谁决定？',
        a: '双方都停一手后，本站先给出一份死子标记，你可以点一块棋来修改。如果不同意标记，可以恢复对局一次，在棋盘上解决。',
      },
      {
        q: '有 19 路棋盘吗？',
        a: '暂时没有。Mistboard 下的是 9 路，几分钟就能下完一盘。',
      },
    ],
  },
  'zh-Hant': {
    title: '圍棋線上玩：9 路圍棋對 KataGo，免費 | Mistboard',
    description:
      '打開網頁就能下 9 路圍棋，對手是 KataGo，免費，不用註冊，也不用下載。九路棋盤比十九路小得多，一盤棋不用花很久。難度分八檔，第 1 級適合第一次下圍棋的人，越往上越難贏。落一子就開始，手機和電腦的瀏覽器都能玩，下完可以復盤。',
    h1: '圍棋線上玩',
    tagline: '9 路棋盤，對手是 KataGo。免費，落一子就開始。',
    sections: [
      {
        heading: '怎麼下',
        body: [
          '黑白雙方輪流把棋子下在交叉點上，黑方先下，棋子落下後不再移動。目標是比對手圍住更多的地盤。',
        ],
        list: [
          '棋子上下左右相鄰的空點叫氣。同色棋子沿線相連，氣是共用的。',
          '一塊棋沒有氣了，就被提掉，離開棋盤。',
          '不能下在沒有氣的地方，除非這一手能提子。',
          '不能讓棋盤回到之前出現過的局面，這就是打劫的規則。',
          '沒有有用的棋可下時，雙方停一手。各自數棋子和圍住的空點，白方再加 7 點，多者獲勝。',
        ],
      },
      {
        heading: '頭幾盤怎麼下',
        body: [
          '9 路棋盤一開始就會碰上，所以常用來入門。先下在中間附近，並讓自己的棋連在一起：兩塊會被切開的棋，得一塊一塊去救。',
          '裡面有兩個分開的空點（兩隻眼）的棋，永遠不會被提掉。被圍住時，先想辦法做出兩隻眼。',
        ],
      },
      {
        heading: '電腦的難度',
        body: [
          '八檔都是開源圍棋引擎 KataGo。1 到 5 級用的是模仿人類棋手訓練的版本，會犯人會犯的錯。6 到 8 級是 KataGo 本身。',
        ],
      },
    ],
    faq: [
      {
        q: '死子由誰決定？',
        a: '雙方都停一手後，本站先給出一份死子標記，你可以點一塊棋來修改。如果不同意標記，可以恢復對局一次，在棋盤上解決。',
      },
      {
        q: '有 19 路棋盤嗎？',
        a: '暫時沒有。Mistboard 下的是 9 路，幾分鐘就能下完一盤。',
      },
    ],
  },
};

export default copy;
