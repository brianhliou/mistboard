import type { Locale } from '../../i18n/locale.js';
import { eloLadderChartSvg, type LadderBar } from '../pikafish-ladder-chart.js';
import { textCard } from '../text-card.js';
import type { Article } from '../types.js';

// Platform page for Pikafish: the page a "皮卡鱼在线 / play pikafish online"
// search lands on. Growth plan §5 lane 0 (2026-09-20). zh-Hans is this page's
// primary reader; the English is the source the dictionaries substitute into
// (article-i18n.ts).
//
// Since 2026-11-10 every Pikafish surface here (bots, review, browser board) runs
// Pikafish's search on the CC0 Fairy-Stockfish xiangqi net (xiangqi-c07e94a5c7cb),
// not Pikafish's own weights. The page says so quietly (credits on /source and
// /champions, the ratings caption, the download section and FAQ), with no
// standalone section of its own, by decision 2026-11-10. No Elo gap is stated.
//
// Text card (text-card.ts). PIKAFISH is translated on zh pages (皮卡鱼), the word
// a Chinese reader searches.
const PIKAFISH_THUMBNAIL = (locale: Locale): string =>
  textCard(
    {
      palette: 'xiangqi',
      eyebrow: 'XIANGQI',
      lead: 'PIKAFISH',
      tagline: 'PLAY IT IN YOUR BROWSER',
      ariaLabel: 'A card reading Pikafish, play it in your browser',
    },
    locale,
  );

// Measured ratings from /api/bots (anchored at random-legal = 1500).
// Xiangqi: 2026-09-02 EvE ladder (n = 36 games per bot; Pikafish rated before
// moving to the CC0 net in November 2026).
const XIANGQI_LADDER: readonly (LadderBar & { engineId: string })[] = [
  { label: 'Fairy-Stockfish Level 1', rating: 1637, uncertainty: 76, engineId: 'fairy-stockfish-xiangqi-level-1' },
  { label: 'Fairy-Stockfish Level 2', rating: 1713, uncertainty: 71, engineId: 'fairy-stockfish-xiangqi-level-2' },
  { label: 'Fairy-Stockfish Level 3', rating: 1815, uncertainty: 67, engineId: 'fairy-stockfish-xiangqi-level-3' },
  { label: 'Fairy-Stockfish Level 4', rating: 1922, uncertainty: 66, engineId: 'fairy-stockfish-xiangqi-level-4' },
  { label: 'Fairy-Stockfish Level 5', rating: 1964, uncertainty: 66, engineId: 'fairy-stockfish-xiangqi-level-5' },
  { label: 'Fairy-Stockfish Level 6', rating: 2071, uncertainty: 67, engineId: 'fairy-stockfish-xiangqi-level-6' },
  { label: 'Fairy-Stockfish Level 7', rating: 2162, uncertainty: 70, engineId: 'fairy-stockfish-xiangqi-level-7' },
  { label: 'Fairy-Stockfish Level 8', rating: 2304, uncertainty: 80, engineId: 'fairy-stockfish-xiangqi-level-8' },
  { label: 'Pikafish', rating: 2334, uncertainty: 84, emphasis: 'pikafish', engineId: 'pikafish-xiangqi-level-8' },
];

// Jieqi: 2026-11-15 EvE ladder from /api/bots (n = 56 to 88 games per bot,
// random-legal-jieqi anchored at 1500).
const JIEQI_LADDER: readonly (LadderBar & { engineId: string })[] = [
  { label: 'Pikafish Level 1', rating: 1760, uncertainty: 57, engineId: 'pikafish-jieqi-level-1' },
  { label: 'Pikafish Level 2', rating: 1775, uncertainty: 57, engineId: 'pikafish-jieqi-level-2' },
  { label: 'Pikafish Level 3', rating: 1985, uncertainty: 52, engineId: 'pikafish-jieqi-level-3' },
  { label: 'Pikafish Level 4', rating: 1966, uncertainty: 52, engineId: 'pikafish-jieqi-level-4' },
  { label: 'Pikafish Level 5', rating: 2023, uncertainty: 52, engineId: 'pikafish-jieqi-level-5' },
  { label: 'Pikafish Level 6', rating: 2216, uncertainty: 54, engineId: 'pikafish-jieqi-level-6' },
  { label: 'Pikafish Level 7', rating: 2334, uncertainty: 49, engineId: 'pikafish-jieqi-level-7' },
  { label: 'Pikafish Level 8', rating: 2454, uncertainty: 51, emphasis: 'pikafish', engineId: 'pikafish-jieqi-strongest' },
  { label: 'jqe', rating: 2468, uncertainty: 51, emphasis: 'external', engineId: 'jqe-jieqi' },
  { label: 'AB-JChess', rating: 2592, uncertainty: 58, emphasis: 'external', engineId: 'ab-jchess-jieqi' },
];

