// zh-Hans and zh-Hant for the Chinese Checkers rules page
// (articles/content/chinese-checkers.ts). Machine-drafted 2026-12-05, not
// native-reviewed, from the English signed off that day; the TL;DR and audience
// lines were added at launch (#1232). article-i18n.ts spreads
// chineseCheckersRulesDictionary into its flat dictionaries and scopes it to the
// page, so the page keeps its own wording where a short label ("The board and
// setup") already means something else site-wide.

import { CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT } from '@mistboard/game';
import type { ArticleLang } from './article-i18n.js';
import { CC_RULES_MANY_HOPS } from './chinese-checkers-rules-diagrams.js';
import {
  type ChineseCheckersShowcase,
  chineseCheckersShowcase,
  chineseCheckersShowcaseStudyLine,
} from './chinese-checkers-showcase.js';

const DEADLINE = CHINESE_CHECKERS_HOME_DEADLINE_MOVE_DEFAULT;
const MANY_HOPS = CC_RULES_MANY_HOPS.destinations.length;

const ZH_HANS: Readonly<Record<string, string>> = {
  'How to play Chinese Checkers': '中国跳棋规则',
  'Chinese Checkers Rules: Steps, Hops and How to Win': '中国跳棋规则：走步、跳子与胜负',
  'Race all your pieces across the diamond before your opponent does.':
    '比对手更快把全部棋子移到菱形棋盘的对角阵地。',
  'The rules of two-player Chinese Checkers as this site plays them: steps, hops and hop chains, winning, and draws.':
    '中国跳棋规则：本站双人中国跳棋的完整玩法。棋子每次可以走一步到相邻空位，也可以跳过一枚棋子并接着连跳；先把十枚棋子全部走进对面角落的一方获胜。还说明什么时候判和棋。学会之后就能在 Mistboard 免费在线对弈。',
  'Players learning two-player Chinese Checkers on Mistboard.':
    '在 Mistboard 上学习双人中国跳棋的玩家。',
  'Each turn, move one piece: a step to a neighboring hole, or a chain of hops over single pieces.':
    '每回合走一枚棋子：一步走到相邻的孔位，或者一次或连续多次跳过单个棋子。',
  'Nothing is captured: the first player to get all 10 pieces into the corner across the board wins.':
    '棋盘上不会吃子：谁先把全部 10 枚棋子移进对面的阵地，谁就获胜。',
  [`Every piece has to be out of your starting corner by your ${DEADLINE}th move, or you lose.`]: `你必须在自己第 ${DEADLINE} 步结束前把所有棋子移出起始角，否则判负。`,
  'Chinese Checkers is a race. Two players, Red and Blue, each start with 10 pieces in one corner of a diamond-shaped board and take turns moving one piece at a time. Nothing is ever captured. The first player to get all 10 pieces into the corner across the board wins.':
    '中国跳棋是一场竞速对局。红蓝双方各执 10 枚棋子，开局摆在菱形棋盘相对的两个角里，轮流每次走一枚棋子。棋盘上不会吃子，谁先把自己的全部 10 枚棋子移进对面的阵地，谁就获胜。',
  'In China it is called tiaoqi (跳棋), "jump chess", and families play it there as they do in the West.':
    '这种棋在中国称为跳棋，和在西方一样，是家喻户晓的家庭桌游。',
  'The board and setup': '棋盘与开局',
  'The classic board is a six-pointed star of 121 holes, and up to six people play on it, each starting with 10 pieces in one point. This site plays the two-player game on a diamond made for two. It is the middle of the star between two opposite points, at the same spacing: 49 of its holes, stopping two rows short of each tip and leaving out the four side points.':
    '经典棋盘是有 121 个孔位的六角星，最多可供六人同时对弈，每人各占一个角并摆放 10 枚棋子。本站的双人对局使用专为两人裁出的菱形棋盘：它取自六角星相对两角之间的中段，保持相同孔距，共 49 个孔位，两端各省去最外两行，并去掉两侧的四个角。',
  'The diamond has seven holes on each side. Red starts in the bottom corner and Blue in the top one, each filling a triangle of 10 holes: the four rows nearest its corner. Your target is your opponent’s starting triangle, straight across the board. Red moves first.':
    '菱形棋盘每条边各有七个孔位。红方在下方起始角，蓝方在上方起始角，各自摆满由最靠近角顶的四行组成的 10 孔三角形。你的目标是对面对手的起始三角形。红方先走。',
  'Both boards at their starting positions: 121 holes and 49 holes. This site draws its diamond a little flatter than the star.':
    '两种棋盘的初始局面：121 孔星盘与 49 孔菱形盘。本站绘制的菱形棋盘比星盘略扁一些。',
  Steps: '走步',
  'Every hole has up to six neighbors. On your turn you can move one of your pieces to any empty neighboring hole, in any of the six directions, backward included.':
    '每个孔位最多有六个相邻孔位。轮到你时，可以把自己的一枚棋子移到任意一个空的相邻孔位，六个方向都可以走，包括往回走。',
  'A Red piece and the six holes it can step to.': '一枚红子及其可以走到的六个相邻孔位。',
  'Hops and chains': '跳子与连跳',
  'Instead of stepping, a piece can hop over one neighboring piece, of either color, into the empty hole directly beyond it. The piece hopped over stays where it is. You can only hop over a single piece at a time, never over a gap or a line of pieces.':
    '除了走一步之外，棋子还可以跳过一枚相邻的棋子（不限颜色），落到它正后方的空孔位里。被跳过的棋子留在原处。每次只能跳过单独一枚棋子，不能跨过空位，也不能一次跳过一排棋子。',
  'One hop over a Blue piece.': '跳过一枚蓝子的单次跳跃。',
  'After a hop the same piece may hop again, as many times as it can, and it may change direction between hops. You can stop after any hop: the piece below could have ended its move after its first or second hop. A move is either one step or a chain of hops, never a step and a hop together.':
    '跳完一次后，同一枚棋子可以继续连跳，只要还能跳就可以不限次数，而且每次跳跃之间都可以改变方向。你可以在任意一次跳跃后停下来：下图中的棋子在第一跳或第二跳后都可以结束这一步。每回合只能走一步或连跳一次，不能把走步和跳子混在同一步里。',
  'Three hops in one move, with the path marked.': '一步内的三次连跳，图中标出了路径。',
  'In a busy middle game, chains of hops give a single piece a lot of choice. The Red piece below can reach holes all over the board, backward and sideways as well as forward.':
    '在棋子密集的中局里，连跳能给一枚棋子带来大量选择。下图中高亮的红子可以跳到棋盘各处，向前、向两侧甚至向后都能到达。',
  [`Each dot is a hole the highlighted Red piece can move to this turn: ${MANY_HOPS} in all.`]: `每个圆点都是高亮红子这一步能到达的孔位：一共 ${MANY_HOPS} 个。`,
  Winning: '获胜条件',
  'You win when all 10 of your pieces are in your target. The game ends on that move, even if your opponent is one move from finishing too.':
    '当你的全部 10 枚棋子都进入对方阵地时，你就获胜。对局在这一步立刻结束，即使对手也只差一步就能完成。',
  'Red moves its last piece into its target and wins.': '红方把最后一枚棋子移入目标阵地并获胜。',
  [`All 10 pieces in your target have to be your own. While one of your opponent’s pieces sits in your target you cannot win, and the move ${DEADLINE} rule below makes it leave.`]: `目标阵地里的 10 枚棋子必须全是你自己的。只要还有一枚对手的棋子占在你的目标阵地里，你就无法获胜，而下面的第 ${DEADLINE} 步规则会迫使它离开。`,
  'A player who has no legal move on their turn loses.': '轮到行棋却无合法走法的一方判负。',
  [`The move ${DEADLINE} rule`]: `第 ${DEADLINE} 步规则`,
  [`Every piece has to be out of your starting corner by your ${DEADLINE}th move. If one of your pieces is still there when that move ends, you lose. After it, your pieces can hop through your starting corner but cannot stop there.`]: `在你走完第 ${DEADLINE} 步时，所有棋子都必须离开自己的起始角。如果这一步结束后仍有棋子留在起始角里，就判你负。此后，你的棋子可以借道跳过起始角，但不能停在里面。`,
  'The rule is there so that nobody can leave a piece at home to keep the other player from ever getting all their pieces home. The board warns you when the move is 10 moves away.':
    '这条规则是为了防止有人故意把棋子留在家里，让对手永远无法把全部棋子送进阵地。距离期限还剩 10 步时，棋盘会发出提醒。',
  // Diagram labels: the accessible names inside each board figure's SVG.
  'The classic six-pointed star board of 121 holes, each of its six points filled with 10 pieces of one colour':
    '经典的 121 孔六角星棋盘，六个角各摆满 10 枚同色棋子',
  'Chinese Checkers board: the starting position, Red at the bottom and Blue at the top':
    '中国跳棋棋盘：初始局面，红方在下，蓝方在上',
  'Chinese Checkers board: a Red piece and the six holes it can step to':
    '中国跳棋棋盘：一枚红子及其可以走到的六个相邻孔位',
  'Chinese Checkers board: Red has hopped over a Blue piece': '中国跳棋棋盘：红子跳过了一枚蓝子',
  'Chinese Checkers board: a Red piece has made three hops in one move':
    '中国跳棋棋盘：一枚红子在一步中连跳了三次',
  [`Chinese Checkers board: a middle-game position where one Red piece can move to ${MANY_HOPS} holes`]: `中国跳棋棋盘：中局局面，一枚红子可以走到 ${MANY_HOPS} 个孔位`,
  'Chinese Checkers board: all of Red’s pieces are in its target and Red has won':
    '中国跳棋棋盘：红方全部棋子都已进入目标阵地，红方获胜',
  Draws: '和棋',
  'The game is a draw when the same position comes up for the third time with the same player to move, or when 400 moves have been played between the two players. You can resign at any time, and a player whose clock runs out loses.':
    '当同一局面在轮到同一方行棋时第三次出现，或双方合计走满 400 步时，对局判和。你可以随时认输，超时的一方判负。',
  'Common questions': '常见问题',
  'Are pieces captured when you hop over them?': '跳过棋子时会把它吃掉吗？',
  'No. A hop only moves your piece. Nothing is ever taken off the board, and you can hop over your own pieces as well as your opponent’s.':
    '不会。跳跃只移动你自己的棋子，棋盘上不会拿掉任何棋子，你既可以跳过己方棋子，也可以跳过对方棋子。',
  'Do I have to hop when I can?': '能跳的时候必须跳吗？',
  'No. A hop is never forced. You can always take a single step, or move a different piece, instead.':
    '不用。跳子从来不是强制的，你随时可以选择走一步，或者改走另一枚棋子。',
  'Can I stop partway through a chain of hops?': '连跳可以在中途停下来吗？',
  'Yes. You can end the move after any hop in the chain. You choose the hole the piece finishes on.':
    '可以。你可以在连跳的任意一次跳跃后结束这一步，由你决定棋子停在哪个孔位。',
  'Can a game end in a draw?': '中国跳棋会出现和棋吗？',
  'Yes, but it is rare. A game is drawn when the same position comes up three times, or when it runs to 400 moves between the two players.':
    '会，但很少见。同一局面出现三次，或双方合计走满 400 步时，对局判和。',
  'What if my opponent never leaves their starting corner?': '如果对手一直赖在起始角不走怎么办？',
  [`They lose. Every piece has to be out of its starting corner by that player’s ${DEADLINE}th move, so nobody can sit in your target to keep you from finishing.`]: `对手判负。每位玩家必须在自己第 ${DEADLINE} 步结束前把所有棋子移出起始角，所以没人能占着你的目标阵地不让你完成。`,
  'Why a diamond and not the star?': '为什么用菱形棋盘而不是六角星？',
  'The star has six corners so that up to six people can play. Two players only use two opposite corners and the holes between them, and that part of the star is this diamond.':
    '六角星有六个角，是为了最多让六个人一起下。双人对弈只需要相对的两个角以及它们之间的孔位，星盘上这一部分正好就是这个菱形。',
  'Is Chinese Checkers from China?': '中国跳棋起源于中国吗？',
  'No. It comes from Halma by way of Stern-Halma, a star-shaped version made in Germany in the 1890s. "Chinese Checkers" is a trade name the game was given in the United States in the 1920s.':
    '不是。它源自 Halma 棋，经由 1890 年代在德国发明的星形变体 Stern-Halma 演变而来。"Chinese Checkers" 是 1920 年代在美国起的商品名称。',
  'Play on Mistboard': '在 Mistboard 上对弈',
  'Play the computer': '与电脑对弈',
  'Play a friend': '和朋友下',
};

