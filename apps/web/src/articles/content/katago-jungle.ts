import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  type JungleGameState,
} from '@mistboard/game';
import type { Locale } from '../../i18n/locale.js';
import { evalCompareChartSvg } from '../eval-compare-chart.js';
import {
  type EvalsData,
  type EvaluatedGame,
  type KatagoLine,
  mistyMoveMarks,
  seriesFor,
  settledPly,
  winnerSeries,
} from '../katago-jungle-analysis.js';
import { textCard } from '../text-card.js';
import type { Article, ArticleBlock } from '../types.js';
import { CHASE_GAME, drawGameEmbed, drawGameLink } from './jungle-draw.js';
import evalsJson from './katago-jungle-evals.json' with { type: 'json' };
import linesJson from './katago-jungle-lines.json' with { type: 'json' };

// Facts from the KataGo seat (#434, be6fc95e) and the match write-up
// (brianhliou.com, 2026-09-23, merged into this article 2026-10-07; the blog
// post 301s here): 200 games against MistyJungle at 1,000 visits a move (82-0-118, 0.705,
// study 0t8xpyv6). Rewritten 2026-12-16 around the bug behind most of those
// draws (KataGo could not see a repetition or the no-capture count coming) and
// the December rerun with it fixed (jungle-draws.json `guardedMatch`, 69-0-4 of
// the 73 games that finished); jungle-draw.test.ts pins those numbers.
//
// Text card (text-card.ts) on the jungle diagrams' green. KataGo has no Chinese
// name, so it stays as written in every language.
const KATAGO_JUNGLE_THUMBNAIL = (locale: Locale): string =>
  textCard(
    {
      palette: 'jungle',
      eyebrow: 'JUNGLE CHESS',
      lead: { text: 'KATAGO', name: true },
      tagline: 'THE NEW TOP BOT',
      ariaLabel: 'A card reading KataGo, the top Jungle Chess bot',
    },
    locale,
  );

const KATAGOMO = 'https://github.com/hzyhhzy/KataGomo';

// Both engines' evaluation of every position of the two games below, at the
// match budgets (scripts/variant-lab/jungle-katago-evals.ts, reduced to this
// JSON by jungle-katago-evals-reduce.ts). Charts, marks and the numbers the
// prose quotes all come from it; katago-jungle-evals.test.ts pins the prose.
export const KATAGO_EVALS = evalsJson as EvalsData;
export const SETTLE_LEVEL = 0.8;

export function evaluatedGame(game: number): EvaluatedGame {
  const found = KATAGO_EVALS.games.find((g) => g.game === game);
  if (!found) throw new Error(`katago-jungle: game ${game} is not in the evals data`);
  return found;
}

/** KataGo's score as each engine saw it, and the ply each settled above SETTLE_LEVEL. */
export function katagoScoreSeries(game: EvaluatedGame) {
  const kata = winnerSeries(game, seriesFor(game, 'kata'))!;
  const misty = winnerSeries(game, seriesFor(game, 'misty'))!;
  return {
    kata,
    misty,
    settledKata: settledPly(kata, SETTLE_LEVEL),
    settledMisty: settledPly(misty, SETTLE_LEVEL),
  };
}

// The annotated games: a @mistboard study made from
// scripts/variant-lab/jungle-katago-annotated-study.ts (one chapter a game) by
// study:edit. THESE IDS ARE A LOCAL DEV DATABASE'S (2026-10-02): the prod study
// is created from the same plan on Brian's go, and its ids replace these.
export const KATAGO_STUDY = {
  id: 'h2DLEHEC',
  chapters: { 67: '3ZKOQobN', 94: 'TAPsmuCM' },
} as const;

type ChartNote = { lines: readonly string[]; side: 'left' | 'right'; level: number };

/**
 * One game's chart, told in two notes: on KataGo's line where Misty's ?? move
 * lands, and on Misty's line where Misty finally sees the loss (its settle
 * point). The plies come from the data; the words and placement from the post.
 */
