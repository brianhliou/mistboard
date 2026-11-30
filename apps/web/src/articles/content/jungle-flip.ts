import {
  JUNGLE_FLIP_CAPTURE_AFTER,
  JUNGLE_FLIP_CAPTURE_BEFORE,
  JUNGLE_FLIP_FIRST_FLIP,
  JUNGLE_FLIP_MUTUAL_AFTER,
  JUNGLE_FLIP_MUTUAL_BEFORE,
  JUNGLE_FLIP_SETUP_PAIR,
} from '../../jungle-flip-rules-diagrams.js';
import {
  JUNGLE_FLIP_ELEPHANT_STUCK,
  JUNGLE_FLIP_MOVE,
  JUNGLE_FLIP_RAT_TAKES_ELEPHANT,
  JUNGLE_RANK_LADDER,
  playClosing,
} from '../diagrams.js';
import type { Article, ArticleBlock } from '../types.js';

// Reference pass, 2026-11-30: visual-first rules page matching the jungle and
// banqi rewrites (diagrams first, setup + first-flip pair, before/after capture
// and equal-rank trade pairs, endings table, expanded FAQ).

export const jungleFlipArticle: Article = {
  slug: 'jungle-flip',
  kind: 'rules',
  title: 'Flip Jungle Rules (Flip Dou Shou Qi)',
  tagline: '4×4 animal chess with every animal face-down.',
  summary:
    'The 4×4 flip version of Jungle Chess, also called flip Dou Shou Qi or flip animal chess. Every animal starts face-down. Each turn you flip one or move one, and equal ranks trade off the board.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-06-30',
  updatedAt: '2026-11-30',
  updateNote:
    'Rewrote the rules in a visual reference layout with before-and-after capture and equal-rank trade diagrams, an endings table, background on the game and expanded common questions.',
  playableOnMistboard: true,
  tldr: [
    'All sixteen animals start face-down on a 4 by 4 board. The first flip sets the first player’s color.',
    'On your turn, flip one face-down tile or move one of your revealed animals one square along a row or column.',
    'Higher ranks capture lower ones, equal ranks remove each other, and a rat captures an elephant while an elephant cannot capture a rat.',
    'Win by eliminating the other color or leaving your opponent with no legal flip or move.',
  ],
  audience:
    'Jungle players who want the flip variant, and anyone who grew up playing a face-down animal game on a chalk grid.',
  intro: [
    {
      kind: 'paragraph',
      text: 'Flip Jungle is the 4×4 hidden-piece relative of [Jungle Chess](/rules/jungle). All sixteen animals start face-down on a bare grid with no rivers, dens or traps: reveal tiles, move your animals, and eliminate the other color.',
    },
  ],
  sections: [
    {
      heading: 'The board and setup',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_FLIP_SETUP_PAIR, caption: 'Before the first flip.' },
            {
              svg: JUNGLE_FLIP_FIRST_FLIP,
              caption: 'After the first flip. The first player takes the color turned up.',
            },
          ],
        },
        {
          kind: 'list',
          items: [
            '**The board is 4 squares by 4**, with no rivers, dens or traps.',
            '**All sixteen animals start shuffled face-down**, one of each animal in Red and Blue, filling every square.',
            '**The first flip decides the colors.** The player who flips first plays the color turned up, and the opponent plays the other.',
          ],
        },
      ],
    },
    {
      heading: 'Your turn',
      blocks: [
        {
          kind: 'raw-svg',
          svg: JUNGLE_FLIP_MOVE,
          className: 'jungle-figure-compact',
          caption: 'Dots mark the squares the selected wolf can step to.',
        },
        {
          kind: 'list',
          items: [
            '**On your turn, flip one face-down tile or move one of your revealed animals.** You cannot pass.',
            '**A flip reveals the animal and its color to both players** and ends your turn, even if it belongs to your opponent.',
            '**Every revealed animal steps one square up, down, left or right.** No animal moves diagonally or jumps.',
            '**Face-down tiles block the way.** No animal can move onto a face-down tile or capture it.',
          ],
        },
      ],
    },
    {
      heading: 'Captures and equal-rank trades',
      blocks: [
        {
          kind: 'raw-svg',
          svg: JUNGLE_RANK_LADDER,
          caption: 'Strongest on the left.',
        },
        {
          kind: 'paragraph',
          text: '**Both colors use the same eight-animal rank ladder:** elephant, lion, tiger, leopard, wolf, dog, cat, rat. A stronger animal captures a weaker enemy on an adjacent square, and a weaker animal cannot capture a stronger one.',
        },
        { kind: 'sub-heading', text: 'Higher captures lower' },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_FLIP_CAPTURE_BEFORE, caption: 'Before: the lion attacks the wolf.' },
            { svg: JUNGLE_FLIP_CAPTURE_AFTER, caption: 'After: the lion takes the square.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**When a stronger animal captures a weaker enemy, it takes that square** and the captured animal leaves the board.',
        },
        { kind: 'sub-heading', text: 'Equal ranks trade off' },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_FLIP_MUTUAL_BEFORE, caption: 'Before: both wolves are equal rank.' },
            { svg: JUNGLE_FLIP_MUTUAL_AFTER, caption: 'After: both wolves leave the board.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**When an animal attacks an enemy of the same rank, both pieces are removed** and neither side keeps the square. Unlike standard Jungle Chess, equal ranks never leave a survivor.',
        },
        { kind: 'sub-heading', text: 'The rat and the elephant' },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_FLIP_RAT_TAKES_ELEPHANT, caption: 'The rat takes the elephant.' },
            { svg: JUNGLE_FLIP_ELEPHANT_STUCK, caption: 'The elephant cannot take the rat.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The rat captures the elephant, and the elephant can never capture a rat.** That is the only exception to the rank ladder.',
        },
      ],
    },
    {
      heading: 'Winning and draws',
      blocks: [
        {
          kind: 'table',
          wrap: true,
          headers: ['When', 'Result'],
          rows: [
            [
              'Your opponent has no animals left, or starts a turn with no legal flip or move',
              'You win.',
            ],
            ['The last animal of each color trades off in an equal-rank capture', 'Draw.'],
            ['40 plies (20 moves each) pass with no flip, capture or trade', 'Draw.'],
            ['The same position repeats a third time', 'Draw.'],
            [
              'Only one revealed animal per side remains and neither side can force a win',
              'Immediate draw.',
            ],
          ],
        },
        {
          kind: 'note',
          label: 'Dead positions',
          text: 'When only one revealed animal per side is left, equal ranks can only trade off and certain unequal-rank chases on the 4×4 board can never corner the weaker animal. Mistboard draws these provably unwinnable positions immediately instead of making players shuffle to a repetition.',
        },
      ],
    },
    {
      heading: 'About the game',
      blocks: [
        {
          kind: 'list',
          items: [
            '**Flip Jungle is the hidden-piece folk cousin of [Jungle Chess](/rules/jungle)**, played across China on hand-drawn 4×4 grids and pocket tile sets under names like Flip Dou Shou Qi and Flip Animal Chess.',
            '**It blends Jungle Chess and [banqi](/rules/banqi):** all sixteen animals start face-down as in banqi, while captures keep Jungle’s eight-animal ladder and rat-beats-elephant wrap, plus mutual destruction on equal ranks.',
            '**Skill still matters, up to a ceiling.** In Mistboard’s [skill-ceiling tests](/blog/flip-jungle-skill-ceiling), any search beats random moves about 99% of the time, while 512 times more search adds about 242 Elo and still loses 23% of games to the flips.',
          ],
        },
      ],
    },
    {
      heading: 'A sample game',
      blocks: [
        {
          kind: 'paragraph',
          text: 'MistyJungleFlip against itself at three times the strength the site’s bot plays at. The first flip turns up red, so the first player is Red. The cats meet and trade off on move 10, a red rat takes Blue’s elephant on move 24, and on move 28 the two lions trade off too, which leaves Blue with no move. Red wins.',
        },
        {
          kind: 'embed',
          // Local study ids (scripts/variant-lab/rules-page-games/plans/jungle-flip.plan.json);
          // swapped for the prod ids when the prod study is created from that plan.
          path: '/embed/study/7d1IkHPE/vUJ3Yodx',
          title: 'Flip Jungle: an engine game, Red wins on move 28',
          // Width-bound at the 702px column: the 4x4 board beside the move sheet,
          // plus seat rows, controls, header and credit.
          aspect: [702, 641],
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'How strong is the bot, and how much do the flips decide? [Flip Jungle’s skill ceiling](/blog/flip-jungle-skill-ceiling) grades it against exact endgame tables and measures what 512 times the search is worth.',
        },
      ],
    },
    {
      heading: 'Common questions',
      blocks: [
        {
          kind: 'faq',
          items: [
            {
              question: 'What happens when two animals of the same rank meet?',
              answer:
                'Both animals leave the board and neither side keeps the square. If those were the last two animals on the board, the game is a draw.',
            },
            {
              question: 'Can the elephant capture the rat in Flip Jungle?',
              answer:
                'No. Just like in standard Jungle Chess, the rat captures the elephant and the elephant can never capture a rat.',
            },
            {
              question: 'Are there rivers, traps or dens in Flip Jungle?',
              answer:
                'No. Flip Jungle is played on a bare 4 by 4 grid with no terrain, and every animal moves one square up, down, left or right.',
            },
            {
              question: 'How much of Flip Jungle is luck versus skill?',
              answer:
                'Flips decide a noticeable share of close games, but skill dominates beginners: a basic search beats random play about 99% of the time, while 512 times more search gains around 242 Elo and still loses 23% of games. See [Flip Jungle’s skill ceiling](/blog/flip-jungle-skill-ceiling) for the full measurements.',
            },
            {
              question: 'How is Flip Jungle different from banqi?',
              answer:
                'Flip Jungle uses 16 animals on a 4 by 4 board instead of 32 xiangqi pieces on 4 by 8, has no jumping cannon, and removes both pieces whenever equal ranks capture each other.',
            },
            {
              question: 'Can the bot see the face-down tiles?',
              answer:
                'No. The engine gets the same board you do. Every face-down tile is sent to it as unknown, along with the count of what is still hidden, and it learns what a tile is at the moment it flips, the same moment you do.',
            },
          ],
        },
      ],
    },
    playClosing({
      heading: 'Play on Mistboard',
      lead: 'When an animal takes an enemy of the same rank, both leave the board. No account needed.',
      playLabel: 'Play vs computer',
      playHref: '/?play=computer&gameSpecId=jungle-flip',
      secondary: [
        {
          label: 'Challenge a friend',
          href: '/?play=friend&gameSpecId=jungle-flip',
          emphasis: 'secondary',
        },
      ],
    }),
  ],
};
