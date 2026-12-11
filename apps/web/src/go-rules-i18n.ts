// Machine-drafted 2026-12-10, not native-reviewed, from the English rules page
// signed off that day (go-rules-article.ts). Kept beside the unlaunched rules
// page so article-i18n.ts has no orphan keys while the page stays out of the
// published article registry. The two scoring buttons are quoted by their
// labels in the play catalogs (live.goAccept, live.goResume).

import { GO_DEFAULT_KOMI, hasOwnKey } from '@mistboard/game';
import type { ArticleLang } from './article-i18n.js';
import type { Article } from './articles/types.js';

const KOMI = GO_DEFAULT_KOMI;

const ZH_HANS: Readonly<Record<string, string>> = {
  'How to play Go': '围棋规则',
  'Surround more of the board than your opponent.': '比对手围住更多的地盘。',
  'How to play Go on a 9x9 board under Chinese rules: placing and capturing stones, ko, passing, dead stones and counting the score.':
    '9 路围棋的中国规则下法：落子与提子、打劫、停一手、死子与数子计分。',
  'Admins testing Go 9x9 before it is offered to players.': '在公开上线前试玩 9 路围棋的管理员。',
  'Go is a game for two players, Black and White. They take turns placing stones on the points where the lines of the board cross. Here the board is 9 by 9, with 81 points. A stone never moves once it is placed. It leaves the board only if it is captured.':
    '围棋由黑白两方对弈，双方轮流把棋子下在棋盘线条的交叉点上。这里用的是 9 路棋盘，共 81 个交叉点。棋子落下后不再移动，只有被提掉时才离开棋盘。',
  'The aim is to surround more of the board than your opponent. At the end, each side counts its stones plus the empty points they surround, and the higher score wins. Games here follow the Chinese rules of Go.':
    '目标是比对手占住更多的地盘。终局时，双方各自计算自己的棋子数，加上被自己棋子围住的空交叉点数，多者获胜。本站的围棋采用中国规则。',
  'Placing and capturing': '落子与提子',
  '**Black plays first, on an empty board.** Then the players take turns, one stone per turn, on any empty point. The letters and numbers along the edges name the points: E4 is column E, row 4. Instead of placing a stone, you may pass: you skip your turn and the board stays as it is.':
    '**空棋盘开局，黑方先下。**之后双方轮流，每次在任意一个空交叉点下一子。棋盘边上的字母和数字用来表示位置：E4 就是 E 列第 4 行。你也可以不落子，选择停一手：跳过这一次，棋盘保持不变。',
  '**A stone’s liberties are the empty points right next to it**, above, below, left and right. Diagonal points do not count. Stones of one color that touch along a line form a group, and the group shares its liberties.':
    '**棋子的“气”，是与它直接相邻的空交叉点**，也就是上、下、左、右四个方向；斜向的点不算。同色棋子沿线相连，就成为一块棋，整块棋共用它们的气。',
  '**A group that loses its last liberty is captured**, and all its stones come off the board. Below, the two white stones on E5 and E6 have one liberty left, at E4. Black plays there and takes both.':
    '**一块棋失去最后一口气，就会被提掉**，所有棋子都从棋盘上拿走。下图中，E5 和 E6 的两颗白子只剩 E4 一口气。黑方下在那里，把两子都提掉。',
  'Black about to play E4.': '黑方准备下 E4。',
  'After Black E4.': '黑方下 E4 之后。',
  'Forbidden moves': '禁止的着法',
  '**You may not place a stone that would have no liberties**, alone or as part of its group. The one exception is a stone that captures. The captured stones come off first, and the points they leave give your stone its liberties.':
    '**不能把棋子下在没有气的地方**，无论是单独一子，还是连成一块之后没有气。唯一的例外是这一手能提子：先拿走被提的棋子，空出来的点就成为你这颗子的气。',
  'This rule is why a group with two eyes can never be captured. An eye is an empty point that one group surrounds. In the diagram, the black group’s only liberties are its two eyes, A1 and C1. A white stone on either point would have no liberties and capture nothing, because Black still has the other eye. A group with only one eye can be captured: once its outside liberties are filled, a stone in the eye takes the whole group.':
    '正因为有这条规则，有两只眼的棋永远不会被提掉。眼是被一块棋围住的空交叉点。图中黑棋只有两口气，就是 A1 和 C1 这两只眼。白子下在任何一只眼里都没有气，也提不掉黑棋，因为黑棋还有另一只眼。只有一只眼的棋则可以被提掉：外面的气都被填满后，对方下在眼里，就能提掉整块棋。',
  'A black group with eyes at A1 and C1.': '在 A1 和 C1 有两只眼的黑棋。',
  '**You may not play a stone that makes the board look exactly as it did at any earlier point in the game.** This is the ko rule. Most often it comes up right after a single stone is captured: you cannot capture straight back, because that would repeat the position. You have to play somewhere else first. If you tap a point that either rule forbids, the board tells you which rule stops it.':
    '**落子之后，棋盘不能与本局之前任何时候的局面完全相同。**这就是打劫的规则。最常见的情形是刚被提掉一子：你不能马上提回来，因为那会重复之前的局面，必须先在别处下一手。如果你点了被这两条规则禁止的点，棋盘会告诉你是哪一条规则不允许。',
  'In the diagram, White has just played E5 and captured the black stone on F5. Black may not take back at F5 yet. Once each side has played somewhere else, Black may.':
    '图中，白方刚下在 E5，提掉了 F5 的黑子。黑方还不能马上在 F5 提回。等双方各在别处下过一手，黑方就可以了。',
  'White has just captured at E5; the X marks F5.': '白方刚在 E5 提子；叉号标出 F5。',
  'Ending the game': '终局',
  '**When both players pass, one after the other, play stops.** A stone placed between two passes keeps the game going. Players pass when no useful move is left.':
    '**双方接连停一手，对局就停下来。**如果两次停一手之间有人落子，对局继续。双方都没有有用的棋可下时，就会停一手。',
  '**Next, both players agree which stones are dead.** Dead stones are stones that would surely be captured if play went on, such as a lone stone deep inside the other player’s area. You mark them instead of playing the captures out, and they come off before counting. The site suggests a marking first. Either player can tap a group to mark it dead or alive. Any change cancels both players’ acceptance.':
    '**接着，双方确认哪些是死子。**死子是继续下去必定会被提掉的棋子，例如孤零零落在对方地盘深处的一子。不必真的把它们提掉，标记出来即可，计分前会从棋盘上拿走。本站会先给出一份标记。任何一方都可以点击一块棋，把它标为死棋或活棋。标记一有改动，双方先前的接受都会取消。',
  '**The game ends when both players press Accept score.** The clock runs for the player who still has to answer, and marking adds no time to it. If it runs out here, nobody loses on time: the game is scored with the site’s first marking.':
    '**双方都点击“接受结果”，对局结束。**还没有回应的一方继续计时，标记死子不会增加时间。如果时间在这个阶段用完，不会判超时负，而是按本站最初的标记计分。',
  '**If you disagree with the marking, press Resume play.** The player who did not pass last moves first, and both clocks go back to where they were when play stopped. Play can resume once in a game. After that, two passes in a row end the game, and the site’s marking decides which stones are dead. So if the marking was wrong, settle it on the board before you pass: capture the dead stones, or make your own group safe. The computer accepts any marking no worse for it than its own estimate, and otherwise resumes play.':
    '**如果不同意标记，点击“继续对局”。**由最后停一手的对方先下，双方的时间恢复到对局停下时的状态。每局只能这样继续一次。之后双方再接连停一手，对局就结束，并以本站的标记决定哪些是死子。所以，如果标记有误，请在停一手之前先在棋盘上解决：把死子提掉，或者把自己的棋做活。电脑会接受不比它自己的估算更差的标记，否则就继续对局。',
  'You may also resign at any time. If your clock runs out during play, you lose.':
    '你也可以随时认输。如果在对弈过程中用完时间，则判负。',
  Counting: '计分',
  '**You score one point for each of your stones on the board, and one for each empty point that only your stones surround.** Those surrounded points are your territory. An empty area that touches both colors counts for no one, and captured stones add nothing. This is called area scoring, and it is how the Chinese rules count.':
    '**棋盘上每有一颗自己的棋子得 1 目，每有一个只被自己棋子围住的空交叉点也得 1 目。**这些围住的点就是你的地盘。同时与双方棋子相邻的空地不算任何一方的，被提掉的棋子也不计分。这种计算方法叫数子法，中国规则就是这样计分的。',
  [`**White gets ${KOMI} extra points, called komi**, to make up for Black moving first. If the two totals come out equal, the game is a draw.`]: `**白方另得 ${KOMI} 目，称为贴目**，用来弥补黑方先下的优势。如果双方总分相同，则为和棋。`,
  'Here White’s stone on B3 is dead and comes off. The small marks show whom each empty point counts for. Black has 41 points and White 40. With komi White has 47 against Black’s 41, so White wins by 6 points.':
    '图中 B3 的白子是死子，要拿走。小标记表示每个空交叉点算给哪一方。黑方 41 目，白方 40 目。加上贴目，白方 47 目对黑方 41 目，白方胜 6 目。',
  'A finished game, counted with B3 marked dead.': '一盘下完的棋，B3 标为死子后计分。',
  'Level 7 against Level 8': '7 级对 8 级',
  'The computer’s two strongest levels play each other, and the study grades their moves.':
    '由电脑最强的两个等级对弈，研习中为双方的着法评级。',
  'Go: KataGo Level 7 against Level 8, analysed': '围棋：KataGo 7 级对 8 级，附分析',
  'Common questions': '常见问题',
  'How is this different from Japanese scoring?': '这和日本规则的计分有什么不同？',
  'Japanese rules count your territory plus the stones you captured. Chinese rules count your territory plus your stones on the board. The two almost always give the same winner, often by the same margin. Chinese counting is simpler: there are no prisoners to keep, you just count the board. It also changes two habits. Playing inside your own territory costs nothing, so if you are unsure whether a group is alive, play it out instead of arguing over it. And empty points between the two sides’ walls, worth nothing under Japanese rules, are worth a point to whoever fills them here, so fill them before you pass.':
    '日本规则计算围住的地盘加上提掉的棋子；中国规则计算围住的地盘加上棋盘上自己的棋子。两种算法得出的胜方几乎总是相同，目数差也常常一样。中国规则更简单：不用保留提掉的棋子，只需数棋盘。它也会改变两个习惯。在自己的地盘里落子没有损失，所以如果不确定一块棋是死是活，直接下出来就好，不必争论。另外，双方边界之间的空点（单官）在日本规则下不计分，在这里谁下到就归谁 1 目，所以停一手之前要先把它们下完。',
  [`Why is komi ${KOMI} and not 7.5?`]: `为什么贴 ${KOMI} 目，而不是 7.5 目？`,
  [`Most Chinese-rules games use 7.5 so that a game can never tie. On a 9x9 board, computer analysis puts the fair komi at ${KOMI}: with best play from both sides the game is about even at ${KOMI}, while at 7.5 White is ahead. We chose the fair number and accept the rare draw. A draw counts as a draw in rated games.`]: `采用中国规则的对局大多贴 7.5 目，这样就不会出现和棋。在 9 路棋盘上，电脑分析认为公平的贴目是 ${KOMI} 目：双方都下出最佳着法时，贴 ${KOMI} 目大致均势，贴 7.5 目则白方占优。我们选择了公平的数字，并接受偶尔出现的和棋。在计分对局中，和棋按和棋计算。`,
  'Play on Mistboard': '在 Mistboard 上对弈',
  'Play the computer': '与电脑对弈',
  'Play a friend': '和朋友下',
  'Go board: Black is about to play E4': '围棋棋盘：黑方准备下 E4',
  'Go board: after Black E4 captures two stones': '围棋棋盘：黑方下 E4 提掉两子之后',
  'Go board: a ko, where Black may not retake at F5 at once':
    '围棋棋盘：打劫，黑方不能马上在 F5 提回',
  'Go board: a black group with two eyes, A1 and C1': '围棋棋盘：有两只眼的黑棋，A1 和 C1',
  'Go board: a finished game, counted': '围棋棋盘：一盘下完并计分的棋',
};

