// Entries for the landing News box and the /feed page.
//
// Workflow: when shipping a user-facing change, append a new entry with
// today's date. Newest first (both surfaces sort by date descending). Skip
// for internal-only changes (engine internals, infra, CI, refactors).
//
// SCHEDULING: an entry goes live at the article publish moment of its date
// (articles/publish-time.ts: 09:00 Pacific), on the same clock as a scheduled
// post, so an entry announcing a post dated for next week ships today and
// appears with the post. Until then production hides it on the rail, /feed,
// the home article row and feed.xml; dev shows it for review. The corollary:
// an entry dated today and deployed before 09:00 Pacific waits for 09:00.
// Date it yesterday if it must show at once.
//
// STUDIES: do not post per published study, and never count them ("two new
// studies"): the count is wrong the next time one ships, and the homepage
// already lists them live from the API. Post when a WORK is finished (a manual,
// not a volume) or at a milestone worth a reader's attention. Individual
// publications reach people through the studies widget and /study on their own.
//
// GAMES-PLAYED MILESTONES (Brian, 2026-10-01): when an entry celebrates a
// games-played milestone, mention that every game is downloadable from /data
// (free under CC BY 4.0) and link it. The archive grows with every milestone,
// and researchers and engine authors are the audience for it.

import { articleGoesLiveAt } from './articles/publish-time.js';

export type AnnouncementKind = 'status' | 'article' | 'release' | 'update';

export type Announcement = {
  date: string; // ISO YYYY-MM-DD
  englishOnly?: boolean; // Explicit editorial scope; localized feeds keep the English copy.
  kind: AnnouncementKind;
  headline: string;
  body?: string;
  href?: string;
  cta?: string; // inline link label on /feed; falls back to "Read more"
  // Put this entry in the home article row beside the blog cards. Only for an
  // entry with no article of its own: an entry linking /blog/<slug> would sit
  // there twice, once as itself and once as the post (2026-09-22, two Pikafish
  // cards on the homepage). announcement-links.test.ts holds the rule.
  showInHomeArticleWidget?: boolean;
  // The homepage News row links straight to `href` instead of this entry on
  // /feed. Only for an entry whose headline is the whole offer, so the reader
  // loses nothing by skipping /feed (#1058: Play Brian took two hops).
  rowLinksToHref?: boolean;
};