const ZH_HANT: Readonly<Record<string, string>> = {
  'How to play Chinese Checkers': '中國跳棋規則',
  'Chinese Checkers Rules: Steps, Hops and How to Win': '中國跳棋規則：走步、跳子與勝負',
  'Race all your pieces across the diamond before your opponent does.':
    '比對手更快把全部棋子移到菱形棋盤的對角陣地。',
  'The rules of two-player Chinese Checkers as this site plays them: steps, hops and hop chains, winning, and draws.':
    '中國跳棋規則：本站雙人中國跳棋的完整玩法。棋子每次可以走一步到相鄰空位，也可以跳過一枚棋子並接著連跳；先把十枚棋子全部走進對面角落的一方獲勝。也說明什麼時候判和棋。學會之後就能在 Mistboard 免費線上對弈。',
  'Players learning two-player Chinese Checkers on Mistboard.':
    '在 Mistboard 上學習雙人中國跳棋的玩家。',
  'Each turn, move one piece: a step to a neighboring hole, or a chain of hops over single pieces.':
    '每回合走一枚棋子：一步走到相鄰的孔位，或者一次或連續多次跳過單個棋子。',
  'Nothing is captured: the first player to get all 10 pieces into the corner across the board wins.':
    '棋盤上不會吃子：誰先把全部 10 枚棋子移進對面的陣地，誰就獲勝。',
  [`Every piece has to be out of your starting corner by your ${DEADLINE}th move, or you lose.`]: `你必須在自己第 ${DEADLINE} 步結束前把所有棋子移出起始角，否則判負。`,
  'Chinese Checkers is a race. Two players, Red and Blue, each start with 10 pieces in one corner of a diamond-shaped board and take turns moving one piece at a time. Nothing is ever captured. The first player to get all 10 pieces into the corner across the board wins.':
    '中國跳棋是一場競速對局。紅藍雙方各執 10 枚棋子，開局擺在菱形棋盤相對的兩個角裡，輪流每次走一枚棋子。棋盤上不會吃子，誰先把自己的全部 10 枚棋子移進對面的陣地，誰就獲勝。',
  'In China it is called tiaoqi (跳棋), "jump chess", and families play it there as they do in the West.':
    '這種棋在華語圈稱為跳棋，和在西方一樣，是家喻戶曉的家庭桌遊。',
  'The board and setup': '棋盤與開局',
  'The classic board is a six-pointed star of 121 holes, and up to six people play on it, each starting with 10 pieces in one point. This site plays the two-player game on a diamond made for two. It is the middle of the star between two opposite points, at the same spacing: 49 of its holes, stopping two rows short of each tip and leaving out the four side points.':
    '經典棋盤是有 121 個孔位的六角星，最多可供六人同時對弈，每人各佔一個角並擺放 10 枚棋子。本站的雙人對局使用專為兩人裁出的菱形棋盤：它取自六角星相對兩角之間的中段，保持相同孔距，共 49 個孔位，兩端各省去最外兩行，並去掉兩側的四個角。',
  'The diamond has seven holes on each side. Red starts in the bottom corner and Blue in the top one, each filling a triangle of 10 holes: the four rows nearest its corner. Your target is your opponent’s starting triangle, straight across the board. Red moves first.':
    '菱形棋盤每條邊各有七個孔位。紅方在下方起始角，藍方在上方起始角，各自擺滿由最靠近角頂的四行組成的 10 孔三角形。你的目標是對面對手的起始三角形。紅方先走。',
  'Both boards at their starting positions: 121 holes and 49 holes. This site draws its diamond a little flatter than the star.':
    '兩種棋盤的初始局面：121 孔星盤與 49 孔菱形盤。本站繪製的菱形棋盤比星盤略扁一些。',
  Steps: '走步',
  'Every hole has up to six neighbors. On your turn you can move one of your pieces to any empty neighboring hole, in any of the six directions, backward included.':
    '每個孔位最多有六個相鄰孔位。輪到你時，可以把自己的一枚棋子移到任意一個空的相鄰孔位，六個方向都可以走，包括往回走。',
  'A Red piece and the six holes it can step to.': '一枚紅子及其可以走到的六個相鄰孔位。',
  'Hops and chains': '跳子與連跳',
  'Instead of stepping, a piece can hop over one neighboring piece, of either color, into the empty hole directly beyond it. The piece hopped over stays where it is. You can only hop over a single piece at a time, never over a gap or a line of pieces.':
    '除了走一步之外，棋子還可以跳過一枚相鄰的棋子（不限顏色），落到它正後方的空孔位裡。被跳過的棋子留在原處。每次只能跳過單獨一枚棋子，不能跨過空位，也不能一次跳過一排棋子。',
  'One hop over a Blue piece.': '跳過一枚藍子的單次跳躍。',
  'After a hop the same piece may hop again, as many times as it can, and it may change direction between hops. You can stop after any hop: the piece below could have ended its move after its first or second hop. A move is either one step or a chain of hops, never a step and a hop together.':
    '跳完一次後，同一枚棋子可以繼續連跳，只要還能跳就可以不限次數，而且每次跳躍之間都可以改變方向。你可以在任意一次跳躍後停下來：下圖中的棋子在第一跳或第二跳後都可以結束這一步。每回合只能走一步或連跳一次，不能把走步和跳子混在同一步裡。',
  'Three hops in one move, with the path marked.': '一步內的三次連跳，圖中標出了路徑。',
  'In a busy middle game, chains of hops give a single piece a lot of choice. The Red piece below can reach holes all over the board, backward and sideways as well as forward.':
    '在棋子密集的中局裡，連跳能給一枚棋子帶來大量選擇。下圖中高亮的紅子可以跳到棋盤各處，向前、向兩側甚至向後都能到達。',
  [`Each dot is a hole the highlighted Red piece can move to this turn: ${MANY_HOPS} in all.`]: `每個圓點都是高亮紅子這一步能到達的孔位：一共 ${MANY_HOPS} 個。`,
  Winning: '獲勝條件',
  'You win when all 10 of your pieces are in your target. The game ends on that move, even if your opponent is one move from finishing too.':
    '當你的全部 10 枚棋子都進入對方陣地時，你就獲勝。對局在這一步立刻結束，即使對手也只差一步就能完成。',
  'Red moves its last piece into its target and wins.': '紅方把最後一枚棋子移入目標陣地並獲勝。',
  [`All 10 pieces in your target have to be your own. While one of your opponent’s pieces sits in your target you cannot win, and the move ${DEADLINE} rule below makes it leave.`]: `目標陣地裡的 10 枚棋子必須全是你自己的。只要還有一枚對手的棋子佔在你的目標陣地裡，你就無法獲勝，而下面的第 ${DEADLINE} 步規則會迫使它離開。`,
  'A player who has no legal move on their turn loses.': '輪到行棋卻無合法走法的一方判負。',
  [`The move ${DEADLINE} rule`]: `第 ${DEADLINE} 步規則`,
  [`Every piece has to be out of your starting corner by your ${DEADLINE}th move. If one of your pieces is still there when that move ends, you lose. After it, your pieces can hop through your starting corner but cannot stop there.`]: `在你走完第 ${DEADLINE} 步時，所有棋子都必須離開自己的起始角。如果這一步結束後仍有棋子留在起始角裡，就判你負。此後，你的棋子可以借道跳過起始角，但不能停在裡面。`,
  'The rule is there so that nobody can leave a piece at home to keep the other player from ever getting all their pieces home. The board warns you when the move is 10 moves away.':
    '這條規則是為了防止有人故意把棋子留在家裡，讓對手永遠無法把全部棋子送進陣地。距離期限還剩 10 步時，棋盤會發出提醒。',
  // Diagram labels: the accessible names inside each board figure's SVG.
  'The classic six-pointed star board of 121 holes, each of its six points filled with 10 pieces of one colour':
    '經典的 121 孔六角星棋盤，六個角各擺滿 10 枚同色棋子',
  'Chinese Checkers board: the starting position, Red at the bottom and Blue at the top':
    '中國跳棋棋盤：初始局面，紅方在下，藍方在上',
  'Chinese Checkers board: a Red piece and the six holes it can step to':
    '中國跳棋棋盤：一枚紅子及其可以走到的六個相鄰孔位',
  'Chinese Checkers board: Red has hopped over a Blue piece': '中國跳棋棋盤：紅子跳過了一枚藍子',
  'Chinese Checkers board: a Red piece has made three hops in one move':
    '中國跳棋棋盤：一枚紅子在一步中連跳了三次',
  [`Chinese Checkers board: a middle-game position where one Red piece can move to ${MANY_HOPS} holes`]: `中國跳棋棋盤：中局局面，一枚紅子可以走到 ${MANY_HOPS} 個孔位`,
  'Chinese Checkers board: all of Red’s pieces are in its target and Red has won':
    '中國跳棋棋盤：紅方全部棋子都已進入目標陣地，紅方獲勝',
  Draws: '和棋',
  'The game is a draw when the same position comes up for the third time with the same player to move, or when 400 moves have been played between the two players. You can resign at any time, and a player whose clock runs out loses.':
    '當同一局面在輪到同一方行棋時第三次出現，或雙方合計走滿 400 步時，對局判和。你可以隨時認輸，超時的一方判負。',
  'Common questions': '常見問題',
  'Are pieces captured when you hop over them?': '跳過棋子時會把它吃掉嗎？',
  'No. A hop only moves your piece. Nothing is ever taken off the board, and you can hop over your own pieces as well as your opponent’s.':
    '不會。跳躍只移動你自己的棋子，棋盤上不會拿掉任何棋子，你既可以跳過己方棋子，也可以跳過對方棋子。',
  'Do I have to hop when I can?': '能跳的時候必須跳嗎？',
  'No. A hop is never forced. You can always take a single step, or move a different piece, instead.':
    '不用。跳子從來不是強制的，你隨時可以選擇走一步，或者改走另一枚棋子。',
  'Can I stop partway through a chain of hops?': '連跳可以在中途停下來嗎？',
  'Yes. You can end the move after any hop in the chain. You choose the hole the piece finishes on.':
    '可以。你可以在連跳的任意一次跳躍後結束這一步，由你決定棋子停在哪個孔位。',
  'Can a game end in a draw?': '中國跳棋會出現和棋嗎？',
  'Yes, but it is rare. A game is drawn when the same position comes up three times, or when it runs to 400 moves between the two players.':
    '會，但很少見。同一局面出現三次，或雙方合計走滿 400 步時，對局判和。',
  'What if my opponent never leaves their starting corner?': '如果對手一直賴在起始角不走怎麼辦？',
  [`They lose. Every piece has to be out of its starting corner by that player’s ${DEADLINE}th move, so nobody can sit in your target to keep you from finishing.`]: `對手判負。每位玩家必須在自己第 ${DEADLINE} 步結束前把所有棋子移出起始角，所以沒人能佔著你的目標陣地不讓你完成。`,
  'Why a diamond and not the star?': '為什麼用菱形棋盤而不是六角星？',
  'The star has six corners so that up to six people can play. Two players only use two opposite corners and the holes between them, and that part of the star is this diamond.':
    '六角星有六個角，是為了最多讓六個人一起下。雙人對弈只需要相對的兩個角以及它們之間的孔位，星盤上這一部分正好就是這個菱形。',
  'Is Chinese Checkers from China?': '中國跳棋起源於中國嗎？',
  'No. It comes from Halma by way of Stern-Halma, a star-shaped version made in Germany in the 1890s. "Chinese Checkers" is a trade name the game was given in the United States in the 1920s.':
    '不是。它源自 Halma 棋，經由 1890 年代在德國發明的星形變體 Stern-Halma 演變而來。"Chinese Checkers" 是 1920 年代在美國起的商品名稱。',
  'Play on Mistboard': '在 Mistboard 上對弈',
  'Play the computer': '與電腦對弈',
  'Play a friend': '和朋友下',
};