const XIANGQI_LADDER_SVG = eloLadderChartSvg({
  bars: XIANGQI_LADDER,
  minElo: 1450,
  maxElo: 2500,
  ticks: [1500, 1750, 2000, 2250, 2500],
  ariaLabel:
    'Measured xiangqi bot ratings from Fairy-Stockfish Level 1 at 1637 up to Fairy-Stockfish Level 8 at 2304 and Pikafish at 2334, anchored at 1500 for random legal moves',
});

const JIEQI_LADDER_SVG = eloLadderChartSvg({
  bars: JIEQI_LADDER,
  minElo: 1450,
  maxElo: 2700,
  ticks: [1500, 1800, 2100, 2400, 2700],
  ariaLabel:
    'Measured jieqi bot ratings from Pikafish Level 1 at 1760 up to Pikafish Level 8 at 2454, jqe at 2468, and AB-JChess at 2592, anchored at 1500 for random legal moves',
});

// Prod study ids applied 2026-11-29 via prod:db from plans/pikafish-*.plan.json
// (and plans/pikafish-jieqi.luck.json for the jieqi chapter).
const XIANGQI_EVE_STUDY_EMBED = '/embed/study/NauCZJde/nwihGOLG';
const JIEQI_EVE_STUDY_EMBED = '/embed/study/x9bcyCkz/5V4njPTA';

const PLAY_PIKAFISH_HREF =
  '/?play=computer&gameSpecId=xiangqi&engineId=pikafish-xiangqi-level-8';