const baseAnnouncements: Announcement[] = [
  {
    date: '2026-12-29',
    kind: 'article',
    headline: 'How the 2026 Taiwan Xiangqi Championship was won.',
    body: "The final went to a sixth game after five draws, and Chen Kuo Hsin beat Zhuang Wen-ru for the title. The article goes through the moves that decided it, and a study holds all six games with the engine's lines.",
    href: '/blog/taiwan-xiangqi-championship-2026',
    cta: 'Read the article',
  },
  {
    date: '2026-12-26',
    kind: 'update',
    headline: 'Every game now has its own page: open it and make a move.',
    body: 'Fifteen games, from xiangqi and jieqi to Go and gomoku. Each page opens on the board with the computer ready, and you need no account to play.',
    href: '/play',
    cta: 'Pick a game',
    rowLinksToHref: true,
  },
  {
    date: '2026-12-24',
    kind: 'update',
    headline: '@rebirthfox333 explains a whole banqi game against Misty Level 8.',
    body: 'The study goes move by move, and the idea running through it is control of the centre. It was written in Chinese, and the site shows an English translation.',
    href: '/study/S9ttVSXo',
    cta: 'Open the study',
  },
  {
    date: '2026-12-22',
    kind: 'article',
    headline: 'In xiangqi, the side that checks or chases forever loses.',
    body: 'The WXF rules on perpetual check and chase, in eight examples you can play through, and how they differ from chess.',
    href: '/blog/xiangqi-perpetual-check-and-chase',
    cta: 'Read the article',
  },
  {
    date: '2026-12-18',
    kind: 'article',
    headline: 'How Fan Wang cut our fog bot from 7 GB of memory to under 1 GB.',
    body: 'Most of the memory our fog bot used held nothing it needed. Three fixes by Fan Wang took its heaviest test game from 7,017 MB to 937 MB, with the same moves.',
    href: '/blog/misty-memory',
    cta: 'Read the article',
  },
  {
    date: '2026-12-18',
    kind: 'update',
    headline: 'Game of the Week #2: Hu Jiayi vs Chen Xinglin.',
    body: "From round 3 of the women's section of the 2026 National Xiangqi Individual Championship. The game turned on move 41, when Chen Xinglin played the chariot from c4 to e4 and went from 89% to 15% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.",
    href: '/study/dpHAOt3z',
    cta: 'Open the study',
  },
  {
    date: '2026-12-16',
    kind: 'update',
    headline: 'Pick a flair for your avatar.',
    body: 'Choose one of the twelve zodiac animals, or a piece from your favourite game. It shows beside your name across the site.',
    href: '/account/settings#flair',
    cta: 'Choose your flair',
  },
  {
    date: '2026-12-16',
    kind: 'update',
    headline: 'See your record against every friend.',
    body: 'The Friends page shows who you follow, who is online, and how your games against each of them stand. Tap a score for the full head-to-head: the running score, your openings and the top moments.',
    href: '/friends',
    cta: 'Open Friends',
  },
  {
    date: '2026-12-16',
    kind: 'article',
    headline: 'A guide to playing xiangqi free on Mistboard.',
    body: 'Analyze any position with Pikafish in your browser, get your games reviewed, and play people or 10 bots. The guide walks through each part, and no account is needed to play.',
    href: '/blog/xiangqi-online',
    cta: 'Read the article',
  },
  {
    date: '2026-12-13',
    kind: 'update',
    headline: 'Fanfanqi games can be rated.',
    body: 'Live and by correspondence, in a pool of its own. Pick Rated when you start a game against a signed-in player.',
    href: '/?play=lobby&gameSpecId=ffq-banqi',
    cta: 'Find an opponent',
  },
  {
    date: '2026-12-13',
    kind: 'update',
    headline: 'Go has an analysis board and a board editor.',
    body: 'Save a finished game as a study from its review, with komi and dead stones kept. Every computer level now plays KataGo, and the easier ones play like people of that strength.',
    href: '/analysis/go',
    cta: 'Open the Go board',
  },
  {
    date: '2026-12-13',
    kind: 'update',
    headline: 'Set your own time when you look for an opponent.',
    body: 'Custom clocks now work for games against people online, rated by the length of the clock.',
    href: '/?play=lobby',
    cta: 'Find an opponent',
  },
  {
    date: '2026-12-12',
    kind: 'release',
    headline: 'Go 9x9 is open to everyone.',
    body: 'Play the computer at eight levels, or play a friend. Games between two signed-in accounts can be rated.',
    href: '/?play=computer&gameSpecId=go',
    cta: 'Play Go',
  },
  {
    date: '2026-12-15',
    kind: 'article',
    headline: 'Is Jungle a draw? Help pick the rule.',
    body: 'People have drawn KataGo, the strongest Jungle Chess bot we know of, 19 times in 121 games. The article shows how those draws happened and sets out four rules we could play by.',
    href: '/blog/is-jungle-a-draw',
    cta: 'Read the article',
  },
  {
    date: '2026-12-11',
    kind: 'update',
    headline: 'Translate the homepage chat.',
    body: 'Signed in, you can read messages in your own language and switch back to the original.',
    href: '/',
    cta: 'Open the chat',
  },
  {
    date: '2026-12-11',
    kind: 'update',
    headline: 'Turn a finished game into a study in one click.',
    body: 'Start a new study or add to one of yours, in six games.',
    href: '/study',
    cta: 'Browse studies',
  },
  {
    date: '2026-12-11',
    kind: 'update',
    headline: 'Analysis boards for Fanfanqi and Three Kingdoms Banqi.',
    href: '/analysis/ffq-banqi',
    cta: 'Open the Fanfanqi board',
  },
  {
    date: '2026-12-11',
    kind: 'update',
    headline: 'Profiles have a new look.',
  },
  {
    date: '2026-12-11',
    kind: 'update',
    headline: 'Set your own time.',
    body: 'Choose 30 seconds to an hour for casual games against a bot or by invite link. 30+20 is also new, with its own Classical rating.',
    href: '/?play=computer&gameSpecId=xiangqi',
    cta: 'Start a game',
  },
  {
    date: '2026-12-09',
    kind: 'release',
    headline: 'Chinese Checkers is open to everyone.',
    body: 'Play the computer at seven levels, or play a friend. Games between two signed-in accounts can be rated.',
    href: '/?play=computer&gameSpecId=chinese-checkers',
    cta: 'Play Chinese Checkers',
  },
  {
    date: '2026-12-04',
    kind: 'update',
    headline: 'Game of the Week #1: Yin Sheng vs Zhang Xuechao.',
    body: "From the 2026 National Xiangqi Individual Championship. The game turned on move 48, when Zhang Xuechao played the cannon from b5 to b6 and went from 44% to 9% by Pikafish's count. The study marks the mistakes and shows the engine's line beside each one.",
    href: '/study/BuPOJllp',
    cta: 'Open the study',
  },
  {
    date: '2026-12-04',
    kind: 'article',
    headline: 'How Meng Fanrui won the 2026 national title.',
    body: "Meng Fanrui, 18, won China's national individual championship on 29 November. Twice he lost the first game of a match and had to win the next. The article goes through his five matches, and a study holds all 17 knockout games with the engine's lines.",
    href: '/blog/meng-fanrui-2026-national-title',
    cta: 'Read the article',
  },
  {
    date: '2026-12-03',
    kind: 'update',
    headline: 'The fog bots are staying.',
    body: 'Misty keeps playing Fog Chess and Fog Xiangqi after December 8. She now sleeps when nobody is playing, so a game started after a quiet spell takes about ten seconds before her first move.',
    href: '/blog/fog-future',
    cta: 'Read the article',
  },
  {
    date: '2026-11-26',
    kind: 'update',
    headline: 'A Bold piece set, and Green and Pine boards.',
    body: 'Xiangqi has a new piece set, Bold, with heavy plain characters that read at a glance on a small screen. Two boards come with it: Green, a light green board, and Pine, a wood grain board with a frame. Pick them under Xiangqi piece set and Board color in your display settings.',
    href: '/?play=computer&gameSpecId=xiangqi',
    cta: 'Play xiangqi',
  },
  {
    date: '2026-11-26',
    kind: 'update',
    headline: 'Fanfanqi game review now shows the better move.',
    body: "In a Fanfanqi game review, Misty's better move is now drawn on the board wherever a move was missed, and named in the advice beside it. You can try your own moves as a branch off the game, as long as they do not flip a piece or capture a face-down one, since what those would reveal is hidden. Grades load sooner, and the board is larger on a desktop.",
    href: '/?play=computer&gameSpecId=ffq-banqi',
    cta: 'Play Fanfanqi',
  },
  {
    date: '2026-11-26',
    kind: 'update',
    headline: 'Play Fanfanqi by correspondence.',
    body: 'Fanfanqi now has correspondence games: one, two, three or seven days a move, and we email you when it is your move. Correspondence Fanfanqi games are casual. Sign in to start one or join an open game.',
    href: '/correspondence?gameSpecId=ffq-banqi',
    cta: 'Play by correspondence',
  },
  {
    date: '2026-11-26',
    kind: 'update',
    headline: 'Quick chat now reads in your own language.',
    body: "The quick chat buttons in a game now send Hi, Good luck, Good game and Thanks. Each one shows in the reader's language, so an English player's Good luck reaches a Chinese reader in Chinese, and the other way round. Anything you type yourself shows as you wrote it.",
    href: '/?play=lobby',
    cta: 'Find an opponent',
  },
  {
    date: '2026-11-18',
    kind: 'article',
    headline: 'A player page for Meng Fanrui.',
    body: "The men's 2025 Chinese Xiangqi Association champion, who won the year-end final in a rapid playoff and finished the year first on the points list. The page replays three of his 2026 wins, with the engine's best lines branching off the game at each turning point, in English and Chinese.",
    href: '/blog/meng-fanrui',
    cta: 'Read the article',
  },
  {
    date: '2026-11-17',
    kind: 'release',
    headline: 'Jungle Chess now has seven Misty levels.',
    body: 'Misty used to play Jungle Chess at one strength. Levels 1 to 6 are new and easier, Level 7 is the Misty you know, and KataGo still sits above them all. Pick a level on the bot card or when you start a game against the computer.',
    href: '/?play=computer&gameSpecId=jungle',
    cta: 'Play Jungle Chess',
  },
  {
    date: '2026-11-17',
    kind: 'article',
    headline: 'The fog bots go offline on December 8.',
    body: "Misty, the bot for Fog Chess and Fog Xiangqi, stops playing on December 8, 2026. Games against a friend, both rules pages and every finished game stay. Beat Misty while signed in before then and that game's legacy badge stays on your profile. The article explains why the bots cost too much to run and what it would take to bring them back.",
    href: '/blog/fog-future',
    cta: 'Read the article',
  },
  {
    date: '2026-11-15',
    kind: 'release',
    englishOnly: true,
    headline: 'Fanfanqi is open to everyone.',
    body: 'Play Fanfanqi against Misty, find an opponent or invite a friend. Each side starts with 60 HP on a 4 by 8 board. Flip hidden pieces and capture to bring your opponent to zero. All games are casual. The English rules explain capture damage, cannon shots and the chase limit.',
    href: '/rules/fanfanqi',
    cta: 'Read the English rules',
  },
  {
    date: '2026-11-15',
    kind: 'release',
    headline: 'Challenge someone you follow to a game right now.',
    body: 'Open Play, choose Friend, then Pick a player. The list shows the people you follow and the people who follow you, and which of them are online. Your invitation reaches them on whatever page they are on, and they have a minute to accept. Then you are both in the game. Sign in to play. You can turn off incoming invitations in settings.',
    href: '/?play=friend',
    cta: 'Challenge a player',
  },
  {
    date: '2026-11-13',
    kind: 'release',
    headline: 'Correspondence games can now be rated.',
    body: 'When you start a correspondence game or challenge someone to one, you can choose Rated. Each variant has its own correspondence rating, separate from your live ratings, and it shows on your profile. Games stay casual unless you pick Rated. Engines and other outside help are not allowed in rated games.',
    href: '/correspondence',
    cta: 'Play by correspondence',
  },
  {
    date: '2026-11-10',
    kind: 'release',
    headline: 'Three Kingdoms Banqi is open to everyone.',
    body: 'Play casual Three Kingdoms Banqi with a friend, find an opponent in the lobby, or play Misty. Flip pieces on a 9x5 board, capture with xiangqi moves, and race to 100 points. All games are unrated.',
    href: '/?play=computer&gameSpecId=three-kingdoms-banqi',
    cta: 'Play Three Kingdoms Banqi',
  },
  {
    date: '2026-11-09',
    kind: 'release',
    headline: 'Banqi and Flip Jungle now have eight bot levels.',
    body: 'Each used to have one bot. In both, Levels 1 to 6 are new and easier, Level 7 is the bot you know, and Level 8 is new: a small neural net trained on the engine’s own games. In banqi it beat Level 7 by 219 Elo in a 120-game match; in Flip Jungle it beat the old bot by 139 Elo at equal thinking time.',
    href: '/?play=computer&gameSpecId=banqi',
    cta: 'Play banqi',
  },
  {
    date: '2026-11-09',
    kind: 'release',
    headline: 'Play a correspondence game against Brian H. Liou, who builds Mistboard.',
    body: 'A person, not a bot. Start a casual game from one card on the correspondence page: pick a variant and a side, and each of you has two days per move. Sign in to play.',
    href: '/correspondence',
    cta: 'Play Brian H. Liou',
    rowLinksToHref: true,
  },
  {
    date: '2026-11-08',
    kind: 'status',
    headline: '10,000 games played on Mistboard.',
    body: 'How the first 10,000 games came in, what people played, and who played them. Thank you for playing.',
    href: '/blog/ten-thousand-games',
    cta: 'Read the post',
  },
  {
    date: '2026-11-08',
    kind: 'update',
    headline: 'Jieqi now judges a perpetual chase.',
    body: 'Perpetual check still loses, and now so does a perpetual chase: when a position repeats a third time with no check in the cycle, a player who attacked the same piece on every move loses. This follows the rule of the jqe engine. A game with no capture is now a draw after 40 moves each instead of 60. Games started before the change keep the old rules.',
    href: '/rules/jieqi',
    cta: 'Read the rules',
  },
  {
    date: '2026-11-07',
    kind: 'release',
    headline: 'Gomoku is open to everyone.',
    body: 'Play casual freestyle Gomoku on a 15x15 board with dealt openings, challenge a friend to a rated game, or play the Rapfi bot at eight levels. Rated games use 1+1, 3+2 or 5+5 clocks and require both players to sign in.',
    href: '/?play=computer&gameSpecId=gomoku',
    cta: 'Play Gomoku',
  },
  {
    date: '2026-11-02',
    kind: 'release',
    headline: 'AB-JChess is the top jieqi bot again.',
    body: "AB-JChess-20261031, a new release by Huorongrong and Laoxu (Kouza) built on jqe's open-source code, beat jqe 306 games to 227 with 67 draws over 600 games. It now sits one level above jqe, which stays on the ladder.",
    href: '/bot/ab-jchess',
    cta: 'Play AB-JChess',
  },
  {
    date: '2026-11-01',
    kind: 'update',
    headline: 'Puzzle Dashboard: your results, your history, and the puzzles you missed.',
    body: 'Sign in and the Puzzle Dashboard shows how many puzzles you played and solved over recent days, and how you performed. Puzzle history lists every attempt, and To replay serves the puzzles you missed again.',
    href: '/puzzles/dashboard',
    cta: 'Open the dashboard',
  },
  {
    date: '2026-11-01',
    kind: 'update',
    headline: 'Puzzle Storm: as many puzzles as you can in three minutes.',
    body: 'Puzzle Storm starts a three-minute clock and serves puzzles one after another. A wrong move costs 10 seconds, and a run of correct solves wins time back. When the clock runs out, you can go back through every puzzle in the run.',
    href: '/puzzles?mode=storm',
    cta: 'Play Puzzle Storm',
  },
  {
    date: '2026-10-31',
    kind: 'update',
    headline: 'Choose a puzzle difficulty, and see your puzzle rating over time.',
    body: 'Pick a difficulty from Easiest to Hardest on the puzzle page, and it is remembered between visits. Your profile now charts your puzzle rating, one point per day, and lists each day you did puzzles in Activity. After a puzzle you can also report a problem with it.',
    href: '/puzzles',
    cta: 'Open puzzles',
  },
  {
    date: '2026-10-30',
    kind: 'update',
    headline: 'Puzzle Streak, and puzzles by theme.',
    body: 'Puzzle Streak serves puzzles that get harder as you go, with no clock and one skip, and one wrong move ends the run. The new themes page lets you train one theme at a time, such as a single mate pattern. Each puzzle now plays in the moves of the game it came from before you start.',
    href: '/puzzles?mode=streak',
    cta: 'Start a streak',
  },
  {
    date: '2026-10-29',
    kind: 'update',
    headline: '3D pieces, and banqi tiles that turn over.',
    body: 'Xiangqi, jieqi, banqi and Flip Jungle pieces can now stand in 3D: pick 3D under Pieces in the board settings. A banqi tile turns over when it is revealed, and stepping through a finished game glides each move into place.',
    href: '/?play=computer&gameSpecId=banqi',
    cta: 'Play banqi',
  },
  {
    date: '2026-11-03',
    kind: 'article',
    headline: 'The shortest xiangqi stalemate we know: 21 plies.',
    body: 'In xiangqi a side with no legal move loses. The shortest stalemate we know leaves Black with eight pieces and nothing to play after Red’s 11th move. No stalemate is possible in under 9 plies, so 9 to 20 is open.',
    href: '/blog/shortest-stalemate-xiangqi',
    cta: 'Read the article',
  },
  {
    date: '2026-10-30',
    kind: 'article',
    headline: 'A solved banqi endgame: chariot and horse against chariot, horse and soldier.',
    body: 'A Mistboard player told us our 40-move draw rule was too short for the endings where three pieces beat two. We solved one with a tablebase: red wins in 67 moves, but nothing is captured until move 44. Step through the win with every legal move’s result under the board, and play any of them yourself.',
    href: '/blog/banqi-chariot-endgame',
    cta: 'Read the article',
  },
  {
    date: '2026-10-27',
    kind: 'article',
    headline: 'jqe against AB-JChess: the 300-game match.',
    body: 'jqe won 171 games to 114 with a network about 90 times smaller. The write-up shows the games where the two engines disagreed about who was winning, and why AB-JChess lost a chariot in game 152.',
    href: '/blog/jqe',
    cta: 'Read the article',
  },
  {
    date: '2026-10-25',
    kind: 'release',
    headline: 'Xiangqi Mahjong has launched.',
    body: 'A folk game from Taiwan that plays one xiangqi set as mahjong tiles. Draw and discard until you hold five tiles that make one set of three and a pair. Play Misty, a friend or the lobby at anything from 1+1 to 10+5; a rated game counts the whole six-hand match. The rules page draws every winning hand.',
    href: '/rules/xiangqi-mahjong-32',
    cta: 'Read the rules',
  },
  {
    date: '2026-10-23',
    kind: 'release',
    headline: 'The classical opening manuals are online.',
    body: "The Plum Blossom Manual and six books in its family, the Eighteen Variations of the Golden Roc, Unrivaled Since Leaving the Cave, the handicap games of Secret in the Tangerine, and the two games in the Forest of Affairs, usually counted as the oldest recorded xiangqi games, join the shelf. Two hundred and thirty-five full games from the opening position, each labelled with the book's own opening name. Positions come from dpxq.com and are credited on every chapter.",
    href: '/study/YH1gyhLe',
    cta: 'Open the manual',
  },
  {
    date: '2026-10-22',
    kind: 'release',
    headline: 'Meet jqe, the new top jieqi bot.',
    body: 'jqe is an open-source jieqi engine by Devin O’Keefe. Over 300 games against AB-JChess, the top bot until today, it won 171, drew 15 and lost 114. It now sits one level above AB-JChess, which stays on the ladder. Every game of the match is in a study.',
    href: '/bot/jqe',
    cta: 'Play jqe',
  },
  {
    date: '2026-10-18',
    kind: 'release',
    headline: 'Meet General Blunder, a xiangqi bot that tries to lose.',
    body: 'General Blunder is a strong engine playing backwards: it checks every move and plays the one that is worst for itself. Most turns a checkmate or a free piece is waiting for you, so it is a good first opponent and a fast way to practise spotting mates. Can you find them all?',
    href: '/bot/general-blunder',
    cta: 'Play General Blunder',
  },
  {
    date: '2026-10-17',
    kind: 'update',
    headline: 'Mistboard is rebuilt for phones.',
    body: "On a phone the site now has a one-row header and a full-screen menu with every page grouped by section. Home opens on the live board and Play, game setup slides up as a sheet with Start game always in reach, and the footer's links live in the menu. A game now fits one screen with no scrolling: the board, both clocks, the moves and the action bar stay in view, and game info and chat open from the menu in the bar. On a computer nothing changes.",
    href: '/?play=computer&gameSpecId=xiangqi',
    cta: 'Play xiangqi',
  },
  {
    date: '2026-10-15',
    kind: 'update',
    headline: 'A new look for the International pieces.',
    body: 'The International set is redrawn: one dark ring on both sides, larger pieces, and rounded squares on the Square grid board. On the Square grid, the last move now lights the square the piece left and rings the piece that moved. Change the set or the board in your display settings.',
    href: '/?play=computer&gameSpecId=xiangqi',
    cta: 'Play xiangqi',
  },
  {
    date: '2026-10-16',
    kind: 'article',
    headline: 'A player page for Zuo Wenjing.',
    body: "The 2022 women's world champion, and a double gold medallist at the 2023 Asian Games. The page follows her title run in Kuching and her 2026 season, with five of her games on the board, in English and Chinese. All 32 of her games are in a study with the engine's judgments and lines.",
    href: '/blog/zuo-wenjing',
    cta: 'Read the article',
  },
  {
    date: '2026-10-14',
    kind: 'update',
    headline: 'Banqi now shows reveal odds.',
    body: 'The face-down tally under a banqi board now gives the chance of each piece turning up on the next flip, counted only from what both players can already see. It is on for both players and spectators, rated games included. Banqi boards also show coordinates when Board coordinates is on in your display settings, and a finished room keeps the tally of what stayed face-down.',
    href: '/?play=computer&gameSpecId=banqi',
    cta: 'Play banqi',
  },
  {
    date: '2026-10-13',
    kind: 'article',
    headline: 'Fortress and Atomic Xiangqi are back on the drawing board.',
    body: 'Both are on hold while we redesign them: no new games, but finished games still replay and the rules pages stay up. Fortress needs a smaller xiangqi that keeps the feel of the full game without drops taking over. Atomic needs a cannon that follows the same rule as every other piece. Until then, drops live in Crazyhouse Xiangqi.',
    href: '/blog/fortress-and-atomic-xiangqi-on-hold',
    cta: 'Read the article',
  },
  {
    date: '2026-10-12',
    kind: 'article',
    headline: 'Why banqi needs a perpetual chase rule, shown with real games.',
    body: 'In banqi a chased piece often has only one safe square, so the chaser could force a draw by repetition. The article plays through the Mistboard games where that happened, compares what tournament rules and the popular apps do, and sets out our rule in full for anyone implementing it.',
    href: '/blog/banqi-perpetual-chase',
    cta: 'Read the article',
  },
  {
    date: '2026-10-11',
    kind: 'update',
    headline: 'Pro player pages now have photos.',
    body: "Seventy-five of the pro players we follow now have a portrait on their page, from the xiangqiqipu.com archive, which gave us permission to use them; each photo links back to that player's page there. Every player page also has their games, results by event, openings and official CXA rating.",
    href: '/players',
    cta: 'Browse the pro players',
  },
  {
    date: '2026-10-11',
    kind: 'article',
    headline: 'Looking for jieqi puzzles: what 50 games turned up.',
    body: 'We scored 2,939 positions from 50 jieqi games, looking for puzzles. Four passed the rules our xiangqi puzzles go through, and none of them turns on a face-down piece: the hidden-piece answers were bets, or moves the tile hardly touched. Where skill does show is in timing a capture a face-down piece can make whatever it turns out to be. Every example is on a board you can step through.',
    href: '/blog/jieqi-puzzle-search',
    cta: 'Read the article',
  },
  {
    date: '2026-10-10',
    kind: 'release',
    headline: 'Secrets of Strategy and the Dream of Divine Strategy are online.',
    body: "Secrets of Strategy, a Qing manual in two volumes (159 full games and 176 compositions), and the Dream of Divine Strategy, a Ming book usually counted among the earliest xiangqi manuals that survive, join the shelf with three smaller collections of folk endgames (the Lakeshore Collection, the Plantain and Bamboo Studio Manual, and Masterpieces from the Plantain Window, 1879) and the endgame half of Secret in the Tangerine (1632). Six hundred and eighty-two more problems and games, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every chapter.",
    href: '/study/l58sCO72',
    cta: 'Open volume one',
  },
  {
    date: '2026-10-09',
    kind: 'article',
    headline: 'The longest forced mates in xiangqi, played out move by move.',
    body: 'A horse and a soldier against a general with both advisors and both elephants takes 65 moves to mate with best play on both sides, the longest of seven records pulled from xiangqi endgame tablebases. Every line is a chapter in a study you can step through, and five of the seven end with the loser having no legal move rather than in checkmate.',
    href: '/blog/longest-forced-mates-xiangqi',
    cta: 'Read the article',
  },
  {
    date: '2026-10-09',
    kind: 'article',
    headline: 'Xiangqi basic endgames: which material wins, which draws, and 46 to practice.',
    body: 'A reference table of 35 common xiangqi endgames, graded the way Chinese endgame manuals grade them, from certain win to certain draw, each checked against the chessdb.cn cloud database and shown on its own small board. The Practice page now has 46 endgames to play out against the computer, sorted by piece, wins first, then draws to hold, and the tablebase tells you when a move throws the result away. You can also set up any position in the board editor and play it out from there.',
    href: '/blog/xiangqi-endgames',
    cta: 'Read the article',
  },
  {
    date: '2026-10-09',
    kind: 'update',
    headline: 'Banqi: a chase can no longer force a repetition draw.',
    body: 'In banqi a player could chase the same piece back and forth until the position came up three times and the game was drawn. Now a chasing move may not make a position appear for the third time, so the chasing side has to play something else, and a repetition caused by a chase is never a draw. A chase that drives a piece onto new squares is not affected. Games started before the change keep the old rules.',
    href: '/rules/banqi',
    cta: 'Read the rules',
  },
  {
    date: '2026-10-08',
    kind: 'update',
    headline: 'Jieqi games now show what your face-down pieces could be.',
    body: "In a live jieqi game, a row beside each side's captured pieces now lists what that side's face-down pieces could still turn out to be, with how many of each remain and the chance of each. It counts only what the rules already show, so it is on for both players and spectators, rated games included.",
    href: '/?play=computer&gameSpecId=jieqi',
    cta: 'Play jieqi',
  },
  {
    date: '2026-10-07',
    kind: 'update',
    headline: 'Jieqi review now marks the luck of every reveal with a die.',
    body: 'In a jieqi game review, every reveal and every capture of a face-down piece now has a die on the board: teal when the draw helped, violet when it hurt, and more pips for a bigger swing. Hover or tap the piece to see what it was, how likely it was, and what it could have been. The move marks on a capture of a face-down piece now judge what the capturer could know, not what the piece turned out to be.',
    href: '/games/search?variant=jieqi',
    cta: 'Find a game',
  },
  {
    date: '2026-10-07',
    kind: 'update',
    headline: 'Jieqi now has a repetition rule: perpetual check loses.',
    body: 'Jieqi used to draw only after 120 plies without a capture, so a losing player could check forever and wait. Now the third repetition of a position ends the game. A player who gave check on every move of the cycle loses, as in xiangqi; any other repetition is a draw. Games started before the change keep the old rules.',
    href: '/rules/jieqi',
    cta: 'Read the rules',
  },
  {
    date: '2026-10-08',
    kind: 'release',
    headline: "Master games now show the engine's advantage chart.",
    body: "Game chapters in Mistboard's own xiangqi studies now open with the advantage chart, the move marks and accuracy, as in a game review. Chapters set up from a position, such as compositions, have no chart. On the player pages, a board whose game is in the broadcast archive has the chart under it: click it to jump to any move, or hide it from the board menu.",
    // Every board on the Cao Yanlei page is a broadcast game, so every one
    // draws the chart; the other player pages have a mix.
    href: '/blog/cao-yanlei',
    cta: 'See the Cao Yanlei page',
  },
  {
    date: '2026-10-06',
    kind: 'article',
    headline: 'A player page for Tony Fung.',
    body: "Hong Kong's 2022 world championship finalist, who scored nine points from ten in this year's qualifier for China's top league. The page follows his last fourteen months and his run to the 2022 final in Kuching, with five of his games on the board, in English and Chinese. All 47 of his games are in a study with the engine's judgments and lines.",
    href: '/blog/tony-fung-ga-zen',
    cta: 'Read the article',
  },
  {
    date: '2026-10-06',
    kind: 'release',
    headline: 'Play jieqi by correspondence, one move a day.',
    body: 'The homepage has a new Jieqi by correspondence button. You get a day for each move, and if you are away, we email you when it is your move. It needs an account, and a guest who signs up from the button needs no second click: you join the oldest open game, or yours is posted for the next player who presses it.',
    // The correspondence page with its start form set to jieqi, one day a
    // move. Not /?corr=jieqi: that runs the quick pair on arrival and counts
    // as a guest's return from sign-up in the card's analytics.
    href: '/correspondence?gameSpecId=jieqi&days=1',
    cta: 'Play by correspondence',
  },
  {
    date: '2026-10-06',
    kind: 'release',
    headline: 'Forty-five of 172 classical xiangqi problems have only one solution.',
    body: 'An exhaustive solver went through every short continuous-check composition in a Ming manual, a Qing manual and a modern collection, asking whether the printed solution is the only one. Most of the rest have a second winning line somewhere in the tree, and nine records in the wider corpus are refuted inside their own printed solution. Every finding replays in a study.',
    href: '/blog/solver-audit',
    cta: 'Read the post',
  },
  {
    date: '2026-10-03',
    kind: 'release',
    headline: 'KataGo is the new top Jungle Chess bot.',
    body: "hzyhhzy's KataGomo, built on KataGo with Kouza's Dandelion 4 network, learned Jungle Chess by playing itself and now sits above Misty. It beat Misty 82 to 0 in 200 games, with 118 draws. Misty stays the default; KataGo is the stronger pick.",
    href: '/blog/katago-jungle',
    cta: 'Read the post',
  },
  {
    date: '2026-10-02',
    kind: 'release',
    headline: 'Crazyhouse Xiangqi has launched.',
    body: 'Chinese chess with crazyhouse drops: a piece you capture joins your hand, and on any turn you may drop it instead of moving, on any empty point where that piece could stand. Each side starts with its advisors and elephants in hand, and they roam their own half of the board. A drop may give check, and may mate. Eight bot levels, a friend or the lobby; the analysis board runs Fairy-Stockfish in your browser.',
    // Points at the board, not /rules/crazyhouse-xiangqi. Written while that
    // page was held back for polish; it is public now, and the launch entry
    // keeps the play link (Brian, 2026-10-02).
    href: '/?play=computer&gameSpecId=crazyhouse-xiangqi',
    cta: 'Play Crazyhouse Xiangqi',
  },
  {
    date: '2026-10-02',
    kind: 'release',
    headline: 'Every game on Mistboard can now be played rated.',
    body: 'Sign in and use Find opponent. A rated game between two signed-in players now counts in every variant: xiangqi, jieqi, Banqi, Jungle, Flip Jungle, and Duck, Fog, Fortress and Atomic Xiangqi. Games against a friend or a bot stay casual.',
    href: '/?play=lobby',
    cta: 'Find an opponent',
  },
  {
    date: '2026-10-02',
    kind: 'release',
    headline: 'The homepage starts a game in one click.',
    body: "Pick a game, set the bot's level and clock, and press Play. Each row remembers your last pick, and Play again reruns your last game. The Play a person tab shows anyone waiting and every open correspondence game, with a casual or rated switch.",
  },
  {
    date: '2026-10-02',
    kind: 'release',
    headline: 'Games played on Mistboard are now free to download.',
    body: 'The new game data page has a file for each variant and month since June, about 1,100 games so far, free to use under CC BY 4.0. Jieqi, Banqi and Flip Jungle files record what each flipped piece turned out to be, so every game replays from the file alone. Game search now covers every variant too.',
    href: '/data',
    cta: 'See the files',
  },
  {
    date: '2026-10-02',
    kind: 'release',
    headline: 'AB-JChess is the new top jieqi bot.',
    body: 'An open-source jieqi engine by Huorongrong and Laoxu (Kouza), with its own neural network, now sits above Pikafish Level 8. It beat full-strength Pikafish 248 to 136 in 400 games. The post shows where the difference is, in the positions people beat Pikafish in.',
    href: '/blog/ab-jchess',
    cta: 'Read the post',
  },
  {
    date: '2026-10-01',
    kind: 'release',
    headline: 'Jieqi now has eight bot levels.',
    body: 'Until now every jieqi game against the computer was against Pikafish at full strength, and since August 23 people have beaten it 14 times in 596 games. Levels 1 to 7 are new and easier; Level 8 is the bot you know. The post walks through how the 14 were won, each game opening at the moment it turned.',
    href: '/blog/jieqi-bot-wins',
    cta: 'Read the post',
  },
  {
    date: '2026-09-30',
    kind: 'status',
    headline: '1,000 games played on Mistboard.',
    body: 'Since June 1, people have finished 1,000 games here, nearly 800 of them in September, and jieqi leads by far. Thank you for playing, for the bug reports, and for supporting the site. Ideas go on the forum; anything private goes through the Contact page.',
    href: '/blog/one-thousand-games',
    cta: 'Read the post',
  },
  {
    date: '2026-09-26',
    kind: 'release',
    headline: "Guess the move where this year's professional games turned.",
    body: 'A new study of short lessons from the 2026 Chinese professional events. Each one opens on the move before the game turned, with both players named at the board: find a better move than the one played, and the reply is played for you. A wrong guess just takes another try, no button, and the hint names the piece to move.',
    href: '/study/UDfYudFF',
    cta: 'Try the lessons',
  },
  {
    date: '2026-09-25',
    kind: 'release',
    headline: 'Follow the Chinese professional events in English.',
    body: "Broadcasts follows this year's Chinese professional xiangqi events round by round: event pages with standings (team leagues show their matches and table), a calendar of what is coming, and every finished game reviewed by the engine, with the advantage chart and the move marks. Games download as PGN, a link can open on a single move, and any game embeds on your own page. The Asian Individual Championship, October 2 to 8, already has its pages.",
    href: '/broadcast/xiangqi',
    cta: 'Open Broadcasts',
  },
  {
    date: '2026-09-25',
    kind: 'release',
    headline: 'A page for every Chinese professional player.',
    body: "Every player on the Chinese Xiangqi Association's lists now has a page: record by colour, head to head, openings named in English, and rating history since 2019. Titles (GM, IM, FM, NM) come from the CXA's grade lists and the WXF's international titles, each with its source. Pro teams rank by their top five players.",
    href: '/players',
    cta: 'Find a player',
  },
  {
    date: '2026-09-25',
    kind: 'update',
    headline: 'The xiangqi rules, rewritten for chess players.',
    body: 'The rules page now starts from what a chess player already knows: the six rules that catch you out, the setup, repetition as the site scores it (perpetual check loses), common mistakes, the three notations and a first opening. A famous game plays out in the page.',
    href: '/rules/xiangqi',
    cta: 'Read the rules',
  },
  {
    date: '2026-09-25',
    kind: 'update',
    headline: 'A Jungle board, and animal pieces without the disc.',
    body: 'Xiangqi has a new board under Board: the square grid on a green lawn, a cream rug in each palace and a painted river, made with children in mind. Jungle and Flip Jungle turn green with it. The Animal (no disc) piece set draws the animal pieces without their cream disc, a little larger.',
  },
  {
    date: '2026-09-22',
    kind: 'release',
    headline: 'The Bamboo Fragrance Studio Manual and the Hundred Games Manual are online.',
    body: "The Bamboo Fragrance Studio Manual (1800, three collections) and the Hundred Games Manual (1801), the other two of the four great Qing manuals, join the shelf with the Hundred Variations Manual (1522) and its Tongzhi-era sequel, the Wondrous Variations Manual: the oldest surviving printed xiangqi composition books. Three hundred and ninety-two more problems, each on its own board with the book's line played out as the mainline and the original title kept beside the English one. Positions come from dpxq.com and are credited on every composition.",
    href: '/study/skQCPvEv',
    cta: 'Open volume one',
  },
  {
    date: '2026-09-22',
    kind: 'article',
    headline: 'Pikafish on Mistboard.',
    body: 'Pikafish is the open-source xiangqi engine built from Stockfish, and most people run it from a download and a separate interface. Here it runs in the page: play it as it comes or start lower on an eight-level ladder, play it at jieqi, or hand it a finished game to review. Free, no sign-up, nothing to install, and it works on a phone.',
    href: '/blog/pikafish',
    cta: 'Read the article',
  },
  {
    date: '2026-09-21',
    kind: 'release',
    headline: 'Pikafish now runs in your browser for xiangqi analysis.',
    body: 'Local analysis for xiangqi used Fairy-Stockfish with a small net. It now runs Pikafish itself, at full strength on its own net, the same one our server bots play with: on the analysis board and in game review, with the gear settings (best-move arrows, several lines, search effort) as before. The net is 51 MB and downloads once; after that nothing you analyze leaves your machine. Fortress, atomic and duck keep Fairy-Stockfish, and the dark variants keep Misty.',
    href: '/analysis/xiangqi',
    cta: 'Open the analysis board',
  },
  {
    date: '2026-09-21',
    kind: 'update',
    headline: 'The Jungle tiger now jumps the river sideways.',
    body: 'Until today the tiger on Mistboard leapt a river lengthwise only and the lion both ways, the reading in English Wikipedia. The Chinese rule sets, and the digital versions most players come from, give both animals the same leap, so the tiger now has it too: on the board, in the bot and the analysis engine, on the rules page in three languages, and in the puzzles (one that the new jump refutes is withdrawn). Every earlier game stays legal as played; the change only adds moves.',
    href: '/rules/jungle',
    cta: 'Jungle rules',
  },
  {
    date: '2026-09-20',
    kind: 'status',
    headline: 'Wanted: a neural network for jieqi.',
    body: "Our jieqi bot is a hand-written classical engine, and a strong player beats it. Pikafish's jieqi branch has the search and a jieqi NNUE architecture but has never had weights to load; we trained ten nets on the classical engine's own evaluations and none beat it. If yours does over a 200-game match, it becomes the bot on this site, with your name on it. Banqi and Jungle are open on the same terms, and there is a best-of-eight against the jieqi bot for players.",
    href: '/champions',
    cta: 'See the open challenges',
  },
  {
    date: '2026-09-20',
    kind: 'update',
    headline: 'The jieqi bot no longer knows which of your captures took its hidden pieces.',
    body: "Jieqi reveals a captured face-down piece to the capturer only. The bot was being told its own remaining hidden pieces from the true state, so every time you took one of its dark pieces it learned what it had lost and revalued the rest. It now reasons from what a player in its seat may know. Its opponents' captured pieces stay known to it, as the rule allows.",
    href: '/changelog',
    cta: 'Read the changelog',
  },
  {
    date: '2026-09-17',
    kind: 'release',
    headline: 'Atomic Xiangqi has launched.',
    body: 'Chinese chess where every capture is an explosion: the piece that captures, the piece it takes and everything on the four points beside it are removed. Soldiers survive a blast; a general does not, so a capture next to the enemy general wins on the spot and you can never capture next to your own. The cannon is the one exception, its shot takes only its target. A threat to blow up the general counts as check for the repetition rule. Same set, same array, eight bot levels or a friend.',
    href: '/rules/atomic-xiangqi',
    cta: 'Study the rules',
  },
  {
    date: '2026-09-15',
    kind: 'release',
    headline: 'Two of the four great Qing composition manuals are online.',
    body: "Fragments of a Martial Mind (1800) and Deep Abyss, Wide Sea (1808) join the Elegant Pastime Manual: four hundred and seventy problems, each on its own board, with the book's line played out as the mainline and the original four-character title kept beside the English one. Positions come from dpxq.com and are credited on every composition. A problem whose recorded line does not survive replay, or whose diagram the engine reads differently from the book, is held back rather than published wrong. The other manuals on the same shelf follow over the coming weeks.",
    href: '/study/9AVw9eEJ',
    cta: 'Open the manual',
  },
  {
    date: '2026-09-11',
    kind: 'article',
    headline: 'Puzzles with more than one solution.',
    body: 'A solver found a real checkmate and the site told them to try again. The puzzle had two answers, and the grader knew one. Mate puzzles now follow the rule lichess settled on: every move of the solution must be the only mating move, except the last, where any mate counts. The 382 served puzzles that failed it are withdrawn, and the article walks through the position that started it.',
    href: '/blog/puzzles-with-more-than-one-solution',
    cta: 'Read the article',
  },
  {
    date: '2026-09-11',
    kind: 'status',
    headline: 'The statistics count visitor games only.',
    body: 'The games-played number on the home page and the statistics page now counts finished games between visitors, or a visitor and a bot, since the site opened in June. Engine matches, our own test games, and the games we played before anyone else had found the site are left out. That takes the number down to about a third of what it showed; the other two thirds was us.',
    href: '/stats',
    cta: 'See the statistics',
  },
  {
    date: '2026-09-11',
    kind: 'release',
    headline: 'Duck Xiangqi has launched.',
    body: "Chinese chess with one duck that both players share. Make your move, then put the duck on any empty point. It blocks a horse's leg, an elephant's eye and the file between the generals, and it works as a cannon screen for whoever moves next, so the screen you build is never yours. There is no check: you win by capturing the general outright, and the two generals may now face each other down an open file, where flying the general is a capture. Play the eight-level bot or a friend.",
    href: '/rules/duck-xiangqi',
    cta: 'Study the rules',
  },
  {
    date: '2026-09-11',
    kind: 'release',
    headline: 'All six volumes of the Elegant Pastime Manual are online.',
    body: "The Elegant Pastime Manual is a Ming collection of xiangqi endgame compositions. Five hundred and forty-nine of its problems are here now, each on its own board, with the book's solution played out as the mainline and the original four-character title kept beside the English one. Around sixty are draw studies where the source gives its answer in prose rather than as a line, and those notes are quoted as written rather than guessed at. Positions come from dpxq.com and are credited on every composition. One problem is absent: the line recorded for number 479 stops being legal partway through, and half a solution is worse than none.",
    href: '/study/0Qi14WbN',
    cta: 'Open volume one',
  },
  {
    date: '2026-09-06',
    kind: 'update',
    headline: 'Patron checkout is open.',
    body: 'The Support page takes monthly subscriptions now, at $5, $10, $20, or $50. A subscription puts a heart badge on your profile and does nothing else: no Patron-only content, no gameplay advantage. Core play and learning stay free and are meant to. Subscriptions pay for the servers and the development time. Cancel from the billing portal at any point and the period you already paid for runs out.',
    href: '/patron',
    cta: 'Become a Patron',
  },
  {
    date: '2026-09-06',
    kind: 'release',
    headline: 'Practice the basic endgames against the engine.',
    body: 'Thirty-two positions from the book endgames, each with a goal instead of a stored answer. The engine plays the defense and grades you on whether the win is still there after your move. A chariot cannot break the full defense and three soldiers can, which is the sort of claim you only believe after failing to prove it. Endgames come first because their verdicts are the part of xiangqi an English speaker has the least access to. More sets will follow.',
    href: '/practice',
    cta: 'Try an exercise',
  },
  {
    date: '2026-09-06',
    kind: 'release',
    headline: 'Misty is open source.',
    body: 'The Fog of War chess engine you play here is on GitHub under the GPL, and installs from PyPI as misty-chess. It is a build of the architecture behind Obscuro, the first superhuman Fog of War chess AI, whose own code was never released. The engine article now says how it works, what version 1.6 fixed, and what is still wrong with it.',
    href: '/blog/misty',
    cta: 'How Misty plays',
  },
  {
    // Dated to the article's own date, a day after the platform page it links
    // back to, so the News row and the page never disagree about a post.
    date: '2026-09-04',
    kind: 'article',
    headline: 'What strong jieqi players believe about the opening.',
    body: 'Jieqi has no opening book. What it has is an argument, running on Chinese forums for years among players with thousands of games, that has never appeared in English. Five first moves ranked, why a face-down piece is a one-shot option you can waste, and the pawn push weighed against the crossed cannon on all six things you might reveal. Our own fifty games disagree with the ranking, and the engine declines the list altogether.',
    href: '/blog/jieqi-openings',
    cta: 'Read the article',
  },
  {
    date: '2026-09-03',
    kind: 'article',
    headline: 'What the site does with jieqi, on one page.',
    body: 'The jieqi page now says it in one place: play the engine or a friend, get a review that prices every flip separately from every choice you made, and run the same engine in your own browser on the analysis board. It reads in Simplified and Traditional Chinese too.',
    href: '/blog/jieqi-platform',
    cta: 'Read the article',
  },
  {
    date: '2026-09-03',
    kind: 'update',
    headline: 'Storm the Fortress: the Soldier crosses the river again.',
    body: 'Two rule changes. The Soldier goes back to the xiangqi rule it should always have had: one point forward on your own half, and the sideways step only once it has crossed the river. Crossing is the commitment it costs something to make. The Treasure now stays home for good, moving and dropping only on its own half, so the piece you are storming for cannot parachute into the fight. Engine self-play across five rule sets and a thousand games says the Soldier is what makes this game sharp: draws fall from 34% to 9% and a typical game runs half again as long.',
    href: '/rules/fortress-xiangqi',
    cta: 'Read the updated rules',
  },
  {
    date: '2026-09-03',
    kind: 'release',
    headline: 'Every game in progress, on one page.',
    body: 'Current games lists everything being played right now, across every variant: live games with their clocks, and correspondence games waiting on a move, each as a small board you can click into. Fog games appear as cards without a board until they end. When nothing is running, the page shows the open correspondence seeks and the most recent finished games instead. The games database moved to Advanced search under Tools.',
    href: '/games',
    cta: 'See current games',
  },
  {
    date: '2026-09-02',
    kind: 'release',
    headline: 'Put a Mistboard board in your own page.',
    body: 'Any finished game, Mistboard TV, the daily puzzle and the xiangqi analysis board now run inside an iframe, the way a study chapter already could. Copy a snippet from the developers page; no key needed. The read API behind the site is documented too, as an OpenAPI document at /api/openapi.json: games, watch feeds, puzzles, studies and the ladders.',
    href: '/developers',
    cta: 'See the developers page',
  },
  {
    date: '2026-09-02',
    kind: 'release',
    headline: 'Read the forum in your language.',
    body: 'Forum titles and posts written in Chinese now carry a Translate button for English readers, and English posts carry one for Chinese readers. A language model does the translating. The result is marked as machine translation, and one click brings the original back. Each post is translated once and then served from a cache, so the second reader never waits.',
    href: '/forum',
    cta: 'Open the forum',
  },
  {
    // Dated to the day the article becomes readable, not the day it was drafted.
    date: '2026-09-02',
    kind: 'article',
    headline: 'Where the puzzles come from.',
    body: 'Three thousand five hundred real games went through Pikafish looking for tactics. It found 10,503 blunders and published 1,211 of them. The whole pipeline is written up, including the parts that throw work away: two thirds of every blunder found dies because the position had more than one winning move, or because winning it took one obvious move.',
    href: '/blog/how-puzzle-mining-works',
    cta: 'Read the article',
  },
  {
    date: '2026-09-01',
    kind: 'release',
    headline: 'A ten-minute clock, on every game.',
    body: 'Ten minutes with a five-second increment is now on the time control list for every variant, and xiangqi and jieqi start there. A full board runs thirty to forty moves a side, which three minutes does not cover. The faster paces are all still there.',
    href: '/?play=computer',
    cta: 'Start a game',
  },
  {
    date: '2026-08-30',
    kind: 'update',
    headline: 'Sixty-one games from the Division A qualifier.',
    body: "China's top xiangqi league runs its qualifier in Hangzhou every August, and this year's three rounds are now here to replay in English, with the club names and the players romanized. Ten clubs, four boards a match, and an engine a click away on any position. The league itself starts in September.",
    href: '/broadcast/xiangqi/2026-league-qualifier',
    cta: 'Open the qualifier',
  },
  {
    // Matches the article's own date. A News item dated the 29th above a page
    // dated the 30th is the two surfaces disagreeing about the same post.
    date: '2026-08-30',
    kind: 'article',
    headline: 'The Xiangqi World Championship, and why it is not the senior title.',
    body: 'Nineteen editions since 1990, eleven winners, and a title that stayed in China until last September. Every champion, an annotated game for ten of them, and the reason the Chinese national championship is the harder one to win.',
    href: '/blog/xiangqi-world-championship',
    cta: 'Read the article',
  },
  {
    date: '2026-08-28',
    kind: 'release',
    headline: 'Paste a game, get a board.',
    body: 'Import takes a xiangqi game in whatever notation you happen to have: PGN, coordinates, WXF, or Chinese move text. It works out which one you pasted by replaying it, then hands you a browsable board with engine analysis. Nothing is published, and the game travels in the link.',
    href: '/import',
    cta: 'Import a game',
  },
  {
    date: '2026-08-28',
    kind: 'update',
    headline: 'Brilliant moves are marked now.',
    body: 'Xiangqi review adds !! and ! beside the mistake glyphs it already showed. A move earns !! when you give material up and the engine agrees it does not come back. Blunders were never the only thing worth seeing in your own game.',
    href: '/games/search',
    cta: 'Find a game',
  },
  {
    // Dated to the day the article actually became readable, not the day it was
    // announced. This went out on 2026-08-27 while the article was still a
    // draft, so its link 404d in production for two days. The guid carries the
    // date, so moving it resurfaces the item for anyone who got the dead link.
    date: '2026-08-29',
    kind: 'article',
    headline: 'Who Is the Greatest Xiangqi Player?',
    body: 'Nine hundred years of Chinese chess, and a championship only sixty-nine years old. Hu Ronghua, the men who came before the title existed, and the decade that was struck from the record.',
    href: '/blog/xiangqi-champions',
    cta: 'Read the article',
  },
  {
    date: '2026-08-28',
    kind: 'update',
    headline: 'A bigger video library, and one that reads Chinese.',
    body: 'The library is up to 61 hand-picked videos, ordered best first instead of by the date they were added, and it now opens in Chinese at its own address. Every entry has been checked against YouTube, so nothing on the shelf is a dead link.',
    href: '/videos',
    cta: 'Browse the library',
  },
  {
    date: '2026-08-27',
    kind: 'release',
    headline: 'Set up any position, then share it.',
    body: 'A board editor for eight variants: place pieces by hand, set the side to move, and hand the position straight to the analysis board. The analysis board also takes a FEN directly, and every position you build has its own link.',
    href: '/editor/xiangqi',
    cta: 'Open the editor',
  },
  {
    date: '2026-08-27',
    kind: 'release',
    headline: 'A head-to-head record on every finished game.',
    body: 'The review page gains a Crosstable with your record against that opponent in that variant, engines included, and Share and export hands you the game as PGN or JSON.',
    href: '/games/search',
    cta: 'Find a game',
  },
  {
    date: '2026-08-27',
    kind: 'update',
    headline: 'Chess titles count for verification now.',
    body: 'GM, IM, FM and the rest join the xiangqi titles. A verified title puts a badge beside your name wherever people are listed, and opens a coaching page students can find. Verification takes about two minutes.',
    href: '/blog/titled-players',
    cta: 'Read the article',
  },
  {
    date: '2026-08-27',
    kind: 'update',
    headline: 'Board coordinates, on every board that has them.',
    body: 'One switch in Display settings reaches the xiangqi family, the chess boards, and jungle. Xiangqi counts its files from each player’s own right, so the labels follow your move-notation setting and change sides when you flip the board.',
    href: '/account/settings/display',
    cta: 'Open settings',
  },
  {
    date: '2026-08-27',
    kind: 'update',
    headline: 'Follow a forum thread without refreshing it.',
    body: 'Watch a topic and the bell counts its unread replies. Quoting someone now tells them, and every source the bell reports has its own switch.',
    href: '/forum',
    cta: 'Join the forum',
  },
  {
    date: '2026-08-26',
    kind: 'release',
    headline: 'Studies read and write PGN.',
    body: 'Import a PGN to build a study, export one chapter or all of them, and add a finished game to a study from its link. The opening explorer sits beside the board while you work.',
    href: '/study',
    cta: 'Browse the studies',
  },
  {
    date: '2026-08-23',
    kind: 'article',
    headline: 'The Riverbank Cannon Problem.',
    body: 'Red’s opening cannon reaches the riverbank first, one move from firing down any of five files, and in fog you never see it coming. Whether that breaks the game came down to one elephant move, one poisoned defense, and a coin flip we priced with the engine.',
    href: '/blog/riverbank-cannon',
    cta: 'Read the article',
  },
  {
    date: '2026-08-23',
    kind: 'update',
    headline: 'Puzzles are rated by how hard they play.',
    body: 'A puzzle’s rating used to come from how many moves the mate took, which says little about how hard it is to find. It now comes from the position itself, so what you are served sits closer to your rating.',
    href: '/puzzles',
    cta: 'Solve puzzles',
  },
  {
    date: '2026-08-23',
    kind: 'update',
    headline: 'Pick a flair for your name.',
    body: 'Choose a small icon that shows beside your handle across the site, from the variant markers and xiangqi characters the boards already use. The bell also reports new followers and incoming challenges now.',
    href: '/account',
    cta: 'Edit your profile',
  },
  {
    date: '2026-08-22',
    kind: 'update',
    headline: 'Both house bots play stronger.',
    body: 'Misty runs version 1.6 in Fog Chess, which closes a queen hang it used to walk into. Pikafish now searches jieqi to full depth; it had been stopping early, which made it easier to beat than it should have been.',
    href: '/',
    cta: 'Find a game',
  },
  {
    date: '2026-08-22',
    kind: 'update',
    headline: 'Four times as many xiangqi puzzles.',
    body: 'The standard xiangqi set goes from 394 puzzles to 1,605, every one mined from a finished game and checked by the engine before it ships.',
    href: '/puzzles',
    cta: 'Solve puzzles',
  },
  {
    date: '2026-08-22',
    kind: 'release',
    headline: 'Move badges and best lines on every reviewable variant.',
    body: 'The move-judgment badge now sits on the board for all six variants with analysis, not xiangqi alone, and a blunder names the move that refutes it. Jieqi reveal plies get the ranked candidates the engine scored instead of a line, since nothing past a flip is knowable.',
    href: '/analysis',
    cta: 'Open the board',
  },
  {
    date: '2026-08-22',
    kind: 'article',
    headline: 'Separating skill from luck in flip games.',
    body: 'Half the moves in banqi, jieqi, and flip jungle are dice rolls, so a chess-style review blames you for variance. Game review splits every flip into the decision you made and the tile you got, and the article runs that over 52 human-versus-engine games.',
    href: '/blog/skill-vs-luck',
    cta: 'Read the article',
  },
  {
    date: '2026-08-13',
    kind: 'update',
    headline: 'What Patron support will cost.',
    body: 'The Support page lists the monthly amounts, what they include (a profile badge, no gameplay advantage), and the billing and refund terms in full. Checkout is not open yet.',
    href: '/patron',
    cta: 'See the amounts',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-08-13',
    kind: 'release',
    headline: 'A games database for xiangqi.',
    body: 'Search finished games from three sources in one place: the historical corpus, the tournament boards we broadcast, and games played here.',
    href: '/games/search',
    cta: 'Search the games',
  },
  {
    date: '2026-08-13',
    kind: 'release',
    headline: 'Perpetual check now loses in standard xiangqi.',
    body: 'Repeating a check forever used to draw. The checker has to vary or lose the game, which is how the published rulesets score it and how the course has always taught it.',
    href: '/rules/xiangqi',
    cta: 'Study the rules',
  },
  {
    date: '2026-08-08',
    kind: 'release',
    headline: 'Mistboard works on a phone.',
    body: 'Every page was swept at phone width: a full-size live board, lobby rows that still name the variant, and real touch targets on the controls you tap.',
    href: '/',
    cta: 'Find a game',
  },
  {
    date: '2026-08-08',
    kind: 'update',
    headline: 'Every composition has its own page.',
    body: 'Each endgame composition in the library is a page you can link to, and sharing one previews its own diagram rather than the site card.',
    href: '/study',
    cta: 'Browse the studies',
  },
  {
    date: '2026-08-03',
    kind: 'release',
    headline: 'Mistboard reads in Chinese.',
    body: 'Playing, watching, the forum, and the xiangqi rules pages are all available in Simplified and Traditional Chinese. Switch languages in the settings menu.',
    href: '/rules/xiangqi',
    cta: 'Study the rules',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-07-28',
    kind: 'release',
    headline: 'Rated games at every time control.',
    body: 'Bullet, blitz, and rapid each keep their own rating now, instead of rated meaning 3+2 only. Correspondence stays casual on purpose.',
    href: '/player',
    cta: 'See the leaderboard',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-07-23',
    kind: 'release',
    headline: 'An opening explorer for xiangqi.',
    body: 'Open any position on the analysis board and see what has been played from it, with example games to study and the corpus it came from named on the panel.',
    href: '/analysis',
    cta: 'Open the board',
  },
  {
    date: '2026-07-22',
    kind: 'release',
    headline: 'Rated xiangqi is live.',
    body: 'Choose Rated in the lobby. Your rating starts at 1500 and appears after it settles.',
    href: '/player',
    cta: 'See the leaderboard',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-07-23',
    kind: 'article',
    headline: 'Secret in the Tangerine, both game volumes.',
    body: 'Both volumes are playable move by move in English: 33 games with every printed variation.',
    href: '/study/Dfi3NpRE',
    cta: 'Open volume one',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-07-21',
    kind: 'article',
    headline: 'Classical xiangqi, from the original woodblocks.',
    body: 'Read the earliest printings move by move, with every corrected misprint marked on the board.',
    href: '/study/rhrGqFnM',
    cta: 'Open the manual',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-07-17',
    kind: 'release',
    headline: 'Correspondence play has launched.',
    body: 'Post or accept a days-per-move seek, or send a friend a challenge link and play at your own pace.',
    href: '/',
    cta: 'Find a game',
  },
  {
    date: '2026-07-17',
    kind: 'release',
    headline: 'An analysis board for every game.',
    body: 'Set up any position, import moves, run a local evaluation, or grade a finished game with server analysis.',
    href: '/analysis',
    cta: 'Open the board',
  },
  {
    date: '2026-07-11',
    kind: 'release',
    headline: 'Studies have launched.',
    body: 'Build shareable analysis boards: draw on the board, comment, branch variations, organize chapters, and publish interactive gamebook lessons.',
    href: '/study',
    cta: 'Browse studies',
  },
  {
    date: '2026-07-11',
    kind: 'release',
    headline: 'Mistboard TV is live.',
    body: 'Watch live games on the new Watch page, with a channel for every game and an Engines channel for bot-versus-bot matches.',
    href: '/watch',
    cta: 'Watch now',
  },
  {
    date: '2026-07-10',
    kind: 'release',
    headline: 'Learn xiangqi from scratch.',
    body: 'A free interactive course: 20 stages and 111 hands-on levels take you from how each piece moves to the named checkmate patterns.',
    href: '/learn/xiangqi',
    cta: 'Start the course',
  },
  {
    date: '2026-07-10',
    kind: 'release',
    headline: 'Xiangqi puzzles have launched.',
    body: 'Tactics mined from real games, with puzzle ratings, hints, and a daily puzzle on the homepage.',
    href: '/puzzles',
    cta: 'Solve puzzles',
  },
  {
    date: '2026-07-04',
    kind: 'release',
    headline: 'Xiangqi has launched.',
    body: 'Standard Chinese chess on the full 9 by 10 board is now first-class on Mistboard: play the Pikafish engine at three strengths, or challenge a friend.',
    href: '/rules/xiangqi',
    cta: 'Study the rules',
  },
  {
    date: '2026-07-03',
    kind: 'release',
    headline: 'Forum and global chat have launched.',
    body: 'The forum is open for game analysis, engine talk, and site feedback, with the homepage global chat available for quick table-talk during live sessions.',
    href: '/forum',
    cta: 'Join the forum',
  },
  {
    date: '2026-07-01',
    kind: 'release',
    headline: 'Fortress has launched.',
    body: 'Xiangqi with a pocket: every piece moves as in Chinese chess, plus crazyhouse-style drops and the new Treasure. Play the bot or challenge a friend.',
    href: '/rules/fortress-xiangqi',
    cta: 'Study the rules',
  },
  {
    date: '2026-06-30',
    kind: 'release',
    headline: 'Jungle Chess has launched.',
    body: 'Rank-based animal chess on a 7 by 9 board with rivers, dens, and traps is live. Challenge a friend or take on the Misty Jungle engine.',
    href: '/rules/jungle',
    cta: 'Read rules',
  },
  {
    date: '2026-06-30',
    kind: 'release',
    headline: 'Flip Jungle has launched.',
    body: 'Every animal starts face-down on a 4 by 4 board and flips as you play. Challenge a friend or the engine.',
    href: '/rules/jungle-flip',
    cta: 'Read rules',
  },
  {
    date: '2026-06-18',
    kind: 'release',
    headline: 'Fog Xiangqi is open for alpha play.',
    body: 'Fog of War on the full 9 by 10 xiangqi board: each side sees only the points its pieces reach. Challenge a friend to a match.',
    href: '/rules/fog-xiangqi',
    cta: 'Read rules',
  },
  {
    date: '2026-06-17',
    kind: 'release',
    headline: 'Banqi is open for alpha play.',
    body: 'Banqi on an 8 by 4 board: all 32 pieces start face-down and flip as you play. Challenge a friend to a match.',
    href: '/rules/banqi',
    cta: 'Read rules',
    showInHomeArticleWidget: false,
  },
  {
    date: '2026-06-15',
    kind: 'release',
    headline: 'Jieqi is open for alpha play.',
    body: 'Hidden-identity xiangqi: every non-general piece starts face-down and reveals as it moves. Take on PikaJieQi, our jieqi engine.',
    href: '/rules/jieqi',
    cta: 'Read rules',
  },
  {
    date: '2026-05-09',
    kind: 'release',
    headline: 'Fog Chess is open for alpha play.',
    body: 'Fog of War chess is live on Mistboard, with private vision, no check warnings, and king capture wins.',
    href: '/rules/fog-chess',
    cta: 'Read rules',
  },
  {
    date: '2026-05-09',
    kind: 'status',
    headline: 'Mistboard is in alpha.',
    body: 'Casual dark chess is open. Rated beta is coming.',
    href: '/contact',
    cta: 'Send feedback',
  },
  {
    date: '2026-06-03',
    kind: 'release',
    headline: 'Misty 1.0 has launched.',
    body: 'Our Fog of War dark chess engine is now live to play.',
    href: '/?play=computer',
    cta: 'Play the engine',
  },
];

