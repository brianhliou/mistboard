// The /practice catalogue: which studies appear, in which section, in what order.
//
// Hardcoded on purpose, the way lila keeps `PracticeSections.scala` as a literal
// list of 32 study ids. A practice index is an EDITORIAL LADDER, not a directory:
// the order is a teaching order, and "every public study with the practice flag"
// would produce a pile rather than a curriculum. The cost is that changing the
// catalogue is a deploy; lichess took that trade knowingly and so do we.
//
// Studies are named by SLUG (migration 132), never by generated id or by name. A
// re-seed changes ids and a rename changes names; either would silently empty a
// section, which is the failure mode a curated page can least afford.
//
// Lives in @mistboard/game so the server (resolving slugs) and the web client
// (rendering cards) read the same list, rather than two copies drifting apart.

export interface PracticeCard {
  /** Matches `studies.slug`. */
  slug: string;
  /** Card title, the fallback when the study has no name of its own; the card
   *  normally shows the study's name, which is what the page it opens is called. */
  title: string;
  /** Which row of the page the set sits in. Decided 2027-01-01 from solve rates:
   *  about two in three soldier and chariot wins are solved, under one in three
   *  horse and cannon wins. */
  level: 'start' | 'harder';
  /** The position its card draws, one of the set's own exercises. */
  board: string;
}

export interface PracticeSection {
  id: string;
  title: string;
  cards: PracticeCard[];
}

/**
 * Section order is the teaching order.
 *
 * Endgames lead, which is a deliberate divergence from lichess. Theirs opens on
 * checkmates and tactics because that is how Western chess pedagogy is
 * sequenced; xiangqi's tradition is 残局-led, and the basic endgame verdicts are
 * the material an English-language learner has the least access to elsewhere.
 */
export const PRACTICE_SECTIONS: readonly PracticeSection[] = [
  {
    id: 'endgames',
    title: 'Basic endgames',
    cards: [
      // One set per attacking piece; what each holds, and in what order, is
      // packages/game xiangqi-endgame-practice.ts.
      {
        slug: 'endgames-soldier',
        title: 'Soldier endgames',
        level: 'start',
        board: '2b1ka3/4a4/4b4/2P1P1P2/9/9/9/9/9/4K4 r - - 0 1',
      },
      {
        slug: 'endgames-chariot',
        title: 'Chariot endgames',
        level: 'start',
        board: '2b1ka3/4a4/2n1b1n2/9/9/3R1R3/9/9/9/4K4 r - - 0 1',
      },
      {
        slug: 'endgames-horse',
        title: 'Horse endgames',
        level: 'harder',
        board: '3k5/9/5N3/9/2b6/9/9/9/4K4/9 r - - 0 1',
      },
      {
        slug: 'endgames-cannon',
        title: 'Cannon endgames',
        level: 'harder',
        board: '2b1ka3/4a4/4b4/9/9/1C5C1/9/9/4A4/4K4 r - - 0 1',
      },
    ],
  },
];

/** The position at the top of the page: a draw the learner holds as Black. */
export const PRACTICE_LEAD = {
  path: '/practice/endgames-chariot/chariot-vs-full-defence',
  board: '2b1ka3/4a4/4b4/9/9/4R4/9/9/9/4K4 r - - 0 1',
  orientation: 'black',
} as const;

/**
 * Sets that exist and keep their links but are not on the page. "Not enough to
 * win" left it on 2027-01-01: its three draws need no technique. The endgames
 * article still links two of them.
 */
export const PRACTICE_OFF_PAGE_SLUGS: readonly string[] = ['endgames-insufficient'];

/** What the page holds, for copy that says so elsewhere: counting the corpus
 *  would put all of it in that page's bundle. Pinned to it by a test. */
export const PRACTICE_TOTALS = { positions: 43, sets: 4 } as const;

/** Every slug the catalogue references, for a single resolving query. */
export function practiceCatalogSlugs(): string[] {
  return PRACTICE_SECTIONS.flatMap((section) => section.cards.map((card) => card.slug));
}

/**
 * Root positions the exercise list marks Hard: the last three chariot wins,
 * which take far longer to convert than the four before them. FENs, not ids,
 * because a study chapter carries its position and not its corpus id.
 */
export const PRACTICE_HARD_BOARDS: readonly string[] = [
  '4k1b2/9/4n3b/4R4/9/9/9/9/4K4/9 r - - 0 1',
  '3aka3/9/2n6/9/9/R8/9/9/9/5K3 r - - 0 1',
  '2b1ka3/4a4/2n1b1n2/9/9/3R1R3/9/9/9/4K4 r - - 0 1',
];
