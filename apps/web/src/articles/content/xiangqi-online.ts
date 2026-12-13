import type { Locale } from '../../i18n/locale.js';
import { textCard } from '../text-card.js';
import type { Article } from '../types.js';

// The xiangqi hub, the counterpart of jieqi-platform: what Mistboard offers a
// xiangqi player, with no other site named (decided 2026-12-08). Bot ratings
// are the measured ladder from the pikafish article; keep them in step with it.
// No "best", "only" or "first". State what the site does, not what others lack.

const PLAY_COMPUTER_HREF = '/?play=computer&gameSpecId=xiangqi&engineId=fairy-stockfish-xiangqi-level-1';
const PLAY_PIKAFISH_HREF = '/?play=computer&gameSpecId=xiangqi&engineId=pikafish-xiangqi-level-8';
const THUMBS = '/article-thumbs';
const shot = (name: string): { src: string; darkSrc: string } => ({
  src: `${THUMBS}/xiangqi-online-${name}.png`,
  darkSrc: `${THUMBS}/xiangqi-online-${name}-dark.png`,
});

// Screenshots are made by scripts/capture-xiangqi-online-shots.mjs; the ids
// below are the game and puzzle these embeds show (prod data only).
const REVIEW_GAME = 'xq_dc740ac2-fa8b-4104-8124-e8479018b6a6';
const EMBED_PUZZLE = 'xq-mined-hxq_351f67b365721cb1982a4015-22';


// The measured xiangqi bot ladder from /api/bots (eve-anchor, random legal =
// 1500). Keep in step with /api/bots and the pikafish article. General Blunder
// is unrated, so it has no dot.
type LadderDot = { label: string; rating: number; engine: 'fairy-stockfish' | 'pikafish' };
const fs = (level: number, rating: number): LadderDot => ({
  label: String(level),
  rating,
  engine: 'fairy-stockfish',
});
const pk = (label: string, rating: number): LadderDot => ({ label, rating, engine: 'pikafish' });
const BOT_LADDERS: readonly { variant: string; dots: readonly LadderDot[] }[] = [
  {
    variant: 'Xiangqi',
    dots: [
      fs(1, 1637),
      fs(2, 1713),
      fs(3, 1815),
      fs(4, 1922),
      fs(5, 1964),
      fs(6, 2071),
      fs(7, 2162),
      fs(8, 2304),
      pk('Pikafish', 2334),
    ],
  },
];

