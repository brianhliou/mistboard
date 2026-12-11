import { GO_DEFAULT_KOMI, isPublicGameSpec } from '@mistboard/game';
import {
  GO_CAPTURE_AFTER_SVG,
  GO_CAPTURE_BEFORE_SVG,
  GO_KO_SVG,
  GO_SCORED_SVG,
  GO_TWO_EYES_SVG,
} from '../../go-rules-diagrams.js';
import { playClosing } from '../diagrams.js';
import type { Article } from '../types.js';

// How to play Go, #1231. Every rule sentence describes the kernel in
// packages/game/src/variants-go.ts and the room in go-room.ts;
// go-rules-article.test.ts checks the diagrams and the numbers the text quotes.
// The zh pages come from go-rules-i18n.ts.
export const goArticle: Article = {
  slug: 'go',
  gameSpecId: 'go',
  kind: 'rules',
  title: 'How to play Go',
  seoTitle: 'Go Rules: How to Play Go on a 9x9 Board',
  tagline: 'Surround more of the board than your opponent.',
  summary:
    'How to play Go on a 9x9 board under Chinese rules: placing and capturing stones, ko, passing, dead stones and counting the score.',
  showSummaryOnPage: false,
  // A draft is a 404 in production. It publishes with the launch switch; set the
  // date below to the launch day in the same commit.
  status: isPublicGameSpec('go') ? 'published' : 'draft',
  publishedAt: '2026-12-12',
  audience: 'Players learning Go on Mistboard.',
  thumbnail: { kind: 'svg', svg: GO_CAPTURE_BEFORE_SVG },
  tldr: [
    'Players take turns placing stones on the points of the board. A stone never moves once it is placed.',
    'A group of stones with no empty point next to it is captured and comes off the board.',
    `When both players pass, each side counts its stones plus the empty points they surround. White adds ${GO_DEFAULT_KOMI}, and the higher score wins.`,
  ],
  playButtons: 'computer-and-friend',
  intro: [
    {
      kind: 'paragraph',
      text: 'Go is a game for two players, Black and White. They take turns placing stones on the points where the lines of the board cross. Here the board is 9 by 9, with 81 points. A stone never moves once it is placed. It leaves the board only if it is captured.',
    },
    {
      kind: 'paragraph',
      text: 'The aim is to surround more of the board than your opponent. At the end, each side counts its stones plus the empty points they surround, and the higher score wins. Games here follow the Chinese rules of Go.',
    },
  ],
  sections: [
    {
      heading: 'Placing and capturing',
      blocks: [
        {
          kind: 'paragraph',
          text: '**Black plays first, on an empty board.** Then the players take turns, one stone per turn, on any empty point. The letters and numbers along the edges name the points: E4 is column E, row 4. Instead of placing a stone, you may pass: you skip your turn and the board stays as it is.',
        },
        {
          kind: 'paragraph',
          text: '**A stone’s liberties are the empty points right next to it**, above, below, left and right. Diagonal points do not count. Stones of one color that touch along a line form a group, and the group shares its liberties.',
        },
        {
          kind: 'paragraph',
          text: '**A group that loses its last liberty is captured**, and all its stones come off the board. Below, the two white stones on E5 and E6 have one liberty left, at E4. Black plays there and takes both.',
        },
        {
          kind: 'svg-row',
          items: [
            { svg: GO_CAPTURE_BEFORE_SVG, caption: 'Black about to play E4.' },
            { svg: GO_CAPTURE_AFTER_SVG, caption: 'After Black E4.' },
          ],
        },
      ],
    },
    {
      heading: 'Forbidden moves',
      blocks: [
        {
          kind: 'paragraph',
          text: '**You may not place a stone that would have no liberties**, alone or as part of its group. The one exception is a stone that captures. The captured stones come off first, and the points they leave give your stone its liberties.',
        },
        {
          kind: 'paragraph',
          text: 'This rule is why a group with two eyes can never be captured. An eye is an empty point that one group surrounds. In the diagram, the black group’s only liberties are its two eyes, A1 and C1. A white stone on either point would have no liberties and capture nothing, because Black still has the other eye. A group with only one eye can be captured: once its outside liberties are filled, a stone in the eye takes the whole group.',
        },
        { kind: 'raw-svg', svg: GO_TWO_EYES_SVG, caption: 'A black group with eyes at A1 and C1.' },
        {
          kind: 'paragraph',
          text: '**You may not play a stone that makes the board look exactly as it did at any earlier point in the game.** This is the ko rule. Most often it comes up right after a single stone is captured: you cannot capture straight back, because that would repeat the position. You have to play somewhere else first. If you tap a point that either rule forbids, the board tells you which rule stops it.',
        },
        {
          kind: 'paragraph',
          text: 'In the diagram, White has just played E5 and captured the black stone on F5. Black may not take back at F5 yet. Once each side has played somewhere else, Black may.',
        },
        {
          kind: 'raw-svg',
          svg: GO_KO_SVG,
          caption: 'White has just captured at E5; the X marks F5.',
        },
      ],
    },
    {
      heading: 'Ending the game',
      blocks: [
        {
          kind: 'paragraph',
          text: '**When both players pass, one after the other, play stops.** A stone placed between two passes keeps the game going. Players pass when no useful move is left.',
        },
        {
          kind: 'paragraph',
          text: '**Next, both players agree which stones are dead.** Dead stones are stones that would surely be captured if play went on, such as a lone stone deep inside the other player’s area. You mark them instead of playing the captures out, and they come off before counting. The site suggests a marking first. Either player can tap a group to mark it dead or alive. Any change cancels both players’ acceptance.',
        },
        {
          kind: 'paragraph',
          text: '**The game ends when both players press Accept score.** The clock runs for the player who still has to answer, and marking adds no time to it. If it runs out here, nobody loses on time: the game is scored with the site’s first marking.',
        },
        {
          kind: 'paragraph',
          text: '**If you disagree with the marking, press Resume play.** The player who did not pass last moves first, and both clocks go back to where they were when play stopped. Play can resume once in a game. After that, two passes in a row end the game, and the site’s marking decides which stones are dead. So if the marking was wrong, settle it on the board before you pass: capture the dead stones, or make your own group safe. The computer accepts any marking no worse for it than its own estimate, and otherwise resumes play.',
        },
        {
          kind: 'paragraph',
          text: 'You may also resign at any time. If your clock runs out during play, you lose.',
        },
      ],
    },
    {
      heading: 'Counting',
      blocks: [
        {
          kind: 'paragraph',
          text: '**You score one point for each of your stones on the board, and one for each empty point that only your stones surround.** Those surrounded points are your territory. An empty area that touches both colors counts for no one, and captured stones add nothing. This is called area scoring, and it is how the Chinese rules count.',
        },
        {
          kind: 'paragraph',
          text: `**White gets ${GO_DEFAULT_KOMI} extra points, called komi**, to make up for Black moving first. If the two totals come out equal, the game is a draw.`,
        },
        {
          kind: 'paragraph',
          text: 'Here White’s stone on B3 is dead and comes off. The small marks show whom each empty point counts for. Black has 41 points and White 40. With komi White has 47 against Black’s 41, so White wins by 6 points.',
        },
        {
          kind: 'raw-svg',
          svg: GO_SCORED_SVG,
          caption: 'A finished game, counted with B3 marked dead.',
        },
      ],
    },
    {
      heading: 'Level 7 against Level 8',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The computer’s two strongest levels play each other, and the study grades their moves.',
        },
        // The study's own intro says how moves are graded (the page holds a
        // 900-word cap). Built by scripts/variant-lab/rules-page-games/go.ts (play, analyse,
        // build, store). The study is on production, unlisted until Go launches.
        {
          kind: 'embed',
          path: '/embed/study/7GwurHAw/GBeJ2ofN',
          title: 'Go: KataGo Level 7 against Level 8, analysed',
          aspect: [702, 760],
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
              question: 'How is this different from Japanese scoring?',
              answer:
                'Japanese rules count your territory plus the stones you captured. Chinese rules count your territory plus your stones on the board. The two almost always give the same winner, often by the same margin. Chinese counting is simpler: there are no prisoners to keep, you just count the board. It also changes two habits. Playing inside your own territory costs nothing, so if you are unsure whether a group is alive, play it out instead of arguing over it. And empty points between the two sides’ walls, worth nothing under Japanese rules, are worth a point to whoever fills them here, so fill them before you pass.',
            },
            {
              question: `Why is komi ${GO_DEFAULT_KOMI} and not 7.5?`,
              answer: `Most Chinese-rules games use 7.5 so that a game can never tie. On a 9x9 board, computer analysis puts the fair komi at ${GO_DEFAULT_KOMI}: with best play from both sides the game is about even at ${GO_DEFAULT_KOMI}, while at 7.5 White is ahead. We chose the fair number and accept the rare draw. A draw counts as a draw in rated games.`,
            },
          ],
        },
      ],
    },
    playClosing({
      heading: 'Play on Mistboard',
      playLabel: 'Play the computer',
      playHref: '/?play=computer&gameSpecId=go',
      secondary: [
        { label: 'Play a friend', href: '/?play=friend&gameSpecId=go', emphasis: 'secondary' },
      ],
    }),
  ],
};
