import {
  TK_ADVISOR_TAKES_GENERAL,
  TK_CANNON,
  TK_CANNON_AFTER,
  TK_CHARIOT,
  TK_ELEPHANT,
  TK_FIRST_FLIP,
  TK_GENERAL,
  TK_HORSE,
  TK_POINTS,
  TK_SETUP,
  TK_SOLDIER,
  TK_THUMBNAIL,
} from '../../three-kingdoms-banqi-diagrams.js';
import { playClosing } from '../diagrams.js';
import type { Article } from '../types.js';
import { BANQI_FAMILY_COMPARISON } from './banqi-family-comparison.js';

// Launched rules for #628, checked against the kernel (variants-three-kingdoms-banqi.ts).
// Five rules Gamesofa's app leaves unwritten (perpetual chase, what resets the
// 40-ply count, face-down capture, wipe-out, no legal move) were decided for
// Mistboard on 2026-10-25 (THREE_KINGDOMS_BANQI_RULES). Change the engine and
// this page together.
//
// Reference pass, 2026-11-30: visual-first rules page matching the banqi and
// jungle rewrites (diagrams first, paired piece layouts, before/after cannon
// capture, endings table, common questions).

export const threeKingdomsBanqiArticle: Article = {
  slug: 'three-kingdoms-banqi',
  boardFamily: 'xiangqi',
  kind: 'rules',
  title: 'Three Kingdoms Banqi Rules',
  seoTitle: 'Three Kingdoms Banqi Rules: How to Play and Score',
  tagline: 'Face-down pieces, any piece takes any piece, first to 100 wins.',
  summary:
    'Three Kingdoms banqi is face-down banqi on a 9 by 5 board with xiangqi moves. Any piece can capture any piece, every capture scores points, and the first player to 100 wins.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-11-10',
  updatedAt: '2026-12-03',
  updateNote:
    'Corrected the elephant and advisor moves: neither can reach every point, and one elephant reaches only 4 to 8 of the 45.',
  thumbnail: { kind: 'svg', svg: TK_THUMBNAIL },
  tldr: [
    'All thirty-two pieces start face-down on a 9 by 5 grid. On your turn, flip one tile or move one of your face-up pieces.',
    'Pieces move as in xiangqi with no palace, no river and no blocking on horses or elephants, and any piece can capture any face-up enemy piece.',
    'Every capture scores 5 to 20 points. The first player to reach 100 points wins at once.',
  ],
  audience:
    'Banqi players who have met the Three Kingdoms mode in Gamesofa’s banqi app and want its rules written down, and xiangqi players curious about a scoring version of dark chess.',
  intro: [
    {
      kind: 'paragraph',
      text: 'Three Kingdoms banqi puts face-down [banqi](/rules/banqi) pieces on a 9 by 5 grid with [xiangqi](/rules/xiangqi) movement. Any piece can capture any face-up enemy piece, every capture scores points, and the first player to reach 100 wins.',
    },
  ],
  sections: [
    {
      heading: 'The board and setup',
      blocks: [
        {
          kind: 'svg-row',
          items: [
            { svg: TK_SETUP, caption: 'Before the first flip.' },
            {
              svg: TK_FIRST_FLIP,
              caption: 'After the first flip. The ring marks the tile just turned over.',
            },
          ],
        },
        {
          kind: 'list',
          items: [
            '**The board is 9 points wide and 5 points deep**, with no river and no palace.',
            '**All thirty-two xiangqi pieces start shuffled face-down** in four blocks of eight, leaving the middle row and middle column empty.',
            '**Each color has a full xiangqi set:** one general, two advisors, two elephants, two chariots, two horses, two cannons and five soldiers.',
            '**The first flip decides the colors.** The player who flips first plays the color turned up, and the opponent plays the other.',
          ],
        },
      ],
    },
    {
      heading: 'Your turn and captures',
      blocks: [
        {
          kind: 'list',
          items: [
            '**On your turn, flip one face-down tile or move one of your face-up pieces.** A flip reveals the piece to both players, even if it belongs to your opponent, and ends your turn.',
            '**Any piece can capture any face-up enemy piece.** There is no rank order, so a soldier can capture a chariot or a general.',
            '**Face-down tiles cannot be captured.** No piece can land on a face-down tile, and a face-down tile blocks sliding pieces just like any other piece.',
            '**The general is not royal.** There is no check, and capturing the general simply scores 20 points.',
          ],
        },
      ],
    },
    {
      heading: 'How the pieces move',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Pieces borrow their movement from [xiangqi](/rules/xiangqi#the-pieces), with three changes: **no palace and no river**, **nothing blocks a horse or an elephant**, and **the general slides like a chariot while a soldier can step backward**. In the diagrams below, dots mark legal moves, rings mark captures and blank tiles are face-down pieces.',
        },
        { kind: 'sub-heading', text: 'Chariot and general' },
        {
          kind: 'svg-row',
          items: [
            { svg: TK_CHARIOT, caption: 'Chariot: slides along a line.' },
            { svg: TK_GENERAL, caption: 'General: slides like a chariot.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**Both the chariot and the general slide any distance along a row or column.** They stop at the first piece in their path, can capture a face-up enemy piece, and are blocked by a face-down tile.',
        },
        { kind: 'sub-heading', text: 'The cannon' },
        {
          kind: 'svg-row',
          items: [
            { svg: TK_CANNON, caption: 'Before: jumps the face-down tile to take the general.' },
            { svg: TK_CANNON_AFTER, caption: 'After: +20 points.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The cannon slides like a chariot to move, and jumps exactly one piece to capture.** Any piece of either color, face-up or face-down, can serve as the screen. Without a screen between them, the cannon cannot capture even an adjacent piece.',
        },
        { kind: 'sub-heading', text: 'Horse and elephant' },
        {
          kind: 'svg-row',
          items: [
            { svg: TK_HORSE, caption: 'Horse: jumps over all four neighbors.' },
            { svg: TK_ELEPHANT, caption: 'Elephant: two points diagonally over any piece.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The horse moves one point straight and one diagonally, and the elephant moves two points diagonally.** Unlike in xiangqi, adjacent pieces never block a horse’s leg or an elephant’s eye, and no river keeps an elephant on its own side. Each two-point step lands on the same small set of points, so one elephant can reach only 4 to 8 of the board’s 45 points.',
        },
        { kind: 'sub-heading', text: 'Advisor and soldier' },
        {
          kind: 'svg-row',
          items: [
            { svg: TK_ADVISOR_TAKES_GENERAL, caption: 'Advisor: one point diagonally.' },
            { svg: TK_SOLDIER, caption: 'Soldier: one point in any of four directions.' },
          ],
        },
        {
          kind: 'paragraph',
          text: '**The advisor steps one point diagonally with no palace to keep it in, and the soldier steps one point forward, backward or sideways.** Because there is no rank order, the advisor can take the general and the soldier can take the chariot.',
        },
      ],
    },
    {
      heading: 'Scoring',
      blocks: [
        {
          kind: 'raw-svg',
          svg: TK_POINTS,
          caption: 'Points scored when you capture each piece.',
        },
        {
          kind: 'paragraph',
          text: '**Every capture scores the value of the piece taken:** **20** for a general, **15** for a chariot, **10** for a horse or cannon, and **5** for an elephant, advisor or soldier. Points always go to the player who makes the capture, no matter who flipped the piece.',
        },
        {
          kind: 'paragraph',
          text: '**One side’s sixteen pieces total 135 points**, so a player always reaches 100 points before wiping out the opponent’s last piece.',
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
              'Either player reaches 100 points',
              'That player wins at once, even with pieces still on the board.',
            ],
            [
              '40 plies (20 moves each) pass with no flip and no capture',
              'The player with more points wins; equal points is a draw.',
            ],
            [
              'You have no legal move on your turn',
              'You lose. This only happens when no tiles remain to flip and every face-up piece is boxed in.',
            ],
          ],
        },
        { kind: 'sub-heading', text: 'Repetition and chases' },
        {
          kind: 'paragraph',
          text: '**Repeating a position is never a draw**, unlike in [banqi](/rules/banqi); ordinary repetitions run until the 40-ply count settles the game on score. Only perpetual chasing is restricted.',
        },
        {
          kind: 'list',
          items: [
            '**A chase is a quiet move that threatens the enemy piece that just moved.** A quiet move has no flip and no capture.',
            '**You may not play a chase that repeats the same position for the third time**, with the same player to move.',
            '**The chased piece may always run**, a move that runs and threatens back counts as an ordinary move, and a chase onto new points never repeats.',
            '**If forbidding the chase would leave you with no legal move, you may play it.**',
          ],
        },
        {
          kind: 'paragraph',
          text: '**Every flip or capture resets both counts**, starting the 40-ply clock and the chase repetition history over from zero.',
        },
        {
          kind: 'note',
          label: 'Mistboard rules',
          text: 'Gamesofa’s app does not publish full edge-case rules for Three Kingdoms mode. The perpetual-chase limit, the 40-ply reset on flips and captures, no face-down captures and loss on no legal move are Mistboard’s own rules.',
        },
      ],
    },
    {
      heading: 'Compared with banqi',
      blocks: [BANQI_FAMILY_COMPARISON],
    },
    {
      heading: 'About the game',
      blocks: [
        {
          kind: 'list',
          items: [
            '**Gamesofa’s banqi app introduced Three Kingdoms banqi in July 2026**, pairing hidden banqi tiles with full xiangqi movement and a 100-point race.',
            '**Mistboard plays its own implementation** and is not affiliated with Gamesofa.',
          ],
        },
      ],
    },
    {
      heading: 'An engine game',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Misty Level 8 plays red; Level 7 plays black. Level 7 wins 100 to 45 after 78 plies. Step through the notes with the arrows. The two lines are each level’s own estimate of Level 8’s winning chances; move grades judge the choice before a flip, and the die shows the luck of the draw. The seven pieces still face down at the end stay unknown.',
        },
        {
          kind: 'embed',
          // Built by scripts/variant-lab/rules-page-games (plans/three-kingdoms-banqi.plan.json).
          path: '/embed/study/fcx7JEzH/7lZCHESh',
          title: 'Three Kingdoms Banqi: Level 7 versus Level 8, annotated',
          aspect: [702, 480],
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
              question: 'Can a soldier capture a general or a chariot?',
              answer:
                'Yes. Three Kingdoms banqi has no rank order, so any piece can capture any face-up enemy piece it can reach.',
            },
            {
              question: 'Can a horse or an elephant be blocked?',
              answer:
                'No. Adjacent pieces never block a horse’s leg or an elephant’s eye, even if the point beside them holds a face-down tile.',
            },
            {
              question: 'Can a cannon capture a face-down piece?',
              answer:
                'No. A face-down tile can act as the cannon’s screen, but no piece can capture a face-down tile.',
            },
            {
              question: 'Does the game end if the general is captured?',
              answer:
                'No. The general is not royal and there is no check. Capturing it scores 20 points and play continues until someone reaches 100.',
            },
            {
              question: 'Is a threefold repetition a draw?',
              answer:
                'No. Repeating a chase for a third time is illegal, while ordinary repetitions keep going until the 40-ply no-progress count decides the game on points.',
            },
          ],
        },
      ],
    },
    playClosing({
      heading: 'Play on Mistboard',
      lead: 'Play Misty bots that never see hidden pieces, or challenge a friend with a link. No account needed.',
      playLabel: 'Play a friend',
      playHref: '/?play=friend&gameSpecId=three-kingdoms-banqi',
      secondary: [
        {
          label: 'Play a bot',
          href: '/?play=computer&gameSpecId=three-kingdoms-banqi',
          emphasis: 'secondary',
        },
      ],
    }),
  ],
};
