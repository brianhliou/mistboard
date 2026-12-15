import type { Locale } from '../../i18n/locale.js';
import { darkChessVariant } from '@mistboard/game';
import { fogFor, replayMoves } from '../diagrams.js';
import { textCard } from '../text-card.js';
import type { Article, ArticleBlock } from '../types.js';
import { exampleBytesSvg, peakMemoryChartSvg, pileSvg, recordSvg, storageSvg, whereItWentSvg } from './misty-memory-figures.js';

// Every number below is typed by hand and must match misty-memory-data.ts,
// which says where each one came from; misty-memory.test.ts checks the two
// agree, figure text included. The figures are built from the data module.

const PR_URL = 'https://github.com/brianhliou/misty/pull/18';
const OBSCURO_URL = 'https://arxiv.org/abs/2506.01242';
const SHAKO_URL = 'https://shako.dev';
const MISTY_REPO_URL = 'https://github.com/brianhliou/misty';
const LOST_POSITION_URL = 'https://github.com/brianhliou/misty/issues/10';

const MISTY_MEMORY_THUMBNAIL = (locale: Locale): string =>
  textCard(
    {
      palette: 'xiangqi',
      eyebrow: 'ENGINEERING',
      lead: 'MEMORY',
      tagline: '7 GB TO UNDER 1 GB',
      ariaLabel: 'A card reading Memory, 7 GB to under 1 GB',
    },
    locale,
  );

// 1.e4 e5 2.Nf3, then three of the 19 replies that look the same to White.
const AFTER_NF3 = replayMoves(darkChessVariant.createInitialState('misty-memory-list'), [
  { from: 'e2', to: 'e4' },
  { from: 'e7', to: 'e5' },
  { from: 'g1', to: 'f3' },
])[3]!;
const REPLY_NC6 = darkChessVariant.applyMove(AFTER_NF3, { from: 'b8', to: 'c6' });
const REPLY_NF6 = darkChessVariant.applyMove(AFTER_NF3, { from: 'g8', to: 'f6' });
const REPLY_D6 = darkChessVariant.applyMove(AFTER_NF3, { from: 'd7', to: 'd6' });