function gameChart(
  game: number,
  heading: string,
  ariaLabel: string,
  labelsAt: number,
  notes: { blunder: ChartNote; sees: ChartNote },
): ArticleBlock {
  const g = evaluatedGame(game);
  const s = katagoScoreSeries(g);
  const blunder = mistyMoveMarks(g)[0]!.ply + 1;
  return {
    kind: 'raw-svg',
    className: 'article-figure-eval-compare',
    // Phone width shrinks the axis text below reading size; a tap opens it full screen.
    zoomable: true,
    svg: evalCompareChartSvg({
      id: `katago-jungle-g${game}`,
      heading,
      ariaLabel,
      nameA: 'KataGo',
      nameB: 'Misty',
      a: s.kata,
      b: s.misty,
      xLabel: 'Move',
      axis: 'move',
      yTicks: [0.5, 1],
      lineLabels: { at: labelsAt, a: 'KataGo thinks', b: 'Misty thinks' },
      callouts: [
        { ply: blunder, on: 'a', ...notes.blunder },
        { ply: s.settledMisty!, on: 'b', ...notes.sees },
      ],
    }),
  };
}

function gameEmbed(game: 67 | 94, ply: number, title: string): ArticleBlock {
  return {
    kind: 'embed',
    path: `/embed/study/${KATAGO_STUDY.id}/${KATAGO_STUDY.chapters[game]}?ply=${ply}`,
    title,
    // Width-bound at the 702px column, as the rules page's jungle embed.
    aspect: [702, 780],
  };
}

// KataGo's own lines where the games went another way (the study's sidelines,
// which the study embed lets a reader step into),
// from scripts/variant-lab/jungle-katago-lines.ts and the September video work;
// reduced to this JSON by jungle-katago-evals-reduce.ts.
export const KATAGO_LINES = linesJson as KatagoLine[];

/** The position a line starts from: the game replayed to `ply` plies. */
export function lineStart(game: number, ply: number): JungleGameState {
  let state = createInitialJungleState(`katago-line-${game}`);
  for (const uci of evaluatedGame(game).moves.slice(0, ply)) {
    const next = applyJungleMove(state, engineUciToJungleMove(uci)!);
    if (!next) throw new Error(`katago-jungle: game ${game} does not replay at ${uci}`);
    state = next;
  }
  return state;
}