// The game section's strings, present only while the page shows a study, so
// the dictionaries hold no key the page does not use.
const SHOWCASE_ZH_HANS: Readonly<Record<string, string>> = {
  'A game between the bots': '机器人对局示例',
  'Level 7 plays Blue against Level 6 here. Level 7 gets its last piece home on move 34, when Level 6 has 9 of its 10 pieces home and is one step from finishing. Watch Blue’s move 13: one piece makes 5 hops in a single move.':
    '这盘棋由 7 级机器人执蓝对阵 6 级机器人。7 级在第 34 步把最后一枚棋子送进终点，此时 6 级已有 9 枚棋子到达终点，离完成只差一步。留意蓝方第 13 步：一枚棋子在单步内完成了 5 次连跳。',
  'Chinese Checkers: Level 7 against Level 6, annotated': '中国跳棋：7 级对阵 6 级（附注解）',
};

const SHOWCASE_ZH_HANT: Readonly<Record<string, string>> = {
  'A game between the bots': '機器人對局示例',
  'Level 7 plays Blue against Level 6 here. Level 7 gets its last piece home on move 34, when Level 6 has 9 of its 10 pieces home and is one step from finishing. Watch Blue’s move 13: one piece makes 5 hops in a single move.':
    '這盤棋由 7 級機器人執藍對陣 6 級機器人。7 級在第 34 步把最後一枚棋子送進終點，此時 6 級已有 9 枚棋子到達終點，離完成只差一步。留意藍方第 13 步：一枚棋子在單步內完成了 5 次連跳。',
  'Chinese Checkers: Level 7 against Level 6, annotated': '中國跳棋：7 級對陣 6 級（附註解）',
};