const ZH_HANT: Readonly<Record<string, string>> = {
  'How to play Go': '圍棋規則',
  'Surround more of the board than your opponent.': '比對手圍住更多的地盤。',
  'How to play Go on a 9x9 board under Chinese rules: placing and capturing stones, ko, passing, dead stones and counting the score.':
    '9 路圍棋的中國規則下法：落子與提子、打劫、停一手、死子與數子計分。',
  'Admins testing Go 9x9 before it is offered to players.': '在公開上線前試玩 9 路圍棋的管理員。',
  'Go is a game for two players, Black and White. They take turns placing stones on the points where the lines of the board cross. Here the board is 9 by 9, with 81 points. A stone never moves once it is placed. It leaves the board only if it is captured.':
    '圍棋由黑白兩方對弈，雙方輪流把棋子下在棋盤線條的交叉點上。這裡用的是 9 路棋盤，共 81 個交叉點。棋子落下後不再移動，只有被提掉時才離開棋盤。',
  'The aim is to surround more of the board than your opponent. At the end, each side counts its stones plus the empty points they surround, and the higher score wins. Games here follow the Chinese rules of Go.':
    '目標是比對手佔住更多的地盤。終局時，雙方各自計算自己的棋子數，加上被自己棋子圍住的空交叉點數，多者獲勝。本站的圍棋採用中國規則。',
  'Placing and capturing': '落子與提子',
  '**Black plays first, on an empty board.** Then the players take turns, one stone per turn, on any empty point. The letters and numbers along the edges name the points: E4 is column E, row 4. Instead of placing a stone, you may pass: you skip your turn and the board stays as it is.':
    '**空棋盤開局，黑方先下。**之後雙方輪流，每次在任意一個空交叉點下一子。棋盤邊上的字母和數字用來表示位置：E4 就是 E 列第 4 行。你也可以不落子，選擇停一手：跳過這一次，棋盤保持不變。',
  '**A stone’s liberties are the empty points right next to it**, above, below, left and right. Diagonal points do not count. Stones of one color that touch along a line form a group, and the group shares its liberties.':
    '**棋子的「氣」，是與它直接相鄰的空交叉點**，也就是上、下、左、右四個方向；斜向的點不算。同色棋子沿線相連，就成為一塊棋，整塊棋共用它們的氣。',
  '**A group that loses its last liberty is captured**, and all its stones come off the board. Below, the two white stones on E5 and E6 have one liberty left, at E4. Black plays there and takes both.':
    '**一塊棋失去最後一口氣，就會被提掉**，所有棋子都從棋盤上拿走。下圖中，E5 和 E6 的兩顆白子只剩 E4 一口氣。黑方下在那裡，把兩子都提掉。',
  'Black about to play E4.': '黑方準備下 E4。',
  'After Black E4.': '黑方下 E4 之後。',
  'Forbidden moves': '禁止的著法',
  '**You may not place a stone that would have no liberties**, alone or as part of its group. The one exception is a stone that captures. The captured stones come off first, and the points they leave give your stone its liberties.':
    '**不能把棋子下在沒有氣的地方**，無論是單獨一子，還是連成一塊之後沒有氣。唯一的例外是這一手能提子：先拿走被提的棋子，空出來的點就成為你這顆子的氣。',
  'This rule is why a group with two eyes can never be captured. An eye is an empty point that one group surrounds. In the diagram, the black group’s only liberties are its two eyes, A1 and C1. A white stone on either point would have no liberties and capture nothing, because Black still has the other eye. A group with only one eye can be captured: once its outside liberties are filled, a stone in the eye takes the whole group.':
    '正因為有這條規則，有兩隻眼的棋永遠不會被提掉。眼是被一塊棋圍住的空交叉點。圖中黑棋只有兩口氣，就是 A1 和 C1 這兩隻眼。白子下在任何一隻眼裡都沒有氣，也提不掉黑棋，因為黑棋還有另一隻眼。只有一隻眼的棋則可以被提掉：外面的氣都被填滿後，對方下在眼裡，就能提掉整塊棋。',
  'A black group with eyes at A1 and C1.': '在 A1 和 C1 有兩隻眼的黑棋。',
  '**You may not play a stone that makes the board look exactly as it did at any earlier point in the game.** This is the ko rule. Most often it comes up right after a single stone is captured: you cannot capture straight back, because that would repeat the position. You have to play somewhere else first. If you tap a point that either rule forbids, the board tells you which rule stops it.':
    '**落子之後，棋盤不能與本局之前任何時候的局面完全相同。**這就是打劫的規則。最常見的情形是剛被提掉一子：你不能馬上提回來，因為那會重複之前的局面，必須先在別處下一手。如果你點了被這兩條規則禁止的點，棋盤會告訴你是哪一條規則不允許。',
  'In the diagram, White has just played E5 and captured the black stone on F5. Black may not take back at F5 yet. Once each side has played somewhere else, Black may.':
    '圖中，白方剛下在 E5，提掉了 F5 的黑子。黑方還不能馬上在 F5 提回。等雙方各在別處下過一手，黑方就可以了。',
  'White has just captured at E5; the X marks F5.': '白方剛在 E5 提子；叉號標出 F5。',
  'Ending the game': '終局',
  '**When both players pass, one after the other, play stops.** A stone placed between two passes keeps the game going. Players pass when no useful move is left.':
    '**雙方接連停一手，對局就停下來。**如果兩次停一手之間有人落子，對局繼續。雙方都沒有有用的棋可下時，就會停一手。',
  '**Next, both players agree which stones are dead.** Dead stones are stones that would surely be captured if play went on, such as a lone stone deep inside the other player’s area. You mark them instead of playing the captures out, and they come off before counting. The site suggests a marking first. Either player can tap a group to mark it dead or alive. Any change cancels both players’ acceptance.':
    '**接著，雙方確認哪些是死子。**死子是繼續下去必定會被提掉的棋子，例如孤零零落在對方地盤深處的一子。不必真的把它們提掉，標記出來即可，計分前會從棋盤上拿走。本站會先給出一份標記。任何一方都可以點擊一塊棋，把它標為死棋或活棋。標記一有改動，雙方先前的接受都會取消。',
  '**The game ends when both players press Accept score.** The clock runs for the player who still has to answer, and marking adds no time to it. If it runs out here, nobody loses on time: the game is scored with the site’s first marking.':
    '**雙方都點擊「接受結果」，對局結束。**還沒有回應的一方繼續計時，標記死子不會增加時間。如果時間在這個階段用完，不會判超時負，而是按本站最初的標記計分。',
  '**If you disagree with the marking, press Resume play.** The player who did not pass last moves first, and both clocks go back to where they were when play stopped. Play can resume once in a game. After that, two passes in a row end the game, and the site’s marking decides which stones are dead. So if the marking was wrong, settle it on the board before you pass: capture the dead stones, or make your own group safe. The computer accepts any marking no worse for it than its own estimate, and otherwise resumes play.':
    '**如果不同意標記，點擊「繼續對局」。**由最後停一手的對方先下，雙方的時間恢復到對局停下時的狀態。每局只能這樣繼續一次。之後雙方再接連停一手，對局就結束，並以本站的標記決定哪些是死子。所以，如果標記有誤，請在停一手之前先在棋盤上解決：把死子提掉，或者把自己的棋做活。電腦會接受不比它自己的估算更差的標記，否則就繼續對局。',
  'You may also resign at any time. If your clock runs out during play, you lose.':
    '你也可以隨時認輸。如果在對弈過程中用完時間，則判負。',
  Counting: '計分',
  '**You score one point for each of your stones on the board, and one for each empty point that only your stones surround.** Those surrounded points are your territory. An empty area that touches both colors counts for no one, and captured stones add nothing. This is called area scoring, and it is how the Chinese rules count.':
    '**棋盤上每有一顆自己的棋子得 1 目，每有一個只被自己棋子圍住的空交叉點也得 1 目。**這些圍住的點就是你的地盤。同時與雙方棋子相鄰的空地不算任何一方的，被提掉的棋子也不計分。這種計算方法叫數子法，中國規則就是這樣計分的。',
  [`**White gets ${KOMI} extra points, called komi**, to make up for Black moving first. If the two totals come out equal, the game is a draw.`]: `**白方另得 ${KOMI} 目，稱為貼目**，用來彌補黑方先下的優勢。如果雙方總分相同，則為和棋。`,
  'Here White’s stone on B3 is dead and comes off. The small marks show whom each empty point counts for. Black has 41 points and White 40. With komi White has 47 against Black’s 41, so White wins by 6 points.':
    '圖中 B3 的白子是死子，要拿走。小標記表示每個空交叉點算給哪一方。黑方 41 目，白方 40 目。加上貼目，白方 47 目對黑方 41 目，白方勝 6 目。',
  'A finished game, counted with B3 marked dead.': '一盤下完的棋，B3 標為死子後計分。',
  'Level 7 against Level 8': '7 級對 8 級',
  'The computer’s two strongest levels play each other, and the study grades their moves.':
    '由電腦最強的兩個等級對弈，研習中為雙方的著法評級。',
  'Go: KataGo Level 7 against Level 8, analysed': '圍棋：KataGo 7 級對 8 級，附分析',
  'Common questions': '常見問題',
  'How is this different from Japanese scoring?': '這和日本規則的計分有什麼不同？',
  'Japanese rules count your territory plus the stones you captured. Chinese rules count your territory plus your stones on the board. The two almost always give the same winner, often by the same margin. Chinese counting is simpler: there are no prisoners to keep, you just count the board. It also changes two habits. Playing inside your own territory costs nothing, so if you are unsure whether a group is alive, play it out instead of arguing over it. And empty points between the two sides’ walls, worth nothing under Japanese rules, are worth a point to whoever fills them here, so fill them before you pass.':
    '日本規則計算圍住的地盤加上提掉的棋子；中國規則計算圍住的地盤加上棋盤上自己的棋子。兩種算法得出的勝方幾乎總是相同，目數差也常常一樣。中國規則更簡單：不用保留提掉的棋子，只需數棋盤。它也會改變兩個習慣。在自己的地盤裡落子沒有損失，所以如果不確定一塊棋是死是活，直接下出來就好，不必爭論。另外，雙方邊界之間的空點（單官）在日本規則下不計分，在這裡誰下到就歸誰 1 目，所以停一手之前要先把它們下完。',
  [`Why is komi ${KOMI} and not 7.5?`]: `為什麼貼 ${KOMI} 目，而不是 7.5 目？`,
  [`Most Chinese-rules games use 7.5 so that a game can never tie. On a 9x9 board, computer analysis puts the fair komi at ${KOMI}: with best play from both sides the game is about even at ${KOMI}, while at 7.5 White is ahead. We chose the fair number and accept the rare draw. A draw counts as a draw in rated games.`]: `採用中國規則的對局大多貼 7.5 目，這樣就不會出現和棋。在 9 路棋盤上，電腦分析認為公平的貼目是 ${KOMI} 目：雙方都下出最佳著法時，貼 ${KOMI} 目大致均勢，貼 7.5 目則白方佔優。我們選擇了公平的數字，並接受偶爾出現的和棋。在計分對局中，和棋按和棋計算。`,
  'Play on Mistboard': '在 Mistboard 上對弈',
  'Play the computer': '與電腦對弈',
  'Play a friend': '和朋友下',
  'Go board: Black is about to play E4': '圍棋棋盤：黑方準備下 E4',
  'Go board: after Black E4 captures two stones': '圍棋棋盤：黑方下 E4 提掉兩子之後',
  'Go board: a ko, where Black may not retake at F5 at once':
    '圍棋棋盤：打劫，黑方不能馬上在 F5 提回',
  'Go board: a black group with two eyes, A1 and C1': '圍棋棋盤：有兩隻眼的黑棋，A1 和 C1',
  'Go board: a finished game, counted': '圍棋棋盤：一盤下完並計分的棋',
};