export const katagoJungleArticle: Article = {
  slug: 'katago-jungle',
  kind: 'article',
  publisher: 'mistboard',
  game: 'jungle',
  title: 'KataGo, a stronger Jungle Chess bot',
  cardTitle: 'KataGo, a stronger Jungle bot',
  seoTitle: 'KataGo for Jungle Chess, and the bug that cost it wins',
  summary:
    'KataGo learned Jungle Chess by playing itself and is our strongest bot. A bug in how we ran it turned won games into draws. With the bug fixed, it won 69 of 73 games against Misty.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-10-03',
  updatedAt: '2026-12-16',
  updateNote:
    'Rewritten around a bug in how we ran KataGo, which drew games it was winning, and a December rerun against Misty with the bug fixed.',
  thumbnail: { kind: 'svg', svg: KATAGO_JUNGLE_THUMBNAIL },
  audience: 'People who play Jungle Chess against the bot on Mistboard.',
  readNext: ['is-jungle-a-draw', 'jungle-den-term'],
  tldr: [
    'KataGo is the strongest Jungle Chess bot on Mistboard. In September it played Misty, our own bot, 200 times and won 82, lost none and drew 118.',
    'Many of those draws were our fault. The way we ran KataGo, it could not see a repetition coming, or the limit of 100 moves without a capture.',
    'We fixed both on December 16. In a rerun against the same Misty, KataGo won 69 of the 73 games that finished, lost none and drew 4.',
  ],
  intro: [
    {
      kind: 'note',
      label: 'Corrected December 16',
      text: 'The first version of this article took KataGo’s 118 draws against Misty at face value. Many of them came from a bug in how we ran KataGo. We fixed it on December 16, ran the match again, and rewrote the article around both.',
    },
    {
      kind: 'paragraph',
      text: `[Jungle Chess](/rules/jungle) on Mistboard has a new top bot. It is KataGo-AnimalChess, hzyhhzy's [KataGomo](${KATAGOMO}/tree/AnimalChess2025) built on lightvector's [KataGo](https://github.com/lightvector/KataGo), playing with the b10c384 network from Dandelion 4 by Kouza ([lxsgx23](https://github.com/lxsgx23)). We play it here with [hzyhhzy's permission](${KATAGOMO}/issues/12), under the name KataGo.`,
    },
    {
      kind: 'paragraph',
      text: 'KataGo learned Jungle Chess by playing itself, the way AlphaZero learned chess. A neural network proposes moves and judges positions, and a search checks its ideas. No other engine taught it.',
    },
    {
      kind: 'cta',
      layout: 'single-row',
      buttons: [
        { label: 'Play KataGo', href: '/bot/katago', emphasis: 'primary' },
        { label: 'See all bots', href: '/bots', emphasis: 'secondary' },
      ],
    },
  ],
  sections: [
    {
      heading: 'In September, KataGo beat Misty 82 to 0, with 118 draws',
      blocks: [
        {
          kind: 'paragraph',
          text: "Before putting it on the site, we played it against Misty, our own Jungle Chess bot. It was an open challenge of 200 games at 1,000 visits a move. hzyhhzy's engine won 82, lost none and drew 118, a score of 0.705. Every win came from walking into Misty's den, and every draw was a repetition.",
        },
        {
          kind: 'paragraph',
          text: "Mistboard's own rules code refereed every game, and each engine only proposed moves. The budgets were matched on time, about two seconds a move on one machine. Misty searched its usual 5 million nodes on one thread, and KataGo 1,000 visits on four threads with the b10c384 network.",
        },
        {
          kind: 'table',
          compact: true,
          keyColumn: true,
          headers: ['KataGo', 'Wins', 'Draws', 'Losses', 'Score'],
          rows: [
            ['As Red, 100 games', '44', '56', '0', '0.72'],
            ['As Blue, 100 games', '38', '62', '0', '0.69'],
            ['Total', '82', '118', '0', '0.705'],
          ],
          highlightRows: [2],
          caption:
            'The median game ran 127 plies. The 95% interval on the score is 0.67 to 0.74, about +125 to +180 Elo. The challenge asked for 0.55.',
        },
        {
          kind: 'paragraph',
          // The records file was copied from the brianhliou.com post's assets, since deleted there.
          text: 'All 200 games are in [one study](/study/0t8xpyv6), and the raw records are in [one file](/jungle-games/katago-vs-misty-2026-09-21.jsonl), a line of JSON per game.',
        },
        {
          kind: 'paragraph',
          text: 'That many draws should have made us look closer. Many of them came from a bug in how we ran KataGo.',
        },
      ],
    },
    {
      heading: 'KataGo could not see a repetition coming',
      blocks: [
        {
          kind: 'paragraph',
          text: 'On Mistboard, a game is drawn the third time the same position comes up. KataGo’s own repetition rules are different: the side that repeats loses. So we switched KataGo’s rules off and let our referee decide.',
        },
        {
          kind: 'paragraph',
          text: 'With its rules off, KataGo saw only the board in front of it. It did not know which positions had come up before, so it could not tell when its next move would make the third.',
        },
        {
          kind: 'paragraph',
          text: 'So it sometimes repeated a position while it was winning, and the game was drawn.',
        },
        {
          kind: 'paragraph',
          text: `[This game](${drawGameLink(CHASE_GAME)}) against a person shows it. KataGo’s lion attacks a wolf. The wolf steps aside, the lion follows, and then both step back. The third time round, the game was drawn. On its last turn before that, KataGo rated its chance of winning outright at 81%.`,
        },
        drawGameEmbed(
          'chase',
          38,
          'KataGo’s lion chases a wolf to a draw',
          'Move 20, Red to play. The arrow is the lion’s first step of the chase, and the repetition plays out from here.',
        ),
        {
          kind: 'paragraph',
          text: 'Up to December 11, people drew KataGo by repetition 13 times. In 3 of those games KataGo rated its chance of winning outright at 81% to 98%, and all 3 were chases like this one.',
        },
      ],
    },
    {
      heading: 'It could not see the 100-move limit either',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A game is also drawn after 100 moves each without a capture. KataGo keeps its own count of those moves, but we sent it each position fresh, and a fresh position starts the count at zero.',
        },
        {
          kind: 'paragraph',
          text: 'So KataGo always thought it had 100 moves left. In a test game on December 16, KataGo rated its chance of winning outright above 99%. Then it went 100 moves each without a capture, and the game was drawn.',
        },
      ],
    },
    {
      heading: 'We now check each KataGo move against the game so far',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Before KataGo’s move goes on the board, we check it against the positions already played. If the move, or a reply to it, could make a third repetition while KataGo is ahead, KataGo plays its best other move instead.',
        },
        {
          kind: 'paragraph',
          text: 'We also send KataGo the real count of moves without a capture, so it sees the 100-move limit coming.',
        },
      ],
    },
    {
      heading: 'In December, KataGo won 69 of the 73 games that finished',
      blocks: [
        {
          kind: 'paragraph',
          text: 'With both fixes in, we ran the match again: the same Misty, 1,000 visits a move, 100 games.',
        },
        {
          kind: 'paragraph',
          text: 'Only 73 games finished. We lost the other 27 to a mistake of ours while running the match, and they were probably the longest games. So the 73 may favour KataGo.',
        },
        {
          kind: 'table',
          compact: true,
          keyColumn: true,
          headers: ['KataGo', 'Wins', 'Draws', 'Losses'],
          rows: [
            ['As Red, 35 games', '35', '0', '0'],
            ['As Blue, 38 games', '34', '4', '0'],
            ['Total, 73 games', '69', '4', '0'],
          ],
          highlightRows: [2],
          caption: 'Every win came from reaching Misty’s den, and all 4 draws were repetitions.',
        },
        {
          kind: 'paragraph',
          text: 'Even if all 27 missing games had been draws, KataGo would have won 69 of 100. In September it won 82 of 200.',
        },
      ],
    },
    {
      heading: 'Three of the four draws slipped past the check',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Our check stepped in only when KataGo’s chance of winning outright was above 50%. In three of the draws it was lower, because KataGo thought a draw was likely.',
        },
        {
          kind: 'paragraph',
          text: 'But it had almost no chance of losing. Counting a draw as half a win, KataGo scored itself 61% to 68% in those three games.',
        },
        {
          kind: 'paragraph',
          text: 'So the check now uses that score, and steps in above 55%. We have not run the match again since this change.',
        },
        {
          kind: 'paragraph',
          text: 'The fourth draw was fair. KataGo scored itself 53% there, close to level.',
        },
      ],
    },
    {
      heading: 'The tiger now jumps the river sideways',
      blocks: [
        {
          kind: 'paragraph',
          text: 'We found KataGo while searching GitHub for jieqi engines. It lives on the AnimalChess2025 branch of a repository named KataGomo, and nothing in that name says Jungle Chess, so an earlier search for Jungle engines had missed it.',
        },
        {
          kind: 'paragraph',
          text: "Its tiger jumps the river sideways as well as lengthwise, the same leap as the lion. Ours jumped lengthwise only, a reading taken from English Wikipedia's article. Tencent's QQ游戏 rules, Leiden University's Dou Shou Qi page and KataGo's own source all give the tiger the lion's jump, and a match between an engine trained on one rule and an engine playing another would have measured the rule.",
        },
        {
          kind: 'paragraph',
          text: 'Since 21 September the tiger on Mistboard jumps both ways, in the rules engine, the bot, the analysis board, the [rules page](/rules/jungle) and the puzzles. One puzzle the new jump refutes was withdrawn. The change only adds moves, so every earlier game is still legal as played.',
        },
      ],
    },
    {
      heading: 'Two wins, read by both engines',
      blocks: [
        {
          kind: 'paragraph',
          text: "We scored every position of two of the September wins with both engines, at the match settings. Each chart shows one number, KataGo's chance of winning, judged twice: once by KataGo and once by Misty. Where the lines part, the engines disagree about who is winning. A draw counts as half a win, and Misty's centipawns become a chance through the curve our analysis board uses, 1 / (1 + e^(−0.00368 × cp)).",
        },
        { kind: 'sub-heading', text: 'Game 67: a wolf up, and lost' },
        {
          kind: 'paragraph',
          text: "Misty, playing red, won a wolf on move 11 and read itself ahead for most of the game, while KataGo's score stayed at 50% and then climbed.",
        },
        gameChart(
          67,
          "Game 67: KataGo's chances of winning",
          "Game 67, KataGo's chances of winning as KataGo and Misty judged them. KataGo's jumps on move 29, when Misty plays tiger g8-g9; Misty's catches up on move 36.",
          24,
          {
            blunder: {
              side: 'left',
              level: 0.93,
              lines: ['Move 29: Misty plays tiger g8-g9', 'KataGo jumps from 61% to 92%'],
            },
            sees: { side: 'right', level: 0.42, lines: ['Move 36: Misty', 'finally sees it'] },
          },
        ),
        gameEmbed(67, 57, "Jungle Chess, game 67: Misty's moves marked by KataGo"),
        {
          kind: 'paragraph',
          text: "On move 29 Misty moved its cornered tiger from g8 to g9, and KataGo's score for itself went from 61% to 92% while Misty still read +111. KataGo's line for red starts with lion b1-b2 and keeps red at 37%. Misty only saw it on move 36, seven moves later.",
        },
        { kind: 'sub-heading', text: 'Game 94: the slow squeeze' },
        {
          kind: 'paragraph',
          text: "Misty, playing black, won a wolf on move 19 and read itself ahead for most of the next 30 moves, while KataGo's score crept from 50% to 63%.",
        },
        gameChart(
          94,
          "Game 94: KataGo's chances of winning",
          "Game 94, KataGo's chances of winning as KataGo and Misty judged them. KataGo's jumps on move 50, when Misty plays cat c8-c7; Misty's catches up on move 52.",
          40,
          {
            blunder: {
              side: 'left',
              level: 0.93,
              lines: ['Move 50: Misty plays cat c8-c7', 'KataGo jumps from 63% to 98%'],
            },
            sees: { side: 'left', level: 0.14, lines: ['Move 52: Misty', 'finally sees it'] },
          },
        ),
        gameEmbed(94, 100, "Jungle Chess, game 94: Misty's moves marked by KataGo"),
        {
          kind: 'paragraph',
          text: "On move 50 Misty moved its cat from c8 to c7, and KataGo went from 63% to 98%. Misty read +80 and found the forced loss two moves later. KataGo's line for black, elephant d6-d7, keeps black at 38%.",
        },
        {
          kind: 'paragraph',
          text: 'In these two games, KataGo saw the win seven moves and two moves before Misty did.',
        },
      ],
    },
    {
      heading: 'KataGo is the Go program, retrained by self-play',
      blocks: [
        {
          kind: 'paragraph',
          text: 'KataGo-AnimalChess is stock KataGo with the board and rules swapped for Jungle Chess and the self-play loop run as it was: 400 visits a move in self-play, a 10-block, 384-channel network trained by SGD on two GPUs, and rules randomised across the variants the Dandelion app supports, so one network plays all of them. The repository estimates under $50 of compute to reach top strength in a small game. The weights ship inside the app download, with no separate release and no stated licence.',
        },
        {
          kind: 'paragraph',
          text: "Misty's evaluation is three hand-written terms: material, distance to the den and a trap penalty. A learned correction on top of it did not help.",
        },
      ],
    },
    {
      // The brianhliou.com post of 2026-08-31 ("Testing a Den-Race Term in a
      // Jungle Engine") was folded in here on 10-07 and moved to its own page on
      // 10-16 (jungle-den-term.ts), which carries the fold-in's corrections.
      heading: 'Misty has no idea of a den race',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Misty scores a position by material plus a bonus for each piece’s distance to the enemy den, so it learns who wins a den race only when the search reaches the den. In August we tried three ways to teach it, and none helped once the search budget was held fixed; races decide only 4.7% of games at full strength. [Teaching our Jungle Chess engine the den race](/blog/jungle-den-term) has the matches, and a game where depth found the race on its own.',
        },
      ],
    },
    {
      heading: 'Misty is still where you start',
      blocks: [
        {
          kind: 'paragraph',
          text: 'KataGo is at the top of the Jungle Chess bot list, above Misty. Misty stays the default and the easier opponent; pick KataGo when you want the stronger game. Game review and analysis for Jungle Chess still run on Misty.',
        },
        {
          kind: 'paragraph',
          text: 'On the site KataGo searches 150 visits a move, fewer than in these matches. We can’t tell yet whether that makes it weaker.',
        },
      ],
    },
    {
      heading: 'Thanks',
      blocks: [
        {
          kind: 'paragraph',
          text: `KataGomo is open source at [github.com/hzyhhzy/KataGomo](${KATAGOMO}). Thank you, hzyhhzy, for the engine and for letting us use it; lightvector, for KataGo; and Kouza, for the Dandelion 4 network.`,
        },
        {
          kind: 'cta',
          layout: 'single-row',
          buttons: [
            { label: 'Play KataGo', href: '/bot/katago', emphasis: 'primary' },
            { label: 'Jungle Chess rules', href: '/rules/jungle', emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
