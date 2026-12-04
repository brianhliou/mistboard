import { playClosing } from './articles/diagrams.js';
import type { Article } from './articles/types.js';
import {
  CC_BLOCKER_SVG,
  CC_CHAIN_SVG,
  CC_FINISH_SVG,
  CC_HOP_SVG,
  CC_STAR_SVG,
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
// checks the diagrams, the numbers the text quotes and the play row at the top
// and the end.
export const CHINESE_CHECKERS_RULES_PLAY_HREF = '/?play=computer&gameSpecId=chinese-checkers';
export const CHINESE_CHECKERS_RULES_FRIEND_HREF = '/?play=friend&gameSpecId=chinese-checkers';

export const CHINESE_CHECKERS_RULES_ARTICLE: Article = {
  slug: 'chinese-checkers',
  gameSpecId: 'chinese-checkers',
  kind: 'rules',
  title: 'How to play Chinese Checkers',
  tagline: 'Race all your pieces across the diamond before your opponent does.',
  summary:
    'The rules of two-player Chinese Checkers as this site plays them: steps, hops and hop chains, winning, and draws.',
  showSummaryOnPage: false,
  status: 'published',
  noindex: true,
  showInIndex: false,
  audience: 'Testers trying Chinese Checkers before it is offered to players.',
  playButtons: 'computer-and-friend',
  intro: [
    {
      kind: 'paragraph',
      text: 'Chinese Checkers is a race. Two players, Red and Blue, each start with 10 pieces in one corner of a diamond-shaped board and take turns moving one piece at a time. Nothing is ever captured. The first player to fill the corner across the board wins.',
    },
    {
      kind: 'paragraph',
      text: 'In China it is called tiaoqi (跳棋), "jump chess", and families play it there as they do in the West.',
    },
  ],
  sections: [
    {
      heading: 'Each side starts with 10 pieces in its own corner of the diamond',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The classic board is a six-pointed star of 121 holes, and up to six people play on it, each starting from one point. This site plays the two-player game on a diamond made for two. It is the middle of the star between two opposite points, at the same spacing: 49 of its holes, stopping two rows short of each tip and leaving out the four side points.',
        },
        {
          kind: 'raw-svg',
          svg: CC_STAR_SVG,
          caption: 'The diamond’s 49 holes are the light ones in the middle.',
        },
        {
          kind: 'paragraph',
          text: 'The diamond has seven holes on each side. Red starts in the bottom corner and Blue in the top one, each filling a triangle of 10 holes: the four rows nearest its corner. Your target is your opponent’s starting triangle, straight across the board. Red moves first.',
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
          text: 'The game is a draw when the same position comes up for the third time with the same player to move, or when 400 moves have been played between the two players. You can resign at any time, and a player whose clock runs out loses.',
        },
      ],
    },
    {
      heading: 'Is Chinese Checkers from China?',
      blocks: [
        {
          kind: 'paragraph',
          text: 'No. It comes from Halma by way of Stern-Halma, a star-shaped version made in Germany in the 1890s. "Chinese Checkers" is a trade name the game was given in the United States in the 1920s.',
        },
      ],
    },
    playClosing({
      heading: 'Play a game',
      playLabel: 'Play the computer',
      playHref: CHINESE_CHECKERS_RULES_PLAY_HREF,
      secondary: [
        { label: 'Play a friend', href: CHINESE_CHECKERS_RULES_FRIEND_HREF, emphasis: 'secondary' },
      ],
    }),
  ],
};