const DICTS: Readonly<Record<ArticleLang, Readonly<Record<string, string>>>> = {
  'zh-Hans': ZH_HANS,
  'zh-Hant': ZH_HANT,
};

const SKIP_KEYS = new Set(['slug', 'gameSpecId', 'kind', 'status', 'href', 'path']);

export function translateGoRulesText(lang: ArticleLang, text: string): string {
  const dict = DICTS[lang];
  return hasOwnKey(dict, text) ? dict[text]! : text;
}

export function hasGoRulesTranslation(lang: ArticleLang, text: string): boolean {
  return hasOwnKey(DICTS[lang], text);
}

/** A figure with its <title>, the only words in a Go diagram, translated. */
function translateFigure(svg: () => string, lang: ArticleLang): () => string {
  return () =>
    svg().replace(
      /<title>([^<]*)<\/title>/,
      (_, title: string) => `<title>${translateGoRulesText(lang, title)}</title>`,
    );
}

function deepTranslate<T>(value: T, lang: ArticleLang): T {
  if (typeof value === 'string') return translateGoRulesText(lang, value) as T;
  if (Array.isArray(value)) return value.map((item) => deepTranslate(item, lang)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'svg' && typeof v === 'function') out[k] = translateFigure(v as () => string, lang);
      else out[k] = SKIP_KEYS.has(k) ? v : deepTranslate(v, lang);
    }
    return out as T;
  }
  return value;
}

export function translateGoRulesArticle(article: Article, lang: ArticleLang): Article {
  return deepTranslate(article, lang);
}