const BASE: Readonly<Record<ArticleLang, Readonly<Record<string, string>>>> = {
  'zh-Hans': ZH_HANS,
  'zh-Hant': ZH_HANT,
};

const SHOWCASE: Readonly<Record<ArticleLang, Readonly<Record<string, string>>>> = {
  'zh-Hans': SHOWCASE_ZH_HANS,
  'zh-Hant': SHOWCASE_ZH_HANT,
};

function studyLine(lang: ArticleLang, showcase: ChineseCheckersShowcase): string {
  const href = `/study/${showcase.study}`;
  return lang === 'zh-Hans'
    ? `每一步都由与终局复盘相同的分析引擎为双方评级。[完整棋谱](${href})收录了两个机器人之间的三盘对局。`
    : `每一步都由與終局覆盤相同的分析引擎為雙方評級。[完整棋譜](${href})收錄了兩個機器人之間的三盤對局。`;
}

/** Every zh string of the page in one script, the game section's included
 *  when the page shows a study. */
export function chineseCheckersRulesDictionary(
  lang: ArticleLang,
  showcase: ChineseCheckersShowcase | null = chineseCheckersShowcase(),
): Record<string, string> {
  if (!showcase) return { ...BASE[lang] };
  return {
    ...BASE[lang],
    ...SHOWCASE[lang],
    [chineseCheckersShowcaseStudyLine(showcase)]: studyLine(lang, showcase),
  };
}
