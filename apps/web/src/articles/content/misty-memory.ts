import type { Locale } from '../../i18n/locale.js';
import { textCard } from '../text-card.js';
import type { Article, ArticleBlock } from '../types.js';
import { HEAVY_GAMES } from './misty-memory-data.js';

// Every number below is typed by hand and must match misty-memory-data.ts,
// which says where each one came from; misty-memory.test.ts checks the two
// agree. The table is built from the data module.

const PR_URL = 'https://github.com/brianhliou/misty/pull/18';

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

const mb = (n: number): string => `${n.toLocaleString('en-US')} MB`;

export const mistyMemoryArticle: Article = {
  status: 'draft',
  slug: 'misty-memory',
  kind: 'article',
  publisher: 'mistboard',
  game: 'fog',
  topic: 'engineering',
  title: "Fan Wang cut Misty's memory from 7 GB to under 1 GB",
  cardTitle: "Misty's memory fix",
  seoTitle: "Cutting a fog of war chess bot's memory from 7 GB to under 1 GB",
  summary:
    'Three changes by Fan Wang cut the fog bot’s heaviest test game from 7,017 MB to 937 MB, with the same moves.',
  showSummaryOnPage: false,
  publishedAt: '2026-12-31', // date on sign-off
  thumbnail: { kind: 'svg', svg: MISTY_MEMORY_THUMBNAIL },
  audience: 'Engine developers and players curious how the fog bot is built',
  tldr: [
    'Misty, the fog of war bot, peaked at 7,017 MB in its heaviest test game. With three fixes by Fan Wang it peaks at 937 MB and plays the same moves.',
    'The fixes trim the list of possible positions sooner, keep one copy of it at a time, and store each position in 16 bytes instead of 56.',
    'The slowest move in games that hit the cap got 7 to 14 seconds slower.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Misty, the fog of war bot, never sees the whole board. It plays by keeping a list of the positions the hidden board could be in, up to 16 million of them in Fog Chess, and updating that list after every move. [How Misty plays](/blog/misty) has the details.',
    },
    {
      kind: 'paragraph',
      text: 'That list is what costs memory. In its deepest games the bot came close to the 8 GB budget set in [the future of fog](/blog/fog-future).',
    },
    {
      kind: 'paragraph',
      text: `Fan Wang, who builds [Shako](https://shako.dev), measured where the memory went and fixed it. His three changes cut the heaviest test game from 7,017 MB to 937 MB, and the bot plays the same moves it played before. They are merged into Misty as [pull request 18](${PR_URL}).`,
    },
  ],
  sections: [
    {
      heading: 'A bench that replays the same game',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Fan started with a bench. It plays one game per fixed seed, Misty v1.6 against an opponent running in its own process, and stops each search after a fixed number of iterations, so a rerun of a seed plays the same game. It reads the bot’s peak memory every 0.2 seconds and records which step of the turn set it: the update after Misty’s own move, the update after the opponent’s move, or the search. A last script checks that two runs of a seed chose the same moves.',
        },
        {
          kind: 'paragraph',
          text: 'He ran 28 seeds on a VM with 8 GB of memory. 24 games peaked between 70 MB and 1.7 GB. Four went past 3 GB, and the heaviest reached 7,017 MB.',
        },
      ],
    },
    {
      heading: 'Where the memory went',
      blocks: [
        {
          kind: 'paragraph',
          text: '**Trimming sooner.** Misty keeps the list at the cap by sampling, but during an update the list could grow to twice the cap before it was cut back, 32 million positions at a 16 million cap. The first fix cuts it back at a quarter over the cap. On its own the saving was small, and the heaviest game still ran out of memory.',
        },
        {
          kind: 'paragraph',
          text: '**One copy at a time.** An update held three structures at once: the old list, a hash set collecting the new positions, and a final copy of that set. A hash set also carries empty slots and bookkeeping for every entry. The second fix frees the old list as soon as it has been read and collects new positions in a plain buffer that becomes the new list, so there is no final copy.',
        },
        {
          kind: 'paragraph',
          text: '**Smaller positions.** Each stored position took 56 bytes, and most of those bytes are the same in every position on the list. Misty always knows where its own pieces are, and every position in the list has the same move number and side to move. The third fix stores those once per list and keeps 16 bytes per position for the opponent’s pieces. A position that does not fit that layout sends the update back to full records, which never happened in the bench games.',
        },
      ],
    },
    {
      heading: 'Same moves, less memory',
      blocks: [
        {
          kind: 'table',
          headers: ['Seed', 'Peak before', 'Peak after'],
          rows: HEAVY_GAMES.map((g) => [String(g.seed), mb(g.beforeMb), mb(g.afterMb)]),
          caption: 'Peak memory of the four heaviest bench games, before and after all three fixes.',
        },
        {
          kind: 'paragraph',
          text: 'With all three fixes on, the four heavy games peaked between 663 MB and 937 MB and played the same moves, move for move. The cost shows in time. In the two games that hit the cap, the slowest move took 7 to 14 seconds longer. The bench plays Fog Chess, and Fog Xiangqi has not been measured.',
        },
        // ON THE SITE: after a week of the fixes running on the fog bots' server,
        // add one paragraph here with the measured peak memory there, its dates
        // and where it was read. Put the numbers in misty-memory-data.ts first.
        {
          kind: 'paragraph',
          text: 'The fixes sit behind three switches that are off by default in Misty. Mistboard’s fog bots run with all three on.',
        },
      ],
    },
    {
      heading: 'Credit',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Fan wrote the bench and all three fixes, and the merged pull request carries his commits as he wrote them. He builds Shako, a service that runs Linux VMs for software and AI agents. Mistboard wants to try running its bots on Shako later.',
        },
        {
          kind: 'cta',
          buttons: [
            {
              label: 'Play Fog Chess against Misty',
              href: '/?play=computer&gameSpecId=dark-chess',
              emphasis: 'primary',
            },
            { label: 'Read the pull request', href: PR_URL, emphasis: 'secondary', external: true },
          ],
        } as ArticleBlock,
      ],
    },
  ],
  readNext: ['fog-future', 'misty'],
};