export const pikafishArticle: Article = {
  slug: 'pikafish',
  kind: 'article',
  publisher: 'mistboard',
  pinned: 3,
  game: 'xiangqi',
  boardFamily: 'xiangqi',
  title: 'Pikafish on Mistboard',
  cardTitle: 'Play Pikafish online',
  seoTitle: 'Play Pikafish Online: Free Xiangqi Engine, No Download',
  summary:
    'Play Pikafish free in your browser, with no account and nothing to install. Set up a position or import a game, and Pikafish shows its evaluation and best line. Eight easier levels sit below it, and the official project is linked for the download.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-09-22',
  updatedAt: '2026-11-29',
  updateNote:
    'Added the full Fairy-Stockfish and jieqi rating ladders, dual-evaluated engine example games, in-place play setup and expanded questions.',
  audience: 'Xiangqi players looking for somewhere to play or analyze with Pikafish.',
  thumbnail: { kind: 'svg', svg: PIKAFISH_THUMBNAIL },
  tldr: [
    'Play Pikafish (3M nodes) or eight Fairy-Stockfish levels (1637 to 2304) in your browser, free with no account.',
    'Analyze positions or custom endgames locally with browser Pikafish (11 MB net loaded once).',
    'Play eight levels of PikaJieQi without hidden-piece leaks, plus post-game review that separates skill from luck.',
  ],
  readNext: ['xiangqi-nnue-training', 'pikafish-reveal-bug', 'jieqi-platform'],
  intro: [
    {
      kind: 'paragraph',
      text:
        'Pikafish is an open-source xiangqi engine built from Stockfish. Play it or analyze a position in your browser, free and without an account.',
    },
    {
      kind: 'cta',
      buttons: [
        { label: 'Play Pikafish', href: PLAY_PIKAFISH_HREF, emphasis: 'primary' },
        {
          label: 'Analyze with Pikafish',
          href: '/analysis/xiangqi',
          emphasis: 'secondary',
        },
      ],
    },
    {
      // #757: keep the easier levels, analysis board, board editor, and official
      // download route directly reachable from the first screen.
      kind: 'paragraph',
      text:
        'For an easier game, start on Fairy-Stockfish [level 1](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1), [level 4](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-4) or [level 8](/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-8), or pick any level from the [play menu](/?play=computer&gameSpecId=xiangqi).',
    },
    {
      kind: 'paragraph',
      text:
        'On the [analysis board](/analysis/xiangqi), paste a FEN or game record, or arrange a position in the [board editor](/editor/xiangqi). Browser analysis loads an 11 MB net once. For the standalone engine, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish).',
    },
  ],
  sections: [
    {
      heading: 'Play against Pikafish',
      blocks: [
        {
          kind: 'paragraph',
          text:
            'On the server, Pikafish searches three million positions a move. Below it sit eight Fairy-Stockfish levels, from 1637 at Level 1 up to 2304 at Level 8 (NNUE, one million nodes). Every rating comes from engine-versus-engine matches on Mistboard, anchored at 1500 to random legal moves.',
        },
        {
          kind: 'raw-svg',
          svg: XIANGQI_LADDER_SVG,
          caption:
            'Teal bars: Fairy-Stockfish Levels 1 to 8. Amber bar: Pikafish. Whiskers mark rating uncertainty.',
        },
        {
          kind: 'table',
          compact: true,
          wrap: true,
          keyColumn: true,
          highlightRows: [8],
          headers: ['Opponent', 'Rating', 'Start'],
          rows: XIANGQI_LADDER.map((bot) => [
            bot.label,
            `${bot.rating} (±${bot.uncertainty})`,
            `[Play](/?play=computer&gameSpecId=xiangqi&engineId=${bot.engineId})`,
          ]),
          caption:
            'Measured September 2026 (anchor: random legal moves = 1500). Pikafish was rated at 3M nodes before moving to the CC0 net in November 2026.',
        },
      ],
    },
    {
      heading: 'Fairy-Stockfish Level 8 vs. Pikafish',
      blocks: [
        {
          kind: 'paragraph',
          text:
            'Pikafish (Red, 3M nodes) against Fairy-Stockfish Level 8 (Black, 1M nodes) at their live Mistboard settings, both on the CC0 xiangqi net, from a Same-Direction Cannon opening. Black slips on move 21 and Red mates on ply 111; both engines evaluated every position.',
        },
        {
          kind: 'embed',
          path: XIANGQI_EVE_STUDY_EMBED,
          title: 'Xiangqi study: Pikafish vs Fairy-Stockfish Level 8',
          caption: 'Teal line: Fairy-Stockfish Level 8. Amber line: Pikafish.',
        },
      ],
    },
    {
      heading: 'Pikafish at jieqi',
      blocks: [
        {
          kind: 'paragraph',
          text:
            '[Jieqi](/rules/jieqi) is xiangqi with every piece except the generals placed face-down. Mistboard runs [PikaJieQi](https://github.com/brianhliou/pikafish-jieqi-wasm) across eight measured levels, with [jqe](/blog/jqe) and [AB-JChess](/blog/ab-jchess) above it. The engine receives only the public face-down board; a build test fails if a hidden piece ever leaks into its payload. [Jieqi on Mistboard](/blog/jieqi-platform) covers the rest.',
        },
        {
          kind: 'raw-svg',
          svg: JIEQI_LADDER_SVG,
          caption:
            'Teal bars: Pikafish Levels 1 to 7. Amber bar: Pikafish Level 8. Grey bars: jqe and AB-JChess. Whiskers mark rating uncertainty.',
        },
        {
          kind: 'table',
          compact: true,
          wrap: true,
          keyColumn: true,
          highlightRows: [7],
          headers: ['Opponent', 'Rating', 'Start'],
          rows: JIEQI_LADDER.map((bot) => [
            bot.label,
            `${bot.rating} (±${bot.uncertainty})`,
            `[Play](/?play=computer&gameSpecId=jieqi&engineId=${bot.engineId})`,
          ]),
          caption: 'Measured November 2026 (anchor: random legal moves = 1500).',
        },
        {
          kind: 'paragraph',
          text:
            'Pikafish Level 7 (Red) against Pikafish Level 8 (Black), played and evaluated on public positions only. Level 7 builds an early edge before Level 8 takes over in the middlegame and mates on ply 62.',
        },
        {
          kind: 'embed',
          path: JIEQI_EVE_STUDY_EMBED,
          title: 'Jieqi study: Pikafish Level 7 vs Pikafish Level 8',
          caption:
            'Teal line: Pikafish Level 7. Amber line: Pikafish Level 8. Dice marks show flip luck.',
        },
        {
          kind: 'cta',
          buttons: [
            {
              label: 'Play Pikafish at jieqi',
              href: '/?play=computer&gameSpecId=jieqi&engineId=pikafish-jieqi-strongest',
              emphasis: 'secondary',
            },
          ],
        },
      ],
    },
    {
      heading: 'Analysis, board editor and game review',
      blocks: [
        {
          kind: 'paragraph',
          text:
            'The [analysis board](/analysis/xiangqi) runs Pikafish in your browser via WebAssembly, so nothing you analyze leaves your device. Paste a FEN or move list, or set up an endgame point by point in the [board editor](/editor/xiangqi), then switch on the engine. The 11 MB net downloads once.',
        },
        {
          kind: 'paragraph',
          text:
            'Every finished xiangqi game on the site can also be sent for server review: Pikafish flags mistakes, blunders and missed lines across the move list. In jieqi, banqi and flip jungle, review prices every flip so you see choices apart from luck ([Separating skill from luck](/blog/skill-vs-luck)).',
        },
      ],
    },
    {
      // #757: the download route and the licence, below the explainer. The
      // credit matches /source (Pikafish GPL-3.0, the CC0 Fairy-Stockfish net).
      heading: 'Download and source',
      blocks: [
        {
          kind: 'paragraph',
          text:
            'To run Pikafish on your own computer, download a release from the [official Pikafish project](https://github.com/official-pikafish/Pikafish), which hosts the source code and build instructions. Its home page is [pikafish.com](https://pikafish.com/).',
        },
        {
          kind: 'paragraph',
          text:
            'Pikafish is free software under GPL-3.0. Mistboard runs it with the CC0 xiangqi net from [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE). The [source page](/source) lists every engine on the site with its licence and source code.',
        },
      ],
    },
    {
      heading: 'Questions',
      blocks: [
        {
          kind: 'faq',
          items: [
            {
              question: 'Can I play Pikafish online?',
              answer:
                'Yes. Select Play Pikafish to pick your side and clock and start a game in your browser. The same setup panel offers eight easier Fairy-Stockfish levels.',
            },
            {
              question: 'Can I analyze with Pikafish online?',
              answer:
                'Yes. Open the analysis board, enter a position or import a game, and switch on the engine. Pikafish runs locally in your browser after loading an 11 MB net once.',
            },
            {
              question: 'Can I use Pikafish on iPhone, iPad or Android without an app?',
              answer:
                'Yes. Mistboard works in mobile browsers on iOS and Android with nothing to install. Bot games run on Mistboard servers so play stays fast on any phone.',
            },
            {
              question: 'How do I set up a custom endgame and analyze it with Pikafish?',
              answer:
                'Open the xiangqi board editor, place each general, advisor, elephant, horse, chariot, cannon and soldier on the points you want, pick the side to move, and send the position straight to the analysis board.',
            },
            {
              question: 'Is it free?',
              answer:
                'Yes. Playing, the bot ladders, jieqi, game review, the board editor and the analysis board are all free, with no account required.',
            },
            {
              question: 'How strong is Pikafish compared to Fairy-Stockfish?',
              answer:
                'On Mistboard, Pikafish searches three million positions a move and sits at 2334, ahead of Fairy-Stockfish Level 8 at 2304 (one million nodes). Levels 1 to 8 span from 1637 to 2304.',
            },
            {
              question: 'Where can I download Pikafish?',
              answer:
                "Download releases and source from the official Pikafish project on GitHub. That package includes Pikafish's own net, which is stronger than the free CC0 net Mistboard runs.",
            },
            {
              question: 'Does the jieqi engine see my hidden pieces?',
              answer:
                'No. PikaJieQi receives only the public face-down board you see, enforced by build tests that fail if a hidden piece identity enters its payload.',
            },
            {
              question: 'How does Pikafish at jieqi compare to AB-JChess and jqe?',
              answer:
                'On our November 2026 jieqi ladder (random legal moves = 1500), Pikafish runs from Level 1 at 1760 to Level 8 at 2454, below jqe at 2468 and AB-JChess at 2592.',
            },
          ],
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Play Pikafish', href: PLAY_PIKAFISH_HREF, emphasis: 'primary' },
            { label: 'Analyze with Pikafish', href: '/analysis/xiangqi', emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
