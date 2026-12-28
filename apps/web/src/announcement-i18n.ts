// Announcement localization (zh-Hans / zh-Hant).
//
// Model: the English entry in announcements.ts stays the single source of truth
// and is authored exactly as it is today. A localized render substitutes any
// headline, body, or CTA that appears as a key in the per-language dictionary;
// anything missing falls back to the English string, so a new announcement
// renders in English until it is translated rather than rendering blank.
//
// This mirrors article-i18n.ts deliberately, including its failure mode: editing
// an English string detaches its translation silently. The guard is the same,
// announcement-i18n.coverage.test.ts fails on an orphaned key, which forces the
// dictionary edit to ride along with the copy change.
//
// Variant names follow the play catalog exactly (variant.*.name), so a reader
// sees the same term in the feed and in the lobby.
import { hasOwnKey, personNamesInText } from '@mistboard/game';
import type { Announcement } from './announcements.js';
import type { Locale } from './i18n/locale.js';

export type AnnouncementLang = Extract<Locale, 'zh-Hans' | 'zh-Hant'>;

// No native read stands behind any of this, and none is coming. Decided
// 2026-08-29: machine translation is the standard here, not a provisional state
// awaiting review, because a queue nobody can clear is not a queue. Ship the
// Chinese with the English rather than holding either.
//
// A consistency pass against the strings this site already publishes caught three
// of its own errors, all from translating in isolation instead of reusing the
// vocabulary next door: 评级 for a move judgment (the product says 评注/評註,
// per review.zh-*.ts), 回合 for a ply (a full move; the article says 半回合), and
// 方差 for "variance" (the published article renders the same sentence with
// 运气). When translating a new string here, grep article-i18n.ts and
// i18n/catalogs/*.zh-*.ts for the terms first: a native read is scarce, internal
// consistency is free, and it is the same class of error either way.
export const ANNOUNCEMENT_LANGS: AnnouncementLang[] = ['zh-Hans', 'zh-Hant'];