/**
 * Live from the article publish moment of its date (publish-time.ts), the
 * clock a scheduled post keeps, so an entry that announces a post cannot go
 * out before the post does (it did on 2026-08-27, and the link 404'd for two
 * days). A malformed date is live rather than hidden forever on a typo.
 */
export function announcementIsLive(entry: Announcement, now: number = Date.now()): boolean {
  const liveAt = articleGoesLiveAt(entry.date);
  return Number.isNaN(liveAt) ? true : liveAt <= now;
}

/**
 * Every entry, scheduled ones included: for the coverage and link tests, and
 * for the build to list what is still ahead (article-schedule.json).
 */
export function allAnnouncements(): Announcement[] {
  return baseAnnouncements;
}

/**
 * What a reader may see now. Dev shows everything so a scheduled entry can be
 * reviewed on the rail and /feed before its day, as articles.ts does for a
 * scheduled post. Once it is live the client renders it without a deploy;
 * the server stops serving the prerendered home and feed pages that predate
 * it (server/article-schedule.ts), and feed.xml catches up on the next build.
 */
export function announcements(now: number = Date.now()): Announcement[] {
  if (import.meta.env.DEV) return baseAnnouncements;
  return baseAnnouncements.filter((entry) => announcementIsLive(entry, now));
}

/**
 * Stable anchor for one entry on /feed, which is where the landing News rail
 * sends a reader who clicks a row.
 *
 * Derived from the ENGLISH headline on purpose. The rail localizes an entry
 * before rendering it, so slugging the localized headline would mint a
 * different anchor per locale and a link shared from a zh page would land
 * nowhere on an en one. Pass the source entry, never a localized copy.
 *
 * The date alone is not enough: 2026-08-30 carries two entries. The headline
 * is what makes it unique, and rewriting a shipped headline breaks its anchor,
 * which is acceptable because a headline edit is already a three-language job
 * nobody does casually.
 */
export function announcementSlug(entry: Announcement): string {
  const slug = entry.headline
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug ? `${entry.date}-${slug}` : entry.date;
}