const CHART_FONT = 'font-family="system-ui, sans-serif"';
const DOT_FILL = {
  'fairy-stockfish': 'rgba(21, 120, 91, 0.85)',
  pikafish: 'rgba(202, 106, 20, 0.9)',
} as const;
const escSvg = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function botLadderDotChartSvg(): string {
  const width = 520;
  const plotLeft = 104;
  const plotRight = 506;
  const top = 26;
  const rowH = 60;
  const minElo = 1500;
  const maxElo = 2400;
  const axisBottom = top + BOT_LADDERS.length * rowH;
  const height = axisBottom + 72;
  const xOf = (elo: number): number => plotLeft + ((elo - minElo) / (maxElo - minElo)) * (plotRight - plotLeft);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="display:block;width:100%;max-width:580px;margin:0 auto" role="img" aria-label="${escSvg('Measured ratings of the xiangqi bots, from Fairy-Stockfish Level 1 at 1637 to Pikafish at 2334, on a scale where random legal moves score 1500')}">`,
    `<text x="${plotLeft}" y="14" ${CHART_FONT} font-size="11" fill="currentColor" opacity="0.6">Random legal moves = 1500</text>`,
  ];
  for (const tick of [1500, 1700, 1900, 2100, 2300]) {
    const x = xOf(tick).toFixed(1);
    const anchor = tick === 1500;
    parts.push(
      `<line x1="${x}" x2="${x}" y1="${top - 6}" y2="${axisBottom}" stroke="currentColor" opacity="${anchor ? '0.35' : '0.12'}"${anchor ? ' stroke-dasharray="3 3"' : ''}/>`,
      `<text x="${x}" y="${axisBottom + 16}" text-anchor="middle" ${CHART_FONT} font-size="11" fill="currentColor" opacity="0.65">${tick}</text>`,
    );
  }
  BOT_LADDERS.forEach((row, i) => {
    const y = top + i * rowH + rowH / 2;
    parts.push(
      `<text x="0" y="${(y + 4).toFixed(1)}" ${CHART_FONT} font-size="12" font-weight="600" fill="currentColor">${escSvg(row.variant)}</text>`,
      `<line x1="${plotLeft}" x2="${plotRight}" y1="${y}" y2="${y}" stroke="currentColor" opacity="0.15"/>`,
    );
    // Labels alternate above and below in rating order, so neighbours that
    // nearly touch never share a side.
    [...row.dots]
      .sort((a, b) => a.rating - b.rating)
      .forEach((dot, n) => {
        const x = xOf(dot.rating).toFixed(1);
        const labelY = n % 2 === 0 ? y - 10 : y + 19;
        parts.push(
          `<circle cx="${x}" cy="${y}" r="5" fill="${DOT_FILL[dot.engine]}" stroke="currentColor" stroke-opacity="0.25"><title>${escSvg(`${row.variant}: ${dot.label} ${dot.rating}`)}</title></circle>`,
          `<text x="${x}" y="${labelY}" text-anchor="middle" ${CHART_FONT} font-size="10" fill="currentColor" opacity="0.8">${escSvg(dot.label)}</text>`,
        );
      });
  });
  let legendY = axisBottom + 40;
  let legendX = plotLeft;
  for (const [engine, label] of [
    ['fairy-stockfish', 'Fairy-Stockfish levels'],
    ['pikafish', 'Pikafish'],
  ] as const) {
    parts.push(
      `<circle cx="${legendX + 5}" cy="${legendY - 4}" r="5" fill="${DOT_FILL[engine]}"/>`,
      `<text x="${legendX + 14}" y="${legendY}" ${CHART_FONT} font-size="11" fill="currentColor" opacity="0.8">${label}</text>`,
    );
    legendX += 14 + label.length * 6 + 18;
  }
  parts.push('</svg>');
  return parts.join('');
}

const BOT_LADDER_SVG = botLadderDotChartSvg();

const XIANGQI_ONLINE_THUMBNAIL = (locale?: Locale): string =>
  textCard(
    {
      palette: 'xiangqi',
      eyebrow: 'XIANGQI',
      lead: 'ONLINE',
      tagline: 'ANALYZE, PLAY, LEARN',
      ariaLabel: 'A Xiangqi Online card reading analyze, play, learn',
    },
    locale,
  );

export const xiangqiOnlineArticle: Article = {
  slug: 'xiangqi-online',
  kind: 'article',
  publisher: 'mistboard',
  game: 'xiangqi',
  boardFamily: 'xiangqi',
  title: 'Play Xiangqi Online Free: Analysis, Bots and Puzzles',
  cardTitle: 'Play Xiangqi Online Free',
  summary:
    'Analyze any xiangqi position with Pikafish in your browser, get your games reviewed, and play people or 10 bots up to full-strength Pikafish. Free, with no ads, and no account needed to play.',
  showSummaryOnPage: false,
  // Draft until Brian signs off the English; then date it into a free
  // Tuesday, Wednesday or Friday and flip to published.
  pinned: 1,
  status: 'published',
  publishedAt: '2026-12-16',
  readNext: ['pikafish', 'xiangqi-endgames', 'jieqi-platform'],
  tldr: [
    'Analyze any position with Pikafish in your browser, several lines at once, and see how over 11,000 games went on from it.',
    'Send a finished game for review, and Pikafish marks each mistake with the move it preferred.',
    'Play people or 10 bots, from General Blunder up to full-strength Pikafish, with no account.',
    'Learn from puzzles taken from real games, over 60 studies, and live broadcasts of events.',
    'Free, with no ads, and the code is open source.',
  ],
  audience: 'Xiangqi players looking for somewhere to play online and analyze their games.',
  thumbnail: { kind: 'svg', svg: XIANGQI_ONLINE_THUMBNAIL },
  intro: [
    {
      kind: 'paragraph',
      text: 'Analyze any xiangqi position with Pikafish, have your games reviewed move by move, and play people or bots, all in your browser. There is nothing to install, and casual games need no account.',
    },
    {
      kind: 'cta',
      buttons: [
        { label: 'Open the analysis board', href: '/analysis/xiangqi', emphasis: 'primary' },
        { label: 'Play the computer', href: PLAY_COMPUTER_HREF, emphasis: 'secondary' },
      ],
    },
    {
      kind: 'paragraph',
      text: 'New to xiangqi? The [rules page](/rules/xiangqi) walks through the board and every piece.',
    },
  ],
  sections: [
    {
      heading: 'Analyze with Pikafish',
      blocks: [
        {
          kind: 'paragraph',
          text: '**Analysis board.** Paste a FEN or a game record on the [analysis board](/analysis/xiangqi), or set up a position in the [board editor](/editor/xiangqi), and switch on [Pikafish](/blog/pikafish). It runs in your browser, so nothing you analyze leaves your device. The board also shows how over 11,000 games went on from your position.',
        },
        {
          kind: 'image-figure',
          ...shot('analysis'),
          className: 'article-figure-full',
          alt: 'The xiangqi analysis board with Pikafish on: an evaluation bar, three engine lines and arrows on the board.',
          caption: 'Pikafish showing three lines, with arrows for the top moves.',
        },
        {
          kind: 'image-row',
          items: [
            {
              ...shot('analysis-lines'),
              width: 395,
              alt: 'The engine settings with a Multiple lines slider.',
            },
            {
              ...shot('analysis-preview'),
              width: 395,
              alt: 'A small board previewing a move from an engine line.',
            },
          ],
          caption:
            'Left: choose how many lines to show. Right: hover a move in a line to preview it on a small board.',
        },
        {
          kind: 'paragraph',
          text: '**Game review.** Send a finished game for review and Pikafish marks the mistakes and blunders in the move list, with the move it preferred and a chart of the advantage. Requesting a review needs a free account. The game below can be stepped through here.',
        },
        {
          kind: 'image-figure',
          ...shot('review'),
          className: 'article-figure-full',
          alt: 'A reviewed xiangqi game with marked moves, comments naming the better move, an advantage chart and accuracy for each side.',
          caption: 'A reviewed game: coloured marks and comments on the moves Pikafish questioned.',
        },
        {
          kind: 'embed',
          path: `/embed/game/${REVIEW_GAME}`,
          title: 'The reviewed game, move by move',
          caption: 'The same game. Step through it with the arrows.',
        },
      ],
    },
    {
      heading: 'Play people or bots',
      blocks: [
        {
          kind: 'paragraph',
          text: '**Bots.** Ten bots play xiangqi. General Blunder plays the worst move it can find, so there is usually a free piece or a mate waiting. Eight Fairy-Stockfish levels run from 1637 at Level 1 to 2304 at Level 8, and Pikafish, at full strength, sits above them at 2334. We measured every rating except General Blunder’s in engine matches on Mistboard, on a scale where a bot playing random legal moves scores 1500, so these numbers do not compare with human ratings.',
        },
        {
          kind: 'raw-svg',
          svg: BOT_LADDER_SVG,
          caption:
            'Each dot is one bot. Teal: Fairy-Stockfish Levels 1 to 8. Amber: Pikafish. Dashed line: random legal moves.',
        },
        {
          kind: 'paragraph',
          text: '**People.** Send a friend an invite link, or press Find opponent to be paired with another player. Casual games need no account. With a free account, Find opponent can pair you for a rated game, and your rating is drawn on your profile after each one.',
        },
        {
          kind: 'image-figure',
          ...shot('rated'),
          className: 'article-figure-bare article-figure-full',
          alt: 'The Play a game dialog with Online, Real time, Xiangqi, 3 + 2 and Rated selected, above a Find opponent button.',
          caption: 'Find opponent, with Rated chosen.',
        },
        {
          kind: 'image-figure',
          ...shot('rating-graph'),
          className: 'article-figure-full',
          alt: 'A profile page with a xiangqi rating graph rising over 25 rated games.',
          caption: 'The rating graph on a profile.',
        },
        {
          kind: 'paragraph',
          text: '**Correspondence.** A correspondence game gives each side one, two, three or seven days a move, and a daily email lists the games waiting on your move. The Correspondence page lists every game waiting on you, with the time left on each.',
        },
        {
          kind: 'image-figure',
          ...shot('correspondence'),
          className: 'article-figure-full',
          alt: 'Three correspondence games under Your move, each with a small board, the time left and a Play your move button.',
          caption: 'The games waiting on your move.',
        },
      ],
    },
    {
      heading: 'Play the variants',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The same pieces, new rules. Each variant has a bot, an English rules page and a lobby.',
        },
        {
          kind: 'image-figure',
          ...shot('variants'),
          className: 'article-figure-full',
          alt: 'Six boards in mid-game: Duck Xiangqi with the duck on a point, Crazyhouse Xiangqi with captured pieces in hand, Jieqi with face-down pieces, then Banqi, Fanfanqi and Three Kingdoms Banqi with pieces still face down.',
          caption: 'All six variants, each from a game played on Mistboard.',
        },
        {
          kind: 'list',
          items: [
            '**Duck Xiangqi.** After every move you place a duck on an empty point, where it blocks both sides, and you win by taking the general. [Play](/?play=computer&gameSpecId=duck-xiangqi) or read the [rules](/rules/duck-xiangqi).',
            '**Crazyhouse Xiangqi.** A piece you capture joins your hand, and you can drop it back on an empty point instead of moving. [Play](/?play=computer&gameSpecId=crazyhouse-xiangqi) or read the [rules](/rules/crazyhouse-xiangqi).',
            '**Jieqi.** Every piece but the general starts face-down and turns over after its opening move. [Play](/?play=computer&gameSpecId=jieqi) or read the [rules](/rules/jieqi).',
            '**Banqi.** All pieces start face-down on half a board, and pieces capture by rank. [Play](/?play=computer&gameSpecId=banqi) or read the [rules](/rules/banqi).',
            '**Fanfanqi.** Each side starts with 60 HP on a 4 by 8 board, and captures deal damage. [Play](/?play=computer&gameSpecId=ffq-banqi) or read the [rules](/rules/fanfanqi).',
            '**Three Kingdoms Banqi.** Face-down banqi on a 9 by 5 board where pieces move as in xiangqi, any piece can take any piece, and a side wins on reaching 100 points. [Play](/?play=computer&gameSpecId=three-kingdoms-banqi) or read the [rules](/rules/three-kingdoms-banqi).',
          ],
        },
      ],
    },
    {
      heading: 'Learn and watch',
      blocks: [
        {
          kind: 'paragraph',
          text: '**Puzzles.** Over 4,000 xiangqi [puzzles](/puzzles), each taken from a real game, from mates in two to longer wins of material. Try this one here.',
        },
        {
          kind: 'embed',
          path: `/embed/puzzle/${EMBED_PUZZLE}`,
          title: 'A xiangqi puzzle: Red mates in 2',
          caption: 'Red to move and mate in 2.',
        },
        {
          kind: 'image-figure',
          ...shot('puzzle'),
          className: 'article-figure-full',
          alt: 'A solved puzzle: the mating move is marked with a check, and the panel reads Success with a Next puzzle button.',
          caption: 'A solved puzzle: the green checks mark each correct move.',
        },
        {
          kind: 'paragraph',
          text: '**Studies.** Over 60 xiangqi [studies](/study) of openings, endgames and famous games.',
        },
        {
          kind: 'paragraph',
          text: '**Endgames.** [35 basic endgames](/blog/xiangqi-endgames), each ready to practice against the computer.',
        },
        {
          kind: 'paragraph',
          text: '**Broadcasts.** [Professional events](/broadcast/xiangqi), relayed move by move as they are played, and kept afterwards to replay.',
        },
        {
          kind: 'image-figure',
          ...shot('broadcast'),
          className: 'article-figure-full',
          alt: 'The last round of the 2026 Guangdong v Shandong team match on Mistboard: the results down the side and the final position of each board with its result.',
          caption: 'The last round of the 2026 Guangdong v Shandong team match, every board at once.',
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
              question: 'Is it free?',
              answer: 'Yes. Playing, analysis and puzzles are free, with no ads.',
            },
            {
              question: 'Do I need an account?',
              answer:
                'Not to play casual games or use the analysis board. A free account adds rated games, correspondence and game review.',
            },
            {
              question: 'Is there a phone app?',
              answer: 'No. Mistboard runs in your phone’s browser, with nothing to install.',
            },
            {
              question: 'How strong is Pikafish here?',
              answer:
                'It plays at full strength and tops our bot ladder. The Pikafish article shows how each level was measured.',
            },
          ],
        },
      ],
    },
    {
      heading: 'Our mission',
      blocks: [
        {
          kind: 'paragraph',
          text: 'We are building Mistboard into the place where a xiangqi player anywhere can find a game at their level, at any hour, and understand it afterwards. Playing here stays free, and the code stays open: there are no ads, and the [source page](/source) lists every engine on the site with its licence.',
        },
        {
          kind: 'paragraph',
          text: 'The site is in English, Simplified Chinese and Traditional Chinese, so a player in Beijing and one in Seattle can read the same rules page and then play each other in a phone browser.',
        },
        {
          kind: 'paragraph',
          text: 'More than 20,000 games have been played here so far. We are building for the next million.',
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Play the computer', href: PLAY_COMPUTER_HREF, emphasis: 'primary' },
            { label: 'Play Pikafish', href: PLAY_PIKAFISH_HREF, emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
