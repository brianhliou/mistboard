import { playClosing } from './articles/diagrams.js';
import type { Article } from './articles/types.js';
import {
  CC_BLOCKER_SVG,
  CC_CHAIN_SVG,
  CC_FINISH_SVG,
  CC_HOP_SVG,
  CC_START_SVG,
  CC_STEP_SVG,
} from './chinese-checkers-rules-diagrams.js';

// How to play Chinese checkers, #1232. The variant is unlaunched, so this page
// is deliberately outside the article registry (articles-data, the server's
// ARTICLE_META, the sitemap, the prerender, the rules index and the feeds):
// the server serves /rules/chinese-checkers only with its flag on
// (chinese-checkers-rules-page.ts) and pages-static mounts it from
// chinese-checkers-rules-route.ts. Every rule sentence describes the kernel in
// packages/game/src/variants-chinese-checkers.ts under the room's rules
// (CHINESE_CHECKERS_DEFAULT_RULES); chinese-checkers-rules-article.test.ts
// checks the diagrams and the numbers the text quotes, and pins the ways to
// play it names (bot, people, rated, correspondence, studies) to their config.
export const CHINESE_CHECKERS_RULES_PLAY_HREF = '/?play=computer&gameSpecId=chinese-checkers';

export const CHINESE_CHECKERS_RULES_ARTICLE: Article = {
  slug: 'chinese-checkers',
  gameSpecId: 'chinese-checkers',
  kind: 'rules',
  title: 'How to play Chinese checkers',
  tagline: 'Race all your pieces across the diamond before your opponent does.',
  summary:
    'The rules of two-player Chinese checkers as this site plays them: steps, hops and hop chains, winning, and draws.',
  showSummaryOnPage: false,
  status: 'published',
  noindex: true,
  showInIndex: false,
  audience: 'Testers trying Chinese checkers before it is offered to players.',
  intro: [
    {
      kind: 'paragraph',
      text: 'Chinese checkers is a race. Two players, Red and Blue, each start with 10 pieces in one corner of a diamond-shaped board and take turns moving one piece at a time. Nothing is ever captured. The first player to fill the corner across the board wins.',
    },
    {
      kind: 'paragraph',
      text: 'Despite the name, the game is not Chinese. It comes from Halma by way of Stern-Halma, a star-shaped version made in Germany in the 1890s, and "Chinese checkers" is a trade name it was given in the United States in the 1920s.',
    },
  ],
  sections: [
    {
      heading: 'Each side starts with 10 pieces in its own corner of the diamond',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The board is a diamond of 49 holes, seven holes on each side. It is the part of the classic star that two players use, the two points they race between and the field in the middle, made smaller and without the four side points. Red starts in the bottom corner and Blue in the top one, each filling a triangle of 10 holes: the four rows nearest its corner. Your target is your opponent’s starting triangle, straight across the board. Red moves first.',
        },
        {
          kind: 'raw-svg',
          svg: CC_START_SVG,
          caption: 'The starting position.',
        },
      ],
    },
    {
      heading: 'A step moves a piece to a neighboring hole',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Every hole has up to six neighbors. On your turn you can move one of your pieces to any empty neighboring hole, in any of the six directions, backward included.',
        },
        {
          kind: 'raw-svg',
          svg: CC_STEP_SVG,
          caption: 'A Red piece and the six holes it can step to.',
        },
      ],
    },
    {
      heading: 'A hop jumps one piece, and hops can be chained',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Instead of stepping, a piece can hop over one neighboring piece, of either color, into the empty hole directly beyond it. The piece hopped over stays where it is. You can only hop over a single piece at a time, never over a gap or a line of pieces.',
        },
        {
          kind: 'raw-svg',
          svg: CC_HOP_SVG,
          caption: 'One hop over a Blue piece.',
        },
        {
          kind: 'paragraph',
          text: 'After a hop the same piece may hop again, as many times as it can, and it may change direction between hops. You can stop after any hop: the piece below could have ended its move after its first or second hop. A move is either one step or a chain of hops, never a step and a hop together.',
        },
        {
          kind: 'raw-svg',
          svg: CC_CHAIN_SVG,
          caption: 'Three hops in one move, with the path marked.',
        },
      ],
    },
    {
      heading: 'You win when your target is full',
      blocks: [
        {
          kind: 'paragraph',
          text: 'You win as soon as every hole of your target is filled and at least one of the pieces in it is yours. The game ends there, even if your opponent is one move from finishing.',
        },
        {
          kind: 'raw-svg',
          svg: CC_FINISH_SVG,
          caption: 'Red fills its target and wins.',
        },
        {
          kind: 'paragraph',
          text: 'The pieces in your target do not all have to be yours. If your opponent leaves a piece in its starting triangle to block you, fill every other hole and you win anyway. This works both ways: a move back into your own starting triangle can fill your opponent’s target and win the game for them.',
        },
        {
          kind: 'raw-svg',
          svg: CC_BLOCKER_SVG,
          caption: 'A Blue piece left in Red’s target, and Red’s winning move.',
        },
        {
          kind: 'paragraph',
          text: 'A player who has no legal move on their turn loses.',
        },
      ],
    },
    {
      heading: 'Repetition and long games are draws',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The game is a draw when the same position comes up for the third time with the same player to move, or when 400 moves have been played between the two players. You can resign at any time, and a player whose clock runs out loses. The clock options are 1+1, 3+2, 5+5 and 10+5: minutes for the game, plus seconds added after each move.',
        },
        {
          kind: 'paragraph',
          text: 'You can play the computer at seven levels from 1 to 7, as Red, as Blue or on a side picked at random; these games are not rated. You can also play another person, through Find opponent or with a link you send a friend, on the same clocks. When both players are signed in, the game can be rated or casual, and you pick which when you set it up.',
        },
        {
          kind: 'paragraph',
          text: 'For a slower game, correspondence gives each player 1, 2, 3 or 7 days a move. It needs an account, and it can be rated or casual too. Any finished game can become a study: open its review and choose New study from this game.',
        },
      ],
    },
    playClosing({
      heading: 'Play a game',
      lead: 'Pick a level and play the computer.',
      playLabel: 'Play Chinese checkers against the computer',
      playHref: CHINESE_CHECKERS_RULES_PLAY_HREF,
    }),
  ],
};
