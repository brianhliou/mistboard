import { playClosing } from './articles/diagrams.js';
import type { Article } from './articles/types.js';
import {
  GO_CAPTURE_AFTER_SVG,
  GO_CAPTURE_BEFORE_SVG,
  GO_KO_SVG,
  GO_SCORED_SVG,
  GO_TWO_EYES_SVG,
} from './go-rules-diagrams.js';

// How to play Go (9x9), #1231. Go is admin-only while it is built, so this
// page is deliberately outside the article registry (articles-data, the
// server's ARTICLE_META, the sitemap, the prerender, the rules index and the
// feeds): the server serves /rules/go only to admitted accounts
// (go-http.ts serveGoRulesPage) and pages-static mounts it from here. Every
// rule sentence describes the kernel in packages/game/src/variants-go.ts and
// the room in go-room.ts; go-rules-article.test.ts checks the diagrams and
// the numbers the text quotes.
export const GO_RULES_ARTICLE: Article = {
  slug: 'go',
  gameSpecId: 'go',
  kind: 'rules',
  title: 'How to play Go (9x9)',
  tagline: 'Surround more of the board than your opponent.',
  summary:
    'The rules of Go as this site plays them on a 9x9 board, under Chinese rules: captures, ko, passing, dead stones and area scoring with komi.',
  showSummaryOnPage: false,
  status: 'published',
  noindex: true,
  showInIndex: false,
  audience: 'Admins testing Go 9x9 before it is offered to players.',
  intro: [
    {
      kind: 'paragraph',
      text: 'Go has two players, Black and White, who take turns placing stones on the intersections of a grid. Here it is played on a 9x9 board, 81 points in all. A stone never moves once it is placed; it leaves the board only when it is captured. The game ends after two passes in a row, and whoever holds more of the board wins.',
    },
    {
      kind: 'paragraph',
      text: 'Games here follow the Chinese rules of Go.',
    },
  ],
  sections: [
    {
      heading: 'Black moves first on an empty board',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Every game starts from an empty board. Black places the first stone, then the players alternate, one stone per turn, on any empty point. Instead of placing a stone, you may pass.',
        },
      ],
    },
    {
      heading: 'A group with no liberties is captured',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Stones of one color that touch along a line form a group, and the empty points touching a group are its liberties. Diagonal neighbors do not connect and are not liberties. A move that takes the last liberty of an opposing group captures every stone in it. Below, White’s stones on E5 and E6 have one liberty left, E4; Black plays there and takes both.',
        },
        { kind: 'raw-svg', svg: GO_CAPTURE_BEFORE_SVG, caption: 'Black about to play E4.' },
        { kind: 'raw-svg', svg: GO_CAPTURE_AFTER_SVG, caption: 'After Black E4.' },
      ],
    },
    {
      heading: 'A stone with no liberties is illegal unless it captures',
      blocks: [
        {
          kind: 'paragraph',
          text: 'You may not place a stone that would leave it, or the group it joins, with no liberties. The one exception is a move that captures: the opposing stones are removed first, and the points they leave give your stone its liberties.',
        },
      ],
    },
    {
      heading: 'Two eyes keep a group alive',
      blocks: [
        {
          kind: 'paragraph',
          text: 'An eye is an empty point surrounded by a single group. The opponent can only play into an eye if that stone captures, because a stone there has no liberties of its own. In the diagram, the black corner group’s only liberties are A1 and C1. A white stone on either point would have no liberties and capture nothing, since Black keeps the other eye. However much White surrounds it, this group can never be captured. A group with a single eye is different: once its outside liberties are filled, a stone in the eye captures the whole group.',
        },
        { kind: 'raw-svg', svg: GO_TWO_EYES_SVG, caption: 'A black group with eyes at A1 and C1.' },
      ],
    },
    {
      heading: 'No move may repeat an earlier board',
      blocks: [
        {
          kind: 'paragraph',
          text: 'When one stone captures one stone, the capturing stone can sometimes be taken straight back, and the players could retake forever. That shape is called a ko. In the diagram, White has just played E5 and captured the black stone on F5. Black may not retake at F5 at once, because that would bring back the board from one move earlier. Black must first play elsewhere, usually a threat White has to answer; then the retake is legal.',
        },
        {
          kind: 'raw-svg',
          svg: GO_KO_SVG,
          caption: 'White has just captured at E5; the X marks F5.',
        },
        {
          kind: 'paragraph',
          text: 'Under Chinese rules this covers the whole game: no stone may recreate any earlier board position, whoever is to move. Many rule sets forbid only the immediate retake; the wider rule also stops the rare longer cycles. If you tap a forbidden point, the board tells you which rule stops it.',
        },
      ],
    },
    {
      heading: 'Two passes in a row end play',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A pass changes nothing on the board. When both players pass one after the other, play stops and the game moves to counting. A stone played between two passes keeps the game going.',
        },
      ],
    },
    {
      heading: 'Both players agree which stones are dead',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Some stones could never escape capture, such as a lone stone deep in the other player’s area. They are dead, and instead of playing the captures out, the players mark them. During counting, either player taps a group to mark it dead or alive; the whole group changes at once, and any change clears both players’ acceptance. The count is final when both players have pressed Accept count. No clock runs while you count.',
        },
        {
          kind: 'paragraph',
          text: 'If you disagree with the marking, press Resume play. The game continues on the same board, the player who did not pass last moves first, and two more passes in a row are needed to count again. The computer accepts a count no worse for it than its own estimate and otherwise resumes play, so a living group marked dead gets played out.',
        },
      ],
    },
    {
      heading: 'Area scoring with komi decides the winner',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Once the dead stones are removed, each player scores their stones on the board plus the empty points surrounded only by their stones. An empty region that touches both colors counts for no one, and captured stones add nothing. White also receives komi, 7.5 points given for moving second; the half point means a game cannot end in a draw. This is the area scoring of Chinese rules; Japanese rules count surrounded points and captures instead, so a margin can differ by a point or so.',
        },
        {
          kind: 'paragraph',
          text: 'Here White’s B3 is dead and comes off; the small marks show whom each empty point counts for. Black has 41 points and White 40. With komi White has 47.5 against Black’s 41, so White wins by 6.5 points.',
        },
        {
          kind: 'raw-svg',
          svg: GO_SCORED_SVG,
          caption: 'A finished game, counted with B3 marked dead.',
        },
      ],
    },
    {
      heading: 'You can resign, and running out of time loses',
      blocks: [
        {
          kind: 'paragraph',
          text: 'You may resign at any time before the game ends, and your opponent wins. If your clock runs out, you lose. The computer never resigns: it plays until both sides pass.',
        },
      ],
    },
    {
      heading: 'Level 7 against Level 8, analysed by KataGo',
      blocks: [
        // The study's own intro says how moves are graded (the page holds a
        // 900-word cap). Built by scripts/variant-lab/rules-page-games/go.ts (play, analyse,
        // build, store). The study id is from a local database; production needs
        // the study created there and this path updated.
        {
          kind: 'embed',
          path: '/embed/study/hGuS10Uf/CFNQUJwp',
          title: 'Go: KataGo Level 7 against Level 8, analysed',
          aspect: [702, 760],
        },
      ],
    },
    playClosing({
      heading: 'Play a game',
      lead: 'Pick a level from 1 to 8 and play the computer.',
      playLabel: 'Play Go against the computer',
      playHref: '/?play=computer&gameSpecId=go',
    }),
  ],
};