export const mistyMemoryArticle: Article = {
  status: 'draft',
  slug: 'misty-memory',
  kind: 'article',
  publisher: 'mistboard',
  game: 'fog',
  topic: 'engineering',
  title: 'How Fan Wang cut our fog bot from 7 GB to under 1 GB',
  cardTitle: "Misty's memory fix",
  seoTitle: "Cutting a fog of war chess bot's memory from 7 GB to under 1 GB",
  summary:
    'Most of the memory our fog bot used held nothing it needed. Three fixes by Fan Wang took its heaviest test game from 7,017 MB to 937 MB, with the same moves.',
  showSummaryOnPage: false,
  publishedAt: '2026-12-31', // date on sign-off
  thumbnail: { kind: 'svg', svg: MISTY_MEMORY_THUMBNAIL },
  audience: 'Engine developers and players curious how the fog bot is built',
  tldr: [
    'Misty, our Fog Chess bot, used 7,017 MB of memory in its heaviest test game. After three fixes by Fan Wang it uses 937 MB and plays the same moves.',
    'When the list was full, most of that memory held nothing Misty needed. It was empty slots, repeated facts and padding, and positions about to be thrown away.',
    'The cost is time: in the two games that filled the list, the slowest move got 8 to 14 seconds slower.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Misty is the bot you play Fog Chess against here. It can’t see the whole board, so it remembers every position that could be hiding in the fog. In a long game that took up to 7 GB of memory, and every game being played needs its own. That cost is why we [planned to switch the fog bots off](/blog/fog-future) this December.',
    },
    {
      kind: 'paragraph',
      text: `The post that announced it also asked engine builders for a fog bot that needs less. Ten days later Fan Wang, who builds [Shako](${SHAKO_URL}), had written [three fixes](${PR_URL}) for ours. Misty now needs under 1 GB in the same games and plays the same moves.`,
    },
    {
      kind: 'raw-svg',
      svg: peakMemoryChartSvg(),
      caption: 'The most memory Misty used in each of Fan’s four heaviest test games. Stockfish runs beside it as a separate program, adds about 250 MB, and isn’t counted.',
    },
  ],
  sections: [
    {
      heading: 'What Misty has to remember',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Say Misty has White. The game goes e4 e5, Nf3, and then Black makes a move Misty can’t see:',
        },
        {
          kind: 'live-boards',
          spec: {
            layout: 'single',
            boards: [{ board: REPLY_NC6.board, fogSquares: fogFor(REPLY_NC6, 'white'), orientation: 'white', label: 'WHAT MISTY SEES' }],
          },
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Black had 19 moves that leave White looking at exactly this. Any of them could be the real one, so Misty keeps a list of all 19 positions. Here are three:',
        },
        {
          kind: 'live-boards',
          spec: {
            layout: 'triptych',
            boards: [
              { board: REPLY_NC6.board, orientation: 'white', label: 'KNIGHT C6' },
              { board: REPLY_NF6.board, orientation: 'white', label: 'KNIGHT F6' },
              { board: REPLY_D6.board, orientation: 'white', label: 'PAWN D6' },
            ],
          },
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Next turn, each of those positions branches into every move Black could make from it, and Misty drops the ones that don’t match what it sees. Six moves into a quiet opening, 59,371 are left.',
        },
        {
          kind: 'paragraph',
          text: `How long the list gets after that depends on the game. When the two sides are in contact, Misty sees a lot and the list stays short. When both shuffle pieces around behind their own pawns, it can rule out almost nothing and the list explodes. The authors of [Obscuro](${OBSCURO_URL}), the Carnegie Mellon engine Misty is modelled on, worked out a case with about 2 billion possible positions. So there has to be a limit, and Misty’s is 16 million. Past that, it plays from a random sample.`,
        },
      ],
    },
    {
      heading: 'Where the memory went',
      blocks: [
        {
          kind: 'paragraph',
          text: 'After each move by the opponent, Misty reads the old list and builds a new one from it, so both are in memory at once. With a full list, that step took 4,721 MB. **Misty needed 512 MB of it.** The rest was three kinds of waste, and each fix removes one:',
        },
        {
          kind: 'raw-svg',
          svg: whereItWentSvg(),
          caption: 'One update of a full list, at its largest. Worked out from the engine’s code; the rest of the bot is left out.',
        },
      ],
    },
    {
      heading: 'Fix 1: throw extras away sooner',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The extras are positions that do match what Misty sees. There are just too many of them, so Misty keeps a sample, and to be fair every position needs the same chance of staying. It can’t choose them up front, because it doesn’t know how many are coming.',
        },
        {
          kind: 'paragraph',
          text: 'So it runs a lottery. Each position gets a random-looking number as it arrives, and the 16 million lowest numbers win. Once 16 million are in, a position with a higher number than all of them has lost for good, since new arrivals can only push the winning line lower.',
        },
        {
          kind: 'paragraph',
          text: 'Losers can go at any time, then, and the sample comes out the same. Misty used to let them build up until the list was twice its limit. Now it clears them out at a quarter over:',
        },
        {
          kind: 'raw-svg',
          svg: pileSvg(),
          caption: 'New positions in memory just before a clear-out, to scale.',
        },
        {
          kind: 'paragraph',
          text: 'On its own this saved little. Fan put that down to the way the new positions were stored, which is the next fix.',
        },
      ],
    },
    {
      heading: 'Fix 2: leave no empty slots',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Different moves can lead to the same position, and Misty wants it on the list once. So it kept new positions in a hash set, which works like a wall of pigeonholes. The position itself decides which hole it goes in, so a repeat turns up where the first one already sits and is caught at once.',
        },
        {
          kind: 'paragraph',
          text: 'That is only quick while plenty of holes are empty, so a hash set doubles in size whenever it gets too full. At its fullest, more than half of Misty’s was empty, and an empty slot takes as much room as a full one.',
        },
        {
          kind: 'paragraph',
          text: 'Now new positions go into one long row, filled from the front, with no gaps. A row can’t spot a repeat as it arrives, so Misty lets repeats in. At each clear-out it sorts the row, which puts them side by side, and deletes the spares.',
        },
        {
          kind: 'raw-svg',
          svg: storageSvg(),
          caption: 'An example with ten positions. The old set was about as empty as this one when Misty cleared it out.',
        },
        {
          kind: 'paragraph',
          text: 'The price is time, and Fan’s measurements put it on that sorting. In the two test games that filled the list, the slowest move went from 50 to 64 seconds and from 57 to 65. The two that never filled it got no slower, and the average over all four stayed at about 5 seconds a move.',
        },
      ],
    },
    {
      heading: 'Fix 3: store shared facts once',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Look again at the three boards above. White’s pieces stand on the same squares in all of them, because Misty always knows where its own pieces are. The move number and whose turn it is are the same too. Misty stored all of that again with every position, up to 16 million times. Now it stores them once for the whole list.',
        },
        {
          kind: 'paragraph',
          text: 'Take the first board, the one with the knight on c6. Here is everything Misty used to store for it, and what it stores now:',
        },
        {
          kind: 'raw-svg',
          svg: exampleBytesSvg(),
          caption: 'The real bytes for one position, two digits to a byte, with the squares set out as a board. Orange is the same in every position on the list, so it is now stored once.',
        },
        {
          kind: 'paragraph',
          text: 'In the old version you can still see the board. Each digit is one square: 7 is a black pawn, 1 is a white pawn, and 0 is an empty square. Counted up by kind, it looks like this:',
        },
        {
          kind: 'raw-svg',
          svg: recordSvg(),
          caption: 'What Misty stores for one position, in bytes. The colors mean the same as above, and the sizes are the same for all three boards.',
        },
        {
          kind: 'paragraph',
          text: 'Black’s pieces take the same room as before, since they are what differs. The rest is packed tighter. An empty square used to take as much room as a piece. Now one bit is enough to say there is no black piece on a square. The last row is the small print of the rules, such as who can still castle. It had 19 bytes set aside for what fits in 2.',
        },
      ],
    },
    {
      heading: 'Same moves, an eighth of the memory',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Before changing anything, Fan wrote a test that plays the same games on any version of Misty, with the same opponent and the same amount of search. It ran 28 games, then tried the fixes on the four that used the most memory. With all three fixes on, Misty chose the same move every time.',
        },
        {
          kind: 'paragraph',
          text: 'In November we priced the memory for one long game at [about $80 a month](/blog/fog-future). At the same price, Misty’s memory for the heaviest test game now comes to about $10. The fog bots are staying on. All three fixes are on a separate fog server that we’re testing, and real games still run on the old one.',
        },
        // ON THE SITE: real fog games still run on engine-worker, which does not
        // have the fixes (checked 2026-12-11). The test server is fog-engine:
        // Railway deploy c4cc9d50, commit 6b92447fd, 2026-12-09 19:33 PST, all
        // three flags set. Do not publish until real games run with the fixes; then
        // change the last two sentences above to say since when, and after a week add
        // the measured peak memory, its dates and where it was read.
      ],
    },
    {
      heading: 'What this opens up',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Misty will always need a limit, because a list of billions won’t fit on any server we would run. But the limit can now go up, and that matters for how well it plays.',
        },
        {
          kind: 'paragraph',
          text: 'Past the limit, the real position may not be in the sample. The longest list in a game here against a person was 82 million positions, and a sample of 16 million keeps the real one only about one time in five. That whole list would have taken 4.6 GB. At 16 bytes a position it takes 1.3 GB.',
        },
        {
          kind: 'paragraph',
          text: `Lists that long are rare, and a higher limit would make losing the real position rarer still. When it does happen, Misty has [no way to go back for it](${LOST_POSITION_URL}) yet. It could replay everything it has seen since the first move and draw a new sample.`,
        },
        {
          kind: 'paragraph',
          text: `What holds the limit down now is time. A longer list takes longer to sort, and the slowest moves already take about a minute. So the next job is a faster update. The code is [on GitHub](${MISTY_REPO_URL}) if you’d like to work on it.`,
        },
      ],
    },
    {
      heading: 'Thank you, Fan',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Fan first wrote to offer the fog bots a home on Shako. We wrote back that finding a home wasn’t the problem: Misty used too much memory while it was playing. Two days later Fan sent the fixes, along with a test to show that Misty still played the same moves. That is a lot of work to put into someone else’s bot, and we’re grateful for it.',
        },
        {
          kind: 'paragraph',
          text: `[Shako](${SHAKO_URL}), which Fan is building, is a cloud for AI agents and the things they make. Each agent gets a real Linux machine to work on, set up so it can use your API keys without ever seeing them. When nothing is happening, the machine goes to sleep and costs less. When it wakes, its programs are still open where they left off.`,
        },
        {
          kind: 'paragraph',
          text: 'That last part is what caught our eye, because Misty spends most of the day waiting for someone to play. On December 8 we tried a copy of it on a Shako machine, using credit Shako gave us. The machine slept three times, and each time it woke, Misty was still up and ready to play. Three days later we let it fall asleep and woke it five more times, and it answered in under a second every time. The same engine asleep on Railway, where the site runs, took 43 to 62 seconds to answer. For now, the bots you play here stay where they are. Later on, we’d like to try them on Shako too.',
        },
        {
          kind: 'cta',
          buttons: [
            {
              label: 'Play Fog Chess against Misty',
              href: '/?play=computer&gameSpecId=dark-chess',
              emphasis: 'primary',
            },
            { label: 'Take a look at Shako', href: SHAKO_URL, emphasis: 'secondary', external: true },
          ],
        } as ArticleBlock,
      ],
    },
  ],
  readNext: ['fog-future', 'misty'],
};
