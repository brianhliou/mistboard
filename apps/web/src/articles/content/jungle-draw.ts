import {
  applyJungleMove,
  createInitialJungleState,
  engineUciToJungleMove,
  type JungleGameState,
} from '@mistboard/game';
import type { Locale } from '../../i18n/locale.js';
import { IS_JUNGLE_A_DRAW_CARD } from '../article-picture-cards.js';
import type { Article, ArticleBlock } from '../types.js';
import drawsJson from './jungle-draws.json' with { type: 'json' };

// Every number in the prose is recomputed in jungle-draw.test.ts from
// jungle-draws.json: KataGo's public record (read 2026-12-11), the December
// rerun against Misty (katago-jungle.ts quotes it) and KataGo's own read of two
// of the games.
export type JungleDrawsGame = {
  id: string;
  date: string;
  katago: string;
  result: string;
  end: string;
  moves?: string;
};
export const JUNGLE_DRAWS = drawsJson as {
  asOf: string;
  games: JungleDrawsGame[];
  /** Repetition draws where KataGo's net (kata-raw-nn, b10c384nbt) gave it more
   *  than 50% to win at its last turn before the third repetition. */
  winningByOwnEvaluation: { winChance: Record<string, number> };
  /** Misty with its draw avoidance on (contempt 80), 5M nodes a move. */
  mistySelfPlay: { date: string; games: number; draws: number };
  /** KataGo v Misty again on 2026-12-16, with the repetition guard and the
   *  no-capture count fixed; games lost to the operator are absent. */
  guardedMatch: {
    source: string;
    date: string;
    visits: number;
    mistyNodes: number;
    maxPlies: number;
    planned: number;
    games: {
      game: number;
      katago: 'red' | 'black';
      result: 'win' | 'loss' | 'draw';
      end: string;
      plies: number;
      guardFired: number;
      moves?: string;
      /** KataGo's score for itself (a draw counted half), from the diagnosis
       *  behind the follow-up fix; draws only. */
      score?: number;
      drawRate?: number;
    }[];
  };
  /** KataGo's score (a draw counted half) and outright win chance, read again
   *  locally after the fix, at plies of games the articles show. */
  katagoReads: {
    source: string;
    games: Record<string, { ply: number; visits: number; score: number; winChance: number }[]>;
  };
};

export const NO_CAPTURE_GAME = 'jgl_6fcae124-af84-4fc8-84fd-246951b2041c';
export const CHASE_GAME = 'jgl_35df1df7-ed36-4de2-9fd5-d83aa5b7c0ff';
export const WAITING_GAME = 'jgl_6618c20d-d11d-44c0-bfa8-1f7017e27146';

// Opens the play dialog over the page with Jungle and KataGo picked.
export const PLAY_KATAGO = '/?play=computer&gameSpecId=jungle&engineId=katago-jungle';

// The loss and the 19 draws, built by scripts/jungle-draw-study.mjs. These ids
// are mistboard.com's, so the embeds are empty on a local pair; to work on them
// there, build the study locally, swap the ids and set `local` to true
// (jungle-draw.test.ts refuses a published article on local ids).
export const DRAW_STUDY = {
  id: 'wvGRQpH9',
  local: false,
  noCapture: 'RlfSxQFZ',
  loss: 'N4q6HgTG',
  waiting: 'otPScLt0',
  chase: 'HhuTi2zZ',
};

export function drawGameEmbed(
  chapter: 'noCapture' | 'loss' | 'waiting' | 'chase',
  ply: number,
  title: string,
  caption: string,
): ArticleBlock {
  return {
    kind: 'embed',
    path: `/embed/study/${DRAW_STUDY.id}/${DRAW_STUDY[chapter]}?ply=${ply}`,
    title,
    caption,
    aspect: [702, 780],
  };
}

export function drawGameLink(id: string): string {
  return `/jungle/game/${id}`;
}

/** The position after `plies` moves of a stored game: all of them by default,
 *  and a negative count stops that many moves before the end. */
