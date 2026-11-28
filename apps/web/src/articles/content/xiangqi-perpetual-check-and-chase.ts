import {
  CHASE_CANNON_CHARIOT_BOARD,
  CHASE_CHARIOT_CANNON_BOARD,
  CHASE_CHECK_AND_CHASE_BOARD,
  CHASE_ONE_CHASES_TWO_BOARD,
  CHASE_PERPETUAL_CHECK_BOARD,
  CHASE_RULE_THUMBNAIL,
} from '../xiangqi-chase-rule-diagrams.js';
import type { Article, ArticleBlock } from '../types.js';

// The perpetual check and chase rules for English players. Every rule claim is
// pinned to an article number in one of two primary texts, both read
// 2026-11-28 (docs-private/research/xiangqi-chase-rule-2026-11.md):
// - WXF World Xiangqi Rules, April 2018 (English scan; edition date from the
//   file name and arXiv 2412.17334 ref 22, not the title page). Definitions
//   Art. 19, rulings Art. 20, arbiter procedure Art. 17.3.G, illustrated
//   rulings Chapter 5 (Diagrams 1, 12, 18, 26, 29 are drawn here).
// - CXA Xiangqi Competition Rules 2011 (trial), Arts. 23-26. The 2020 edition
//   was not found, so nothing is claimed for it.
// Sites and engines: docs-private/research/repetition-rules-platforms-2026-11.md
// (read 2026-11-03) and the Pikafish rule page (read 2026-11-28).
// Mistboard's own rule: packages/game variants-xiangqi-standard.ts
// (xiangqiPerpetualCheckLoser); the diagram test pins its verdict on all five
// boards. Left out as unverified: the uncrossed-soldier parenthesis in WXF
// 20.3 (garbled in the scan) and Diagram 29's "protected only on alternate
// moves" reading (the transcribed board has the cannon protected on both points).

