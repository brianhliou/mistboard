import {
  JUNGLE_DEN_ENTRY,
  JUNGLE_DEN_ENTRY_AFTER,
  JUNGLE_ELEPHANT_STUCK,
  JUNGLE_LION_LEAP_CAPTURE,
  JUNGLE_LION_LEAP_CAPTURE_AFTER,
  JUNGLE_NO_WATER,
  JUNGLE_OWN_TRAP,
  JUNGLE_RANK_LADDER,
  JUNGLE_RAT_BLOCKS,
  JUNGLE_RAT_ELEPHANT,
  JUNGLE_RAT_ENTERS_WATER,
  JUNGLE_RAT_SHORELINE,
  JUNGLE_START_BOARD,
  JUNGLE_STEP,
  JUNGLE_TIGER_LEAP_ACROSS,
  JUNGLE_TRAP,
  playClosing,
} from '../diagrams.js';
import type { Article, ArticleBlock } from '../types.js';

// Reference pass, 2026-11-30 (following the jieqi, xiangqi and banqi rules-page
// shape): diagrams first in every section, bold-led full sentences beneath them,
// lists only for three or more parallel rules, captions naming only the position
// or marks, a before-and-after river-leap capture played through the kernel, an
// endings table fixing the 200-ply draw limit to match variants-jungle.ts, and a
// sourced About section.
export const jungleArticle: Article = {
  slug: 'jungle',
  gameSpecId: 'jungle',
  kind: 'rules',
  title: 'Jungle Chess Rules (Dou Shou Qi, Animal Chess)',
  seoTitle: 'Jungle Chess Rules: How to Play Dou Shou Qi (Animal Chess)',
  tagline: 'Ranked animals race to enter the enemy den.',
  summary:
    "How to play Jungle Chess (Dou Shou Qi, Animal Chess): the 7 by 9 board, all eight animal ranks, rat versus elephant, river jumps, enemy traps, and den wins. Playable online on Mistboard.",
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-06-30',
  updatedAt: '2026-12-03',
  updateNote:
    'Corrected the elephant and rat rule: an elephant can capture a rat standing in a trap on the elephant’s side, as any animal can.',
  playableOnMistboard: true,
  tldr: [
    'Enter the enemy den, capture every enemy animal, or leave your opponent with no legal move to win.',
    'Animals capture equal or lower ranks. A rat on land can capture an elephant, and an elephant cannot capture a rat except one standing in a trap on the elephant’s side.',
    'Only the rat swims. Lions and tigers leap across rivers unless a rat blocks the path; enemy traps strip an animal of its rank.',
  ],
  audience:
    'Players learning Jungle Chess (Dou Shou Qi / Animal Chess) and experienced players checking the exact Mistboard rules.',
  intro: [
    {
      kind: 'paragraph',
      text: 'Jungle Chess, also called Dou Shou Qi or Animal Chess, is a two-player game of eight ranked animals on a 7 by 9 board. Red moves first. You win by walking any animal into the enemy den or leaving your opponent with no legal move.',
    },
  ],
  sections: [
    {
      heading: 'The board and setup',
      blocks: [
        {
          kind: 'raw-svg',
          svg: JUNGLE_START_BOARD,
          caption: 'Starting position. Red starts at the bottom and moves first.',
        },
        {
          kind: 'list',
          items: [
            '**The board is 7 squares wide and 9 squares deep**, with fixed starting squares for all 16 animals.',
            '**Each side has a den** at the center of its back rank, ringed by three trap squares.',
            '**Two rivers split the middle of the board**, each a 2 by 3 block of water with land lanes on the sides and between them.',
            '**Each side commands eight animals**, ranked from elephant down to rat.',
          ],
        },
      ],
    },
    {
      heading: 'How the animals move',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_STEP, caption: 'Dots mark the squares the wolf can step to.' },
            { svg: JUNGLE_NO_WATER, caption: 'The elephant stands on the center land lane.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**Every animal moves one square up, down, left or right**, never diagonally. Most animals stay on land and cannot enter a river; only the rat, lion and tiger break this rule.',
        },
        { kind: 'sub-heading', text: 'Rat' },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_RAT_ENTERS_WATER, caption: 'The rat stands on the left bank.' },
            { svg: JUNGLE_RAT_SHORELINE, caption: 'The rat is in the river; the wolf is on land.' },
          ],
        },
        {
          kind: 'list',
          items: [
            '**The rat is the only animal that can enter water**, stepping into and out of a river one square at a time.',
            '**No piece can capture across the shoreline.** A land animal cannot capture a rat in water, and a swimming rat cannot capture onto land.',
            '**Two rats in the water can capture each other** as usual.',
          ],
        },
        { kind: 'sub-heading', text: 'Lions and tigers' },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_LION_LEAP_CAPTURE, caption: 'Before. The arrow is the river leap.' },
            { svg: JUNGLE_LION_LEAP_CAPTURE_AFTER, caption: 'After.' },
          ],
        },
        {
          kind: 'list',
          items: [
            '**Lions and tigers leap straight across a river** lengthwise or sideways, landing on the first square past the water.',
            '**A leap can capture an enemy animal** on the landing square if rank allows.',
            '**Any rat in the water blocks the leap**, whether it belongs to you or your opponent.',
          ],
        },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_TIGER_LEAP_ACROSS, caption: 'The tiger on the center lane.' },
            { svg: JUNGLE_RAT_BLOCKS, caption: 'A black rat sits in the river path.' },
          ],
        },
        {
          kind: 'note',
          label: 'Sideways tiger leaps',
          text: 'Some English rule sets let only the lion leap sideways. Mistboard follows the Chinese rule sets, where both the lion and the tiger leap sideways and lengthwise. Games started before 21 September 2026 keep the lengthwise-only tiger rule they began under.',
        },
      ],
    },
    {
      heading: 'Ranks and captures',
      blocks: [
        {
          kind: 'raw-svg',
          svg: JUNGLE_RANK_LADDER,
          caption: 'Strongest on the left.',
        },
        {
          kind: 'paragraph',
          text: '**An animal captures an adjacent enemy of equal or lower rank.** From strongest to weakest the order is elephant, lion, tiger, leopard, wolf, dog, cat and rat, and equal ranks capture each other.',
        },
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_RAT_ELEPHANT, caption: 'The red rat is selected.' },
            { svg: JUNGLE_ELEPHANT_STUCK, caption: 'The red elephant is selected.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The rat, the weakest animal, captures the elephant.** The rat must stand on land to make this capture, because captures never cross the shoreline. The elephant cannot capture a rat, except one standing in a trap on the elephant’s side.',
        },
        {
          kind: 'note',
          label: 'Wolf and dog order',
          text: 'Some Chinese and academic rule sets swap dog and wolf, ranking the dog above the wolf. Mistboard ranks the wolf above the dog.',
        },
      ],
    },
    {
      heading: 'Traps',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_TRAP, caption: 'Black’s lion stands on a red trap.' },
            { svg: JUNGLE_OWN_TRAP, caption: 'Red’s elephant stands on a red trap.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**An animal standing on an enemy trap drops to rank 0 when attacked**, so any defending piece can capture it, even a cat taking a lion or a rat taking an elephant. On its own turn it can still step off the trap and capture normally. **Your own traps do nothing to your own animals**, so a piece on its own trap keeps its full rank.',
        },
      ],
    },
    {
      heading: 'Winning and draws',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: JUNGLE_DEN_ENTRY, caption: 'Before. Red’s wolf is one step from Black’s den.' },
            { svg: JUNGLE_DEN_ENTRY_AFTER, caption: 'After.' },
          ],
        },
        {
          kind: 'table',
          wrap: true,
          headers: ['When', 'Result'],
          rows: [
            ['You move any animal into the enemy den', 'You win immediately, regardless of rank.'],
            [
              'You capture every enemy animal, or leave your opponent with no legal move',
              'You win.',
            ],
            ['The same position comes a third time, with the same side to move', 'Draw.'],
            ['200 plies (100 moves each) pass with no capture', 'Draw.'],
          ],
        },
        {
          kind: 'paragraph',
          text: '**You can never move into your own den.**',
        },
      ],
    },
    {
      heading: 'About Jungle Chess',
      blocks: [
        {
          kind: 'list',
          items: [
            '**The game comes from early twentieth-century China**, where it is called Dou Shou Qi (literally fighting-animal chess) across the mainland, Taiwan and Hong Kong. Its inventor is unrecorded; English sets also call it Animal Chess or Jungle.',
            '**The full game is unsolved.** Jan van Rijn and Jonathan Vis at [Leiden University](https://liacs.leidenuniv.nl/~visjk/doushouqi/) built exact endgame tablebases up to four pieces in 2013, against sixteen at the start.',
            '**Strong engines play it today.** In a 200-game match on Mistboard, [KataGo-AnimalChess](/blog/katago-jungle) beat our classical engine [MistyJungle](/blog/dou-shou-qi-engine) 82 wins to 0 with 118 draws.',
          ],
        },
      ],
    },
    {
      heading: 'A sample game',
      blocks: [
        {
          kind: 'paragraph',
          text: 'KataGo-AnimalChess (Red) against MistyJungle (Blue), from their 200-game match. Blue’s tiger leaps the left river sideways on move 11 and its lion leaps the right on move 13; Red’s lion leaps lengthwise on move 38 and Red’s rat takes Blue’s elephant on land on move 40. Three moves later a wolf takes a trapped tiger, and on move 47 Red walks into Blue’s den.',
        },
        {
          kind: 'embed',
          // Local study ids (scripts/variant-lab/rules-page-games/plans/jungle.plan.json);
          // swapped for the prod ids when the prod study is created from that plan.
          path: '/embed/study/lVSs3WaU/9itqMaqN',
          title: 'Jungle: an engine game with river jumps, a rat taking the elephant, and a den entry',
          // Width-bound at the 702px column: the 7x9 board gets the column
          // minus the move sheet, plus seat rows, controls, header and credit.
          aspect: [702, 780],
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'All 200 games are in the [companion study](/study/0t8xpyv6), with the sideways tiger jumps and the shortest and longest wins picked out first.',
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
              question: 'What is the rank order in Jungle Chess?',
              answer:
                'Elephant, lion, tiger, leopard, wolf, dog, cat, rat, from strongest to weakest. An animal captures an adjacent enemy of equal or lower rank, except that a rat on land captures the elephant and the elephant cannot capture a rat. An animal standing in an enemy trap can be captured by any enemy animal.',
            },
            {
              question: 'Can the elephant capture the rat?',
              answer:
                'Only when the rat stands in one of the traps around the elephant’s own den, where any animal can capture it. Anywhere else the elephant cannot capture a rat, while a rat on land can capture the elephant.',
            },
            {
              question: 'Which animals can jump the river?',
              answer:
                'Both the lion and the tiger jump a river sideways or lengthwise, landing on the first square past the water. Any rat in the water path blocks the jump.',
            },
            {
              question: 'How do the traps work?',
              answer:
                'An animal on one of the three traps around the enemy den drops to rank 0, so any defender can capture it. Your own traps never weaken your own pieces.',
            },
            {
              question: 'How do you win Jungle Chess?',
              answer:
                'Move any animal into the enemy den, capture all eight enemy animals, or leave your opponent with no legal move. Games draw on threefold repetition or 200 plies (100 moves each) without a capture.',
            },
            {
              question: 'Is there a winning strategy for Jungle Chess?',
              answer:
                'No forced win is known. Keep your rat alive as an answer to the enemy elephant, post your lion and tiger beside the rivers, and guard the squares around your den.',
            },
            {
              question: 'What other names does Jungle Chess have?',
              answer:
                'Dou Shou Qi, Animal Chess, Jungle, and Animal Checkers in English. Dou Shou Qi is the Chinese name, literally fighting-animal chess.',
            },
          ],
        },
      ],
    },
    playClosing({
      heading: 'Play on Mistboard',
      lead: 'Play against [KataGo-AnimalChess](/blog/katago-jungle), [MistyJungle](/blog/dou-shou-qi-engine), or a friend, with post-game engine review on every finished game. No account needed.',
      playLabel: 'Play a bot',
      playHref: '/?play=computer&gameSpecId=jungle',
      layout: 'single-row',
      secondary: [
        {
          label: 'Play a friend',
          href: '/?play=friend&gameSpecId=jungle',
          emphasis: 'secondary',
        },
      ],
    }),
  ],
};