export function drawnPosition(id: string, plies?: number): JungleGameState {
  const moves = JUNGLE_DRAWS.games.find((g) => g.id === id)?.moves?.split(' ');
  if (!moves) throw new Error(`jungle-draw: no moves stored for ${id}`);
  let state = createInitialJungleState(id);
  for (const uci of moves.slice(0, plies)) {
    const move = engineUciToJungleMove(uci);
    if (!move) throw new Error(`jungle-draw: bad move ${uci}`);
    const next = applyJungleMove(state, move);
    if (next === state) throw new Error(`jungle-draw: illegal move ${uci} in ${id}`);
    state = next;
  }
  return state;
}

function p(text: string): ArticleBlock {
  return { kind: 'paragraph', text };
}

export const jungleDrawArticle: Article = {
  slug: 'is-jungle-a-draw',
  kind: 'article',
  publisher: 'mistboard',
  game: 'jungle',
  title: 'Is Jungle a draw?',
  cardTitle: 'Is Jungle a draw?',
  seoTitle: 'Is Jungle Chess (Dou Shou Qi) a Draw?',
  summary:
    'The strongest Jungle Chess bot we know of has lost once to a person, on time. Waiting is still the easy way to draw it. Here are the four rules for repetition we looked at, and why we kept the draw.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-12-15',
  updatedAt: '2027-01-02',
  updateNote:
    'Added our decision on the rule: a third repetition stays a draw.',
  thumbnail: IS_JUNGLE_A_DRAW_CARD.thumbnail,
  audience: 'Jungle Chess players, and anyone with an opinion on how repetition should be scored.',
  readNext: ['katago-jungle', 'dou-shou-qi-engine'],
  tldr: [
    'KataGo, the strongest Jungle Chess bot we know of, has 101 wins, 19 draws and 1 loss against people on Mistboard. The loss was on the clock, and nobody has beaten it on the board.',
    'The easy way to draw it is to wait: step an animal back and forth until the same position comes up a third time.',
    'Of the 19 draws, 9 came from waiting, 4 from KataGo chasing an animal and 6 from 100 moves each without a capture.',
    'We looked at four rules for repetition and kept the one we have: the third time is a draw.',
  ],
  intro: [
    {
      kind: 'note',
      label: 'Corrected December 16',
      text: 'The first version of this article leaned on KataGo’s 118 draws against Misty. Many of them came from a bug in how we ran KataGo, which we fixed on December 16, so they are gone from this version. [KataGo, a stronger Jungle Chess bot](/blog/katago-jungle) explains the bug.',
    },
    p(
      'KataGo is the strongest [Jungle Chess](/rules/jungle) bot we know of. People have played it 121 times on Mistboard, and it has lost once, on time.',
    ),
    p(
      'Nineteen of those games were drawn, most of them by the same position coming up three times. This article is about those draws, and about which rule should decide them. On December 31 we decided to keep the rule we have.',
    ),
  ],
  sections: [
    {
      heading: 'KataGo’s only loss was on time',
      blocks: [
        p(
          'As of December 11, 2026, KataGo’s [public record](/bot/katago) at Jungle is 101 wins, 19 draws and 1 loss. Of the wins, 58 came on the clock, 30 by resignation and 13 by reaching the den.',
        ),
        p(
          'The loss came on the clock too, in a bullet game on November 12: one minute each, plus a second a move. KataGo was a tiger up when its time ran out. Even its quickest move took about 2.25 seconds, so it lost time on every move.',
        ),
        drawGameEmbed(
          'loss',
          63,
          'The bullet game KataGo lost on time',
          'The position when KataGo, playing Blue, ran out of time.',
        ),
        p(
          'We have since fixed that. The engine now stays loaded between moves, and its quickest move takes about 0.85 seconds, less than the second it gets back. Since December 28 it is offered only at clocks long enough for that, so it shouldn’t lose that way again.',
        ),
        p('On the board, nobody has beaten it in these 121 games.'),
      ],
    },
    {
      heading: 'Waiting is still the easy way to draw it',
      blocks: [
        p(
          'On Mistboard, a game is drawn when the same position comes up three times, or after 100 moves each without a capture.',
        ),
        p(
          'Getting to three is easy in Jungle. A chess pawn can only go forward, but a Jungle animal can almost always step straight back to where it came from.',
        ),
        p(
          `The simplest way is to wait. [The shortest draw](${drawGameLink(WAITING_GAME)}) took six moves each. Both sides stepped a tiger back and forth, and the game was over before the armies met.`,
        ),
        drawGameEmbed(
          'waiting',
          4,
          'A draw in six moves each',
          'Move 3, Red to play. The tigers start stepping back and forth from here.',
        ),
        p(
          'KataGo read this position as level, with no chance of winning outright for either side. So a draw was a fair result. Of the 19 draws against people, 9 came from waiting like this.',
        ),
        p(
          'Another 4 came from KataGo chasing an animal back and forth. In 3 of those KataGo was winning by its own reading. Those draws came from a bug in how we ran it, which we have fixed. [KataGo, a stronger Jungle Chess bot](/blog/katago-jungle) tells that story.',
        ),
        p(
          'The fix only steps in when KataGo is ahead. In a waiting game like this one it is not, so these draws will go on.',
        ),
        p(
          'A bot that remembers earlier positions still draws often. Misty, our other Jungle bot, keeps track of them, and we tuned it to avoid repeating. In 100 test games against itself, 50 were still drawn.',
        ),
      ],
    },
    {
      heading: 'Four rules we looked at',
      blocks: [
        p(
          '**Keep the draw.** The third repetition is a draw, whoever caused it. It is simple, and either side can get out of a game that is going nowhere.',
        ),
        p(
          '**A longer limit.** A game is also drawn after 100 moves each without a capture, and we could raise that number. We did once, from 50. To test it, we had an earlier Misty play itself 100 times at each limit. At 50 moves, 25 games had a winner. At 100 it was 33, and at 200 it was still 33.',
        ),
        p(
          `Against people, 6 of the 19 draws ended at the 100-move limit, and a longer one could change those. In [one of them](${drawGameLink(NO_CAPTURE_GAME)}), nobody took anything in 100 moves each, and KataGo read the game as level from move 30 to the end.`,
        ),
        p(
          '**The chaser has to change moves.** [Banqi on Mistboard](/blog/banqi-perpetual-chase) already works this way: a chasing move may not bring up the same position a third time. Tournament xiangqi is stricter, and a side that keeps chasing the same unprotected piece loses.',
        ),
        p(
          'In Jungle this rule would reach the 4 chases among the draws against people. KataGo was the chaser in all of them, and our fix already stops it in the 3 it was winning. The waiting games would still be drawn.',
        ),
        p(
          '**Whoever repeats a third time loses.** This reaches every repetition, waiting included, because somebody has to find a new move. Players could still wait out the 100 moves for a draw, which is how 6 of the 19 draws ended. So it would work best with a longer limit.',
        ),
        p(
          'We asked players in the forum, and the two who answered both preferred the third rule, that the chaser has to change moves. We are still keeping the draw. That rule would have reached only 4 of the 19 draws, with KataGo as the chaser each time, and KataGo no longer repeats a position it is winning if it has another move. The other 15 came from waiting or from the 100-move limit, and they would still be draws.',
        ),
        p(
          'If you have a game where a chase saved the side that was losing, post it in the forum. We would look at the third rule again.',
        ),
        {
          kind: 'cta',
          buttons: [
            {
              label: 'Read the forum thread',
              href: '/forum/t/topic_a143ff10-eb20-455d-8862-c0c21f22e202/is-jungle-a-draw-which-rule-would-you-pick',
              emphasis: 'primary',
            },
            { label: 'Play KataGo', href: PLAY_KATAGO },
          ],
        },
      ],
    },
  ],
};