export const xiangqiPerpetualCheckAndChaseArticle: Article = {
  slug: 'xiangqi-perpetual-check-and-chase',
  kind: 'article',
  publisher: 'mistboard',
  title: 'Perpetual check and perpetual chase in xiangqi',
  cardTitle: 'Perpetual check and chase',
  seoTitle: 'Xiangqi perpetual check and perpetual chase rules, from the WXF and CXA rulebooks',
  summary:
    'When a repeated position in xiangqi is a draw and when it loses: the perpetual check and perpetual chase rules from the WXF 2018 and CXA 2011 rulebooks, with five WXF rulings on the board.',
  showSummaryOnPage: false,
  status: 'draft',
  publishedAt: '2026-12-01',
  thumbnail: { kind: 'svg', svg: CHASE_RULE_THUMBNAIL },
  boardFamily: 'xiangqi',
  audience: 'English-speaking xiangqi players who want to know when a repetition is a draw and when it loses.',
  readNext: ['banqi-perpetual-chase', 'chariot-cannon-repetition-key'],
  tldr: [
    'Checking on every move of a repetition loses under both rulebooks. Two sides checking each other draw.',
    'Under the WXF rules, chasing one piece forever also loses unless a protector can really recapture, and a horse or cannon chasing a chariot loses even then.',
    'Chasing two pieces in turn, or mixing checks with a chase, is a draw under the WXF rules. The Chinese Xiangqi Association forbids the check-and-chase mix.',
    'Mistboard scores a lone perpetual check as a loss and every perpetual chase as a draw.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'In chess, a position repeated three times is a draw. In xiangqi it often is not. The side that forces the repetition by checking on every move loses, and in many cases so does the side that keeps attacking the same piece. The first rule fits in a sentence. The second, perpetual chase, takes pages of definitions and a chapter of illustrated rulings.',
    },
    {
      kind: 'paragraph',
      text: "Below are both rules as the World Xiangqi Federation (WXF) prints them, with five of its rulings rebuilt as boards, then where the Chinese Xiangqi Association (CXA) disagrees, and what game sites, engines and Mistboard's own referee do.",
    },
    {
      kind: 'note',
      label: 'Which rulebooks',
      text: "Article numbers are from the WXF **World Xiangqi Rules**, April 2018 (the English edition, read from the federation's scanned PDF; the April 2018 date comes from the file name and a 2024 paper that cites it), and the CXA's **Xiangqi Competition Rules 2011 (trial)**. Chinese tournaments now cite a 2020 CXA edition, which we could not find; nothing here is claimed for it.",
    },
  ],
  sections: [
    {
      heading: 'A check attacks the general; a chase attacks any other piece',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The WXF defines a **check** as a move that attacks the general with the intent of capturing it next move (Article 19.1), and a **chase** as a move that threatens to capture any other piece next move (19.3). The definition of a chase says nothing about protection; protection enters in the rulings. A **perpetual chase** is attacking the same piece move after move while the other side keeps moving it away or covering it (19.10).',
        },
        {
          kind: 'paragraph',
          text: 'An **idle** move is one that is not a check, a mating threat, a chase, an exchange, a block or an offer of a piece (19.7). Idle moves are permitted, and they are usually what the side being checked or chased plays.',
        },
        {
          kind: 'paragraph',
          text: 'Players who learned in Chinese call the two rules 長將 (cháng jiāng, "long check") and 長捉 (cháng zhuō, "long chase"), and those are the names in engine settings and on Chinese sites. The English rulebook calls the general and soldier the King and Pawn; we use general and soldier throughout.',
        },
        {
          kind: 'paragraph',
          text: "The move lines below are printed in WXF notation, as in the rulebook: the piece letter, its file counted from that player's right, then `+` forward, `-` back or `=` sideways, and a number. `R2+1` is Red's chariot on the second file moving one point forward. Points named in the text, such as h9, count files a to i from Red's left and ranks 1 to 10 from Red's side.",
        },
      ],
    },
    {
      heading: 'A lone perpetual check loses, and two sides checking each other draw',
      blocks: [
        {
          kind: 'paragraph',
          text: 'Article 20.1 has no exceptions: "Under ALL circumstances, any player who delivers perpetual checks would be dealt with a loss. If both players delivered simultaneous perpetual checks, it would be ruled as a draw." The CXA agrees: a one-sided perpetual check loses at once (CXA 23.5.1).',
        },
        {
          kind: 'paragraph',
          text: "WXF Diagram 1 is the plainest case. Red's chariot checks from h10, the general steps to f9, the chariot checks again from h9, and the general steps back to f10: `1. R2+1 K6+1 2. R2-1 K6-1`. Every Red move is a check and no Black move is, so Red must vary or lose.",
        },
        {
          kind: 'raw-svg',
          svg: CHASE_PERPETUAL_CHECK_BOARD,
          caption: "Arrows: Red's first check and Black's reply.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Not every repeated attack on the general is a perpetual check. The WXF lets a perpetual mating threat, a check alternated with a mating threat, and a check alternated with an idle move repeat to a draw if neither side will vary (20.2).",
        },
      ],
    },
    {
      heading: 'Chasing one piece forever loses unless its protector can really recapture',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A single piece perpetually chasing one enemy piece loses (20.3). Two or more pieces chasing the same enemy piece count as a perpetual chase too, so the side doing it must vary or lose (20.3, 20.5).',
        },
        {
          kind: 'paragraph',
          text: 'Protection decides most cases. A piece is **protected** if, when it is captured, its side can capture the capturer (19.13). The protection is a **real root** if the protector can actually make that recapture, and a **fake root** if it cannot, for instance because the protector is pinned (19.14, 19.15). Perpetually chasing a piece with a real root is a draw; chasing one with a fake root loses (20.6).',
        },
        {
          kind: 'paragraph',
          text: 'Then comes the exception in the same article: "If a Horse or Cannon perpetually chased an enemy Chariot which was protected, it would still be prohibited" (20.6). The rulebook gives no reason; the trade suggests one. A horse or cannon given for a chariot still wins material, so the recapture does not make the threat empty.',
        },
        {
          kind: 'paragraph',
          text: "WXF Diagram 18 shows it. Red's cannon steps back to f4 and attacks Black's chariot on d4, over the red soldier on e4. The chariot drops to d2, the cannon follows to f2 and attacks it again over Red's advisor on e2, and the chariot returns to d4 with the cannon back on f4: `1. C4-1 +R+2 2. C4-2 R4-2 3. C4+2`. Black's other chariot on d9 protects the attacked one on both points. The ruling: not allowed, and Red must vary or lose.",
        },
        {
          kind: 'raw-svg',
          svg: CHASE_CANNON_CHARIOT_BOARD,
          caption: "Arrows: the cannon's first attack and the chariot's escape. Dot: the chariot under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "With the roles swapped, the ruling is a draw. In WXF Diagram 29 Red's chariot attacks a cannon on h2, the cannon slides to i2, the chariot follows to i3, and the cannon slides back: `1. R1=2 C8=9 2. R2=1 C9=8`. Black's chariot on g2 protects the cannon, the chaser is a chariot, and the ruling is: allowed, a draw if neither side varies.",
        },
        {
          kind: 'raw-svg',
          svg: CHASE_CHARIOT_CANNON_BOARD,
          caption: "Arrows: the chariot's first attack and the cannon's escape. Dot: the cannon under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Two more limits. Pieces of the same type chasing each other (chariot and chariot, horse and horse, cannon and cannon) draw, unless the chased piece is pinned (20.7). A move that is both a chase and an offer to exchange counts as a chase (20.8).',
        },
      ],
    },
    {
      heading: 'Chasing two pieces in turn draws, and so does a general or soldier chasing',
      blocks: [
        {
          kind: 'paragraph',
          text: 'One piece repeatedly chasing two or more enemy pieces is a draw, and so is two pieces chasing two or more (20.4). In WXF Diagram 26 a single cannon swings along the seventh rank, attacking Black\'s chariots on a1 and i1 in turn, each time over a red soldier, while the chariots shuffle along the first rank: `1. C2=1 R9=8 2. C1=9 R1=2 3. C9=2 R8=9 4. C2=8 R2=1 5. C8=1`, and the position after Red\'s first move is back. Neither chariot is protected, and it is still a draw.',
        },
        {
          kind: 'raw-svg',
          svg: CHASE_ONE_CHASES_TWO_BOARD,
          caption: "Arrows: the cannon's first attack and the chariot's escape. Dot: the chariot under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'A general or a soldier perpetually chasing any piece is a draw, and so is a chariot, horse or cannon chasing one piece together with a general or soldier (20.9). Perpetual blocks, offers and exchanges are draws too (20.10).',
        },
      ],
    },
    {
      heading: 'The arbiter rules after the third repetition, and the side at fault must vary',
      blocks: [
        {
          kind: 'paragraph',
          text: "In a WXF event nothing happens on its own. A position repeated three or more times in a row can be claimed, and the arbiter rules on the cycle (Article 17.3.G). If one side is the only one whose moves are prohibited, that side must vary and loses if it repeats another cycle; a perpetual checker who carries on after a warning loses. If both sides' moves are permitted, or both are prohibited, the game is a draw if neither will change (17.3.G.I, 17.3.G.III). A side shuffling among three or more points for at least nine moves without purpose can be claimed against too (17.3.G.IV).",
        },
        {
          kind: 'paragraph',
          text: "Mixing a check into a chase changes the ruling. In WXF Diagram 12, Red's cannon moves to e6. It now attacks the advisor on e9 over the elephant, which pins the advisor: if the advisor moves, the general is in check. That advisor was the only guard of Black's cannon on d8, so Red's chariot on c8 now really threatens it, a chase of a piece with a fake root. The general steps to f10, the cannon goes back to f6 and checks down the file, and the general returns: `1. C4=5 K5=6 2. C5=4 K6=5`.",
        },
        {
          kind: 'raw-svg',
          svg: CHASE_CHECK_AND_CHASE_BOARD,
          caption: "Arrows: the cannon's pinning move and the general's step. Dot: Black's cannon, guarded only by the pinned advisor.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Red is checking on every other move and chasing on the rest. The WXF rules this an alternate check and chase, not a perpetual chase by Red: a draw if neither side varies (Chapter 5, Diagram 12).',
        },
      ],
    },
    {
      heading: "The Chinese Xiangqi Association's rules forbid the mixes",
      blocks: [
        {
          kind: 'paragraph',
          text: 'The CXA 2011 rules list the forbidden cycles in one sentence (24.13): a one-sided perpetual check, perpetual mating threat or perpetual chase, and the three mixes, check with mating threat, check with chase, and mating threat with chase. Under the CXA, Red in Diagram 12 must vary. So must a side alternating checks and mating threats, which the WXF draws (20.2).',
        },
        {
          kind: 'table',
          headers: ['', 'WXF 2018', 'CXA 2011'],
          rows: [
            ['A chase', 'threatens to capture a piece other than the general next move (19.3)', 'lets the moved piece win material, directly or by a combination, without being mated (24.3)'],
            ['Fake root', 'chasing it loses (20.6)', 'counts as unprotected (24.16)'],
            ['Check alternated with chase', 'draw if neither varies (Diagram 12)', 'forbidden (24.13)'],
            ['General or soldier chasing', 'draw (20.9)', 'allowed on its own; a chase when it works with other pieces (26.1)'],
            ['Lone perpetual check', 'loses (20.1)', 'loses at once (23.5.1)'],
            ['When it is judged', 'three repetitions, claimed to the arbiter (17.3.G)', 'three repetitions (23.1), six rounds between two points (23.4), then two rounds to vary (23.5.2)'],
            ['Both sides at fault', 'draw (17.3.G.III)', 'draw (25.2, 26.8.4), unless one offence is heavier (26.8.1 to 26.8.3)'],
          ],
          keyColumn: true,
          wrap: true,
        },
        {
          kind: 'paragraph',
          text: 'The CXA also widens the idle move: exchanges, offers, blocks and following moves all count as idle (24.8). And chasing a soldier that has not crossed the river does not count as winning material, so it is not a chase (26.6).',
        },
        {
          kind: 'paragraph',
          text: "A third text sits close to the WXF. The Hong Kong Chinese Chess Association's Committee of Referees published an English translation of the Asian rules (settled in Macao in 1982, revised in Hong Kong in 1989). On the points above it agrees with the WXF: real and fake roots, no horse or cannon perpetually chasing a protected chariot, and one check with one chase drawn (its sections 3.2 and 3.6).",
        },
      ],
    },
    {
      heading: 'Most sites and engines use a simpler rule than either book',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A referee watching a cycle can ask whether a protector is pinned or whether a trade is even. Software has to answer that on every move, with no claim and no warning, so sites and engines count repetitions and rank what each side was doing. From their own rules pages:',
        },
        {
          kind: 'list',
          items: [
            '**Pikafish**, an open-source xiangqi engine, judges at the third occurrence of a position and ranks each side\'s cycle: check above chase above everything else. The higher rank loses and equal ranks draw. Its rule page says it differs in part from the WXF illustrated rulings, and it has no real or fake root test.',
            '**Fairy-Stockfish** uses an Asian-style chasing rule that its own issue tracker lists as partly implemented (issue 468).',
            "**xiangqi.com** blocks the move that would repeat a perpetual check or chase pattern a fourth time, instead of scoring a loss. A chase there is a threat to an unprotected piece.",
            '**Club Xiangqi** counts consecutive moves: 6 with one piece, 12 with two, 18 with three. Both sides checking or both chasing is a draw, a checker against a chaser loses, and a chariot attacked by a horse or cannon never counts as protected.',
            '**pychess** says a perpetual checker loses after three repetitions and a perpetual chase of an unprotected piece loses, with generals and soldiers excluded.',
          ],
        },
        {
          kind: 'paragraph',
          text: 'None of those pages describes the WXF test of real and fake roots. A 2024 paper that encoded all 110 WXF illustrated rulings (Tan and Watkinson Medina, arXiv 2412.17334) reports earlier engines getting several of them wrong.',
        },
        {
          kind: 'paragraph',
          text: '**Mistboard** ends a game on the third occurrence of a position. If one side checked on every one of its moves through that repetition, it loses; anything else, every perpetual chase included, is a draw. Against the five boards above, that matches the WXF on four. The odd one is Diagram 18: Mistboard draws it, and the WXF says Red loses, because Mistboard does not detect chases.',
        },
        {
          kind: 'note',
          label: 'What this leaves out',
          text: 'Pins and same-type chases in detail (WXF 20.7), mating threats (19.2), and most of the 110 WXF rulings. One parenthesis in WXF 20.3, about soldiers that have not crossed the river, is too garbled in the scan to read with confidence, so we do not report it; the CXA position on those soldiers (26.6) is above.',
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Play xiangqi', href: '/?play=computer&gameSpecId=xiangqi', emphasis: 'primary' },
            { label: 'Xiangqi rules', href: '/rules/xiangqi', emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