const ZH_HANS: Record<string, string> = {
  // ── 2026-12-26 (the play pages) ── 走一步就开始 and 不用注册 follow the play pages' own copy.
  'Every game now has its own page: open it and make a move.':
    '每种棋都有了自己的页面：打开就能走第一步。',
  'Fifteen games, from xiangqi and jieqi to Go and gomoku. Each page opens on the board with the computer ready, and you need no account to play.':
    '一共十五种，从象棋、揭棋到围棋、五子棋。每个页面打开就是棋盘，电脑已经准备好，不用注册就能下。',
  'Pick a game': '选一种棋',
  // ── 2026-12-24 (rebirthfox333's banqi study) ── 研习 follows 'Open the study'; 暗棋 and 第 8 级 follow the earlier banqi items.
  '@rebirthfox333 explains a whole banqi game against Misty Level 8.':
    '@rebirthfox333 讲解一整盘对 Misty 第 8 级的暗棋。',
  'The study goes move by move, and the idea running through it is control of the centre. It was written in Chinese, and the site shows an English translation.':
    '这份研习逐步讲解，贯穿全局的思路是控制中心。原文是中文，网站同时提供英文翻译。',
  // ── 2026-12-22 (the perpetual check and chase post) ── 长将 / 长捉 / 重复局面 follow the xiangqi-perpetual-check-and-chase article strings.
  'In xiangqi, the side that checks or chases forever loses.':
    '在象棋里，无休止地将军或捉子的一方判负。',
  'The WXF rules on perpetual check and chase, in eight examples you can play through, and how they differ from chess.':
    'WXF 关于长将和长捉的规则，用八个可以逐步走一遍的例子讲解，以及它们与国际象棋的不同。',
  // ── 2026-12-18 (the Misty memory post) ── 迷雾机器人 / 内存 / 测试对局 follow the misty-memory article strings.
  'How Fan Wang cut our fog bot from 7 GB of memory to under 1 GB.':
    'Fan Wang 如何把我们迷雾机器人的内存从 7 GB 降到 1 GB 以下。',
  'Most of the memory our fog bot used held nothing it needed. Three fixes by Fan Wang took its heaviest test game from 7,017 MB to 937 MB, with the same moves.':
    '我们的迷雾机器人用掉的内存，大部分存的都是它用不着的东西。Fan Wang 的三项修复把它最吃内存的一盘测试对局从 7,017 MB 降到 937 MB，下出的着法完全相同。',
  // ── 2026-12-18 (Game of the Week #2) ── 每周名局 / 回合 / 皮卡鱼 / 研习 follow Game of the Week #1; 女子组 the study's own event name.
  'Game of the Week #2: Hu Jiayi vs Chen Xinglin.': '每周名局 #2：胡家艺 对 陈幸琳。',
  "From round 3 of the women's section of the 2026 National Xiangqi Individual Championship. The game turned on move 41, when Chen Xinglin played the chariot from c4 to e4 and went from 89% to 15% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.":
    '选自2026年全国象棋个人赛女子组第3轮。第41回合是转折点：陈幸琳把车从c4走到e4，按皮卡鱼的评估，胜率从89%降到15%。研习标出了失误，并在每一步旁边给出引擎的变化。',
  // ── 2026-12-16 (flair; Friends and the rivalry page) ── 个性图标 / 生肖 / 好友 follow the account and Friends catalogs.
  'Pick a flair for your avatar.': '给头像选一个个性图标。',
  'Choose one of the twelve zodiac animals, or a piece from your favourite game. It shows beside your name across the site.':
    '可以选十二生肖之一，或者你喜欢的棋类里的一枚棋子。它会显示在全站你的名字旁边。',
  'Choose your flair': '选择个性图标',
  'See your record against every friend.': '看看你和每位好友的战绩。',
  'The Friends page shows who you follow, who is online, and how your games against each of them stand. Tap a score for the full head-to-head: the running score, your openings and the top moments.':
    '好友页面会显示你关注的玩家、谁在线，以及你和每位好友的对局战绩。点开比分即可查看完整的交手记录：比分走势、你们下过的开局和精彩时刻。',
  'Open Friends': '打开好友页面',
  // ── 2026-12-13 (Fanfanqi rated; Go analysis board; custom time online) ── 计分 / 研习 / 分析棋盘 follow the Go launch and 12-11 entries.
  'Fanfanqi games can be rated.': '翻翻棋对局可以计分了。',
  'Live and by correspondence, in a pool of its own. Pick Rated when you start a game against a signed-in player.':
    '实时对局和通信对局都可以，使用单独的等级分。与已登录的棋手开局时选择计分即可。',
  'Go has an analysis board and a board editor.': '围棋有了分析棋盘和棋盘编辑器。',
  'Save a finished game as a study from its review, with komi and dead stones kept. Every computer level now plays KataGo, and the easier ones play like people of that strength.':
    '在对局复盘里可以把下完的对局存为研习，贴目和死子都会保留。现在每个等级的机器人都由 KataGo 下棋，较低的等级会像相应水平的人一样下棋。',
  'Open the Go board': '打开围棋分析棋盘',
  'Set your own time when you look for an opponent.': '在线找对手时也可以自己设定用时。',
  'Custom clocks now work for games against people online, rated by the length of the clock.':
    '与在线棋手对局现在也能自定义用时，按用时长短计入相应的等级分。',
  // ── 2026-12-11 ── 研习 / 分析棋盘 / 古典 follow the study, analysis and time-class strings.
  'Translate the homepage chat.': '翻译首页聊天。',
  'Signed in, you can read messages in your own language and switch back to the original.':
    '登录后，可以用自己的语言阅读聊天消息，也可以随时切换回原文。',
  'Open the chat': '打开聊天',
  'Turn a finished game into a study in one click.': '一键把下完的对局变成研习。',
  'Start a new study or add to one of yours, in six games.':
    '可以新建研习，也可以加入自己已有的研习，支持六种棋。',
  'Analysis boards for Fanfanqi and Three Kingdoms Banqi.': '翻翻棋和三国暗棋有了分析棋盘。',
  'Open the Fanfanqi board': '打开翻翻棋分析棋盘',
  'Profiles have a new look.': '个人主页换了新样子。',
  'Set your own time.': '自己设定用时。',
  'Choose 30 seconds to an hour for casual games against a bot or by invite link. 30+20 is also new, with its own Classical rating.':
    '与机器人或通过邀请链接下休闲对局时，基本用时可以从 30 秒到 1 小时任选。另外新增 30+20 用时，有单独的古典等级分。',
  // ── Go 9x9 launch ── terms follow the rules page and the Chinese Checkers entry.
  'Go 9x9 is open to everyone.': '9 路围棋向所有人开放。',
  'Play the computer at eight levels, or play a friend. Games between two signed-in accounts can be rated.':
    '可以与八个等级的机器人对弈，也可以和朋友对弈。双方都登录账号时，对局可以选择计分。',
  'Play Go': '开始下围棋',
  // ── 2026-12-09 (Chinese Checkers launch) ── 中国跳棋 / 计分 / 机器人 follow the rules page and the Gomoku entry.
  'Chinese Checkers is open to everyone.': '中国跳棋向所有人开放。',
  'Play the computer at seven levels, or play a friend. Games between two signed-in accounts can be rated.':
    '可以与七个等级的机器人对弈，也可以和朋友对弈。双方都登录账号时，对局可以选择计分。',
  'Play Chinese Checkers': '开始下中国跳棋',
  'Game of the Week #1: Yin Sheng vs Zhang Xuechao.': '每周名局 #1：尹昇 对 张学潮。',
  "From the 2026 National Xiangqi Individual Championship. The game turned on move 48, when Zhang Xuechao played the cannon from b5 to b6 and went from 44% to 9% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.":
    '选自2026年全国象棋个人赛。第48回合是转折点：按皮卡鱼的评估，张学潮这步棋后胜率从44%降到9%。研习标出了失误，并在每一步旁边给出引擎的变化。',
  'Open the study': '打开研习',
  // ── 2026-11-26 (Bold set, Green and Pine boards; Fanfanqi review and correspondence; quick chat) ── 黑体 / 浅绿 / 松木 / 象棋棋子样式 / 棋盘颜色 follow the display settings; Fanfanqi keeps its catalog name; 你好 / 请多指教 / 好棋 / 下得好 / 谢谢 the chat presets.
  'A Bold piece set, and Green and Pine boards.': '新增黑体棋子，以及浅绿和松木棋盘。',
  'Xiangqi has a new piece set, Bold, with heavy plain characters that read at a glance on a small screen. Two boards come with it: Green, a light green board, and Pine, a wood grain board with a frame. Pick them under Xiangqi piece set and Board color in your display settings.':
    '象棋新增一套棋子样式“黑体”，字体粗重，在小屏幕上也能一眼看清。同时新增两种棋盘：“浅绿”是淡绿色的棋盘，“松木”是带边框的木纹棋盘。在显示设置的“象棋棋子样式”和“棋盘颜色”中选择。',
  'Fanfanqi game review now shows the better move.': '翻翻棋复盘现在会显示更好的着法。',
  "In a Fanfanqi game review, Misty's better move is now drawn on the board wherever a move was missed, and named in the advice beside it. You can try your own moves as a branch off the game, as long as they do not flip a piece or capture a face-down one, since what those would reveal is hidden. Grades load sooner, and the board is larger on a desktop.":
    '在翻翻棋对局复盘中，凡是错过好棋的地方，棋盘上都会画出 Misty 给出的更好着法，旁边的评注也会写出这步棋。你可以从对局中分出变化，试走自己的着法，只要不翻子、不吃暗子即可，因为这些着法会揭示的内容是隐藏的。评分加载得更快，电脑上的棋盘也更大。',
  'Play Fanfanqi': '下翻翻棋',
  'Play Fanfanqi by correspondence.': '下翻翻棋通信对局。',
  'Fanfanqi now has correspondence games: one, two, three or seven days a move, and we email you when it is your move. Correspondence Fanfanqi games are casual. Sign in to start one or join an open game.':
    '翻翻棋现在可以下通信对局：每步一天、两天、三天或七天，轮到你走时我们会发邮件提醒你。翻翻棋通信对局都是休闲对局。登录后即可发起一盘，或加入一盘公开对局。',
  'Quick chat now reads in your own language.': '快捷聊天现在用你的语言显示。',
  "The quick chat buttons in a game now send Hi, Good luck, Good game and Thanks. Each one shows in the reader's language, so an English player's Good luck reaches a Chinese reader in Chinese, and the other way round. Anything you type yourself shows as you wrote it.":
    '对局中的快捷聊天按钮现在发送“你好”“请多指教”“好棋”和“谢谢”。每一句都按读者的语言显示：英文玩家发出的 Good luck，中文读者看到的是“请多指教”，反过来也一样。你自己输入的文字按原样显示。',
  // ── 2026-11-15 (real-time challenges) ── 好友 / 选择棋手 / 当前在线 / 实时 follow the play and account catalogs.
  'Challenge someone you follow to a game right now.': '邀请你关注的棋手立即对局。',
  'Open Play, choose Friend, then Pick a player. The list shows the people you follow and the people who follow you, and which of them are online. Your invitation reaches them on whatever page they are on, and they have a minute to accept. Then you are both in the game. Sign in to play. You can turn off incoming invitations in settings.':
    '打开“开始对局”，选择“好友”，再点“选择棋手”。列表会显示你关注的人和关注你的人，以及其中谁当前在线。对方无论在哪个页面都会收到你的邀请，并有一分钟时间接受，之后你们就进入同一盘对局。登录后即可对弈。你可以在设置中关闭接收实时对局邀请。',
  'Challenge a player': '挑战棋手',
  // ── 2026-11-13 (rated correspondence) ── 计分 / 休闲 follow the play catalog's
  // Casual/Rated switch, 外部协助 its fair-play pledge (account.registerFairPlay).
  'Correspondence games can now be rated.': '通信对局现在可以计分了。',
  'When you start a correspondence game or challenge someone to one, you can choose Rated. Each variant has its own correspondence rating, separate from your live ratings, and it shows on your profile. Games stay casual unless you pick Rated. Engines and other outside help are not allowed in rated games.':
    '发起通信对局或向他人发出通信挑战时，可以选择计分。每种棋各有独立的通信对局等级分，与实时对局的等级分分开计算，并显示在你的个人资料中。除非你选择计分，对局默认为休闲。计分对局中不得使用引擎或其他外部协助。',
  'Three Kingdoms Banqi is open to everyone.': '三国暗棋向所有人开放。',
  'Play casual Three Kingdoms Banqi with a friend, find an opponent in the lobby, or play Misty. Flip pieces on a 9x5 board, capture with xiangqi moves, and race to 100 points. All games are unrated.':
    '与朋友休闲对弈，在大厅寻找对手，或挑战 Misty。在 9×5 棋盘上翻子，按象棋走法吃子，先得 100 分获胜。所有对局均不计分。',
  'Play Three Kingdoms Banqi': '开始下三国暗棋',
  'Jungle Chess now has seven Misty levels.': '斗兽棋的 Misty 现在有七个等级。',
  'Misty used to play Jungle Chess at one strength. Levels 1 to 6 are new and easier, Level 7 is the Misty you know, and KataGo still sits above them all. Pick a level on the bot card or when you start a game against the computer.':
    'Misty 以前下斗兽棋只有一种强度。1 到 6 级是新增的较弱等级，7 级就是你熟悉的 Misty，KataGo 仍然比它们都强。可以在电脑卡片上选择等级，或在开始人机对局时选择。',
  'Play Jungle Chess': '下斗兽棋',
  'Banqi and Flip Jungle now have eight bot levels.': '暗棋和翻翻兽棋的机器人现在都有八个等级。',
  'Each used to have one bot. In both, Levels 1 to 6 are new and easier, Level 7 is the bot you know, and Level 8 is new: a small neural net trained on the engine’s own games. In banqi it beat Level 7 by 219 Elo in a 120-game match; in Flip Jungle it beat the old bot by 139 Elo at equal thinking time.':
    '两个游戏原来各只有一个机器人。两边的第 1 到第 6 级都是新的、更容易；第 7 级是你熟悉的那个机器人；第 8 级是新的：一个用引擎自己的对局训练出来的小型神经网络。在暗棋中，它在 120 盘的对抗中比第 7 级高 219 Elo；在翻翻兽棋中，相同思考时间下它比原来的机器人高 139 Elo。',
  '10,000 games played on Mistboard.': 'Mistboard 已下完 10,000 盘棋。',
  'How the first 10,000 games came in, what people played, and who played them. Thank you for playing.':
    '最初的 10,000 盘棋是怎样积累起来的，大家下了什么棋，又是哪些人在下。感谢大家来下棋。',
  // ── 2026-11-08 (jieqi perpetual chase) ── 长将 / 长捉 / 半回合 follow the 2026-10-07 entry.
  'Jieqi now judges a perpetual chase.': '揭棋新增长捉判负。',
  'Perpetual check still loses, and now so does a perpetual chase: when a position repeats a third time with no check in the cycle, a player who attacked the same piece on every move loses. This follows the rule of the jqe engine. A game with no capture is now a draw after 40 moves each instead of 60. Games started before the change keep the old rules.':
    '长将仍然判负，现在长捉也判负：同一局面第三次出现且循环中没有将军时，每一步都攻击同一个棋子的一方判负。这条规则与 jqe 引擎的规则相同。双方各走 40 步没有吃子即判和，此前为 60 步。规则更新前开始的对局仍按旧规则进行。',
  'Gomoku is open to everyone.': '五子棋向所有人开放。',
  'Play casual freestyle Gomoku on a 15x15 board with dealt openings, challenge a friend to a rated game, or play the Rapfi bot at eight levels. Rated games use 1+1, 3+2 or 5+5 clocks and require both players to sign in.':
    '在 15×15 棋盘上玩休闲自由五子棋，从预设开局开始。可以邀请朋友下一盘计分对局，也可以与八个等级的 Rapfi 机器人对弈。计分对局采用 1+1、3+2 或 5+5 时限，双方均须登录。',
  'Play Gomoku': '开始下五子棋',
  // ── 2026-11-09 (play Brian by correspondence) ── 通信对局 / 休闲 / 对弈 follow the play catalog's host card.
  'Play a correspondence game against Brian H. Liou, who builds Mistboard.':
    '与 Mistboard 的开发者 Brian H. Liou 下一盘通信对局。',
  'A person, not a bot. Start a casual game from one card on the correspondence page: pick a variant and a side, and each of you has two days per move. Sign in to play.':
    '对手是真人，不是电脑。在通信对局页面的一张卡片上开始一盘休闲对局：选好变体和执子方，双方每步各有两天时间。登录后即可对弈。',
  'Play Brian H. Liou': '与 Brian H. Liou 对弈',
  // ── 2026-11-02 (AB-JChess-20261031) ── 电脑 / 级 follow the 2026-10-22 jqe entry.
  'AB-JChess is the top jieqi bot again.': 'AB-JChess 重新成为最强揭棋电脑。',
  "AB-JChess-20261031, a new release by Huorongrong and Laoxu (Kouza) built on jqe's open-source code, beat jqe 306 games to 227 with 67 draws over 600 games. It now sits one level above jqe, which stays on the ladder.":
    'AB-JChess-20261031 是 Huorongrong 和 Laoxu（Kouza）基于 jqe 开源代码推出的新版本。它与 jqe 对弈 600 盘，306 胜、67 和、227 负。它现在排在 jqe 上面一级，jqe 继续保留。',
  'Play AB-JChess': '与 AB-JChess 对弈',
  'Puzzle Dashboard: your results, your history, and the puzzles you missed.':
    '解题面板上线：成绩、记录，以及做错的题。',
  'Sign in and the Puzzle Dashboard shows how many puzzles you played and solved over recent days, and how you performed. Puzzle history lists every attempt, and To replay serves the puzzles you missed again.':
    '登录后，解题面板会显示你最近几天练了多少题、解开多少，以及表现如何。解题记录列出每一次尝试，“待重做”会把你做错的题再出一次。',
  'Open the dashboard': '打开解题面板',
  'Puzzle Storm: as many puzzles as you can in three minutes.':
    '限时解题上线：三分钟内解尽可能多的题。',
  'Puzzle Storm starts a three-minute clock and serves puzzles one after another. A wrong move costs 10 seconds, and a run of correct solves wins time back. When the clock runs out, you can go back through every puzzle in the run.':
    '限时解题开始后计时三分钟，题目一道接一道。走错一步扣 10 秒，连续解对可以加回时间。时间用完后，可以回看这一轮的每一道题。',
  'Play Puzzle Storm': '开始限时解题',
  'Choose a puzzle difficulty, and see your puzzle rating over time.':
    '象棋题可以选难度，个人资料显示解题评分走势。',
  'Pick a difficulty from Easiest to Hardest on the puzzle page, and it is remembered between visits. Your profile now charts your puzzle rating, one point per day, and lists each day you did puzzles in Activity. After a puzzle you can also report a problem with it.':
    '在题目页可以从“最简单”到“最难”选择难度，下次访问会记住。你的个人资料现在会画出解题评分，每天一个点，并在动态中列出每个做题的日子。做完一道题后，也可以报告这道题的问题。',
  'Open puzzles': '去做题',
  'Puzzle Streak, and puzzles by theme.': '连续解题上线，还可以按主题练题。',
  'Puzzle Streak serves puzzles that get harder as you go, with no clock and one skip, and one wrong move ends the run. The new themes page lets you train one theme at a time, such as a single mate pattern. Each puzzle now plays in the moves of the game it came from before you start.':
    '连续解题会出越来越难的题目，不计时，可跳过一次，走错一步即结束。新的题目主题页可以一次只练一个主题，例如某一种杀法。每道题开始前，会先播放它所出自的那盘对局的着法。',
  'Start a streak': '开始连续解题',
  '3D pieces, and banqi tiles that turn over.': '立体棋子上线，暗棋翻开时会翻面。',
  'Xiangqi, jieqi, banqi and Flip Jungle pieces can now stand in 3D: pick 3D under Pieces in the board settings. A banqi tile turns over when it is revealed, and stepping through a finished game glides each move into place.':
    '象棋、揭棋、暗棋和翻翻兽棋的棋子现在可以显示为立体：在棋盘设置的“棋子”中选择“立体”。暗棋的棋子翻开时会翻面；逐步回看已结束的对局时，每一步都会滑到位。',
  // ── 2026-10-23 (batch 4 manuals) ── 书名沿用研究页的中文名。
  'The classical opening manuals are online.': '经典布局古谱已上线。',
  "The Plum Blossom Manual and six books in its family, the Eighteen Variations of the Golden Roc, Unrivaled Since Leaving the Cave, the handicap games of Secret in the Tangerine, and the two games in the Forest of Affairs, usually counted as the oldest recorded xiangqi games, join the shelf. Two hundred and thirty-five full games from the opening position, each labelled with the book's own opening name. Positions come from dpxq.com and are credited on every chapter.":
    '《梅花谱》及其同系六部（《梅花泉》、《崇本堂梅花谱》、《梅花变法谱》、《吴氏梅花谱》、《无双品梅花谱》、《反梅花谱》），《金鹏十八变》，《自出洞来无敌手》，《橘中秘》的让子局，以及《事林广记》中一般认为是现存最早象棋棋谱的两局，一同上架。新增二百三十五局全局，均从开局走起，每局标注书中原有的布局名称。棋谱来源为 dpxq.com，每局均注明出处。',
  // ── 2026-10-30 (banqi chariot endgame article) ── 残局库 follows analysis.tablebase.title; a move is 步 as in banqi-perpetual-chase.
  'A solved banqi endgame: chariot and horse against chariot, horse and soldier.':
    '一个已解的暗棋残局：车马对车马卒。',
  'A Mistboard player told us our 40-move draw rule was too short for the endings where three pieces beat two. We solved one with a tablebase: red wins in 67 moves, but nothing is captured until move 44. Step through the win with every legal move’s result under the board, and play any of them yourself.':
    '一位 Mistboard 棋手告诉我们，在三子胜两子的残局里，我们原来的 40 步和棋规则太短。我们用残局库解出了其中一个：红方 67 步取胜，但直到第 44 步才有子被吃。文章逐步演示这盘胜局，棋盘下方列出每一步合法着法的结果，你也可以自己走其中任何一步。',
  // ── 2026-10-27 (shortest xiangqi stalemate article) ── 困毙 and 半回合 follow the article (and longest-forced-mates-xiangqi).
  'The shortest xiangqi stalemate we know: 21 plies.': '我们所知最短的象棋困毙：21 个半回合。',
  'In xiangqi a side with no legal move loses. The shortest stalemate we know leaves Black with eight pieces and nothing to play after Red’s 11th move. No stalemate is possible in under 9 plies, so 9 to 20 is open.':
    '在象棋里，无着可走的一方判负。我们所知最短的困毙里，红方走完第 11 步后，黑方还有八个子，却一步棋也走不了。少于 9 个半回合不可能形成困毙，所以 9 到 20 个半回合仍无定论。',
  // ── 2026-10-27 (jqe article) ── 神经网络 / 车 follow the jqe article.
  'jqe against AB-JChess: the 300-game match.': 'jqe 对 AB-JChess：300 盘比赛。',
  'jqe won 171 games to 114 with a network about 90 times smaller. The write-up shows the games where the two engines disagreed about who was winning, and why AB-JChess lost a chariot in game 152.':
    'jqe 以 171 胜对 114 负击败 AB-JChess，神经网络却小了约 90 倍。文章展示两个引擎对谁占优判断相反的几盘棋，以及 AB-JChess 为什么在第 152 盘丢了一个车。',
  // ── 2026-10-22 (jqe) ── 电脑 / 级 / 研究 follow the AB-JChess entry and the longest-forced-mates entry.
  // ── 2026-10-25 ── 面子 / 将眼 follow live.xmj.set and live.xmj.pair.
  'Xiangqi Mahjong has launched.': '象棋麻将上线了。',
  'A folk game from Taiwan that plays one xiangqi set as mahjong tiles. Draw and discard until you hold five tiles that make one set of three and a pair. Play Misty, a friend or the lobby at anything from 1+1 to 10+5; a rated game counts the whole six-hand match. The rules page draws every winning hand.':
    '一种来自台湾的民间玩法，把一副象棋当作麻将牌来打。摸牌、打牌，凑齐五张牌，组成一个面子和一个将眼就胡了。可以和 Misty 对局、邀请朋友、在大厅下 1+1 到 10+5 的对局；积分对局按整场六手牌计算。规则页画出了每一种胡牌牌型。',
  'Meet jqe, the new top jieqi bot.': '认识 jqe：新的最强揭棋电脑。',
  'jqe is an open-source jieqi engine by Devin O’Keefe. Over 300 games against AB-JChess, the top bot until today, it won 171, drew 15 and lost 114. It now sits one level above AB-JChess, which stays on the ladder. Every game of the match is in a study.':
    'jqe 是 Devin O’Keefe 开发的开源揭棋引擎。它与此前的最强电脑 AB-JChess 对弈 300 盘，171 胜、15 和、114 负。它现在排在 AB-JChess 上面一级，AB-JChess 继续保留。整场比赛的每一盘棋都收在一个研习里。',
  'Play jqe': '与 jqe 对弈',
  // ── 2026-10-17 (phone redesign) ── 菜单 / 开始对局 follow shell nav.menu and play setup.startGame.
  'Meet General Blunder, a xiangqi bot that tries to lose.':
    '认识 General Blunder：一个想输棋的象棋机器人。',
  'General Blunder is a strong engine playing backwards: it checks every move and plays the one that is worst for itself. Most turns a checkmate or a free piece is waiting for you, so it is a good first opponent and a fast way to practise spotting mates. Can you find them all?':
    'General Blunder 是一个反着下的强引擎：它检查每一步棋，然后走对自己最差的那一步。大多数回合都有一步将杀或一个白送的棋子等着你，所以它很适合做你的第一个对手，也能让你快速练习找杀。你能全部找到吗？',
  'Play General Blunder': '与 General Blunder 对弈',
  'Mistboard is rebuilt for phones.': 'Mistboard 为手机重新设计。',
  "On a phone the site now has a one-row header and a full-screen menu with every page grouped by section. Home opens on the live board and Play, game setup slides up as a sheet with Start game always in reach, and the footer's links live in the menu. A game now fits one screen with no scrolling: the board, both clocks, the moves and the action bar stay in view, and game info and chat open from the menu in the bar. On a computer nothing changes.":
    '在手机上，网站顶部现在只占一行，菜单全屏打开，所有页面按栏目分组。首页先显示正在进行的棋盘和下棋入口，对局设置从底部滑出，“开始对局”始终在手边，页脚的链接都移进了菜单。对局现在一屏装下，不用滚动：棋盘、双方的钟、着法和操作栏都在视野内，对局信息和聊天从操作栏的菜单打开。电脑上的样子不变。',
  // ── 2026-10-13 (Fortress and Atomic on hold) ── 堡垒象棋 / 原子象棋 / 疯狂屋象棋 / 打入 follow the launch entries.
  'Fortress and Atomic Xiangqi are back on the drawing board.': '堡垒象棋和原子象棋回到设计阶段。',
  'Both are on hold while we redesign them: no new games, but finished games still replay and the rules pages stay up. Fortress needs a smaller xiangqi that keeps the feel of the full game without drops taking over. Atomic needs a cannon that follows the same rule as every other piece. Until then, drops live in Crazyhouse Xiangqi.':
    '两者都已暂停，等待重新设计：不能开新对局，但已完成的对局仍可回放，规则页面也保留。堡垒象棋需要做成一种更小、但仍有完整象棋手感的象棋，并且不让打入主导一切。原子象棋需要一门和其他棋子遵守同一条规则的炮。在那之前，打入可以在疯狂屋象棋里下。',
  // ── 2026-10-11 (player photos) ── 永乐象棋棋谱网 is the archive's own name for itself (the owner's wording, 2026-10-11).
  'Pro player pages now have photos.': '职业棋手页面现在有照片了。',
  "Seventy-five of the pro players we follow now have a portrait on their page, from the xiangqiqipu.com archive, which gave us permission to use them; each photo links back to that player's page there. Every player page also has their games, results by event, openings and official CXA rating.":
    '我们关注的职业棋手中，有 75 位的页面现在有了照片，来自永乐象棋棋谱网（xiangqiqipu.com），已获该站授权使用；每张照片都链接到该站这位棋手的页面。每个棋手页面还有他们的对局、各项赛事成绩、开局和中国象协官方等级分。',
  'Browse the pro players': '浏览职业棋手',
  // ── 2026-10-11 (jieqi puzzle search) ── 暗子 / 翻子 / 题目 follow the jieqi-puzzle-search article text.
  'Looking for jieqi puzzles: what 50 games turned up.': '在揭棋里找题目：50 盘对局找到了什么。',
  'We scored 2,939 positions from 50 jieqi games, looking for puzzles. Four passed the rules our xiangqi puzzles go through, and none of them turns on a face-down piece: the hidden-piece answers were bets, or moves the tile hardly touched. Where skill does show is in timing a capture a face-down piece can make whatever it turns out to be. Every example is on a board you can step through.':
    '我们给 50 盘揭棋对局中的 2,939 个局面打分，寻找题目。有四个局面通过了我们象棋题目要过的规则，没有一个取决于暗子：取决于暗子的答案，要么是赌博，要么是暗子几乎无关的着法。实力真正体现的地方，是一枚暗子无论翻出什么都能完成的吃子，何时去吃。每个例子都在可以逐着演示的棋盘上。',
  // ── 2026-10-15 (piece look) ── 国际 / 國際 follow prefs.xqPieceSet.international.
  'A new look for the International pieces.': '国际棋子换了新样子。',
  'The International set is redrawn: one dark ring on both sides, larger pieces, and rounded squares on the Square grid board. On the Square grid, the last move now lights the square the piece left and rings the piece that moved. Change the set or the board in your display settings.':
    '国际棋子重新绘制：双方都用同一道深色外圈，棋子更大，在方格棋盘上是圆角方块。在方格棋盘上，上一步现在会点亮棋子离开的格子，并给走动的棋子加一道外圈。可以在显示设置中更换棋子或棋盘。',
  'Play xiangqi': '下象棋',
  // ── 2026-10-14 (banqi reveal odds) ── 暗子 / 暗子概率 follow the banqi room's own strings.
  'Banqi now shows reveal odds.': '暗棋现在显示暗子概率。',
  'The face-down tally under a banqi board now gives the chance of each piece turning up on the next flip, counted only from what both players can already see. It is on for both players and spectators, rated games included. Banqi boards also show coordinates when Board coordinates is on in your display settings, and a finished room keeps the tally of what stayed face-down.':
    '暗棋棋盘下方的暗子统计，现在会给出下一次翻开时每种棋子出现的概率，只根据双方都已看得到的信息计算。双方棋手和观战者都能看到，等级分对局也包括在内。在显示设置中打开“棋盘坐标”后，暗棋棋盘也会显示坐标；对局结束后，房间会保留最后仍是暗子的统计。',
  'Play banqi': '下暗棋',
  // ── 2026-10-12 (banqi perpetual chase article) ── 长捉 / 重复局面 follow the banqi-perpetual-chase article.
  'Why banqi needs a perpetual chase rule, shown with real games.':
    '暗棋为什么需要长捉规则，用真实对局说明。',
  'In banqi a chased piece often has only one safe square, so the chaser could force a draw by repetition. The article plays through the Mistboard games where that happened, compares what tournament rules and the popular apps do, and sets out our rule in full for anyone implementing it.':
    '暗棋里被捉的子常常只有一个安全的格子，所以捉的一方可以靠重复局面逼和。这篇文章逐步重放 Mistboard 上发生过这种事的对局，比较比赛规则和常见应用的做法，并为要实现这条规则的人完整列出我们的规则。',
  // ── 2026-10-09 (banqi chase rule) ── 长捉 / 翻子 / 三次重复 follow the banqi rules article.
  'Banqi: a chase can no longer force a repetition draw.': '暗棋：长捉不能再逼成重复和棋。',
  'In banqi a player could chase the same piece back and forth until the position came up three times and the game was drawn. Now a chasing move may not make a position appear for the third time, so the chasing side has to play something else, and a repetition caused by a chase is never a draw. A chase that drives a piece onto new squares is not affected. Games started before the change keep the old rules.':
    '以前在暗棋里，一方可以来回捉同一枚棋子，直到同一局面出现三次而判和。现在捉子不能让同一局面第三次出现，捉子的一方必须改走别的着法，由捉子造成的重复局面也一律不判和。把对方棋子赶到新位置的捉子不受影响。规则更新前开始的对局仍按旧规则进行。',
  // ── 2026-10-09 (longest forced mates) ── 困毙 / 半回合 / 研究 follow the longest-forced-mates-xiangqi article text.
  'The longest forced mates in xiangqi, played out move by move.': '象棋最长的必胜杀局，逐着演示。',
  'A horse and a soldier against a general with both advisors and both elephants takes 65 moves to mate with best play on both sides, the longest of seven records pulled from xiangqi endgame tablebases. Every line is a chapter in a study you can step through, and five of the seven end with the loser having no legal move rather than in checkmate.':
    '马兵对士象全，双方都走最佳着法，要65回合才能成杀，这是从象棋残局库中找出的七项纪录里最长的一项。每一条着法都是研习中可以逐着演示的一章，七局中有五局以负方无着可走（困毙）告终，而不是将死。',
  // ── 2026-10-10 (batch 3 manuals) ── 书名沿用研究页的中文名。
  'Secrets of Strategy and the Dream of Divine Strategy are online.':
    '《韬略元机》与《梦入神机》已上线。',
  "Secrets of Strategy, a Qing manual in two volumes (159 full games and 176 compositions), and the Dream of Divine Strategy, a Ming book usually counted among the earliest xiangqi manuals that survive, join the shelf with three smaller collections of folk endgames (the Lakeshore Collection, the Plantain and Bamboo Studio Manual, and Masterpieces from the Plantain Window, 1879) and the endgame half of Secret in the Tangerine (1632). Six hundred and eighty-two more problems and games, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every chapter.":
    '清代的《韬略元机》分两卷（一百五十九局全局与一百七十六局残局），明代的《梦入神机》一般认为是现存最早的象棋古谱之一，二者一同上架；同时上线的还有三部江湖残局集《湖涯集》、《蕉竹斋象棋谱》、《蕉窗逸品》（1879 年），以及《橘中秘》（1632 年）的残局部分。新增六百八十二局，每局独立成章，以书中着法作为主变，英文局名旁保留原标题。棋谱来源为 dpxq.com，每局均注明出处。',
  // ── 2026-10-08 (xiangqi endgames guide) ── 例胜 / 巧胜 / 例和 / 云库 / 和电脑下 follow the xiangqi-endgames article text.
  'Xiangqi basic endgames: which material wins, which draws, and 46 to practice.':
    '象棋基本残局：哪些子力能赢，哪些只能和，46局可练习。',
  'A reference table of 35 common xiangqi endgames, graded the way Chinese endgame manuals grade them, from certain win to certain draw, each checked against the chessdb.cn cloud database and shown on its own small board. The Practice page now has 46 endgames to play out against the computer, sorted by piece, wins first, then draws to hold, and the tablebase tells you when a move throws the result away. You can also set up any position in the board editor and play it out from there.':
    '35个常见象棋残局的胜和表，按中国残局书的分法从必胜到必和分级，每一个都经云库 chessdb.cn 核对，并配有小棋图。练习页现有46个残局可以和电脑下，按子力分类，先练胜局，再练守和；走错一步把结果走丢时，残局库会告诉你。也可以在棋盘编辑器里摆出任意局面，从那里开始下。',
  // ── 2026-10-08 (jieqi reveal odds) ── 暗子 / 翻子 / 被吃的子 follow the jieqi rules article.
  'Jieqi games now show what your face-down pieces could be.':
    '揭棋对局现在显示你的暗子可能是什么。',
  "In a live jieqi game, a row beside each side's captured pieces now lists what that side's face-down pieces could still turn out to be, with how many of each remain and the chance of each. It counts only what the rules already show, so it is on for both players and spectators, rated games included.":
    '在揭棋实时对局中，双方被吃棋子旁边新增一行，列出这一方的暗子还可能翻出什么子、每种还剩几枚以及各自的概率。它只统计规则已经公开的信息，所以对双方棋手和观众都开启，等级分对局也一样。',
  'Play jieqi': '下揭棋',
  // ── 2026-10-07 (jieqi luck die) ── 翻子 / 暗子 / 评注 follow the review luck card and the jieqi rules article.
  'Jieqi review now marks the luck of every reveal with a die.':
    '揭棋复盘现在用骰子标出每次翻子的运气。',
  'In a jieqi game review, every reveal and every capture of a face-down piece now has a die on the board: teal when the draw helped, violet when it hurt, and more pips for a bigger swing. Hover or tap the piece to see what it was, how likely it was, and what it could have been. The move marks on a capture of a face-down piece now judge what the capturer could know, not what the piece turned out to be.':
    '在揭棋对局复盘中，每次翻子和每次吃掉暗子，棋盘上都会出现一个骰子：青绿色表示运气帮了忙，紫色表示运气不好，点数越多，胜率变化越大。悬停或点按棋子，可以看到它是什么子、它出现的概率，以及它本来可能是什么子。吃暗子的着法评注现在按吃子一方当时能知道的信息来判断，而不是按那枚子最后翻出来是什么。',
  // ── 2026-10-07 (jieqi repetition) ── 长将 / 半回合 / 重复局面 follow the jieqi rules article.
  'Jieqi now has a repetition rule: perpetual check loses.': '揭棋新增重复局面规则：长将判负。',
  'Jieqi used to draw only after 120 plies without a capture, so a losing player could check forever and wait. Now the third repetition of a position ends the game. A player who gave check on every move of the cycle loses, as in xiangqi; any other repetition is a draw. Games started before the change keep the old rules.':
    '以前揭棋只有连续 120 个半回合没有吃子才自动判和，输棋的一方可以一直将军拖到和棋。现在同一局面第三次出现时对局结束。在重复循环中每一步都将军的一方判负，与象棋相同；其他重复局面判和。规则更新前开始的对局仍按旧规则进行。',
  // ── 2026-10-06 (master-game charts; Tony Fung; jieqi correspondence) ── 优势图 / 评注 / 准确率 / 研习 /
  // 直播档案 / 揭棋通信对局 follow the review catalog, nav, the tony-fung-ga-zen article and the retired homepage card.
  "Master games now show the engine's advantage chart.": '大师对局现在显示引擎的优势图。',
  "Game chapters in Mistboard's own xiangqi studies now open with the advantage chart, the move marks and accuracy, as in a game review. Chapters set up from a position, such as compositions, have no chart. On the player pages, a board whose game is in the broadcast archive has the chart under it: click it to jump to any move, or hide it from the board menu.":
    'Mistboard 自己的象棋研习中，对局章节现在一打开就显示优势图、着法评注和准确率，和对局复盘一样。从摆好的局面开始的章节（例如排局）没有优势图。在棋手页面上，如果棋盘上的对局在直播档案里，棋盘下方会显示它的优势图：点击优势图可以跳到任意一步，也可以在棋盘菜单里隐藏它。',
  'See the Cao Yanlei page': '查看曹岩磊的页面',
  'The fog bots go offline on December 8.': '迷雾机器人将于 12 月 8 日下线。',
  "Misty, the bot for Fog Chess and Fog Xiangqi, stops playing on December 8, 2026. Games against a friend, both rules pages and every finished game stay. Beat Misty while signed in before then and that game's legacy badge stays on your profile. The article explains why the bots cost too much to run and what it would take to bring them back.":
    '迷雾国际象棋和迷雾象棋的机器人 Misty 将于 2026 年 12 月 8 日停止对局。和朋友对局、两个规则页面以及所有已完成的对局都会保留。在此之前登录并战胜 Misty，该局的留名徽章会一直留在你的个人主页上。文章说明了这些机器人为什么运行成本太高，以及要让它们回来需要什么。',
  'The fog bots are staying.': '迷雾机器人会留下来。',
  'Misty keeps playing Fog Chess and Fog Xiangqi after December 8. She now sleeps when nobody is playing, so a game started after a quiet spell takes about ten seconds before her first move.':
    '12 月 8 日之后，Misty 会继续下迷雾国际象棋和迷雾象棋。现在没人下棋时它会休眠，所以在一段空闲之后开始的对局，它要等大约十秒才走出第一步。',
  'A guide to playing xiangqi free on Mistboard.': '在 Mistboard 免费下象棋的指南。',
  'Analyze any position with Pikafish in your browser, get your games reviewed, and play people or 10 bots. The guide walks through each part, and no account is needed to play.':
    '在浏览器里用皮卡鱼分析任意局面，为你的对局复盘，和真人或 10 个机器人对弈。指南逐一介绍，下棋无需注册账号。',
  'Is Jungle a draw? Help pick the rule.': '斗兽棋是和棋吗？来一起选规则。',
  'People have drawn KataGo, the strongest Jungle Chess bot we know of, 19 times in 121 games. The article shows how those draws happened and sets out four rules we could play by.':
    '人类和我们所知最强的斗兽棋机器人 KataGo 下了 121 局，其中 19 局是和棋。文章讲述这些和棋是怎么来的，并列出四种可以采用的规则。',
  'How the 2026 Taiwan Xiangqi Championship was won.': '2026 台湾象棋棋王赛：冠军是怎样决出的。',
  "The final went to a sixth game after five draws, and Chen Kuo Hsin beat Zhuang Wen-ru for the title. The article goes through the moves that decided it, and a study holds all six games with the engine's lines.":
    '决赛五局和棋，下到第六局，陈国兴战胜庄文濡夺冠。文章讲解决定胜负的着法，研究收录全部六局和引擎给出的变化。',
  'How Meng Fanrui won the 2026 national title.': '孟繁睿如何夺得 2026 年全国象棋个人赛冠军。',
  "Meng Fanrui, 18, won China's national individual championship on 29 November. Twice he lost the first game of a match and had to win the next. The article goes through his five matches, and a study holds all 17 knockout games with the engine's lines.":
    '18 岁的孟繁睿 11 月 29 日夺得全国象棋个人赛冠军。他两次输掉一轮的首盘，下一盘不赢就要出局。文章讲述他的五轮比赛，研习收录全部 17 盘淘汰赛对局和引擎给出的变化。',
  'A player page for Meng Fanrui.': '孟繁睿有了自己的棋手页面。',
  "The men's 2025 Chinese Xiangqi Association champion, who won the year-end final in a rapid playoff and finished the year first on the points list. The page replays three of his 2026 wins, with the engine's best lines branching off the game at each turning point, in English and Chinese.":
    '2025 年中国象棋协会男子冠军，在年终总决赛决赛中通过快棋加赛夺冠，并以积分榜第一结束全年。页面复盘他 2026 年的三盘胜局，每个转折点都从实战分出引擎的最佳变化，提供英文和中文版。',
  'A player page for Zuo Wenjing.': '左文静有了自己的棋手页面。',
  "The 2022 women's world champion, and a double gold medallist at the 2023 Asian Games. The page follows her title run in Kuching and her 2026 season, with five of her games on the board, in English and Chinese. All 32 of her games are in a study with the engine's judgments and lines.":
    '2022 年女子世锦赛冠军，2023 年亚运会两枚金牌得主。页面讲述她在古晋的夺冠历程和 2026 赛季，棋盘上有她的五盘对局，提供英文和中文版。她的全部 32 盘对局都收在一个研习里，附引擎的判断和变化。',
  'A player page for Tony Fung.': '冯家俊有了自己的棋手页面。',
  "Hong Kong's 2022 world championship finalist, who scored nine points from ten in this year's qualifier for China's top league. The page follows his last fourteen months and his run to the 2022 final in Kuching, with five of his games on the board, in English and Chinese. All 47 of his games are in a study with the engine's judgments and lines.":
    '打进 2022 年世锦赛决赛的香港棋手，今年象甲预选赛十分拿下九分。页面讲述他最近十四个月的比赛和 2022 年在古晋打进决赛的经历，棋盘上有他的五盘对局，提供英文和中文版。他的全部 47 盘对局都收在一个研习里，附引擎的判断和变化。',
  'Play jieqi by correspondence, one move a day.': '下揭棋通信对局，每天走一步。',
  'The homepage has a new Jieqi by correspondence button. You get a day for each move, and if you are away, we email you when it is your move. It needs an account, and a guest who signs up from the button needs no second click: you join the oldest open game, or yours is posted for the next player who presses it.':
    '首页新增了“揭棋通信对局”按钮。每一步有一天时间；如果你不在网站上，轮到你走时我们会发邮件提醒你。这需要一个账号，访客从这个按钮注册后不必再点一次：你会加入最早的一盘公开对局，或者系统替你发出一盘，等下一位按下按钮的玩家接受。',
  'Play by correspondence': '下通信对局',
  // ── 2026-10-06 (solver audit) ── 排局 / 连将杀 / 双解 / 错谱 follow the solver-audit article.
  'Forty-five of 172 classical xiangqi problems have only one solution.':
    '172局古典象棋排局中，只有45局的解法是唯一的。',
  'An exhaustive solver went through every short continuous-check composition in a Ming manual, a Qing manual and a modern collection, asking whether the printed solution is the only one. Most of the rest have a second winning line somewhere in the tree, and nine records in the wider corpus are refuted inside their own printed solution. Every finding replays in a study.':
    '我们用穷尽求解器检验了一部明代古谱、一部清代古谱和一部现代集子中每一局较短的连将杀排局，问的是书中所印的解法是否唯一。其余的大多在变化树的某处有第二种取胜续着；在更大的语料库中，还有九局棋谱在书中自己的着法之内就被驳倒。每一项发现都可以在研习里逐着演示。',
  // ── 2026-10-03 (KataGo) ── 电脑 / 斗兽棋 follow the katago-jungle article.
  'KataGo is the new top Jungle Chess bot.': 'KataGo 成为新的最强斗兽棋电脑。',
  "hzyhhzy's KataGomo, built on KataGo with Kouza's Dandelion 4 network, learned Jungle Chess by playing itself and now sits above Misty. It beat Misty 82 to 0 in 200 games, with 118 draws. Misty stays the default; KataGo is the stronger pick.":
    'hzyhhzy 的 KataGomo 以 KataGo 为基础，使用 Kouza 的 Dandelion 4 神经网络，靠自我对弈学会了斗兽棋，现在排在 Misty 之上。它在 200 盘中以 82 比 0 战胜 Misty，另有 118 盘和棋。Misty 仍是默认对手；想要更强的对手就选 KataGo。',
  // ── 2026-10-02 (rated on every game; homepage play panel) ── 计分 / 寻找对手 / 休闲 / 通信 / 再来一局 / 与真人对弈 follow the play catalog.
  'Every game on Mistboard can now be played rated.': 'Mistboard 上的每种棋现在都可以下计分对局。',
  'Sign in and use Find opponent. A rated game between two signed-in players now counts in every variant: xiangqi, jieqi, Banqi, Jungle, Flip Jungle, and Duck, Fog, Fortress and Atomic Xiangqi. Games against a friend or a bot stay casual.':
    '登录后使用“寻找对手”。两位已登录玩家之间的计分对局现在在所有变体中都会计分：象棋、揭棋、暗棋、斗兽棋、翻翻兽棋，以及鸭子象棋、迷雾象棋、堡垒象棋和原子象棋。与好友或机器人的对局仍为休闲对局。',
  'Find an opponent': '寻找对手',
  'The homepage starts a game in one click.': '在首页一键开始对局。',
  "Pick a game, set the bot's level and clock, and press Play. Each row remembers your last pick, and Play again reruns your last game. The Play a person tab shows anyone waiting and every open correspondence game, with a casual or rated switch.":
    '选择棋种，设置机器人的级别和用时，然后点击开始。每一行都会记住你上次的选择，“再来一局”会重开你的上一盘。“与真人对弈”标签显示正在等待的玩家和所有公开的通信对局，并可切换休闲或计分。',
  // ── 2026-10-02 (game data downloads) ── 对局数据 follows data.heading; 暗棋 / 翻翻兽棋 follow variant names.
  'Games played on Mistboard are now free to download.':
    '现在可以免费下载在 Mistboard 上下过的棋局。',
  'The new game data page has a file for each variant and month since June, about 1,100 games so far, free to use under CC BY 4.0. Jieqi, Banqi and Flip Jungle files record what each flipped piece turned out to be, so every game replays from the file alone. Game search now covers every variant too.':
    '新的对局数据页按变体和月份提供文件，从 6 月开始，目前约 1,100 盘，按 CC BY 4.0 免费使用。揭棋、暗棋和翻翻兽棋的文件记录了每个翻开的棋子是什么，所以每盘棋只靠文件就能完整复盘。对局搜索现在也覆盖所有变体。',
  'See the files': '查看文件',
  // ── 2026-10-02 (AB-JChess) ── 电脑 / 级 / 暗子 follow the ab-jchess article.
  'AB-JChess is the new top jieqi bot.': 'AB-JChess 成为新的最强揭棋电脑。',
  'An open-source jieqi engine by Huorongrong and Laoxu (Kouza), with its own neural network, now sits above Pikafish Level 8. It beat full-strength Pikafish 248 to 136 in 400 games. The post shows where the difference is, in the positions people beat Pikafish in.':
    '一个由 Huorongrong 和 Laoxu（Kouza）开发、自带神经网络的开源揭棋引擎，现在排在皮卡鱼第 8 级之上。它在 400 盘中以 248 比 136 战胜全力的皮卡鱼。文章用棋友击败皮卡鱼的那些局面，说明差别在哪里。',
  // ── 2026-10-01 (jieqi bot levels) ── 电脑 / 级 / 回合 follow the jieqi-bot-wins article.
  'Jieqi now has eight bot levels.': '揭棋电脑现在有八个级别。',
  'Until now every jieqi game against the computer was against Pikafish at full strength, and since August 23 people have beaten it 14 times in 596 games. Levels 1 to 7 are new and easier; Level 8 is the bot you know. The post walks through how the 14 were won, each game opening at the moment it turned.':
    '以前在这里和电脑下揭棋，对手一直是全力的皮卡鱼；8 月 23 日以来，棋友们在 596 盘中赢了它 14 盘。第 1 到第 7 级是新增的、更容易的级别，第 8 级就是大家熟悉的那个电脑。文章逐一讲解这 14 盘是怎么赢的，每盘都从转折的那一刻开始。',
  // ── 2026-09-30 (1,000 games) ── 揭棋 follows variant.jieqi.name.
  '1,000 games played on Mistboard.': 'Mistboard 上已经下完了 1,000 盘棋。',
  'Since June 1, people have finished 1,000 games here, nearly 800 of them in September, and jieqi leads by far. Thank you for playing, for the bug reports, and for supporting the site. Ideas go on the forum; anything private goes through the Contact page.':
    '从 6 月 1 日开始计数，这里已经下完了 1,000 盘棋，其中近 800 盘是在 9 月下的，揭棋遥遥领先。感谢大家来下棋、报告问题、支持网站。想法可以发到论坛；私人的事情请通过联系页面告诉我们。',
  'Read the post': '阅读全文',
  // ── 2026-09-25/26 (broadcasts, pro player pages, rules for chess players, Jungle board,
  // decisive-moment lessons) ── 直播 / 职业棋手 / 棋盘 / 研习 follow nav.* and prefs.board.
  "Guess the move where this year's professional games turned.": '在今年职业对局的转折点上猜着法。',
  'A new study of short lessons from the 2026 Chinese professional events. Each one opens on the move before the game turned, with both players named at the board: find a better move than the one played, and the reply is played for you. A wrong guess just takes another try, no button, and the hint names the piece to move.':
    '一个新的研习，由 2026 年中国职业赛事中的短课组成。每一课从对局转折前的那一步开始，棋盘上下标出双方棋手：找出一步比实战更好的着法，对方的应着会自动走出。猜错了直接再走一步就行，不用点按钮；提示会告诉你该动哪个棋子。',
  'Try the lessons': '试试这些课',
  'Follow the Chinese professional events in English.': '用英文关注中国象棋职业赛事。',
  "Broadcasts follows this year's Chinese professional xiangqi events round by round: event pages with standings (team leagues show their matches and table), a calendar of what is coming, and every finished game reviewed by the engine, with the advantage chart and the move marks. Games download as PGN, a link can open on a single move, and any game embeds on your own page. The Asian Individual Championship, October 2 to 8, already has its pages.":
    '直播版块逐轮跟进今年的中国象棋职业赛事：每个赛事有自己的页面和积分表（团体联赛按场次显示，并附联赛积分榜），赛程列出接下来的比赛，每一盘下完的对局都由引擎复盘，带优势曲线和着法评注。对局可以下载为 PGN，链接可以直接打开到某一步，任何一盘棋都能嵌入你自己的网页。10 月 2 日至 8 日的亚洲个人锦标赛已经有了页面。',
  'Open Broadcasts': '打开直播',
  'A page for every Chinese professional player.': '每一位中国象棋职业棋手都有了自己的页面。',
  "Every player on the Chinese Xiangqi Association's lists now has a page: record by colour, head to head, openings named in English, and rating history since 2019. Titles (GM, IM, FM, NM) come from the CXA's grade lists and the WXF's international titles, each with its source. Pro teams rank by their top five players.":
    '中国象棋协会名单上的每一位棋手现在都有页面：执红执黑的战绩、交手记录、以英文命名的开局，以及 2019 年以来的等级分走势。称号（特级大师、大师等）来自中国象棋协会的等级称号名单和世界象棋联合会的国际称号，每一项都注明出处。职业队伍按队中前五名棋手排名。',
  'Find a player': '查找棋手',
  'The xiangqi rules, rewritten for chess players.': '象棋规则页为国际象棋玩家重写。',
  'The rules page now starts from what a chess player already knows: the six rules that catch you out, the setup, repetition as the site scores it (perpetual check loses), common mistakes, the three notations and a first opening. A famous game plays out in the page.':
    '规则页现在从国际象棋玩家已经懂的东西讲起：最容易让人出错的六条规则、开局摆法、本站如何判定重复局面（长将判负）、常见错误、三种记谱法，以及第一套开局。页面里还能直接看一盘名局。',
  'Read the rules': '阅读规则',
  'A Jungle board, and animal pieces without the disc.': '新的“丛林”棋盘，以及不带底盘的动物棋子。',
  'Xiangqi has a new board under Board: the square grid on a green lawn, a cream rug in each palace and a painted river, made with children in mind. Jungle and Flip Jungle turn green with it. The Animal (no disc) piece set draws the animal pieces without their cream disc, a little larger.':
    '象棋在“棋盘”设置里多了一款新棋盘：方格棋盘铺在绿色草地上，两个九宫各有一块米色地毯，中间是画出来的河，专为孩子设计。斗兽棋和翻翻兽棋也会随之变绿。“动物（无底盘）”棋子去掉了动物棋子的米色圆底，棋子稍大一些。',
  // ── 2026-09-11 (puzzles with more than one solution) ── 题目 / 将死 / 评分器 follow
  // article-i18n.ts for the same article.
  'Puzzles with more than one solution.': '有不止一个答案的题目。',
  'A solver found a real checkmate and the site told them to try again. The puzzle had two answers, and the grader knew one. Mate puzzles now follow the rule lichess settled on: every move of the solution must be the only mating move, except the last, where any mate counts. The 382 served puzzles that failed it are withdrawn, and the article walks through the position that started it.':
    '一位解题者找到了一个真正的将死，网站却让他再试一次。那道题有两个答案，而评分器只知道其中一个。将死题目现在采用 lichess 定下的规则：解法中的每一步都必须是唯一能将死的走法，最后一步除外，那一步任何将死都算。不符合这条规则的 382 道已上线题目已经撤下，文章从引发这件事的那个局面讲起。',
  // ── 2026-09-11 (statistics count visitor games) ── 统计 / 已完成对局 / 引擎对引擎的比赛 /
  // 测试对局 沿用 content.zh-hans.ts 的 stats.* 说法。
  'The statistics count visitor games only.': '统计只计入访客的对局。',
  'The games-played number on the home page and the statistics page now counts finished games between visitors, or a visitor and a bot, since the site opened in June. Engine matches, our own test games, and the games we played before anyone else had found the site are left out. That takes the number down to about a third of what it showed; the other two thirds was us.':
    '首页和统计页上的已完成对局数，现在只计入自六月网站上线以来访客之间、或访客与引擎之间已完成的对局。引擎对引擎的比赛、我们自己的测试对局，以及在还没有其他人发现这个网站之前我们自己下的棋，都不计入。这样一来，数字降到了原来所显示的三分之一左右；另外三分之二是我们自己。',
  'See the statistics': '查看统计',
  // ── 2026-09-20 (jieqi own-pool fix + open challenges) ──
  'The jieqi bot no longer knows which of your captures took its hidden pieces.':
    '揭棋电脑不再知道你吃掉的是它哪些暗子。',
  "Jieqi reveals a captured face-down piece to the capturer only. The bot was being told its own remaining hidden pieces from the true state, so every time you took one of its dark pieces it learned what it had lost and revalued the rest. It now reasons from what a player in its seat may know. Its opponents' captured pieces stay known to it, as the rule allows.":
    '揭棋里，被吃掉的暗子只有吃子的一方知道是什么。此前电脑拿到的是它自己按真实局面剩余的暗子，所以你每吃掉它一个暗子，它就知道自己失去了什么，并据此重新估算其余暗子。现在它只按它这个座位的棋手能知道的信息来判断。它吃掉的对方棋子仍然对它可见，这是规则允许的。',
  'Read the changelog': '查看更新记录',
  // ── 2026-09-22 (Pikafish article) ── 皮卡鱼 / 人机阶梯 / 复盘 follow article-i18n.ts
  // for the same article; the body reuses its intro sentence.
  'Pikafish on Mistboard.': '皮卡鱼在 Mistboard。',
  'Pikafish is the open-source xiangqi engine built from Stockfish, and most people run it from a download and a separate interface. Here it runs in the page: play it as it comes or start lower on an eight-level ladder, play it at jieqi, or hand it a finished game to review. Free, no sign-up, nothing to install, and it works on a phone.':
    '皮卡鱼是由 Stockfish 改造而来的开源象棋引擎，多数人要先下载引擎，再配一个界面才能用。在这里，它直接在网页里跑：可以直接挑战皮卡鱼本尊，也可以从八级人机阶梯的低级别开始；可以和它下揭棋；也可以把下完的棋交给它复盘。免费，不用注册，不用安装，手机浏览器也能玩。',
  // ── 2026-09-21 (Pikafish in the browser) ── 分析棋盘 follows analysis.board; 权重 follows
  // article-i18n.ts for the analysis-board sentence; variant names follow the launch entries.
  'Pikafish now runs in your browser for xiangqi analysis.':
    '象棋的本地分析现在在你的浏览器里运行皮卡鱼。',
  'Local analysis for xiangqi used Fairy-Stockfish with a small net. It now runs Pikafish itself, at full strength on its own net, the same one our server bots play with: on the analysis board and in game review, with the gear settings (best-move arrows, several lines, search effort) as before. The net is 51 MB and downloads once; after that nothing you analyze leaves your machine. Fortress, atomic and duck keep Fairy-Stockfish, and the dark variants keep Misty.':
    '象棋的本地分析此前用的是 Fairy-Stockfish 加一个小权重。现在直接运行皮卡鱼本身：全强度，带它自己的权重，也就是我们服务器上的电脑所用的那一份；分析棋盘和对局复盘都用它，齿轮里的设置（最佳着法箭头、多条变化、搜索强度）照旧。权重 51 MB，只需下载一次；之后你分析的内容不会离开你的电脑。堡垒象棋、原子象棋和鸭子象棋仍用 Fairy-Stockfish，暗子类玩法仍用 Misty。',
  'Open the analysis board': '打开分析棋盘',
  // ── 2026-09-21 (Jungle tiger jump) ── terms follow the jungle rules page in article-i18n.ts.
  'The Jungle tiger now jumps the river sideways.': '斗兽棋的虎现在可以横向跳河了。',
  'Until today the tiger on Mistboard leapt a river lengthwise only and the lion both ways, the reading in English Wikipedia. The Chinese rule sets, and the digital versions most players come from, give both animals the same leap, so the tiger now has it too: on the board, in the bot and the analysis engine, on the rules page in three languages, and in the puzzles (one that the new jump refutes is withdrawn). Every earlier game stays legal as played; the change only adds moves.':
    '在此之前，Mistboard 上的虎只能纵向跳河，只有狮能横跳，这是英文维基百科的读法。中文规则以及大多数棋手熟悉的电子版本都让两种动物有同样的跳法，所以现在虎也可以了：棋盘上、电脑和分析引擎里、三种语言的规则页面上，以及残局里（有一题被新跳法破解，已下架）。此前的对局按当时走法依然合法，这次改动只增加了着法。',
  'Jungle rules': '斗兽棋规则',
  'Wanted: a neural network for jieqi.': '征集：揭棋神经网络。',
  "Our jieqi bot is a hand-written classical engine, and a strong player beats it. Pikafish's jieqi branch has the search and a jieqi NNUE architecture but has never had weights to load; we trained ten nets on the classical engine's own evaluations and none beat it. If yours does over a 200-game match, it becomes the bot on this site, with your name on it. Banqi and Jungle are open on the same terms, and there is a best-of-eight against the jieqi bot for players.":
    '我们的揭棋电脑是手写的传统引擎，强手能赢它。皮卡鱼的揭棋分支有搜索和专为揭棋设计的 NNUE 结构，但从未发布过可加载的权重；我们用传统引擎自己的评估训练过十个网络，没有一个能赢过它。如果你的网络在两百局对抗中赢了它，它就会成为本站的电脑，并署上你的名字。暗棋和斗兽棋以同样的条件开放，棋手还可以挑战与揭棋电脑的八局比赛。',
  'See the open challenges': '查看公开挑战',
  // ── 2026-10-01 (Crazyhouse Xiangqi launch) ── 持子 / 打入 follow the rules page.
  'Crazyhouse Xiangqi has launched.': '疯狂屋象棋已上线。',
  'Play Crazyhouse Xiangqi': '下疯狂屋象棋',
  'Chinese chess with crazyhouse drops: a piece you capture joins your hand, and on any turn you may drop it instead of moving, on any empty point where that piece could stand. Each side starts with its advisors and elephants in hand, and they roam their own half of the board. A drop may give check, and may mate. Eight bot levels, a friend or the lobby; the analysis board runs Fairy-Stockfish in your browser.':
    '带打入规则的象棋：吃掉的棋子进入你的持子，轮到你时可以不走子，而把它打入任何一个该棋子能站的空点。双方开局时士和象都在持子里，可以在己方半盘随意走动。打入可以将军，也可以将死。八级电脑、好友或大厅对手；分析棋盘在你的浏览器里运行 Fairy-Stockfish。',
  // ── 2026-09-17 (Atomic Xiangqi launch) ── terms follow the rules page's
  // entries in article-i18n.ts; 原子象棋 follows variant.atomicXiangqi.name.
  'Atomic Xiangqi has launched.': '原子象棋已上线。',
  'Chinese chess where every capture is an explosion: the piece that captures, the piece it takes and everything on the four points beside it are removed. Soldiers survive a blast; a general does not, so a capture next to the enemy general wins on the spot and you can never capture next to your own. The cannon is the one exception, its shot takes only its target. A threat to blow up the general counts as check for the repetition rule. Same set, same array, eight bot levels or a friend.':
    '每次吃子都会爆炸的象棋：吃子的棋子、被吃的棋子以及相邻四个点上的一切都被移除。兵卒能在爆炸中幸存，将帅不能，所以在对方将帅旁边吃子立刻获胜，而你永远不能在自己将帅旁边吃子。炮是唯一的例外，它的一击只带走目标。炸掉将帅的威胁在重复局面规则中算作将军。同样的棋子，同样的开局摆法，八级电脑或好友。',
  // ── 2026-09-11 (Duck Xiangqi launch) ── 蹩马腿 / 塞象眼 / 炮架 / 将帅照面 all
  // follow article-i18n.ts, and 鸭子象棋 follows variant.duckXiangqi.name.
  'Duck Xiangqi has launched.': '鸭子象棋已上线。',
  "Chinese chess with one duck that both players share. Make your move, then put the duck on any empty point. It blocks a horse's leg, an elephant's eye and the file between the generals, and it works as a cannon screen for whoever moves next, so the screen you build is never yours. There is no check: you win by capturing the general outright, and the two generals may now face each other down an open file, where flying the general is a capture. Play the eight-level bot or a friend.":
    '双方共用一只鸭子的象棋。先走一步棋，再把鸭子放到任意空点上。它能蹩马腿、塞象眼、挡住将帅之间的一路，也能给下一个走子的人当炮架，所以你搭的炮架永远不是给自己用的。这里没有将军：吃掉将帅才算赢；两位将帅也可以照面，此时飞将就是一步吃子。可挑战八级引擎或好友。',
  // ── 2026-09-15 (Qing composition manuals, batch 1) ── 排局谱 / 四大排局谱 follow dpxq's
  // ── 2026-09-22 (classical manuals, batch 2) ── book titles as dpxq spells them;
  // 排局 / 打谱 follow the batch-1 entry above.
  'The Bamboo Fragrance Studio Manual and the Hundred Games Manual are online.':
    '《竹香斋象戏谱》与《百局象棋谱》已上线。',
  "The Bamboo Fragrance Studio Manual (1800, three collections) and the Hundred Games Manual (1801), the other two of the four great Qing manuals, join the shelf with the Hundred Variations Manual (1522) and its Tongzhi-era sequel, the Wondrous Variations Manual: the oldest surviving printed xiangqi composition books. Three hundred and ninety-two more problems, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every composition.":
    '《竹香斋象戏谱》（1800 年，三集）与《百局象棋谱》（1801 年）——清代四大排局谱的另外两部——一同上架，同时上线的还有《百变象棋谱》（1522 年）及其同治年间的续编《神妙变化象棋谱》，这是现存最早的象棋排局刻本。新增三百九十二局，每局独立成章，以书中着法作为主变，英文局名旁保留原标题。棋谱来源为 dpxq.com，每局均注明出处。',
  // 古谱介绍; book titles as dpxq spells them.
  'Two of the four great Qing composition manuals are online.': '清代四大排局谱中的两部已上线。',
  "Fragments of a Martial Mind (1800) and Deep Abyss, Wide Sea (1808) join the Elegant Pastime Manual: four hundred and seventy problems, each on its own board, with the book's line played out as the mainline and the original four-character title kept beside the English one. Positions come from dpxq.com and are credited on every composition. A problem whose recorded line does not survive replay, or whose diagram the engine reads differently from the book, is held back rather than published wrong. The other manuals on the same shelf follow over the coming weeks.":
    '《心武残编》（1800 年）与《渊深海阔》（1808 年）继《适情雅趣》之后上线：共四百七十局，每局独立成章，以书中着法作为主变，英文局名旁保留原四字标题。棋谱来源为 dpxq.com，每局均注明出处。凡所记着法无法完整复盘，或引擎对棋图的判断与原书不符的局，宁可暂不发布，也不发布错误的内容。同一书架上的其他古谱将在接下来几周陆续上线。',
  'Open the manual': '打开棋谱',
  // ── 2026-09-11 (Elegant Pastime Manual) ── 残局 follows the app catalogs and the
  // study overlays; 古谱 is dpxq's own category word for these manuals.
  'All six volumes of the Elegant Pastime Manual are online.': '《适情雅趣》六卷已全部上线。',
  "The Elegant Pastime Manual is a Ming collection of xiangqi endgame compositions. Five hundred and forty-nine of its problems are here now, each on its own board, with the book's solution played out as the mainline and the original four-character title kept beside the English one. Around sixty are draw studies where the source gives its answer in prose rather than as a line, and those notes are quoted as written rather than guessed at. Positions come from dpxq.com and are credited on every composition. One problem is absent: the line recorded for number 479 stops being legal partway through, and half a solution is worse than none.":
    '《适情雅趣》是明代的一部象棋排局集。其中五百四十九局现已上线，每局独立成章，以书中着法作为主变，英文局名旁保留原四字标题。约六十局是和局类的排局，原书以文字而非着法给出答案，这些注文按原样引用，不作揣测。棋谱来源为 dpxq.com，每局均注明出处。另有一局缺席：第479局所记着法走到中途即不合规，而残缺的答案比没有更糟。',

  // ── 2026-09-06 (patron checkout) ── 沿用 08-13 条目的说法：「支持 Mistboard」页面、
  // 赞助、个人资料上的徽章、不影响对局；订阅 / 管理你的订阅 取自 content.zh-hans.ts。
  'Patron checkout is open.': '赞助结账已开放。',
  'The Support page takes monthly subscriptions now, at $5, $10, $20, or $50. A subscription puts a heart badge on your profile and does nothing else: no Patron-only content, no gameplay advantage. Core play and learning stay free and are meant to. Subscriptions pay for the servers and the development time. Cancel from the billing portal at any point and the period you already paid for runs out.':
    '「支持 Mistboard」页面现已开放每月订阅，金额为 5、10、20 或 50 美元。订阅只会在你的个人资料上加一枚心形徽章，除此之外没有别的：没有赞助者专属内容，也不影响对局。核心的对弈与学习功能始终免费，这是有意为之。订阅费用于支付服务器和开发时间。你可以随时在「管理你的订阅」处取消，已经付费的周期会走完。',
  'Become a Patron': '成为赞助者',
  // ── 2026-09-06 (practice endgames) ── 术语用棋界通行说法：残局、士象全、单车难破士象全。
  'Practice the basic endgames against the engine.': '与引擎对弈，练习基本残局。',
  'Thirty-two positions from the book endgames, each with a goal instead of a stored answer. The engine plays the defense and grades you on whether the win is still there after your move. A chariot cannot break the full defense and three soldiers can, which is the sort of claim you only believe after failing to prove it. Endgames come first because their verdicts are the part of xiangqi an English speaker has the least access to. More sets will follow.':
    '三十二个基本残局，每局只给目标，不给标准答案。引擎负责防守，并按你走完这一步之后胜势是否还在来评判。单车难破士象全，三兵却能破，这种结论只有在自己证明失败之后才会真正相信。先做残局，是因为这些定论正是英文读者最难接触到的部分。后面还会有更多。',
  'Try an exercise': '试做一题',
  // ── 2026-09-06 (Misty open source) ── 引擎名 Misty、包名 misty-chess 保持原文。
  'Misty is open source.': 'Misty 已开源。',
  'The Fog of War chess engine you play here is on GitHub under the GPL, and installs from PyPI as misty-chess. It is a build of the architecture behind Obscuro, the first superhuman Fog of War chess AI, whose own code was never released. The engine article now says how it works, what version 1.6 fixed, and what is still wrong with it.':
    '你在这里对弈的迷雾国际象棋引擎已以 GPL 协议发布在 GitHub 上，也可以从 PyPI 安装，包名是 misty-chess。它实现的是 Obscuro 背后的架构；Obscuro 是第一个达到超人水平的迷雾国际象棋 AI，其自身代码从未公开。引擎文章现在讲清楚了它如何工作、1.6 版修正了什么，以及它还有哪些问题。',
  'How Misty plays': 'Misty 如何思考',

  // ── 2026-09-04 (jieqi openings) ── 开局术语跟文章一致：仙人指路、炮二进四、揭子。
  'What strong jieqi players believe about the opening.': '强手眼中的揭棋开局。',
  'Jieqi has no opening book. What it has is an argument, running on Chinese forums for years among players with thousands of games, that has never appeared in English. Five first moves ranked, why a face-down piece is a one-shot option you can waste, and the pawn push weighed against the crossed cannon on all six things you might reveal. Our own fifty games disagree with the ranking, and the engine declines the list altogether.':
    '揭棋没有开局书。它有的是一场争论，在中文论坛上持续多年，参与的人下过几千盘棋，而这场争论从未用英文写出来过。五个第一步的排名，为什么一个暗子是一次用掉就没有的权利，以及在你可能揭出的全部六种结果上，把仙人指路和炮二进四放在一起称一称。我们自己的五十盘棋并不同意这个排名，而引擎干脆连这份名单都不用。',

  // ── 2026-09-03 (jieqi platform, zh + vi) ── 揭子、复盘、分析棋盘 与文章用词一致。
  'What the site does with jieqi, on one page.': '这个站点为揭棋做的事，都在一页上。',
  'The jieqi page now says it in one place: play the engine or a friend, get a review that prices every flip separately from every choice you made, and run the same engine in your own browser on the analysis board. It reads in Simplified and Traditional Chinese too.':
    '揭棋页面现在把话说在一处：和引擎或朋友对弈，得到一份把每一次揭子的运气和你每一个选择分开评估的复盘，并在自己的浏览器里用同一个引擎打开分析棋盘。页面也有简体和繁体两版。',

  // ── 2026-09-03 (current games) ── 进行中的对局 is the nav label the
  // Watch menu renders (nav.currentGames), 通信对局 the correspondence
  // catalog's own word, 高级搜索 the renamed Tools entry (nav.gamesSearch).
  'Every game in progress, on one page.': '所有进行中的对局，都在一页上。',
  'Current games lists everything being played right now, across every variant: live games with their clocks, and correspondence games waiting on a move, each as a small board you can click into. Fog games appear as cards without a board until they end. When nothing is running, the page shows the open correspondence seeks and the most recent finished games instead. The games database moved to Advanced search under Tools.':
    '"进行中的对局"列出此刻正在进行的所有对局，涵盖每一种变体：带时钟的实时对局，以及等待走棋的通信对局，每局都是一张可以点进去的小棋盘。迷雾对局在结束前只显示为没有棋盘的卡片。没有对局进行时，页面转而显示公开的通信对局邀请和最近结束的对局。棋谱数据库移到了"工具"菜单下的"高级搜索"。',
  'See current games': '查看进行中的对局',

  // ── 2026-09-02 (embeds) ── 研习 / 题目 / 开发者 are the nav and footer
  // labels the site already renders (nav.studies, nav.puzzles,
  // footer.developers); Mistboard TV, iframe, API and OpenAPI stay in Latin.
  'Put a Mistboard board in your own page.': '把 Mistboard 的棋盘放进你自己的网页。',
  'Any finished game, Mistboard TV, the daily puzzle and the xiangqi analysis board now run inside an iframe, the way a study chapter already could. Copy a snippet from the developers page; no key needed. The read API behind the site is documented too, as an OpenAPI document at /api/openapi.json: games, watch feeds, puzzles, studies and the ladders.':
    '任何已结束的对局、Mistboard TV、每日题目和象棋分析棋盘，现在都能以 iframe 嵌入网页，和此前的研习章节一样。从开发者页面复制一段代码即可使用，无需密钥。网站背后的只读 API 也有了文档，以 OpenAPI 文档的形式发布在 /api/openapi.json：对局、观看列表、题目、研习和排行榜。',
  'See the developers page': '查看开发者页面',

  // ── 2026-09-02 ── 翻译 / 显示原文 / 机器翻译 are the exact labels the
  // forum buttons and badge render (forum.translate, forum.showOriginal,
  // forum.machineTranslation in the community catalog).
  'Read the forum in your language.': '用你的语言读论坛。',
  'Forum titles and posts written in Chinese now carry a Translate button for English readers, and English posts carry one for Chinese readers. A language model does the translating. The result is marked as machine translation, and one click brings the original back. Each post is translated once and then served from a cache, so the second reader never waits.':
    '中文写的论坛标题和帖子，现在为英文读者提供"翻译"按钮；英文帖子也为中文读者提供同样的按钮。翻译由语言模型完成，译文标为"机器翻译"，点一下就能切回原文。每个帖子只翻译一次，之后从缓存读取，第二位读者无需等待。',
  'Open the forum': '打开论坛',

  // ── 2026-09-01 ── 题目 is the site's own word for a puzzle
  // (nav.puzzles, puzzle.heading), 漏着 is the move judgment the review page
  // already prints for a blunder, and Pikafish stays in Latin as it does in the
  // engine entries below.
  'Where the puzzles come from.': '题目是怎么来的。',
  'Three thousand five hundred real games went through Pikafish looking for tactics. It found 10,503 blunders and published 1,211 of them. The whole pipeline is written up, including the parts that throw work away: two thirds of every blunder found dies because the position had more than one winning move, or because winning it took one obvious move.':
    '3,500 局真实对局交给 Pikafish 逐个局面搜索战术，找出 10,503 个漏着，最终发布了 1,211 道题。整条流水线都写下来了，包括被丢掉的那些部分：找到的漏着有三分之二会被淘汰，要么这个局面不止一种取胜着法，要么取胜只需一步显而易见的棋。',

  // ── 2026-09-01 ── 时限 matches the rated-games entry
  // below; 加每步五秒 is the increment as the site's own clocks read it.
  'A ten-minute clock, on every game.': '十分钟时限，每种棋都能选。',
  'Ten minutes with a five-second increment is now on the time control list for every variant, and xiangqi and jieqi start there. A full board runs thirty to forty moves a side, which three minutes does not cover. The faster paces are all still there.':
    '十分钟加每步五秒现已列入所有变体的时限选项，象棋和揭棋默认从这一档开始。整盘棋每方要走三四十步，三分钟不够用。原有的快棋时限都还在。',
  'Start a game': '开始一局',

  // ── 2026-08-30 ── Terms taken from the source the
  // games came from and from strings this site already publishes: 甲级联赛 and
  // 预选赛 are the event's own names, 台 is the board number inside a team
  // match (dpxq writes 第01台), 逐着浏览 matches the import announcement above.
  'Sixty-one games from the Division A qualifier.': '甲级联赛预选赛，六十一局。',
  "China's top xiangqi league runs its qualifier in Hangzhou every August, and this year's three rounds are now here to replay in English, with the club names and the players romanized. Ten clubs, four boards a match, and an engine a click away on any position. The league itself starts in September.":
    '中国象棋甲级联赛每年八月在杭州打预选赛，今年的三轮现在都可以在这里逐着浏览，队名和棋手名以英文呈现。十支队伍，每场四台，任意局面点一下就有引擎分析。联赛本身九月开赛。',
  'Open the qualifier': '打开预选赛',

  // ── 2026-08-29 ── Terms match the article's own
  // dictionary: 世界象棋锦标赛, 全国个人赛, 头衔.
  'The Xiangqi World Championship, and why it is not the senior title.':
    '世界象棋锦标赛，以及它为何不是最高头衔。',
  'Nineteen editions since 1990, eleven winners, and a title that stayed in China until last September. Every champion, an annotated game for ten of them, and the reason the Chinese national championship is the harder one to win.':
    '1990年以来十九届，十一位冠军，而这个头衔直到去年九月都留在中国。每一位冠军，其中十位各配一局讲解棋谱，以及中国全国个人赛为什么更难拿。',

  'Find a game': '找一局棋',
  // ── 2026-08-28 batch two ── Vocabulary taken from
  // strings this site already publishes, per the rule above: 复盘 is
  // watch.review, 妙手 is annotate.brilliantMove, 导入棋谱 is nav.import,
  // 棋谱 is nav.games, 论坛 is nav.forum.
  'Paste a game, get a board.': '粘贴一局棋，得到一张棋盘。',
  'Import takes a xiangqi game in whatever notation you happen to have: PGN, coordinates, WXF, or Chinese move text. It works out which one you pasted by replaying it, then hands you a browsable board with engine analysis. Nothing is published, and the game travels in the link.':
    '导入棋谱接受任何一种记谱法的象棋对局：PGN、坐标、WXF，或者「炮二平五」这样的中文着法。系统会把棋谱走一遍，据此判断你粘贴的是哪一种，然后给你一张可以逐着浏览、带引擎分析的棋盘。不会公开发布，整局棋都存在链接里。',
  'Import a game': '导入棋谱',
  'Brilliant moves are marked now.': '现在会标出妙手。',
  'Xiangqi review adds !! and ! beside the mistake glyphs it already showed. A move earns !! when you give material up and the engine agrees it does not come back. Blunders were never the only thing worth seeing in your own game.':
    '象棋复盘在原有的失误符号之外，新增了 !! 和 ! 。当你弃子而引擎认可这子确实收不回来时，这一着会被标为 !! 。自己的棋里值得看的，从来不只是漏着。',
  'Who Is the Greatest Xiangqi Player?': '谁是最伟大的象棋棋手？',
  'Nine hundred years of Chinese chess, and a championship only sixty-nine years old. Hu Ronghua, the men who came before the title existed, and the decade that was struck from the record.':
    '象棋有九百年历史，全国冠军赛却只有六十九年。胡荣华，在头衔出现之前的那些人，以及被从记录中抹去的十年。',

  // ── 2026-08-28 ── Vocabulary reused from strings the
  // site already publishes rather than translated in isolation: 视频库 is
  // videos.heading, 推荐 is the videos.sort.featured label.
  'A bigger video library, and one that reads Chinese.': '视频库更大了，也有了中文版。',
  'The library is up to 61 hand-picked videos, ordered best first instead of by the date they were added, and it now opens in Chinese at its own address. Every entry has been checked against YouTube, so nothing on the shelf is a dead link.':
    '视频库现有 61 个精选视频，改为按推荐程度排序，不再按收录日期排列，并且有了自己的中文网址。每个条目都已对照 YouTube 核对，库里不会有失效链接。',
  'Browse the library': '浏览视频库',
  // Copied verbatim from article-i18n.ts: the feed entry and the article
  // summary are the same sentence, and a reader who sees both should not get
  // two renderings of it.
  'Red’s opening cannon reaches the riverbank first, one move from firing down any of five files, and in fog you never see it coming. Whether that breaks the game came down to one elephant move, one poisoned defense, and a coin flip we priced with the engine.':
    '迷雾象棋的巡河炮问题：红方的起手炮抢先赶到河沿，只差一步就能沿五条纵线中任何一条开火，而在迷雾里你根本看不见它的到来。这会不会毁掉整个棋种，最终取决于一步飞象、一个有毒的防守，以及一次我们用引擎算清了价码的硬币对赌。',

  // ── 2026-08-23 .. 2026-08-27 backfill ──
  'Set up any position, then share it.': '任意摆一个局面，然后分享出去。',
  'A head-to-head record on every finished game.': '每盘已结束的对局都有交手记录。',
  'Board coordinates, on every board that has them.': '棋盘坐标，凡是有坐标的棋盘都能显示。',
  'Follow a forum thread without refreshing it.': '关注论坛主题，不用反复刷新。',
  'Chess titles count for verification now.': '国际象棋头衔现在也可以认证。',
  'Studies read and write PGN.': '研习支持导入和导出 PGN。',
  'The Riverbank Cannon Problem.': '巡河炮问题。',
  'Puzzles are rated by how hard they play.': '题目难度改按实际难解程度评定。',
  'Pick a flair for your name.': '给你的名字挑一个个性图标。',
  'A board editor for eight variants: place pieces by hand, set the side to move, and hand the position straight to the analysis board. The analysis board also takes a FEN directly, and every position you build has its own link.':
    '八种变体都有了棋盘编辑器：手动摆子、指定轮谁走，再把局面直接交给分析棋盘。分析棋盘也可以直接读入 FEN，你摆出的每个局面都有自己的链接。',
  'The review page gains a Crosstable with your record against that opponent in that variant, engines included, and Share and export hands you the game as PGN or JSON.':
    '复盘页新增对阵表，显示你在该变体中与这位对手的交手记录，引擎也算在内；分享与导出可以把整局导出为 PGN 或 JSON。',
  'One switch in Display settings reaches the xiangqi family, the chess boards, and jungle. Xiangqi counts its files from each player’s own right, so the labels follow your move-notation setting and change sides when you flip the board.':
    '显示设置里的一个开关，现在管得到象棋系列、国际象棋类棋盘、斗兽棋。象棋的纵线从各自的右手边数起，所以标注会跟随你的着法记谱设置，并在翻转棋盘时换边。',
  'Watch a topic and the bell counts its unread replies. Quoting someone now tells them, and every source the bell reports has its own switch.':
    '关注一个主题，铃铛就会统计它的未读回复。引用他人现在也会通知对方，铃铛报告的每一类消息都有各自的开关。',
  'GM, IM, FM and the rest join the xiangqi titles. A verified title puts a badge beside your name wherever people are listed, and opens a coaching page students can find. Verification takes about two minutes.':
    'GM、IM、FM 等头衔加入了原有的象棋头衔。认证通过后，凡是列出棋手的地方，你的名字旁都会显示头衔徽章，并会开通一个学生能找到的教练页面。认证大约需要两分钟。',
  'Import a PGN to build a study, export one chapter or all of them, and add a finished game to a study from its link. The opening explorer sits beside the board while you work.':
    '导入 PGN 即可建立研习，可以导出单个章节或全部章节，也可以凭链接把一盘已结束的对局加入研习。编写时，开局库就在棋盘旁边。',
  'A puzzle’s rating used to come from how many moves the mate took, which says little about how hard it is to find. It now comes from the position itself, so what you are served sits closer to your rating.':
    '题目的等级分以前取自杀棋的步数，而步数说明不了它有多难找。现在等级分来自局面本身，所以派给你的题目会更贴近你的水平。',
  'Choose a small icon that shows beside your handle across the site, from the variant markers and xiangqi characters the boards already use. The bell also reports new followers and incoming challenges now.':
    '从棋盘已经在用的变体标记和象棋棋子字中挑一个小图标，它会显示在全站你的用户名旁边。铃铛现在还会报告新的关注者和收到的挑战。',
  'Open the editor': '打开编辑器',
  'Open settings': '打开设置',
  'Edit your profile': '编辑资料页',
  // ── headlines ──
  'Both house bots play stronger.': '两台自家引擎都变强了。',
  'Four times as many xiangqi puzzles.': '象棋题目增至四倍。',
  'Move badges and best lines on every reviewable variant.':
    '所有支持复盘的棋类都有着法评注与最佳变化。',
  'Separating skill from luck in flip games.': '在翻子棋中区分棋力与运气。',
  'What Patron support will cost.': '赞助 Mistboard 的价格。',
  'A games database for xiangqi.': '象棋对局库。',
  'Perpetual check now loses in standard xiangqi.': '标准象棋中长将判负。',
  'Mistboard works on a phone.': 'Mistboard 已适配手机。',
  'Every composition has its own page.': '每则排局都有独立页面。',
  'Mistboard reads in Chinese.': 'Mistboard 已支持中文。',
  'Rated games at every time control.': '各种时限都可下等级分对局。',
  'An opening explorer for xiangqi.': '象棋开局库。',
  'Rated xiangqi is live.': '等级分象棋已上线。',
  'Secret in the Tangerine, both game volumes.': '《橘中秘》全部对局卷。',
  'Classical xiangqi, from the original woodblocks.': '古谱象棋，源自原始刻本。',
  'Correspondence play has launched.': '通信对局已上线。',
  'An analysis board for every game.': '每种棋类都有分析棋盘。',
  'Studies have launched.': '研习已上线。',
  'Mistboard TV is live.': 'Mistboard 电视已上线。',
  'Learn xiangqi from scratch.': '从零开始学象棋。',
  'Xiangqi puzzles have launched.': '象棋题目已上线。',
  'Xiangqi has launched.': '象棋已上线。',
  'Forum and global chat have launched.': '论坛与全站聊天已上线。',
  'Fortress has launched.': '堡垒象棋已上线。',
  'Read the updated rules': '阅读更新后的规则',
  'Storm the Fortress: the Soldier crosses the river again.': '堡垒象棋：兵重新需要过河。',
  'Two rule changes. The Soldier goes back to the xiangqi rule it should always have had: one point forward on your own half, and the sideways step only once it has crossed the river. Crossing is the commitment it costs something to make. The Treasure now stays home for good, moving and dropping only on its own half, so the piece you are storming for cannot parachute into the fight. Engine self-play across five rule sets and a thousand games says the Soldier is what makes this game sharp: draws fall from 34% to 9% and a typical game runs half again as long.':
    '两项规则改动。兵回到象棋本来的走法：在己方半场每次只向前走一点，过河之后才获得横走。过河是一次要付出代价的决断。宝从此留在家中，走子和打入都只限己方半场，被围攻的目标不能再空降到战场上。跨五套规则、一千局的引擎自战表明，真正让这个棋种变得锋利的是兵：和棋率从 34% 降到 9%，一局的长度增加约一半。',
  'Jungle Chess has launched.': '斗兽棋已上线。',
  'Flip Jungle has launched.': '翻翻兽棋已上线。',
  'Fog Xiangqi is open for alpha play.': '迷雾象棋已开放早期测试对局。',
  'Banqi is open for alpha play.': '暗棋已开放早期测试对局。',
  'Jieqi is open for alpha play.': '揭棋已开放早期测试对局。',
  'Fog Chess is open for alpha play.': '迷雾国际象棋已开放早期测试对局。',
  'Mistboard is in alpha.': 'Mistboard 处于早期测试阶段。',
  'Misty 1.0 has launched.': 'Misty 1.0 已上线。',

  // ── bodies ──
  'Misty runs version 1.6 in Fog Chess, which closes a queen hang it used to walk into. Pikafish now searches jieqi to full depth; it had been stopping early, which made it easier to beat than it should have been.':
    '迷雾国际象棋中的 Misty 已升级到 1.6 版，修正了以往会送后的一类失误。揭棋中的 Pikafish 现在会搜索到完整深度；此前它过早停止搜索，因此比应有的水平更容易被击败。',
  'The standard xiangqi set goes from 394 puzzles to 1,605, every one mined from a finished game and checked by the engine before it ships.':
    '标准象棋题库从 394 题增加到 1,605 题，每一题都取自已结束的对局，并在上线前经过引擎校验。',
  'The move-judgment badge now sits on the board for all six variants with analysis, not xiangqi alone, and a blunder names the move that refutes it. Jieqi reveal plies get the ranked candidates the engine scored instead of a line, since nothing past a flip is knowable.':
    '着法评注标记现在会显示在全部六种支持分析的棋类棋盘上，不再只有象棋，漏着还会指出反驳它的具体着法。揭棋的翻子半回合不再给出变化，而是列出引擎评分后的候选着法排名，因为翻子之后的局面无法预知。',
  'Half the moves in banqi, jieqi, and flip jungle are dice rolls, so a chess-style review blames you for variance. Game review splits every flip into the decision you made and the tile you got, and the article runs that over 52 human-versus-engine games.':
    '暗棋、揭棋和翻翻兽棋里，一半的着法其实是掷骰子，照搬国际象棋的复盘就会把运气算到你头上。对局复盘把每次翻子拆成你做的决策和你翻到的棋子，文章用 52 盘人机对局验证了这一点。',
  'The Support page lists the monthly amounts, what they include (a profile badge, no gameplay advantage), and the billing and refund terms in full. Checkout is not open yet.':
    '「支持 Mistboard」页面列出了每月的赞助金额、包含的内容（个人资料上的徽章，不影响对局），以及完整的计费与退款条款。结账尚未开放。',
  'Search finished games from three sources in one place: the historical corpus, the tournament boards we broadcast, and games played here.':
    '在同一处检索三个来源的已结束对局：历史棋谱库、我们直播的赛事棋盘，以及在本站下的对局。',
  'Repeating a check forever used to draw. The checker has to vary or lose the game, which is how the published rulesets score it and how the course has always taught it.':
    '此前一直重复将军会判和。现在长将的一方必须变着，否则判负，这与公布的规则以及本站课程一贯的讲法一致。',
  'Every page was swept at phone width: a full-size live board, lobby rows that still name the variant, and real touch targets on the controls you tap.':
    '每个页面都按手机宽度检查过：对局棋盘完整显示，大厅列表仍标明棋类，常用控件也有足够大的触控区域。',
  'Each endgame composition in the library is a page you can link to, and sharing one previews its own diagram rather than the site card.':
    '棋谱库中的每则排局都有可分享的链接，分享时预览的是该局自己的棋图，而不是站点的通用卡片。',
  'Playing, watching, the forum, and the xiangqi rules pages are all available in Simplified and Traditional Chinese. Switch languages in the settings menu.':
    '对局、观战、论坛和象棋规则页面均已提供简体中文与繁体中文。可在设置菜单中切换语言。',
  'Bullet, blitz, and rapid each keep their own rating now, instead of rated meaning 3+2 only. Correspondence stays casual on purpose.':
    '子弹、闪电和快速各自记录独立的等级分，不再只有 3+2 才算等级分对局。通信对局仍然只计休闲，这是有意为之。',
  'Open any position on the analysis board and see what has been played from it, with example games to study and the corpus it came from named on the panel.':
    '在分析棋盘上打开任意局面，即可看到从这里走出的着法统计，附示例对局，面板上也注明了数据出自哪个棋谱库。',
  'Choose Rated in the lobby. Your rating starts at 1500 and appears after it settles.':
    '在大厅选择「等级分」。等级分从 1500 起算，稳定后显示。',
  'Both volumes are playable move by move in English: 33 games with every printed variation.':
    '两卷都可用英文逐着打谱：33 局对弈，含书中全部变着。',
  'Read the earliest printings move by move, with every corrected misprint marked on the board.':
    '逐着阅读最早的刻本，所有勘正的讹误都标注在棋盘上。',
  'Post or accept a days-per-move seek, or send a friend a challenge link and play at your own pace.':
    '发布或接受「每着若干天」的约战，也可以把挑战链接发给好友，按自己的节奏下棋。',
  'Set up any position, import moves, run a local evaluation, or grade a finished game with server analysis.':
    '摆任意局面、导入着法、在本地运行评估，或用服务器分析为已结束的对局评分。',
  'Build shareable analysis boards: draw on the board, comment, branch variations, organize chapters, and publish interactive gamebook lessons.':
    '搭建可分享的分析棋盘：在盘面标注、写评注、分出变着、整理章节，并发布可互动的教学课程。',
  'Watch live games on the new Watch page, with a channel for every game and an Engines channel for bot-versus-bot matches.':
    '在新的「观战」页面看直播对局，每种棋类都有频道，另有引擎频道播放机器人之间的对弈。',
  'A free interactive course: 20 stages and 111 hands-on levels take you from how each piece moves to the named checkmate patterns.':
    '免费的互动课程：20 个阶段、111 个实操关卡，从每个棋子怎么走一直讲到有名的杀法。',
  'Tactics mined from real games, with puzzle ratings, hints, and a daily puzzle on the homepage.':
    '从真实对局中挖掘的战术题，配有题目等级分、提示，首页还有每日一题。',
  'Standard Chinese chess on the full 9 by 10 board is now first-class on Mistboard: play the Pikafish engine at three strengths, or challenge a friend.':
    '9×10 全盘的标准象棋已成为 Mistboard 的主要棋类：可与三档强度的 Pikafish 引擎对弈，也可以邀请好友。',
  'The forum is open for game analysis, engine talk, and site feedback, with the homepage global chat available for quick table-talk during live sessions.':
    '论坛已开放，可用于复盘、讨论引擎和反馈站点问题；首页的全站聊天则方便在对局时随口交流。',
  'Xiangqi with a pocket: every piece moves as in Chinese chess, plus crazyhouse-style drops and the new Treasure. Play the bot or challenge a friend.':
    '带手牌的象棋：所有棋子走法与象棋相同，另加疯狂屋式的打入和新增的「宝」。可与机器人对弈或邀请好友。',
  'Rank-based animal chess on a 7 by 9 board with rivers, dens, and traps is live. Challenge a friend or take on the Misty Jungle engine.':
    '按等级吃子的动物棋，7×9 棋盘，有河流、兽穴和陷阱，现已上线。可邀请好友，或挑战 Misty Jungle 引擎。',
  'Every animal starts face-down on a 4 by 4 board and flips as you play. Challenge a friend or the engine.':
    '4×4 棋盘上所有动物开局均背面朝上，边下边翻。可邀请好友或与引擎对弈。',
  'Fog of War on the full 9 by 10 xiangqi board: each side sees only the points its pieces reach. Challenge a friend to a match.':
    '9×10 全盘象棋上的迷雾：每一方只看得见自己棋子能到达的点位。可邀请好友对局。',
  'Banqi on an 8 by 4 board: all 32 pieces start face-down and flip as you play. Challenge a friend to a match.':
    '8×4 棋盘上的暗棋：32 枚棋子开局均背面朝上，边下边翻。可邀请好友对局。',
  'Hidden-identity xiangqi: every non-general piece starts face-down and reveals as it moves. Take on PikaJieQi, our jieqi engine.':
    '隐藏身份的象棋：除将帅外的棋子开局均背面朝上，走动时翻开。可挑战我们的揭棋引擎 PikaJieQi。',
  'Fog of War chess is live on Mistboard, with private vision, no check warnings, and king capture wins.':
    '迷雾国际象棋已在 Mistboard 上线：视野不公开，没有将军提示，擒王即胜。',
  'Casual dark chess is open. Rated beta is coming.':
    '休闲迷雾国际象棋已开放，等级分公测即将推出。',
  'Our Fog of War dark chess engine is now live to play.': '我们的迷雾国际象棋引擎现已开放对弈。',

  // ── CTA labels ──
  'Search the games': '检索对局',
  'See the amounts': '查看赞助金额',
  'See the leaderboard': '查看排行榜',
  'Open volume one': '打开第一卷',
  'Browse the studies': '浏览研习',
  'Read the article': '阅读文章',
  'Open the board': '打开棋盘',
  'Browse studies': '浏览研习',
  'Watch now': '立即观战',
  'Start the course': '开始课程',
  'Solve puzzles': '做题',
  'Study the rules': '研读规则',
  'Join the forum': '加入论坛',
  'Read rules': '阅读规则',
  'Send feedback': '反馈意见',
  'Play the engine': '与引擎对弈',
};

const ZH_HANT: Record<string, string> = {
  // ── 2026-12-26 ──
  'Every game now has its own page: open it and make a move.':
    '每種棋都有了自己的頁面：打開就能走第一步。',
  'Fifteen games, from xiangqi and jieqi to Go and gomoku. Each page opens on the board with the computer ready, and you need no account to play.':
    '一共十五種，從象棋、揭棋到圍棋、五子棋。每個頁面打開就是棋盤，電腦已經準備好，不用註冊就能下。',
  'Pick a game': '選一種棋',
  // ── 2026-12-24 ──
  '@rebirthfox333 explains a whole banqi game against Misty Level 8.':
    '@rebirthfox333 講解一整盤對 Misty 第 8 級的暗棋。',
  'The study goes move by move, and the idea running through it is control of the centre. It was written in Chinese, and the site shows an English translation.':
    '這份研習逐步講解，貫穿全局的思路是控制中心。原文是中文，網站同時提供英文翻譯。',
  // ── 2026-12-22 ──
  'In xiangqi, the side that checks or chases forever loses.':
    '在象棋裡，無休止地將軍或捉子的一方判負。',
  'The WXF rules on perpetual check and chase, in eight examples you can play through, and how they differ from chess.':
    'WXF 關於長將和長捉的規則，用八個可以逐步走一遍的例子講解，以及它們與西洋棋的不同。',
  // ── 2026-12-18 ──
  'How Fan Wang cut our fog bot from 7 GB of memory to under 1 GB.':
    'Fan Wang 如何把我們迷霧機器人的記憶體從 7 GB 降到 1 GB 以下。',
  'Most of the memory our fog bot used held nothing it needed. Three fixes by Fan Wang took its heaviest test game from 7,017 MB to 937 MB, with the same moves.':
    '我們的迷霧機器人用掉的記憶體，大部分存的都是它用不著的東西。Fan Wang 的三項修復把它最吃記憶體的一盤測試對局從 7,017 MB 降到 937 MB，下出的走法完全相同。',
  'Game of the Week #2: Hu Jiayi vs Chen Xinglin.': '每週名局 #2：胡家藝 對 陳幸琳。',
  "From round 3 of the women's section of the 2026 National Xiangqi Individual Championship. The game turned on move 41, when Chen Xinglin played the chariot from c4 to e4 and went from 89% to 15% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.":
    '選自2026年全國象棋個人賽女子組第3輪。第41回合是轉折點：陳幸琳把車從c4走到e4，按皮卡魚的評估，勝率從89%降到15%。研習標出了失誤，並在每一步旁邊給出引擎的變化。',
  // ── 2026-12-16 (flair; Friends and the rivalry page) ── 個性圖示 / 生肖 / 好友 follow the account and Friends catalogs.
  'Pick a flair for your avatar.': '給頭像選一個個性圖示。',
  'Choose one of the twelve zodiac animals, or a piece from your favourite game. It shows beside your name across the site.':
    '可以選十二生肖之一，或者你喜歡的棋類裡的一枚棋子。它會顯示在全站你的名字旁邊。',
  'Choose your flair': '選擇個性圖示',
  'See your record against every friend.': '看看你和每位好友的戰績。',
  'The Friends page shows who you follow, who is online, and how your games against each of them stand. Tap a score for the full head-to-head: the running score, your openings and the top moments.':
    '好友頁面會顯示你關注的玩家、誰在線，以及你和每位好友的對局戰績。點開比分即可查看完整的交手記錄：比分走勢、你們下過的開局和精彩時刻。',
  'Open Friends': '打開好友頁面',
  // ── 2026-12-13 ──
  'Fanfanqi games can be rated.': '翻翻棋對局可以計分了。',
  'Live and by correspondence, in a pool of its own. Pick Rated when you start a game against a signed-in player.':
    '即時對局和通信對局都可以，使用單獨的等級分。與已登入的棋手開局時選擇計分即可。',
  'Go has an analysis board and a board editor.': '圍棋有了分析棋盤和棋盤編輯器。',
  'Save a finished game as a study from its review, with komi and dead stones kept. Every computer level now plays KataGo, and the easier ones play like people of that strength.':
    '在對局復盤裡可以把下完的對局存為研習，貼目和死子都會保留。現在每個等級的機器人都由 KataGo 下棋，較低的等級會像相應水平的人一樣下棋。',
  'Open the Go board': '打開圍棋分析棋盤',
  'Set your own time when you look for an opponent.': '在線找對手時也可以自己設定用時。',
  'Custom clocks now work for games against people online, rated by the length of the clock.':
    '與在線棋手對局現在也能自訂用時，按用時長短計入相應的等級分。',
  // ── 2026-12-11 ── 研习 / 分析棋盘 / 古典 follow the study, analysis and time-class strings.
  'Translate the homepage chat.': '翻譯首頁聊天。',
  'Signed in, you can read messages in your own language and switch back to the original.':
    '登入後，可以用自己的語言閱讀聊天訊息，也可以隨時切換回原文。',
  'Open the chat': '開啟聊天',
  'Turn a finished game into a study in one click.': '一鍵把下完的對局變成研習。',
  'Start a new study or add to one of yours, in six games.':
    '可以新建研習，也可以加入自己已有的研習，支援六種棋。',
  'Analysis boards for Fanfanqi and Three Kingdoms Banqi.': '翻翻棋和三國暗棋有了分析棋盤。',
  'Open the Fanfanqi board': '開啟翻翻棋分析棋盤',
  'Profiles have a new look.': '個人主頁換了新樣子。',
  'Set your own time.': '自己設定用時。',
  'Choose 30 seconds to an hour for casual games against a bot or by invite link. 30+20 is also new, with its own Classical rating.':
    '與機器人或透過邀請連結下休閒對局時，基本用時可以從 30 秒到 1 小時任選。另外新增 30+20 用時，有單獨的古典等級分。',
  // ── Go 9x9 launch ──
  'Go 9x9 is open to everyone.': '9 路圍棋向所有人開放。',
  'Play the computer at eight levels, or play a friend. Games between two signed-in accounts can be rated.':
    '可以與八個等級的機器人對弈，也可以和朋友對弈。雙方都登入帳號時，對局可以選擇計分。',
  'Play Go': '開始下圍棋',
  'Chinese Checkers is open to everyone.': '中國跳棋向所有人開放。',
  'Play the computer at seven levels, or play a friend. Games between two signed-in accounts can be rated.':
    '可以與七個等級的機器人對弈，也可以和朋友對弈。雙方都登入帳號時，對局可以選擇計分。',
  'Play Chinese Checkers': '開始下中國跳棋',
  'Game of the Week #1: Yin Sheng vs Zhang Xuechao.': '每週名局 #1：尹昇 對 張學潮。',
  "From the 2026 National Xiangqi Individual Championship. The game turned on move 48, when Zhang Xuechao played the cannon from b5 to b6 and went from 44% to 9% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.":
    '選自2026年全國象棋個人賽。第48回合是轉折點：按皮卡魚的評估，張學潮這步棋後勝率從44%降到9%。研習標出了失誤，並在每一步旁邊給出引擎的變化。',
  'Open the study': '打開研習',
  // ── 2026-11-26 (Bold set, Green and Pine boards; Fanfanqi review and correspondence; quick chat) ── 黑體 / 淺綠 / 松木 / 象棋棋子樣式 / 棋盤顏色 follow the display settings; Fanfanqi keeps its catalog name; 你好 / 請多指教 / 好棋 / 下得好 / 謝謝 the chat presets.
  'A Bold piece set, and Green and Pine boards.': '新增黑體棋子，以及淺綠和松木棋盤。',
  'Xiangqi has a new piece set, Bold, with heavy plain characters that read at a glance on a small screen. Two boards come with it: Green, a light green board, and Pine, a wood grain board with a frame. Pick them under Xiangqi piece set and Board color in your display settings.':
    '象棋新增一套棋子樣式「黑體」，字體粗重，在小螢幕上也能一眼看清。同時新增兩種棋盤：「淺綠」是淡綠色的棋盤，「松木」是帶邊框的木紋棋盤。在顯示設定的「象棋棋子樣式」和「棋盤顏色」中選擇。',
  'Fanfanqi game review now shows the better move.': '翻翻棋覆盤現在會顯示更好的著法。',
  "In a Fanfanqi game review, Misty's better move is now drawn on the board wherever a move was missed, and named in the advice beside it. You can try your own moves as a branch off the game, as long as they do not flip a piece or capture a face-down one, since what those would reveal is hidden. Grades load sooner, and the board is larger on a desktop.":
    '在翻翻棋對局覆盤中，凡是錯過好棋的地方，棋盤上都會畫出 Misty 給出的更好著法，旁邊的評註也會寫出這步棋。你可以從對局中分出變化，試走自己的著法，只要不翻子、不吃暗子即可，因為這些著法會揭示的內容是隱藏的。評分載入得更快，電腦上的棋盤也更大。',
  'Play Fanfanqi': '下翻翻棋',
  'Play Fanfanqi by correspondence.': '下翻翻棋通信對局。',
  'Fanfanqi now has correspondence games: one, two, three or seven days a move, and we email you when it is your move. Correspondence Fanfanqi games are casual. Sign in to start one or join an open game.':
    '翻翻棋現在可以下通信對局：每步一天、兩天、三天或七天，輪到你走時我們會寄信提醒你。翻翻棋通信對局都是休閒對局。登入後即可發起一盤，或加入一盤公開對局。',
  'Quick chat now reads in your own language.': '快捷聊天現在用你的語言顯示。',
  "The quick chat buttons in a game now send Hi, Good luck, Good game and Thanks. Each one shows in the reader's language, so an English player's Good luck reaches a Chinese reader in Chinese, and the other way round. Anything you type yourself shows as you wrote it.":
    '對局中的快捷聊天按鈕現在發送「你好」「請多指教」「好棋」和「謝謝」。每一句都按讀者的語言顯示：英文玩家發出的 Good luck，中文讀者看到的是「請多指教」，反過來也一樣。你自己輸入的文字按原樣顯示。',
  // ── 2026-11-15 (real-time challenges) ── 好友 / 選擇棋手 / 目前在線 / 即時 follow the play and account catalogs.
  'Challenge someone you follow to a game right now.': '邀請你關注的棋手立即對局。',
  'Open Play, choose Friend, then Pick a player. The list shows the people you follow and the people who follow you, and which of them are online. Your invitation reaches them on whatever page they are on, and they have a minute to accept. Then you are both in the game. Sign in to play. You can turn off incoming invitations in settings.':
    '打開「開始對局」，選擇「好友」，再點「選擇棋手」。列表會顯示你關注的人和關注你的人，以及其中誰目前在線。對方無論在哪個頁面都會收到你的邀請，並有一分鐘時間接受，之後你們就進入同一盤對局。登入後即可對弈。你可以在設定中關閉接收即時對局邀請。',
  'Challenge a player': '挑戰棋手',
  // ── 2026-11-13 (rated correspondence) ──
  'Correspondence games can now be rated.': '通信對局現在可以計分了。',
  'When you start a correspondence game or challenge someone to one, you can choose Rated. Each variant has its own correspondence rating, separate from your live ratings, and it shows on your profile. Games stay casual unless you pick Rated. Engines and other outside help are not allowed in rated games.':
    '發起通信對局或向他人發出通信挑戰時，可以選擇計分。每種棋各有獨立的通信對局等級分，與即時對局的等級分分開計算，並顯示在你的個人資料中。除非你選擇計分，對局預設為休閒。計分對局中不得使用引擎或其他外部協助。',
  'Three Kingdoms Banqi is open to everyone.': '三國暗棋向所有人開放。',
  'Play casual Three Kingdoms Banqi with a friend, find an opponent in the lobby, or play Misty. Flip pieces on a 9x5 board, capture with xiangqi moves, and race to 100 points. All games are unrated.':
    '與朋友休閒對弈，在大廳尋找對手，或挑戰 Misty。在 9×5 棋盤上翻子，按象棋走法吃子，先得 100 分獲勝。所有對局均不計分。',
  'Play Three Kingdoms Banqi': '開始下三國暗棋',
  'Jungle Chess now has seven Misty levels.': '鬥獸棋的 Misty 現在有七個等級。',
  'Misty used to play Jungle Chess at one strength. Levels 1 to 6 are new and easier, Level 7 is the Misty you know, and KataGo still sits above them all. Pick a level on the bot card or when you start a game against the computer.':
    'Misty 以前下鬥獸棋只有一種強度。1 到 6 級是新增的較弱等級，7 級就是你熟悉的 Misty，KataGo 仍然比它們都強。可以在電腦卡片上選擇等級，或在開始人機對局時選擇。',
  'Play Jungle Chess': '下鬥獸棋',
  'Banqi and Flip Jungle now have eight bot levels.': '暗棋和翻翻獸棋的機器人現在都有八個等級。',
  'Each used to have one bot. In both, Levels 1 to 6 are new and easier, Level 7 is the bot you know, and Level 8 is new: a small neural net trained on the engine’s own games. In banqi it beat Level 7 by 219 Elo in a 120-game match; in Flip Jungle it beat the old bot by 139 Elo at equal thinking time.':
    '兩個遊戲原本各只有一個機器人。兩邊的第 1 到第 6 級都是新的、更容易；第 7 級是你熟悉的那個機器人；第 8 級是新的：一個用引擎自己的對局訓練出來的小型神經網路。在暗棋中，它在 120 盤的對抗中比第 7 級高 219 Elo；在翻翻獸棋中，相同思考時間下它比原來的機器人高 139 Elo。',
  '10,000 games played on Mistboard.': 'Mistboard 已下完 10,000 盤棋。',
  'How the first 10,000 games came in, what people played, and who played them. Thank you for playing.':
    '最初的 10,000 盤棋是怎樣累積起來的，大家下了什麼棋，又是哪些人在下。感謝大家來下棋。',
  // ── 2026-11-08 (jieqi perpetual chase) ── 長將 / 長捉 / 半回合 follow the 2026-10-07 entry.
  'Jieqi now judges a perpetual chase.': '揭棋新增長捉判負。',
  'Perpetual check still loses, and now so does a perpetual chase: when a position repeats a third time with no check in the cycle, a player who attacked the same piece on every move loses. This follows the rule of the jqe engine. A game with no capture is now a draw after 40 moves each instead of 60. Games started before the change keep the old rules.':
    '長將仍然判負，現在長捉也判負：同一局面第三次出現且循環中沒有將軍時，每一步都攻擊同一個棋子的一方判負。這條規則與 jqe 引擎的規則相同。雙方各走 40 步沒有吃子即判和，此前為 60 步。規則更新前開始的對局仍按舊規則進行。',
  'Gomoku is open to everyone.': '五子棋向所有人開放。',
  'Play casual freestyle Gomoku on a 15x15 board with dealt openings, challenge a friend to a rated game, or play the Rapfi bot at eight levels. Rated games use 1+1, 3+2 or 5+5 clocks and require both players to sign in.':
    '在 15×15 棋盤上玩休閒自由五子棋，從預設開局開始。可以邀請朋友下一盤計分對局，也可以與八個等級的 Rapfi 機器人對弈。計分對局採用 1+1、3+2 或 5+5 時限，雙方均須登入。',
  'Play Gomoku': '開始下五子棋',
  // ── 2026-11-09 (play Brian by correspondence) ── 通信對局 / 休閒 / 對弈 follow the play catalog's host card.
  'Play a correspondence game against Brian H. Liou, who builds Mistboard.':
    '與 Mistboard 的開發者 Brian H. Liou 下一盤通信對局。',
  'A person, not a bot. Start a casual game from one card on the correspondence page: pick a variant and a side, and each of you has two days per move. Sign in to play.':
    '對手是真人，不是電腦。在通信對局頁面的一張卡片上開始一盤休閒對局：選好變體和執子方，雙方每步各有兩天時間。登入後即可對弈。',
  'Play Brian H. Liou': '與 Brian H. Liou 對弈',
  // ── 2026-11-02 (AB-JChess-20261031) ── 電腦 / 級 follow the 2026-10-22 jqe entry.
  'AB-JChess is the top jieqi bot again.': 'AB-JChess 重新成為最強揭棋電腦。',
  "AB-JChess-20261031, a new release by Huorongrong and Laoxu (Kouza) built on jqe's open-source code, beat jqe 306 games to 227 with 67 draws over 600 games. It now sits one level above jqe, which stays on the ladder.":
    'AB-JChess-20261031 是 Huorongrong 和 Laoxu（Kouza）基於 jqe 開源程式碼推出的新版本。它與 jqe 對弈 600 盤，306 勝、67 和、227 負。它現在排在 jqe 上面一級，jqe 繼續保留。',
  'Play AB-JChess': '與 AB-JChess 對弈',
  'Puzzle Dashboard: your results, your history, and the puzzles you missed.':
    '解題面板上線：成績、紀錄，以及做錯的題。',
  'Sign in and the Puzzle Dashboard shows how many puzzles you played and solved over recent days, and how you performed. Puzzle history lists every attempt, and To replay serves the puzzles you missed again.':
    '登入後，解題面板會顯示你最近幾天練了多少題、解開多少，以及表現如何。解題紀錄列出每一次嘗試，「待重做」會把你做錯的題再出一次。',
  'Open the dashboard': '打開解題面板',
  'Puzzle Storm: as many puzzles as you can in three minutes.':
    '限時解題上線：三分鐘內解盡可能多的題。',
  'Puzzle Storm starts a three-minute clock and serves puzzles one after another. A wrong move costs 10 seconds, and a run of correct solves wins time back. When the clock runs out, you can go back through every puzzle in the run.':
    '限時解題開始後計時三分鐘，題目一道接一道。走錯一步扣 10 秒，連續解對可以加回時間。時間用完後，可以回看這一輪的每一道題。',
  'Play Puzzle Storm': '開始限時解題',
  'Choose a puzzle difficulty, and see your puzzle rating over time.':
    '象棋題可以選難度，個人資料顯示解題評分走勢。',
  'Pick a difficulty from Easiest to Hardest on the puzzle page, and it is remembered between visits. Your profile now charts your puzzle rating, one point per day, and lists each day you did puzzles in Activity. After a puzzle you can also report a problem with it.':
    '在題目頁可以從「最簡單」到「最難」選擇難度，下次造訪會記住。你的個人資料現在會畫出解題評分，每天一個點，並在動態中列出每個做題的日子。做完一道題後，也可以回報這道題的問題。',
  'Open puzzles': '去做題',
  'Puzzle Streak, and puzzles by theme.': '連續解題上線，還可以按主題練題。',
  'Puzzle Streak serves puzzles that get harder as you go, with no clock and one skip, and one wrong move ends the run. The new themes page lets you train one theme at a time, such as a single mate pattern. Each puzzle now plays in the moves of the game it came from before you start.':
    '連續解題會出越來越難的題目，不計時，可跳過一次，走錯一步即結束。新的題目主題頁可以一次只練一個主題，例如某一種殺法。每道題開始前，會先播放它所出自的那盤對局的著法。',
  'Start a streak': '開始連續解題',
  '3D pieces, and banqi tiles that turn over.': '立體棋子上線，暗棋翻開時會翻面。',
  'Xiangqi, jieqi, banqi and Flip Jungle pieces can now stand in 3D: pick 3D under Pieces in the board settings. A banqi tile turns over when it is revealed, and stepping through a finished game glides each move into place.':
    '象棋、揭棋、暗棋和翻翻獸棋的棋子現在可以顯示為立體：在棋盤設定的「棋子」中選擇「立體」。暗棋的棋子翻開時會翻面；逐步回看已結束的對局時，每一步都會滑到位。',
  // ── 2026-10-23 (batch 4 manuals) ── 書名沿用研究頁的中文名。
  'The classical opening manuals are online.': '經典布局古譜已上線。',
  "The Plum Blossom Manual and six books in its family, the Eighteen Variations of the Golden Roc, Unrivaled Since Leaving the Cave, the handicap games of Secret in the Tangerine, and the two games in the Forest of Affairs, usually counted as the oldest recorded xiangqi games, join the shelf. Two hundred and thirty-five full games from the opening position, each labelled with the book's own opening name. Positions come from dpxq.com and are credited on every chapter.":
    '《梅花譜》及其同系六部（《梅花泉》、《崇本堂梅花譜》、《梅花變法譜》、《吳氏梅花譜》、《無雙品梅花譜》、《反梅花譜》），《金鵬十八變》，《自出洞來無敵手》，《橘中秘》的讓子局，以及《事林廣記》中一般認為是現存最早象棋棋譜的兩局，一同上架。新增二百三十五局全局，均從開局走起，每局標註書中原有的佈局名稱。棋譜來源為 dpxq.com，每局均註明出處。',
  // ── 2026-10-30 (banqi chariot endgame article) ── 殘局庫 follows analysis.tablebase.title; a move is 步 as in banqi-perpetual-chase.
  'A solved banqi endgame: chariot and horse against chariot, horse and soldier.':
    '一個已解的暗棋殘局：車馬對車馬卒。',
  'A Mistboard player told us our 40-move draw rule was too short for the endings where three pieces beat two. We solved one with a tablebase: red wins in 67 moves, but nothing is captured until move 44. Step through the win with every legal move’s result under the board, and play any of them yourself.':
    '一位 Mistboard 棋手告訴我們，在三子勝兩子的殘局裡，我們原來的 40 步和棋規則太短。我們用殘局庫解出了其中一個：紅方 67 步取勝，但直到第 44 步才有子被吃。文章逐步演示這盤勝局，棋盤下方列出每一步合法著法的結果，你也可以自己走其中任何一步。',
  // ── 2026-10-27 (shortest xiangqi stalemate article) ── 困斃 and 半回合 follow the article (and longest-forced-mates-xiangqi).
  'The shortest xiangqi stalemate we know: 21 plies.': '我們所知最短的象棋困斃：21 個半回合。',
  'In xiangqi a side with no legal move loses. The shortest stalemate we know leaves Black with eight pieces and nothing to play after Red’s 11th move. No stalemate is possible in under 9 plies, so 9 to 20 is open.':
    '在象棋裡，無著可走的一方判負。我們所知最短的困斃裡，紅方走完第 11 步後，黑方還有八個子，卻一步棋也走不了。少於 9 個半回合不可能形成困斃，所以 9 到 20 個半回合仍無定論。',
  // ── 2026-10-27 (jqe article) ── 神經網路 / 車 follow the jqe article.
  'jqe against AB-JChess: the 300-game match.': 'jqe 對 AB-JChess：300 盤比賽。',
  'jqe won 171 games to 114 with a network about 90 times smaller. The write-up shows the games where the two engines disagreed about who was winning, and why AB-JChess lost a chariot in game 152.':
    'jqe 以 171 勝對 114 負擊敗 AB-JChess，神經網路卻小了約 90 倍。文章展示兩個引擎對誰佔優判斷相反的幾盤棋，以及 AB-JChess 為什麼在第 152 盤丟了一個車。',
  // ── 2026-10-22 (jqe) ── 電腦 / 級 / 研究 follow the AB-JChess entry and the longest-forced-mates entry.
  // ── 2026-10-25 ── 面子 / 將眼 follow live.xmj.set and live.xmj.pair.
  'Xiangqi Mahjong has launched.': '象棋麻將上線了。',
  'A folk game from Taiwan that plays one xiangqi set as mahjong tiles. Draw and discard until you hold five tiles that make one set of three and a pair. Play Misty, a friend or the lobby at anything from 1+1 to 10+5; a rated game counts the whole six-hand match. The rules page draws every winning hand.':
    '一種來自台灣的民間玩法，把一副象棋當作麻將牌來打。摸牌、打牌，湊齊五張牌，組成一個面子和一個將眼就胡了。可以和 Misty 對局、邀請朋友、在大廳下 1+1 到 10+5 的對局；積分對局按整場六手牌計算。規則頁畫出了每一種胡牌牌型。',
  'Meet jqe, the new top jieqi bot.': '認識 jqe：新的最強揭棋電腦。',
  'jqe is an open-source jieqi engine by Devin O’Keefe. Over 300 games against AB-JChess, the top bot until today, it won 171, drew 15 and lost 114. It now sits one level above AB-JChess, which stays on the ladder. Every game of the match is in a study.':
    'jqe 是 Devin O’Keefe 開發的開源揭棋引擎。它與此前的最強電腦 AB-JChess 對弈 300 盤，171 勝、15 和、114 負。它現在排在 AB-JChess 上面一級，AB-JChess 繼續保留。整場比賽的每一盤棋都收在一個研習裡。',
  'Play jqe': '與 jqe 對弈',
  // ── 2026-10-17 (phone redesign) ── 選單 / 開始對局 follow shell nav.menu and play setup.startGame.
  'Meet General Blunder, a xiangqi bot that tries to lose.':
    '認識 General Blunder：一個想輸棋的象棋機器人。',
  'General Blunder is a strong engine playing backwards: it checks every move and plays the one that is worst for itself. Most turns a checkmate or a free piece is waiting for you, so it is a good first opponent and a fast way to practise spotting mates. Can you find them all?':
    'General Blunder 是一個反著下的強引擎：它檢查每一步棋，然後走對自己最差的那一步。大多數回合都有一步將殺或一個白送的棋子等著你，所以它很適合做你的第一個對手，也能讓你快速練習找殺。你能全部找到嗎？',
  'Play General Blunder': '與 General Blunder 對弈',
  'Mistboard is rebuilt for phones.': 'Mistboard 為手機重新設計。',
  "On a phone the site now has a one-row header and a full-screen menu with every page grouped by section. Home opens on the live board and Play, game setup slides up as a sheet with Start game always in reach, and the footer's links live in the menu. A game now fits one screen with no scrolling: the board, both clocks, the moves and the action bar stay in view, and game info and chat open from the menu in the bar. On a computer nothing changes.":
    '在手機上，網站頂部現在只佔一行，選單全螢幕打開，所有頁面按欄目分組。首頁先顯示正在進行的棋盤和下棋入口，對局設定從底部滑出，「開始對局」始終在手邊，頁尾的連結都移進了選單。對局現在一屏裝下，不用捲動：棋盤、雙方的鐘、著法和操作列都在視野內，對局資訊和聊天從操作列的選單打開。電腦上的樣子不變。',
  // ── 2026-10-13 (Fortress and Atomic on hold) ── 堡壘象棋 / 原子象棋 / 瘋狂屋象棋 / 打入 follow the launch entries.
  'Fortress and Atomic Xiangqi are back on the drawing board.': '堡壘象棋和原子象棋回到設計階段。',
  'Both are on hold while we redesign them: no new games, but finished games still replay and the rules pages stay up. Fortress needs a smaller xiangqi that keeps the feel of the full game without drops taking over. Atomic needs a cannon that follows the same rule as every other piece. Until then, drops live in Crazyhouse Xiangqi.':
    '兩者都已暫停，等待重新設計：不能開新對局，但已完成的對局仍可回放，規則頁面也保留。堡壘象棋需要做成一種更小、但仍有完整象棋手感的象棋，並且不讓打入主導一切。原子象棋需要一門和其他棋子遵守同一條規則的炮。在那之前，打入可以在瘋狂屋象棋裡下。',
  // ── 2026-10-11 (player photos) ── 永樂象棋棋譜網 is the archive's own name for itself (the owner's wording, 2026-10-11).
  'Pro player pages now have photos.': '職業棋手頁面現在有照片了。',
  "Seventy-five of the pro players we follow now have a portrait on their page, from the xiangqiqipu.com archive, which gave us permission to use them; each photo links back to that player's page there. Every player page also has their games, results by event, openings and official CXA rating.":
    '我們關注的職業棋手中，有 75 位的頁面現在有了照片，來自永樂象棋棋譜網（xiangqiqipu.com），已獲該站授權使用；每張照片都連結到該站這位棋手的頁面。每個棋手頁面還有他們的對局、各項賽事成績、開局和中國象協官方等級分。',
  'Browse the pro players': '瀏覽職業棋手',
  // ── 2026-10-11 (jieqi puzzle search) ── 暗子 / 翻子 / 題目 follow the jieqi-puzzle-search article text.
  'Looking for jieqi puzzles: what 50 games turned up.': '在揭棋裡找題目：50 盤對局找到了什麼。',
  'We scored 2,939 positions from 50 jieqi games, looking for puzzles. Four passed the rules our xiangqi puzzles go through, and none of them turns on a face-down piece: the hidden-piece answers were bets, or moves the tile hardly touched. Where skill does show is in timing a capture a face-down piece can make whatever it turns out to be. Every example is on a board you can step through.':
    '我們給 50 盤揭棋對局中的 2,939 個局面評分，尋找題目。有四個局面通過了我們象棋題目要過的規則，沒有一個取決於暗子：取決於暗子的答案，要麼是賭博，要麼是暗子幾乎無關的著法。實力真正體現的地方，是一枚暗子無論翻出什麼都能完成的吃子，何時去吃。每個例子都在可以逐著演示的棋盤上。',
  // ── 2026-10-15 (piece look) ── 國際 / 国际 follow prefs.xqPieceSet.international.
  'A new look for the International pieces.': '國際棋子換了新樣子。',
  'The International set is redrawn: one dark ring on both sides, larger pieces, and rounded squares on the Square grid board. On the Square grid, the last move now lights the square the piece left and rings the piece that moved. Change the set or the board in your display settings.':
    '國際棋子重新繪製：雙方都用同一道深色外圈，棋子更大，在方格棋盤上是圓角方塊。在方格棋盤上，上一步現在會點亮棋子離開的格子，並給走動的棋子加一道外圈。可以在顯示設定中更換棋子或棋盤。',
  'Play xiangqi': '下象棋',
  // ── 2026-10-14 (banqi reveal odds) ── 暗子 / 暗子概率 follow the banqi room's own strings.
  'Banqi now shows reveal odds.': '暗棋現在顯示暗子機率。',
  'The face-down tally under a banqi board now gives the chance of each piece turning up on the next flip, counted only from what both players can already see. It is on for both players and spectators, rated games included. Banqi boards also show coordinates when Board coordinates is on in your display settings, and a finished room keeps the tally of what stayed face-down.':
    '暗棋棋盤下方的暗子統計，現在會給出下一次翻開時每種棋子出現的機率，只根據雙方都已看得到的資訊計算。雙方棋手和觀戰者都能看到，等級分對局也包括在內。在顯示設定中打開「棋盤座標」後，暗棋棋盤也會顯示座標；對局結束後，房間會保留最後仍是暗子的統計。',
  'Play banqi': '下暗棋',
  // ── 2026-10-12 (banqi perpetual chase article) ── 長捉 / 重複局面 follow the banqi-perpetual-chase article.
  'Why banqi needs a perpetual chase rule, shown with real games.':
    '暗棋為什麼需要長捉規則，用真實對局說明。',
  'In banqi a chased piece often has only one safe square, so the chaser could force a draw by repetition. The article plays through the Mistboard games where that happened, compares what tournament rules and the popular apps do, and sets out our rule in full for anyone implementing it.':
    '暗棋裡被捉的子常常只有一個安全的格子，所以捉的一方可以靠重複局面逼和。這篇文章逐步重放 Mistboard 上發生過這種事的對局，比較比賽規則和常見應用的做法，並為要實作這條規則的人完整列出我們的規則。',
  // ── 2026-10-09 (banqi chase rule) ── 長捉 / 翻子 / 三次重複 follow the banqi rules article.
  'Banqi: a chase can no longer force a repetition draw.': '暗棋：長捉不能再逼成重複和棋。',
  'In banqi a player could chase the same piece back and forth until the position came up three times and the game was drawn. Now a chasing move may not make a position appear for the third time, so the chasing side has to play something else, and a repetition caused by a chase is never a draw. A chase that drives a piece onto new squares is not affected. Games started before the change keep the old rules.':
    '以前在暗棋裡，一方可以來回捉同一枚棋子，直到同一局面出現三次而判和。現在捉子不能讓同一局面第三次出現，捉子的一方必須改走別的著法，由捉子造成的重複局面也一律不判和。把對方棋子趕到新位置的捉子不受影響。規則更新前開始的對局仍按舊規則進行。',
  // ── 2026-10-09 (longest forced mates) ── 困斃 / 半回合 / 研究 follow the longest-forced-mates-xiangqi article text.
  'The longest forced mates in xiangqi, played out move by move.': '象棋最長的必勝殺局，逐著演示。',
  'A horse and a soldier against a general with both advisors and both elephants takes 65 moves to mate with best play on both sides, the longest of seven records pulled from xiangqi endgame tablebases. Every line is a chapter in a study you can step through, and five of the seven end with the loser having no legal move rather than in checkmate.':
    '馬兵對士象全，雙方都走最佳著法，要65回合才能成殺，這是從象棋殘局庫中找出的七項紀錄裡最長的一項。每一條著法都是研習中可以逐著演示的一章，七局中有五局以負方無著可走（困斃）告終，而不是將死。',
  // ── 2026-10-10 (batch 3 manuals) ── 書名沿用研究頁的中文名。
  'Secrets of Strategy and the Dream of Divine Strategy are online.':
    '《韜略元機》與《夢入神機》已上線。',
  "Secrets of Strategy, a Qing manual in two volumes (159 full games and 176 compositions), and the Dream of Divine Strategy, a Ming book usually counted among the earliest xiangqi manuals that survive, join the shelf with three smaller collections of folk endgames (the Lakeshore Collection, the Plantain and Bamboo Studio Manual, and Masterpieces from the Plantain Window, 1879) and the endgame half of Secret in the Tangerine (1632). Six hundred and eighty-two more problems and games, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every chapter.":
    '清代的《韜略元機》分兩卷（一百五十九局全局與一百七十六局殘局），明代的《夢入神機》一般認為是現存最早的象棋古譜之一，二者一同上架；同時上線的還有三部江湖殘局集《湖涯集》、《蕉竹齋象棋譜》、《蕉窗逸品》（1879 年），以及《橘中秘》（1632 年）的殘局部分。新增六百八十二局，每局獨立成章，以書中著法作為主變，英文局名旁保留原標題。棋譜來源為 dpxq.com，每局均註明出處。',
  // ── 2026-10-08 (xiangqi endgames guide) ── 例勝 / 巧勝 / 例和 / 雲庫 / 和電腦下 follow the xiangqi-endgames article text.
  'Xiangqi basic endgames: which material wins, which draws, and 46 to practice.':
    '象棋基本殘局：哪些子力能贏，哪些只能和，46局可練習。',
  'A reference table of 35 common xiangqi endgames, graded the way Chinese endgame manuals grade them, from certain win to certain draw, each checked against the chessdb.cn cloud database and shown on its own small board. The Practice page now has 46 endgames to play out against the computer, sorted by piece, wins first, then draws to hold, and the tablebase tells you when a move throws the result away. You can also set up any position in the board editor and play it out from there.':
    '35個常見象棋殘局的勝和表，按中國殘局書的分法從必勝到必和分級，每一個都經雲庫 chessdb.cn 核對，並配有小棋圖。練習頁現有46個殘局可以和電腦下，按子力分類，先練勝局，再練守和；走錯一步把結果走丟時，殘局庫會告訴你。也可以在棋盤編輯器裡擺出任意局面，從那裡開始下。',
  // ── 2026-10-08 (jieqi reveal odds) ── 暗子 / 翻子 / 被吃的子 follow the jieqi rules article.
  'Jieqi games now show what your face-down pieces could be.':
    '揭棋對局現在顯示你的暗子可能是什麼。',
  "In a live jieqi game, a row beside each side's captured pieces now lists what that side's face-down pieces could still turn out to be, with how many of each remain and the chance of each. It counts only what the rules already show, so it is on for both players and spectators, rated games included.":
    '在揭棋即時對局中，雙方被吃棋子旁邊新增一行，列出這一方的暗子還可能翻出什麼子、每種還剩幾枚以及各自的機率。它只統計規則已經公開的資訊，所以對雙方棋手和觀眾都開啟，等級分對局也一樣。',
  'Play jieqi': '下揭棋',
  // ── 2026-10-07 (jieqi luck die) ── 翻子 / 暗子 / 評註 follow the review luck card and the jieqi rules article.
  'Jieqi review now marks the luck of every reveal with a die.':
    '揭棋覆盤現在用骰子標出每次翻子的運氣。',
  'In a jieqi game review, every reveal and every capture of a face-down piece now has a die on the board: teal when the draw helped, violet when it hurt, and more pips for a bigger swing. Hover or tap the piece to see what it was, how likely it was, and what it could have been. The move marks on a capture of a face-down piece now judge what the capturer could know, not what the piece turned out to be.':
    '在揭棋對局覆盤中，每次翻子和每次吃掉暗子，棋盤上都會出現一個骰子：青綠色表示運氣幫了忙，紫色表示運氣不好，點數越多，勝率變化越大。懸停或點按棋子，可以看到它是什麼子、它出現的機率，以及它本來可能是什麼子。吃暗子的著法評註現在按吃子一方當時能知道的資訊來判斷，而不是按那枚子最後翻出來是什麼。',
  // ── 2026-10-07 (jieqi repetition) ── 長將 / 半回合 / 重複局面 follow the jieqi rules article.
  'Jieqi now has a repetition rule: perpetual check loses.': '揭棋新增重複局面規則：長將判負。',
  'Jieqi used to draw only after 120 plies without a capture, so a losing player could check forever and wait. Now the third repetition of a position ends the game. A player who gave check on every move of the cycle loses, as in xiangqi; any other repetition is a draw. Games started before the change keep the old rules.':
    '以前揭棋只有連續 120 個半回合沒有吃子才自動判和，輸棋的一方可以一直將軍拖到和棋。現在同一局面第三次出現時對局結束。在重複循環中每一步都將軍的一方判負，與象棋相同；其他重複局面判和。規則更新前開始的對局仍按舊規則進行。',
  // ── 2026-10-06 (master-game charts; Tony Fung; jieqi correspondence) ── 優勢圖 / 評註 / 準確率 / 研習 /
  // 直播檔案 / 揭棋通信對局 follow the review catalog, nav, the tony-fung-ga-zen article and the retired homepage card.
  "Master games now show the engine's advantage chart.": '大師對局現在顯示引擎的優勢圖。',
  "Game chapters in Mistboard's own xiangqi studies now open with the advantage chart, the move marks and accuracy, as in a game review. Chapters set up from a position, such as compositions, have no chart. On the player pages, a board whose game is in the broadcast archive has the chart under it: click it to jump to any move, or hide it from the board menu.":
    'Mistboard 自己的象棋研習中，對局章節現在一打開就顯示優勢圖、著法評註和準確率，和對局覆盤一樣。從擺好的局面開始的章節（例如排局）沒有優勢圖。在棋手頁面上，如果棋盤上的對局在直播檔案裡，棋盤下方會顯示它的優勢圖：點擊優勢圖可以跳到任意一步，也可以在棋盤選單裡隱藏它。',
  'See the Cao Yanlei page': '查看曹岩磊的頁面',
  'The fog bots go offline on December 8.': '迷霧機器人將於 12 月 8 日下線。',
  "Misty, the bot for Fog Chess and Fog Xiangqi, stops playing on December 8, 2026. Games against a friend, both rules pages and every finished game stay. Beat Misty while signed in before then and that game's legacy badge stays on your profile. The article explains why the bots cost too much to run and what it would take to bring them back.":
    '迷霧西洋棋和迷霧象棋的機器人 Misty 將於 2026 年 12 月 8 日停止對局。和朋友對局、兩個規則頁面以及所有已完成的對局都會保留。在此之前登入並戰勝 Misty，該局的留名徽章會一直留在你的個人頁面上。文章說明了這些機器人為什麼運行成本太高，以及要讓它們回來需要什麼。',
  'The fog bots are staying.': '迷霧機器人會留下來。',
  'Misty keeps playing Fog Chess and Fog Xiangqi after December 8. She now sleeps when nobody is playing, so a game started after a quiet spell takes about ten seconds before her first move.':
    '12 月 8 日之後，Misty 會繼續下迷霧西洋棋和迷霧象棋。現在沒人下棋時它會休眠，所以在一段閒置之後開始的對局，它要等大約十秒才走出第一步。',
  'A guide to playing xiangqi free on Mistboard.': '在 Mistboard 免費下象棋的指南。',
  'Analyze any position with Pikafish in your browser, get your games reviewed, and play people or 10 bots. The guide walks through each part, and no account is needed to play.':
    '在瀏覽器裡用皮卡魚分析任意局面，為你的對局覆盤，和真人或 10 個機器人對弈。指南逐一介紹，下棋無需註冊帳號。',
  'Is Jungle a draw? Help pick the rule.': '鬥獸棋是和棋嗎？來一起選規則。',
  'People have drawn KataGo, the strongest Jungle Chess bot we know of, 19 times in 121 games. The article shows how those draws happened and sets out four rules we could play by.':
    '人類和我們所知最強的鬥獸棋機器人 KataGo 下了 121 局，其中 19 局是和棋。文章講述這些和棋是怎麼來的，並列出四種可以採用的規則。',
  'How the 2026 Taiwan Xiangqi Championship was won.': '2026 台灣象棋棋王賽：冠軍是怎樣決出的。',
  "The final went to a sixth game after five draws, and Chen Kuo Hsin beat Zhuang Wen-ru for the title. The article goes through the moves that decided it, and a study holds all six games with the engine's lines.":
    '決賽五局和棋，下到第六局，陳國興戰勝莊文濡奪冠。文章講解決定勝負的著法，研究收錄全部六局和引擎給出的變化。',
  'How Meng Fanrui won the 2026 national title.': '孟繁睿如何奪得 2026 年全國象棋個人賽冠軍。',
  "Meng Fanrui, 18, won China's national individual championship on 29 November. Twice he lost the first game of a match and had to win the next. The article goes through his five matches, and a study holds all 17 knockout games with the engine's lines.":
    '18 歲的孟繁睿 11 月 29 日奪得全國象棋個人賽冠軍。他兩次輸掉一輪的首盤，下一盤不贏就要出局。文章講述他的五輪比賽，研習收錄全部 17 盤淘汰賽對局和引擎給出的變化。',
  'A player page for Meng Fanrui.': '孟繁睿有了自己的棋手頁面。',
  "The men's 2025 Chinese Xiangqi Association champion, who won the year-end final in a rapid playoff and finished the year first on the points list. The page replays three of his 2026 wins, with the engine's best lines branching off the game at each turning point, in English and Chinese.":
    '2025 年中國象棋協會男子冠軍，在年終總決賽決賽中通過快棋加賽奪冠，並以積分榜第一結束全年。頁面復盤他 2026 年的三盤勝局，每個轉折點都從實戰分出引擎的最佳變化，提供英文和中文版。',
  'A player page for Zuo Wenjing.': '左文静有了自己的棋手頁面。',
  "The 2022 women's world champion, and a double gold medallist at the 2023 Asian Games. The page follows her title run in Kuching and her 2026 season, with five of her games on the board, in English and Chinese. All 32 of her games are in a study with the engine's judgments and lines.":
    '2022 年女子世錦賽冠軍，2023 年亞運會兩枚金牌得主。頁面講述她在古晉的奪冠歷程和 2026 賽季，棋盤上有她的五盤對局，提供英文和中文版。她的全部 32 盤對局都收在一個研習裡，附引擎的判斷和變化。',
  'A player page for Tony Fung.': '馮家俊有了自己的棋手頁面。',
  "Hong Kong's 2022 world championship finalist, who scored nine points from ten in this year's qualifier for China's top league. The page follows his last fourteen months and his run to the 2022 final in Kuching, with five of his games on the board, in English and Chinese. All 47 of his games are in a study with the engine's judgments and lines.":
    '打進 2022 年世錦賽決賽的香港棋手，今年象甲預選賽十分拿下九分。頁面講述他最近十四個月的比賽和 2022 年在古晉打進決賽的經歷，棋盤上有他的五盤對局，提供英文和中文版。他的全部 47 盤對局都收在一個研習裡，附引擎的判斷和變化。',
  'Play jieqi by correspondence, one move a day.': '下揭棋通信對局，每天走一步。',
  'The homepage has a new Jieqi by correspondence button. You get a day for each move, and if you are away, we email you when it is your move. It needs an account, and a guest who signs up from the button needs no second click: you join the oldest open game, or yours is posted for the next player who presses it.':
    '首頁新增了「揭棋通信對局」按鈕。每一步有一天時間；如果你不在網站上，輪到你走時我們會寄信提醒你。這需要一個帳號，訪客從這個按鈕註冊後不必再點一次：你會加入最早的一盤公開對局，或者系統替你發出一盤，等下一位按下按鈕的玩家接受。',
  'Play by correspondence': '下通信對局',
  // ── 2026-10-06 (solver audit) ── 排局 / 連將殺 / 雙解 / 錯譜 follow the solver-audit article.
  'Forty-five of 172 classical xiangqi problems have only one solution.':
    '172局古典象棋排局中，只有45局的解法是唯一的。',
  'An exhaustive solver went through every short continuous-check composition in a Ming manual, a Qing manual and a modern collection, asking whether the printed solution is the only one. Most of the rest have a second winning line somewhere in the tree, and nine records in the wider corpus are refuted inside their own printed solution. Every finding replays in a study.':
    '我們用窮盡求解器檢驗了一部明代古譜、一部清代古譜和一部現代集子中每一局較短的連將殺排局，問的是書中所印的解法是否唯一。其餘的大多在變化樹的某處有第二種取勝續著；在更大的語料庫中，還有九局棋譜在書中自己的著法之內就被駁倒。每一項發現都可以在研習裡逐著演示。',
  // ── 2026-10-03 (KataGo) ── 電腦 / 鬥獸棋 follow the katago-jungle article.
  'KataGo is the new top Jungle Chess bot.': 'KataGo 成為新的最強鬥獸棋電腦。',
  "hzyhhzy's KataGomo, built on KataGo with Kouza's Dandelion 4 network, learned Jungle Chess by playing itself and now sits above Misty. It beat Misty 82 to 0 in 200 games, with 118 draws. Misty stays the default; KataGo is the stronger pick.":
    'hzyhhzy 的 KataGomo 以 KataGo 為基礎，使用 Kouza 的 Dandelion 4 神經網路，靠自我對弈學會了鬥獸棋，現在排在 Misty 之上。它在 200 盤中以 82 比 0 戰勝 Misty，另有 118 盤和棋。Misty 仍是預設對手；想要更強的對手就選 KataGo。',
  // ── 2026-10-02 (rated on every game; homepage play panel) ── 計分 / 尋找對手 / 休閒 / 通信 / 再來一局 / 與真人對弈 follow the play catalog.
  'Every game on Mistboard can now be played rated.': 'Mistboard 上的每種棋現在都可以下計分對局。',
  'Sign in and use Find opponent. A rated game between two signed-in players now counts in every variant: xiangqi, jieqi, Banqi, Jungle, Flip Jungle, and Duck, Fog, Fortress and Atomic Xiangqi. Games against a friend or a bot stay casual.':
    '登入後使用「尋找對手」。兩位已登入玩家之間的計分對局現在在所有變體中都會計分：象棋、揭棋、暗棋、鬥獸棋、翻翻獸棋，以及鴨子象棋、迷霧象棋、堡壘象棋和原子象棋。與好友或機器人的對局仍為休閒對局。',
  'Find an opponent': '尋找對手',
  'The homepage starts a game in one click.': '在首頁一鍵開始對局。',
  "Pick a game, set the bot's level and clock, and press Play. Each row remembers your last pick, and Play again reruns your last game. The Play a person tab shows anyone waiting and every open correspondence game, with a casual or rated switch.":
    '選擇棋種，設定機器人的級別和用時，然後點擊開始。每一列都會記住你上次的選擇，「再來一局」會重開你的上一盤。「與真人對弈」分頁顯示正在等待的玩家和所有公開的通信對局，並可切換休閒或計分。',
  // ── 2026-10-02 (game data downloads) ── 對局資料 follows data.heading; 暗棋 / 翻翻獸棋 follow variant names.
  'Games played on Mistboard are now free to download.':
    '現在可以免費下載在 Mistboard 上下過的棋局。',
  'The new game data page has a file for each variant and month since June, about 1,100 games so far, free to use under CC BY 4.0. Jieqi, Banqi and Flip Jungle files record what each flipped piece turned out to be, so every game replays from the file alone. Game search now covers every variant too.':
    '新的對局資料頁按變體和月份提供檔案，從 6 月開始，目前約 1,100 盤，依 CC BY 4.0 免費使用。揭棋、暗棋和翻翻獸棋的檔案記錄了每個翻開的棋子是什麼，所以每盤棋只靠檔案就能完整覆盤。對局搜尋現在也涵蓋所有變體。',
  'See the files': '查看檔案',
  // ── 2026-10-02 (AB-JChess) ── 電腦 / 級 / 暗子 follow the ab-jchess article.
  'AB-JChess is the new top jieqi bot.': 'AB-JChess 成為新的最強揭棋電腦。',
  'An open-source jieqi engine by Huorongrong and Laoxu (Kouza), with its own neural network, now sits above Pikafish Level 8. It beat full-strength Pikafish 248 to 136 in 400 games. The post shows where the difference is, in the positions people beat Pikafish in.':
    '一個由 Huorongrong 和 Laoxu（Kouza）開發、自帶神經網路的開源揭棋引擎，現在排在皮卡魚第 8 級之上。它在 400 盤中以 248 比 136 戰勝全力的皮卡魚。文章用棋友擊敗皮卡魚的那些局面，說明差別在哪裡。',
  // ── 2026-10-01 (jieqi bot levels) ── 電腦 / 級 / 回合 follow the jieqi-bot-wins article.
  'Jieqi now has eight bot levels.': '揭棋電腦現在有八個級別。',
  'Until now every jieqi game against the computer was against Pikafish at full strength, and since August 23 people have beaten it 14 times in 596 games. Levels 1 to 7 are new and easier; Level 8 is the bot you know. The post walks through how the 14 were won, each game opening at the moment it turned.':
    '以前在這裡和電腦下揭棋，對手一直是全力的皮卡魚；8 月 23 日以來，棋友們在 596 盤中贏了它 14 盤。第 1 到第 7 級是新增的、更容易的級別，第 8 級就是大家熟悉的那個電腦。文章逐一講解這 14 盤是怎麼贏的，每盤都從轉折的那一刻開始。',
  // ── 2026-09-30 (1,000 games) ── 揭棋 follows variant.jieqi.name.
  '1,000 games played on Mistboard.': 'Mistboard 上已經下完了 1,000 盤棋。',
  'Since June 1, people have finished 1,000 games here, nearly 800 of them in September, and jieqi leads by far. Thank you for playing, for the bug reports, and for supporting the site. Ideas go on the forum; anything private goes through the Contact page.':
    '從 6 月 1 日開始計數，這裡已經下完了 1,000 盤棋，其中近 800 盤是在 9 月下的，揭棋遙遙領先。感謝大家來下棋、回報問題、支持網站。想法可以發到論壇；私人的事情請透過聯絡頁面告訴我們。',
  'Read the post': '閱讀全文',
  // ── 2026-09-25/26 (broadcasts, pro player pages, rules for chess players, Jungle board,
  // decisive-moment lessons) ── 直播 / 职业棋手 / 棋盘 / 研习 follow nav.* and prefs.board.
  "Guess the move where this year's professional games turned.": '在今年職業對局的轉折點上猜著法。',
  'A new study of short lessons from the 2026 Chinese professional events. Each one opens on the move before the game turned, with both players named at the board: find a better move than the one played, and the reply is played for you. A wrong guess just takes another try, no button, and the hint names the piece to move.':
    '一個新的研習，由 2026 年中國職業賽事中的短課組成。每一課從對局轉折前的那一步開始，棋盤上下標出雙方棋手：找出一步比實戰更好的著法，對方的應著會自動走出。猜錯了直接再走一步就行，不用點按鈕；提示會告訴你該動哪個棋子。',
  'Try the lessons': '試試這些課',
  'Follow the Chinese professional events in English.': '用英文關注中國象棋職業賽事。',
  "Broadcasts follows this year's Chinese professional xiangqi events round by round: event pages with standings (team leagues show their matches and table), a calendar of what is coming, and every finished game reviewed by the engine, with the advantage chart and the move marks. Games download as PGN, a link can open on a single move, and any game embeds on your own page. The Asian Individual Championship, October 2 to 8, already has its pages.":
    '直播版塊逐輪跟進今年的中國象棋職業賽事：每個賽事有自己的頁面和積分表（團體聯賽按場次顯示，並附聯賽積分榜），賽程列出接下來的比賽，每一盤下完的對局都由引擎覆盤，帶優勢曲線和著法評註。對局可以下載為 PGN，連結可以直接打開到某一步，任何一盤棋都能嵌入你自己的網頁。10 月 2 日至 8 日的亞洲個人錦標賽已經有了頁面。',
  'Open Broadcasts': '打開直播',
  'A page for every Chinese professional player.': '每一位中國象棋職業棋手都有了自己的頁面。',
  "Every player on the Chinese Xiangqi Association's lists now has a page: record by colour, head to head, openings named in English, and rating history since 2019. Titles (GM, IM, FM, NM) come from the CXA's grade lists and the WXF's international titles, each with its source. Pro teams rank by their top five players.":
    '中國象棋協會名單上的每一位棋手現在都有頁面：執紅執黑的戰績、交手記錄、以英文命名的開局，以及 2019 年以來的等級分走勢。稱號（特級大師、大師等）來自中國象棋協會的等級稱號名單和世界象棋聯合會的國際稱號，每一項都註明出處。職業隊伍按隊中前五名棋手排名。',
  'Find a player': '查找棋手',
  'The xiangqi rules, rewritten for chess players.': '象棋規則頁為西洋棋玩家重寫。',
  'The rules page now starts from what a chess player already knows: the six rules that catch you out, the setup, repetition as the site scores it (perpetual check loses), common mistakes, the three notations and a first opening. A famous game plays out in the page.':
    '規則頁現在從西洋棋玩家已經懂的東西講起：最容易讓人出錯的六條規則、開局擺法、本站如何判定重複局面（長將判負）、常見錯誤、三種記譜法，以及第一套開局。頁面裡還能直接看一盤名局。',
  'Read the rules': '閱讀規則',
  'A Jungle board, and animal pieces without the disc.':
    '新的「叢林」棋盤，以及不帶底盤的動物棋子。',
  'Xiangqi has a new board under Board: the square grid on a green lawn, a cream rug in each palace and a painted river, made with children in mind. Jungle and Flip Jungle turn green with it. The Animal (no disc) piece set draws the animal pieces without their cream disc, a little larger.':
    '象棋在「棋盤」設定裡多了一款新棋盤：方格棋盤鋪在綠色草地上，兩個九宮各有一塊米色地毯，中間是畫出來的河，專為孩子設計。鬥獸棋和翻翻獸棋也會隨之變綠。「動物（無底盤）」棋子去掉了動物棋子的米色圓底，棋子稍大一些。',
  // ── 2026-09-11 (puzzles with more than one solution) ── 題目 / 將死 / 評分器 follow
  // article-i18n.ts for the same article.
  'Puzzles with more than one solution.': '有不止一個答案的題目。',
  'A solver found a real checkmate and the site told them to try again. The puzzle had two answers, and the grader knew one. Mate puzzles now follow the rule lichess settled on: every move of the solution must be the only mating move, except the last, where any mate counts. The 382 served puzzles that failed it are withdrawn, and the article walks through the position that started it.':
    '一位解題者找到了一個真正的將死，網站卻讓他再試一次。那道題有兩個答案，而評分器只知道其中一個。將死題目現在採用 lichess 定下的規則：解法中的每一步都必須是唯一能將死的走法，最後一步除外，那一步任何將死都算。不符合這條規則的 382 道已上線題目已經撤下，文章從引發這件事的那個局面講起。',
  // ── 2026-09-11 (statistics count visitor games) ── 統計 / 已完成對局 / 引擎對引擎的比賽 /
  // 測試對局 沿用 content.zh-hant.ts 的 stats.* 說法。
  'The statistics count visitor games only.': '統計只計入訪客的對局。',
  'The games-played number on the home page and the statistics page now counts finished games between visitors, or a visitor and a bot, since the site opened in June. Engine matches, our own test games, and the games we played before anyone else had found the site are left out. That takes the number down to about a third of what it showed; the other two thirds was us.':
    '首頁和統計頁上的已完成對局數，現在只計入自六月網站上線以來訪客之間、或訪客與引擎之間已完成的對局。引擎對引擎的比賽、我們自己的測試對局，以及在還沒有其他人發現這個網站之前我們自己下的棋，都不計入。這樣一來，數字降到了原來所顯示的三分之一左右；另外三分之二是我們自己。',
  'See the statistics': '查看統計',
  // ── 2026-09-20 (jieqi own-pool fix + open challenges) ──
  'The jieqi bot no longer knows which of your captures took its hidden pieces.':
    '揭棋電腦不再知道你吃掉的是它哪些暗子。',
  "Jieqi reveals a captured face-down piece to the capturer only. The bot was being told its own remaining hidden pieces from the true state, so every time you took one of its dark pieces it learned what it had lost and revalued the rest. It now reasons from what a player in its seat may know. Its opponents' captured pieces stay known to it, as the rule allows.":
    '揭棋裡，被吃掉的暗子只有吃子的一方知道是什麼。此前電腦拿到的是它自己按真實局面剩餘的暗子，所以你每吃掉它一個暗子，它就知道自己失去了什麼，並據此重新估算其餘暗子。現在它只按它這個座位的棋手能知道的資訊來判斷。它吃掉的對方棋子仍然對它可見，這是規則允許的。',
  'Read the changelog': '查看更新記錄',
  // ── 2026-09-22 (Pikafish article) ── 皮卡魚 / 人機階梯 / 覆盤 follow article-i18n.ts
  // for the same article; the body reuses its intro sentence.
  'Pikafish on Mistboard.': '皮卡魚在 Mistboard。',
  'Pikafish is the open-source xiangqi engine built from Stockfish, and most people run it from a download and a separate interface. Here it runs in the page: play it as it comes or start lower on an eight-level ladder, play it at jieqi, or hand it a finished game to review. Free, no sign-up, nothing to install, and it works on a phone.':
    '皮卡魚是由 Stockfish 改造而來的開源象棋引擎，多數人要先下載引擎，再搭配一個介面才能用。在這裡，它直接在網頁裡跑：可以直接挑戰皮卡魚本尊，也可以從八級人機階梯的低等級開始；可以和它下揭棋；也可以把下完的棋交給它覆盤。免費，不用註冊，不用安裝，手機瀏覽器也能玩。',
  // ── 2026-09-21 (Pikafish in the browser) ── 分析棋盤 follows analysis.board; 權重 follows
  // article-i18n.ts for the analysis-board sentence; variant names follow the launch entries.
  'Pikafish now runs in your browser for xiangqi analysis.':
    '象棋的本機分析現在在你的瀏覽器裡執行皮卡魚。',
  'Local analysis for xiangqi used Fairy-Stockfish with a small net. It now runs Pikafish itself, at full strength on its own net, the same one our server bots play with: on the analysis board and in game review, with the gear settings (best-move arrows, several lines, search effort) as before. The net is 51 MB and downloads once; after that nothing you analyze leaves your machine. Fortress, atomic and duck keep Fairy-Stockfish, and the dark variants keep Misty.':
    '象棋的本機分析先前用的是 Fairy-Stockfish 加一個小權重。現在直接執行皮卡魚本身：全強度，帶它自己的權重，也就是我們伺服器上的電腦所用的那一份；分析棋盤和對局覆盤都用它，齒輪裡的設定（最佳著法箭頭、多條變化、搜尋強度）照舊。權重 51 MB，只需下載一次；之後你分析的內容不會離開你的電腦。堡壘象棋、原子象棋和鴨子象棋仍用 Fairy-Stockfish，暗子類玩法仍用 Misty。',
  'Open the analysis board': '打開分析棋盤',
  // ── 2026-09-21 (Jungle tiger jump) ── terms follow the jungle rules page in article-i18n.ts.
  'The Jungle tiger now jumps the river sideways.': '鬥獸棋的虎現在可以橫向跳河了。',
  'Until today the tiger on Mistboard leapt a river lengthwise only and the lion both ways, the reading in English Wikipedia. The Chinese rule sets, and the digital versions most players come from, give both animals the same leap, so the tiger now has it too: on the board, in the bot and the analysis engine, on the rules page in three languages, and in the puzzles (one that the new jump refutes is withdrawn). Every earlier game stays legal as played; the change only adds moves.':
    '在此之前，Mistboard 上的虎只能縱向跳河，只有獅能橫跳，這是英文維基百科的讀法。中文規則以及大多數棋手熟悉的電子版本都讓兩種動物有同樣的跳法，所以現在虎也可以了：棋盤上、電腦和分析引擎裡、三種語言的規則頁面上，以及殘局裡（有一題被新跳法破解，已下架）。此前的對局按當時走法依然合法，這次改動只增加了著法。',
  'Jungle rules': '鬥獸棋規則',
  'Wanted: a neural network for jieqi.': '徵集：揭棋類神經網路。',
  "Our jieqi bot is a hand-written classical engine, and a strong player beats it. Pikafish's jieqi branch has the search and a jieqi NNUE architecture but has never had weights to load; we trained ten nets on the classical engine's own evaluations and none beat it. If yours does over a 200-game match, it becomes the bot on this site, with your name on it. Banqi and Jungle are open on the same terms, and there is a best-of-eight against the jieqi bot for players.":
    '我們的揭棋電腦是手寫的傳統引擎，強手能贏它。皮卡魚的揭棋分支有搜尋和專為揭棋設計的 NNUE 結構，但從未發布過可載入的權重；我們用傳統引擎自己的評估訓練過十個網路，沒有一個能贏過它。如果你的網路在兩百局對抗中贏了它，它就會成為本站的電腦，並署上你的名字。暗棋和鬥獸棋以同樣的條件開放，棋手還可以挑戰與揭棋電腦的八局比賽。',
  'See the open challenges': '查看公開挑戰',
  // ── 2026-10-01 (Crazyhouse Xiangqi launch) ── see the ZH_HANS note above.
  'Crazyhouse Xiangqi has launched.': '瘋狂屋象棋已上線。',
  'Play Crazyhouse Xiangqi': '下瘋狂屋象棋',
  'Chinese chess with crazyhouse drops: a piece you capture joins your hand, and on any turn you may drop it instead of moving, on any empty point where that piece could stand. Each side starts with its advisors and elephants in hand, and they roam their own half of the board. A drop may give check, and may mate. Eight bot levels, a friend or the lobby; the analysis board runs Fairy-Stockfish in your browser.':
    '帶打入規則的象棋：吃掉的棋子進入你的持子，輪到你時可以不走子，而把它打入任何一個該棋子能站的空點。雙方開局時士和象都在持子裡，可以在己方半盤隨意走動。打入可以將軍，也可以將死。八級電腦、好友或大廳對手；分析棋盤在你的瀏覽器裡執行 Fairy-Stockfish。',
  // ── 2026-09-17 (Atomic Xiangqi launch) ──
  'Atomic Xiangqi has launched.': '原子象棋已上線。',
  'Chinese chess where every capture is an explosion: the piece that captures, the piece it takes and everything on the four points beside it are removed. Soldiers survive a blast; a general does not, so a capture next to the enemy general wins on the spot and you can never capture next to your own. The cannon is the one exception, its shot takes only its target. A threat to blow up the general counts as check for the repetition rule. Same set, same array, eight bot levels or a friend.':
    '每次吃子都會爆炸的象棋：吃子的棋子、被吃的棋子以及相鄰四個點上的一切都被移除。兵卒能在爆炸中倖存，將帥不能，所以在對方將帥旁邊吃子立刻獲勝，而你永遠不能在自己將帥旁邊吃子。炮是唯一的例外，它的一擊只帶走目標。炸掉將帥的威脅在重複局面規則中算作將軍。同樣的棋子，同樣的開局擺法，八級電腦或好友。',
  // ── 2026-09-11 (Duck Xiangqi launch) ── see the ZH_HANS note above.
  'Duck Xiangqi has launched.': '鴨子象棋已上線。',
  "Chinese chess with one duck that both players share. Make your move, then put the duck on any empty point. It blocks a horse's leg, an elephant's eye and the file between the generals, and it works as a cannon screen for whoever moves next, so the screen you build is never yours. There is no check: you win by capturing the general outright, and the two generals may now face each other down an open file, where flying the general is a capture. Play the eight-level bot or a friend.":
    '雙方共用一隻鴨子的象棋。先走一步棋，再把鴨子放到任意空點上。它能蹩馬腿、塞象眼、擋住將帥之間的一路，也能給下一個走子的人當炮架，所以你搭的炮架永遠不是給自己用的。這裡沒有將軍：吃掉將帥才算贏；兩位將帥也可以照面，此時飛將就是一步吃子。可挑戰八級引擎或好友。',
  // ── 2026-09-15 (Qing composition manuals, batch 1) ──
  // ── 2026-09-22 (classical manuals, batch 2) ── book titles as dpxq spells them;
  // 排局 / 打譜 follow the batch-1 entry above.
  'The Bamboo Fragrance Studio Manual and the Hundred Games Manual are online.':
    '《竹香齋象戲譜》與《百局象棋譜》已上線。',
  "The Bamboo Fragrance Studio Manual (1800, three collections) and the Hundred Games Manual (1801), the other two of the four great Qing manuals, join the shelf with the Hundred Variations Manual (1522) and its Tongzhi-era sequel, the Wondrous Variations Manual: the oldest surviving printed xiangqi composition books. Three hundred and ninety-two more problems, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every composition.":
    '《竹香齋象戲譜》（1800 年，三集）與《百局象棋譜》（1801 年）——清代四大排局譜的另外兩部——一同上架，同時上線的還有《百變象棋譜》（1522 年）及其同治年間的續編《神妙變化象棋譜》，這是現存最早的象棋排局刻本。新增三百九十二局，每局獨立成章，以書中著法作為主變，英文局名旁保留原標題。棋譜來源為 dpxq.com，每局均註明出處。',
  'Two of the four great Qing composition manuals are online.': '清代四大排局譜中的兩部已上線。',
  "Fragments of a Martial Mind (1800) and Deep Abyss, Wide Sea (1808) join the Elegant Pastime Manual: four hundred and seventy problems, each on its own board, with the book's line played out as the mainline and the original four-character title kept beside the English one. Positions come from dpxq.com and are credited on every composition. A problem whose recorded line does not survive replay, or whose diagram the engine reads differently from the book, is held back rather than published wrong. The other manuals on the same shelf follow over the coming weeks.":
    '《心武殘編》（1800 年）與《淵深海闊》（1808 年）繼《適情雅趣》之後上線：共四百七十局，每局獨立成章，以書中著法作為主變，英文局名旁保留原四字標題。棋譜來源為 dpxq.com，每局均註明出處。凡所記著法無法完整覆盤，或引擎對棋圖的判斷與原書不符的局，寧可暫不發布，也不發布錯誤的內容。同一書架上的其他古譜將在接下來幾週陸續上線。',
  'Open the manual': '打開棋譜',
  // ── 2026-09-11 (Elegant Pastime Manual) ──
  'All six volumes of the Elegant Pastime Manual are online.': '《適情雅趣》六卷已全部上線。',
  "The Elegant Pastime Manual is a Ming collection of xiangqi endgame compositions. Five hundred and forty-nine of its problems are here now, each on its own board, with the book's solution played out as the mainline and the original four-character title kept beside the English one. Around sixty are draw studies where the source gives its answer in prose rather than as a line, and those notes are quoted as written rather than guessed at. Positions come from dpxq.com and are credited on every composition. One problem is absent: the line recorded for number 479 stops being legal partway through, and half a solution is worse than none.":
    '《適情雅趣》是明代的一部象棋排局集。其中五百四十九局現已上線，每局獨立成章，以書中著法作為主變，英文局名旁保留原四字標題。約六十局是和局類的排局，原書以文字而非著法給出答案，這些註文按原樣引用，不作揣測。棋譜來源為 dpxq.com，每局均註明出處。另有一局缺席：第479局所記著法走到中途即不合規，而殘缺的答案比沒有更糟。',

  // ── 2026-09-06 (patron checkout) ── 沿用 08-13 條目的說法：「支持 Mistboard」頁面、
  // 贊助、個人資料上的徽章、不影響對局；訂閱 / 管理你的訂閱 取自 content.zh-hant.ts。
  'Patron checkout is open.': '贊助結帳已開放。',
  'The Support page takes monthly subscriptions now, at $5, $10, $20, or $50. A subscription puts a heart badge on your profile and does nothing else: no Patron-only content, no gameplay advantage. Core play and learning stay free and are meant to. Subscriptions pay for the servers and the development time. Cancel from the billing portal at any point and the period you already paid for runs out.':
    '「支持 Mistboard」頁面現已開放每月訂閱，金額為 5、10、20 或 50 美元。訂閱只會在你的個人資料上加一枚心形徽章，除此之外沒有別的：沒有贊助者專屬內容，也不影響對局。核心的對弈與學習功能始終免費，這是有意為之。訂閱費用於支付伺服器和開發時間。你可以隨時在「管理你的訂閱」處取消，已經付費的週期會走完。',
  'Become a Patron': '成為贊助者',
  // ── 2026-09-06 (practice endgames) ── 術語用棋界通行說法：殘局、士象全、單車難破士象全。
  'Practice the basic endgames against the engine.': '與引擎對弈，練習基本殘局。',
  'Thirty-two positions from the book endgames, each with a goal instead of a stored answer. The engine plays the defense and grades you on whether the win is still there after your move. A chariot cannot break the full defense and three soldiers can, which is the sort of claim you only believe after failing to prove it. Endgames come first because their verdicts are the part of xiangqi an English speaker has the least access to. More sets will follow.':
    '三十二個基本殘局，每局只給目標，不給標準答案。引擎負責防守，並按你走完這一步之後勝勢是否還在來評判。單車難破士象全，三兵卻能破，這種結論只有在自己證明失敗之後才會真正相信。先做殘局，是因為這些定論正是英文讀者最難接觸到的部分。後面還會有更多。',
  'Try an exercise': '試做一題',
  // ── 2026-09-06 (Misty open source) ── 引擎名 Misty、套件名 misty-chess 保持原文。
  'Misty is open source.': 'Misty 已開源。',
  'The Fog of War chess engine you play here is on GitHub under the GPL, and installs from PyPI as misty-chess. It is a build of the architecture behind Obscuro, the first superhuman Fog of War chess AI, whose own code was never released. The engine article now says how it works, what version 1.6 fixed, and what is still wrong with it.':
    '你在這裡對弈的迷霧西洋棋引擎已以 GPL 授權發布在 GitHub 上，也可以從 PyPI 安裝，套件名稱是 misty-chess。它實作的是 Obscuro 背後的架構；Obscuro 是第一個達到超人水準的迷霧西洋棋 AI，其自身程式碼從未公開。引擎文章現在講清楚了它如何運作、1.6 版修正了什麼，以及它還有哪些問題。',
  'How Misty plays': 'Misty 如何思考',

  // ── 2026-09-04 (jieqi openings) ── 開局術語與文章一致：仙人指路、炮二進四、揭子。
  'What strong jieqi players believe about the opening.': '強手眼中的揭棋開局。',
  'Jieqi has no opening book. What it has is an argument, running on Chinese forums for years among players with thousands of games, that has never appeared in English. Five first moves ranked, why a face-down piece is a one-shot option you can waste, and the pawn push weighed against the crossed cannon on all six things you might reveal. Our own fifty games disagree with the ranking, and the engine declines the list altogether.':
    '揭棋沒有開局書。它有的是一場爭論，在中文論壇上持續多年，參與的人下過幾千盤棋，而這場爭論從未用英文寫出來過。五個第一步的排名，為什麼一個暗子是一次用掉就沒有的權利，以及在你可能揭出的全部六種結果上，把仙人指路和炮二進四放在一起稱一稱。我們自己的五十盤棋並不同意這個排名，而引擎乾脆連這份名單都不用。',

  // ── 2026-09-03 (jieqi platform, zh + vi) ── 揭子、覆盤、分析棋盤 與文章用詞一致。
  'What the site does with jieqi, on one page.': '這個站點為揭棋做的事，都在一頁上。',
  'The jieqi page now says it in one place: play the engine or a friend, get a review that prices every flip separately from every choice you made, and run the same engine in your own browser on the analysis board. It reads in Simplified and Traditional Chinese too.':
    '揭棋頁面現在把話說在一處：和引擎或朋友對弈，得到一份把每一次揭子的運氣和你每一個選擇分開評估的覆盤，並在自己的瀏覽器裡用同一個引擎打開分析棋盤。頁面也有簡體和繁體兩版。',

  // ── 2026-09-03 (current games) ── Traditional forms of the Simplified
  // entry above: 進行中的對局 (nav.currentGames), 通信對局, 進階搜尋.
  'Every game in progress, on one page.': '所有進行中的對局，都在一頁上。',
  'Current games lists everything being played right now, across every variant: live games with their clocks, and correspondence games waiting on a move, each as a small board you can click into. Fog games appear as cards without a board until they end. When nothing is running, the page shows the open correspondence seeks and the most recent finished games instead. The games database moved to Advanced search under Tools.':
    '「進行中的對局」列出此刻正在進行的所有對局，涵蓋每一種變體：帶時鐘的即時對局，以及等待走棋的通信對局，每局都是一張可以點進去的小棋盤。迷霧對局在結束前只顯示為沒有棋盤的卡片。沒有對局進行時，頁面轉而顯示公開的通信對局邀請和最近結束的對局。棋譜資料庫移到了「工具」選單下的「進階搜尋」。',
  'See current games': '查看進行中的對局',

  // ── 2026-09-02 (embeds) ── Same terms as the Simplified entry above, in
  // the Traditional forms the site renders: 研習 / 題目 / 開發者.
  'Put a Mistboard board in your own page.': '把 Mistboard 的棋盤放進你自己的網頁。',
  'Any finished game, Mistboard TV, the daily puzzle and the xiangqi analysis board now run inside an iframe, the way a study chapter already could. Copy a snippet from the developers page; no key needed. The read API behind the site is documented too, as an OpenAPI document at /api/openapi.json: games, watch feeds, puzzles, studies and the ladders.':
    '任何已結束的對局、Mistboard TV、每日題目和象棋分析棋盤，現在都能以 iframe 嵌入網頁，和此前的研習章節一樣。從開發者頁面複製一段程式碼即可使用，無需金鑰。網站背後的唯讀 API 也有了文件，以 OpenAPI 文件的形式發布在 /api/openapi.json：對局、觀看列表、題目、研習和排行榜。',
  'See the developers page': '查看開發者頁面',

  // ── 2026-09-02 ── Same terms as the Simplified entry above, in the
  // Traditional forms the forum buttons render: 翻譯 / 顯示原文 / 機器翻譯.
  'Read the forum in your language.': '用你的語言讀論壇。',
  'Forum titles and posts written in Chinese now carry a Translate button for English readers, and English posts carry one for Chinese readers. A language model does the translating. The result is marked as machine translation, and one click brings the original back. Each post is translated once and then served from a cache, so the second reader never waits.':
    '中文寫的論壇標題和帖子，現在為英文讀者提供「翻譯」按鈕；英文帖子也為中文讀者提供同樣的按鈕。翻譯由語言模型完成，譯文標為「機器翻譯」，點一下就能切回原文。每個帖子只翻譯一次，之後從快取讀取，第二位讀者無需等待。',
  'Open the forum': '開啟論壇',

  // ── 2026-09-01 ── Same terms as the Simplified entry
  // above, in the Traditional forms this site publishes: 題目 and 漏著.
  'Where the puzzles come from.': '題目是怎麼來的。',
  'Three thousand five hundred real games went through Pikafish looking for tactics. It found 10,503 blunders and published 1,211 of them. The whole pipeline is written up, including the parts that throw work away: two thirds of every blunder found dies because the position had more than one winning move, or because winning it took one obvious move.':
    '3,500 局真實對局交給 Pikafish 逐個局面搜尋戰術，找出 10,503 個漏著，最終發布了 1,211 道題。整條流水線都寫下來了，包括被丟掉的那些部分：找到的漏著有三分之二會被淘汰，要麼這個局面不止一種取勝著法，要麼取勝只需一步顯而易見的棋。',

  // ── 2026-09-01 ── Same terms as the Simplified entry above.
  'A ten-minute clock, on every game.': '十分鐘時限，每種棋都能選。',
  'Ten minutes with a five-second increment is now on the time control list for every variant, and xiangqi and jieqi start there. A full board runs thirty to forty moves a side, which three minutes does not cover. The faster paces are all still there.':
    '十分鐘加每步五秒現已列入所有變體的時限選項，象棋和揭棋預設從這一檔開始。整盤棋每方要走三四十步，三分鐘不夠用。原有的快棋時限都還在。',
  'Start a game': '開始一局',

  // ── 2026-08-30 ── Same terms as the Simplified
  // entry above.
  'Sixty-one games from the Division A qualifier.': '甲級聯賽預選賽，六十一局。',
  "China's top xiangqi league runs its qualifier in Hangzhou every August, and this year's three rounds are now here to replay in English, with the club names and the players romanized. Ten clubs, four boards a match, and an engine a click away on any position. The league itself starts in September.":
    '中國象棋甲級聯賽每年八月在杭州打預選賽，今年的三輪現在都可以在這裡逐著瀏覽，隊名和棋手名以英文呈現。十支隊伍，每場四台，任意局面點一下就有引擎分析。聯賽本身九月開賽。',
  'Open the qualifier': '打開預選賽',

  // ── 2026-08-29 ── Same terms as the article's
  // Traditional dictionary.
  'The Xiangqi World Championship, and why it is not the senior title.':
    '世界象棋錦標賽，以及它為何不是最高頭銜。',
  'Nineteen editions since 1990, eleven winners, and a title that stayed in China until last September. Every champion, an annotated game for ten of them, and the reason the Chinese national championship is the harder one to win.':
    '1990年以來十九屆，十一位冠軍，而這個頭銜直到去年九月都留在中國。每一位冠軍，其中十位各配一局講解棋譜，以及中國全國個人賽為什麼更難拿。',

  // ── 2026-08-28 batch two ── Same vocabulary rule:
  // 覆盤 is watch.review, 妙手 is annotate.brilliantMove, 匯入棋譜 is
  // nav.import, 棋譜 is nav.games, 論壇 is nav.forum.
  'Paste a game, get a board.': '貼上一局棋，得到一張棋盤。',
  'Import takes a xiangqi game in whatever notation you happen to have: PGN, coordinates, WXF, or Chinese move text. It works out which one you pasted by replaying it, then hands you a browsable board with engine analysis. Nothing is published, and the game travels in the link.':
    '匯入棋譜接受任何一種記譜法的象棋對局：PGN、座標、WXF，或者「炮二平五」這樣的中文著法。系統會把棋譜走一遍，據此判斷你貼上的是哪一種，然後給你一張可以逐著瀏覽、帶引擎分析的棋盤。不會公開發布，整局棋都存在連結裡。',
  'Import a game': '匯入棋譜',
  'Brilliant moves are marked now.': '現在會標出妙手。',
  'Xiangqi review adds !! and ! beside the mistake glyphs it already showed. A move earns !! when you give material up and the engine agrees it does not come back. Blunders were never the only thing worth seeing in your own game.':
    '象棋覆盤在原有的失誤符號之外，新增了 !! 和 ! 。當你棄子而引擎認可這子確實收不回來時，這一著會被標為 !! 。自己的棋裡值得看的，從來不只是漏著。',
  'Find a game': '找一局棋',
  'Who Is the Greatest Xiangqi Player?': '誰是最偉大的象棋棋手？',
  'Nine hundred years of Chinese chess, and a championship only sixty-nine years old. Hu Ronghua, the men who came before the title existed, and the decade that was struck from the record.':
    '象棋有九百年歷史，全國冠軍賽卻只有六十九年。胡榮華，在頭銜出現之前的那些人，以及被從記錄中抹去的十年。',

  // ── 2026-08-28 ── Same vocabulary rule: 影片庫 is
  // videos.heading, 推薦 is the videos.sort.featured label.
  'A bigger video library, and one that reads Chinese.': '影片庫更大了，也有了中文版。',
  'The library is up to 61 hand-picked videos, ordered best first instead of by the date they were added, and it now opens in Chinese at its own address. Every entry has been checked against YouTube, so nothing on the shelf is a dead link.':
    '影片庫現有 61 部精選影片，改為按推薦程度排序，不再按收錄日期排列，並且有了自己的中文網址。每個項目都已對照 YouTube 核對，庫裡不會有失效連結。',
  'Browse the library': '瀏覽影片庫',
  // Copied verbatim from article-i18n.ts: the feed entry and the article
  // summary are the same sentence, and a reader who sees both should not get
  // two renderings of it.
  'Red’s opening cannon reaches the riverbank first, one move from firing down any of five files, and in fog you never see it coming. Whether that breaks the game came down to one elephant move, one poisoned defense, and a coin flip we priced with the engine.':
    '迷霧象棋的巡河炮問題：紅方的起手炮搶先趕到河沿，只差一步就能沿五條直線中任何一條開火，而在迷霧裡你根本看不見它的到來。這會不會毀掉整個棋種，最終取決於一步飛象、一個有毒的防守，以及一次我們用引擎算清了價碼的硬幣對賭。',

  // ── 2026-08-23 .. 2026-08-27 backfill ──
  'Set up any position, then share it.': '任意擺一個局面，然後分享出去。',
  'A head-to-head record on every finished game.': '每盤已結束的對局都有交手紀錄。',
  'Board coordinates, on every board that has them.': '棋盤座標，凡是有座標的棋盤都能顯示。',
  'Follow a forum thread without refreshing it.': '關注論壇主題，不用反覆重新整理。',
  'Chess titles count for verification now.': '西洋棋頭銜現在也可以認證。',
  'Studies read and write PGN.': '研習支援匯入和匯出 PGN。',
  'The Riverbank Cannon Problem.': '巡河炮問題。',
  'Puzzles are rated by how hard they play.': '題目難度改按實際難解程度評定。',
  'Pick a flair for your name.': '給你的名字挑一個個性圖示。',
  'A board editor for eight variants: place pieces by hand, set the side to move, and hand the position straight to the analysis board. The analysis board also takes a FEN directly, and every position you build has its own link.':
    '八種變體都有了棋盤編輯器：手動擺子、指定輪誰走，再把局面直接交給分析棋盤。分析棋盤也可以直接讀入 FEN，你擺出的每個局面都有自己的連結。',
  'The review page gains a Crosstable with your record against that opponent in that variant, engines included, and Share and export hands you the game as PGN or JSON.':
    '覆盤頁新增對陣表，顯示你在該變體中與這位對手的交手記錄，引擎也算在內；分享與匯出可以把整局匯出為 PGN 或 JSON。',
  'One switch in Display settings reaches the xiangqi family, the chess boards, and jungle. Xiangqi counts its files from each player’s own right, so the labels follow your move-notation setting and change sides when you flip the board.':
    '顯示設定裡的一個開關，現在管得到象棋系列、西洋棋類棋盤、鬥獸棋。象棋的縱線從各自的右手邊數起，所以標註會跟隨你的著法記譜設定，並在翻轉棋盤時換邊。',
  'Watch a topic and the bell counts its unread replies. Quoting someone now tells them, and every source the bell reports has its own switch.':
    '關注一個主題，鈴鐺就會統計它的未讀回覆。引用他人現在也會通知對方，鈴鐺報告的每一類訊息都有各自的開關。',
  'GM, IM, FM and the rest join the xiangqi titles. A verified title puts a badge beside your name wherever people are listed, and opens a coaching page students can find. Verification takes about two minutes.':
    'GM、IM、FM 等頭銜加入了原有的象棋頭銜。認證通過後，凡是列出棋手的地方，你的名字旁都會顯示頭銜徽章，並會開通一個學生能找到的教練頁面。認證大約需要兩分鐘。',
  'Import a PGN to build a study, export one chapter or all of them, and add a finished game to a study from its link. The opening explorer sits beside the board while you work.':
    '匯入 PGN 即可建立研習，可以匯出單個章節或全部章節，也可以憑連結把一盤已結束的對局加入研習。編寫時，開局庫就在棋盤旁邊。',
  'A puzzle’s rating used to come from how many moves the mate took, which says little about how hard it is to find. It now comes from the position itself, so what you are served sits closer to your rating.':
    '題目的等級分以前取自殺棋的步數，而步數說明不了它有多難找。現在等級分來自局面本身，所以派給你的題目會更貼近你的水準。',
  'Choose a small icon that shows beside your handle across the site, from the variant markers and xiangqi characters the boards already use. The bell also reports new followers and incoming challenges now.':
    '從棋盤已經在用的變體標記和象棋棋子字中挑一個小圖示，它會顯示在全站你的使用者名稱旁邊。鈴鐺現在還會報告新的追蹤者和收到的挑戰。',
  'Open the editor': '開啟編輯器',
  'Open settings': '開啟設定',
  'Edit your profile': '編輯資料頁',
  // ── headlines ──
  'Both house bots play stronger.': '兩台自家引擎都變強了。',
  'Four times as many xiangqi puzzles.': '象棋題目增至四倍。',
  'Move badges and best lines on every reviewable variant.':
    '所有支援覆盤的棋類都有著法評註與最佳變化。',
  'Separating skill from luck in flip games.': '在翻子棋中區分棋力與運氣。',
  'What Patron support will cost.': '贊助 Mistboard 的價格。',
  'A games database for xiangqi.': '象棋對局庫。',
  'Perpetual check now loses in standard xiangqi.': '標準象棋中長將判負。',
  'Mistboard works on a phone.': 'Mistboard 已適配手機。',
  'Every composition has its own page.': '每則排局都有獨立頁面。',
  'Mistboard reads in Chinese.': 'Mistboard 已支援中文。',
  'Rated games at every time control.': '各種時限都可下等級分對局。',
  'An opening explorer for xiangqi.': '象棋開局庫。',
  'Rated xiangqi is live.': '等級分象棋已上線。',
  'Secret in the Tangerine, both game volumes.': '《橘中秘》全部對局卷。',
  'Classical xiangqi, from the original woodblocks.': '古譜象棋，源自原始刻本。',
  'Correspondence play has launched.': '通信對局已上線。',
  'An analysis board for every game.': '每種棋類都有分析棋盤。',
  'Studies have launched.': '研習已上線。',
  'Mistboard TV is live.': 'Mistboard 電視已上線。',
  'Learn xiangqi from scratch.': '從零開始學象棋。',
  'Xiangqi puzzles have launched.': '象棋題目已上線。',
  'Xiangqi has launched.': '象棋已上線。',
  'Forum and global chat have launched.': '論壇與全站聊天已上線。',
  'Fortress has launched.': '堡壘象棋已上線。',
  'Read the updated rules': '閱讀更新後的規則',
  'Storm the Fortress: the Soldier crosses the river again.': '堡壘象棋：兵重新需要過河。',
  'Two rule changes. The Soldier goes back to the xiangqi rule it should always have had: one point forward on your own half, and the sideways step only once it has crossed the river. Crossing is the commitment it costs something to make. The Treasure now stays home for good, moving and dropping only on its own half, so the piece you are storming for cannot parachute into the fight. Engine self-play across five rule sets and a thousand games says the Soldier is what makes this game sharp: draws fall from 34% to 9% and a typical game runs half again as long.':
    '兩項規則改動。兵回到象棋本來的走法：在己方半場每次只向前走一點，過河之後才獲得橫走。過河是一次要付出代價的決斷。寶從此留在家中，走子和打入都只限己方半場，被圍攻的目標不能再空降到戰場上。跨五套規則、一千局的引擎自戰表明，真正讓這個棋種變得鋒利的是兵：和棋率從 34% 降到 9%，一局的長度增加約一半。',
  'Jungle Chess has launched.': '鬥獸棋已上線。',
  'Flip Jungle has launched.': '翻翻獸棋已上線。',
  'Fog Xiangqi is open for alpha play.': '迷霧象棋已開放早期測試對局。',
  'Banqi is open for alpha play.': '暗棋已開放早期測試對局。',
  'Jieqi is open for alpha play.': '揭棋已開放早期測試對局。',
  'Fog Chess is open for alpha play.': '迷霧西洋棋已開放早期測試對局。',
  'Mistboard is in alpha.': 'Mistboard 處於早期測試階段。',
  'Misty 1.0 has launched.': 'Misty 1.0 已上線。',

  // ── bodies ──
  'Misty runs version 1.6 in Fog Chess, which closes a queen hang it used to walk into. Pikafish now searches jieqi to full depth; it had been stopping early, which made it easier to beat than it should have been.':
    '迷霧西洋棋中的 Misty 已升級到 1.6 版，修正了以往會送后的一類失誤。揭棋中的 Pikafish 現在會搜尋到完整深度；此前它過早停止搜尋，因此比應有的水準更容易被擊敗。',
  'The standard xiangqi set goes from 394 puzzles to 1,605, every one mined from a finished game and checked by the engine before it ships.':
    '標準象棋題庫從 394 題增加到 1,605 題，每一題都取自已結束的對局，並在上線前經過引擎校驗。',
  'The move-judgment badge now sits on the board for all six variants with analysis, not xiangqi alone, and a blunder names the move that refutes it. Jieqi reveal plies get the ranked candidates the engine scored instead of a line, since nothing past a flip is knowable.':
    '著法評註標記現在會顯示在全部六種支援分析的棋類棋盤上，不再只有象棋，漏著還會指出反駁它的具體著法。揭棋的翻子半回合不再給出變化，而是列出引擎評分後的候選著法排名，因為翻子之後的局面無法預知。',
  'Half the moves in banqi, jieqi, and flip jungle are dice rolls, so a chess-style review blames you for variance. Game review splits every flip into the decision you made and the tile you got, and the article runs that over 52 human-versus-engine games.':
    '暗棋、揭棋和翻翻獸棋裡，一半的著法其實是擲骰子，照搬西洋棋的覆盤就會把運氣算到你頭上。對局覆盤把每次翻子拆成你做的決策和你翻到的棋子，文章用 52 盤人機對局驗證了這一點。',
  'The Support page lists the monthly amounts, what they include (a profile badge, no gameplay advantage), and the billing and refund terms in full. Checkout is not open yet.':
    '「支持 Mistboard」頁面列出了每月的贊助金額、包含的內容（個人資料上的徽章，不影響對局），以及完整的計費與退款條款。結帳尚未開放。',
  'Search finished games from three sources in one place: the historical corpus, the tournament boards we broadcast, and games played here.':
    '在同一處檢索三個來源的已結束對局：歷史棋譜庫、我們轉播的賽事棋盤，以及在本站下的對局。',
  'Repeating a check forever used to draw. The checker has to vary or lose the game, which is how the published rulesets score it and how the course has always taught it.':
    '此前一直重複將軍會判和。現在長將的一方必須變著，否則判負，這與公布的規則以及本站課程一貫的講法一致。',
  'Every page was swept at phone width: a full-size live board, lobby rows that still name the variant, and real touch targets on the controls you tap.':
    '每個頁面都按手機寬度檢查過：對局棋盤完整顯示，大廳列表仍標明棋類，常用控制項也有足夠大的觸控區域。',
  'Each endgame composition in the library is a page you can link to, and sharing one previews its own diagram rather than the site card.':
    '棋譜庫中的每則排局都有可分享的連結，分享時預覽的是該局自己的棋圖，而不是站點的通用卡片。',
  'Playing, watching, the forum, and the xiangqi rules pages are all available in Simplified and Traditional Chinese. Switch languages in the settings menu.':
    '對局、觀戰、論壇和象棋規則頁面均已提供簡體中文與繁體中文。可在設定選單中切換語言。',
  'Bullet, blitz, and rapid each keep their own rating now, instead of rated meaning 3+2 only. Correspondence stays casual on purpose.':
    '子彈、閃電和快速各自記錄獨立的等級分，不再只有 3+2 才算等級分對局。通信對局仍然只計休閒，這是刻意為之。',
  'Open any position on the analysis board and see what has been played from it, with example games to study and the corpus it came from named on the panel.':
    '在分析棋盤上開啟任意局面，即可看到從這裡走出的著法統計，附範例對局，面板上也註明了資料出自哪個棋譜庫。',
  'Choose Rated in the lobby. Your rating starts at 1500 and appears after it settles.':
    '在大廳選擇「等級分」。等級分從 1500 起算，穩定後顯示。',
  'Both volumes are playable move by move in English: 33 games with every printed variation.':
    '兩卷都可用英文逐著打譜：33 局對弈，含書中全部變著。',
  'Read the earliest printings move by move, with every corrected misprint marked on the board.':
    '逐著閱讀最早的刻本，所有勘正的訛誤都標註在棋盤上。',
  'Post or accept a days-per-move seek, or send a friend a challenge link and play at your own pace.':
    '發布或接受「每著若干天」的約戰，也可以把挑戰連結發給好友，按自己的節奏下棋。',
  'Set up any position, import moves, run a local evaluation, or grade a finished game with server analysis.':
    '擺任意局面、匯入著法、在本機執行評估，或用伺服器分析為已結束的對局評分。',
  'Build shareable analysis boards: draw on the board, comment, branch variations, organize chapters, and publish interactive gamebook lessons.':
    '搭建可分享的分析棋盤：在盤面標註、寫評註、分出變著、整理章節，並發布可互動的教學課程。',
  'Watch live games on the new Watch page, with a channel for every game and an Engines channel for bot-versus-bot matches.':
    '在新的「觀戰」頁面看直播對局，每種棋類都有頻道，另有引擎頻道播放機器人之間的對弈。',
  'A free interactive course: 20 stages and 111 hands-on levels take you from how each piece moves to the named checkmate patterns.':
    '免費的互動課程：20 個階段、111 個實作關卡，從每個棋子怎麼走一直講到有名的殺法。',
  'Tactics mined from real games, with puzzle ratings, hints, and a daily puzzle on the homepage.':
    '從真實對局中挖掘的戰術題，配有題目等級分、提示，首頁還有每日一題。',
  'Standard Chinese chess on the full 9 by 10 board is now first-class on Mistboard: play the Pikafish engine at three strengths, or challenge a friend.':
    '9×10 全盤的標準象棋已成為 Mistboard 的主要棋類：可與三檔強度的 Pikafish 引擎對弈，也可以邀請好友。',
  'The forum is open for game analysis, engine talk, and site feedback, with the homepage global chat available for quick table-talk during live sessions.':
    '論壇已開放，可用於覆盤、討論引擎和回報站點問題；首頁的全站聊天則方便在對局時隨口交流。',
  'Xiangqi with a pocket: every piece moves as in Chinese chess, plus crazyhouse-style drops and the new Treasure. Play the bot or challenge a friend.':
    '帶手牌的象棋：所有棋子走法與象棋相同，另加瘋狂屋式的打入和新增的「寶」。可與機器人對弈或邀請好友。',
  'Rank-based animal chess on a 7 by 9 board with rivers, dens, and traps is live. Challenge a friend or take on the Misty Jungle engine.':
    '按等級吃子的動物棋，7×9 棋盤，有河流、獸穴和陷阱，現已上線。可邀請好友，或挑戰 Misty Jungle 引擎。',
  'Every animal starts face-down on a 4 by 4 board and flips as you play. Challenge a friend or the engine.':
    '4×4 棋盤上所有動物開局均背面朝上，邊下邊翻。可邀請好友或與引擎對弈。',
  'Fog of War on the full 9 by 10 xiangqi board: each side sees only the points its pieces reach. Challenge a friend to a match.':
    '9×10 全盤象棋上的迷霧：每一方只看得見自己棋子能到達的點位。可邀請好友對局。',
  'Banqi on an 8 by 4 board: all 32 pieces start face-down and flip as you play. Challenge a friend to a match.':
    '8×4 棋盤上的暗棋：32 枚棋子開局均背面朝上，邊下邊翻。可邀請好友對局。',
  'Hidden-identity xiangqi: every non-general piece starts face-down and reveals as it moves. Take on PikaJieQi, our jieqi engine.':
    '隱藏身分的象棋：除將帥外的棋子開局均背面朝上，走動時翻開。可挑戰我們的揭棋引擎 PikaJieQi。',
  'Fog of War chess is live on Mistboard, with private vision, no check warnings, and king capture wins.':
    '迷霧西洋棋已在 Mistboard 上線：視野不公開，沒有將軍提示，擒王即勝。',
  'Casual dark chess is open. Rated beta is coming.': '休閒迷霧西洋棋已開放，等級分公測即將推出。',
  'Our Fog of War dark chess engine is now live to play.': '我們的迷霧西洋棋引擎現已開放對弈。',

  // ── CTA labels ──
  'Search the games': '檢索對局',
  'See the amounts': '查看贊助金額',
  'See the leaderboard': '查看排行榜',
  'Open volume one': '開啟第一卷',
  'Browse the studies': '瀏覽研習',
  'Read the article': '閱讀文章',
  'Open the board': '開啟棋盤',
  'Browse studies': '瀏覽研習',
  'Watch now': '立即觀戰',
  'Start the course': '開始課程',
  'Solve puzzles': '做題',
  'Study the rules': '研讀規則',
  'Join the forum': '加入論壇',
  'Read rules': '閱讀規則',
  'Send feedback': '回報意見',
  'Play the engine': '與引擎對弈',
};

// Vietnamese launch copy; older entries retain their English fallback.
const VI: Record<string, string> = {
  'Three Kingdoms Banqi is open to everyone.': 'Cờ úp Tam Quốc đã mở cho mọi người.',
  'Play casual Three Kingdoms Banqi with a friend, find an opponent in the lobby, or play Misty. Flip pieces on a 9x5 board, capture with xiangqi moves, and race to 100 points. All games are unrated.':
    'Chơi Cờ úp Tam Quốc giao hữu với bạn bè, tìm đối thủ ở sảnh hoặc đấu với Misty. Lật quân trên bàn 9×5, bắt quân theo cách đi của cờ tướng và đua đến 100 điểm. Mọi ván đều không tính điểm xếp hạng.',
  'Play Three Kingdoms Banqi': 'Chơi Cờ úp Tam Quốc',
};

const ANNOUNCEMENT_DICTS: Record<AnnouncementLang, Record<string, string>> = {
  'zh-Hans': ZH_HANS,
  'zh-Hant': ZH_HANT,
};

type AnnouncementLocale = Locale | 'vi';

function dictFor(locale: AnnouncementLocale): Record<string, string> | null {
  if (locale === 'vi') return VI;
  return locale === 'zh-Hans' || locale === 'zh-Hant' ? ANNOUNCEMENT_DICTS[locale] : null;
}

/** Translate one announcement string, falling back to the English source. */
export function localizeAnnouncementString(text: string, locale: AnnouncementLocale): string {
  const translated = dictFor(locale)?.[text] ?? text;
  return locale === 'vi' ? translated : personNamesInText(translated, locale);
}

/**
 * Localized copy of an announcement. English (or any locale without a
 * dictionary) returns the entry untouched, so callers can render the result
 * unconditionally.
 */
export function localizeAnnouncement(
  entry: Announcement,
  locale: AnnouncementLocale,
): Announcement {
  const dict = dictFor(locale);
  if (entry.englishOnly || !dict) return entry;
  return {
    ...entry,
    headline: localizeAnnouncementString(entry.headline, locale),
    body: entry.body === undefined ? undefined : localizeAnnouncementString(entry.body, locale),
    cta: entry.cta === undefined ? undefined : localizeAnnouncementString(entry.cta, locale),
  };
}

export function hasAnnouncementTranslation(lang: AnnouncementLang, text: string): boolean {
  return hasOwnKey(ANNOUNCEMENT_DICTS[lang], text);
}

export function announcementTranslationKeys(lang: AnnouncementLang): string[] {
  return Object.keys(ANNOUNCEMENT_DICTS[lang]);
}
