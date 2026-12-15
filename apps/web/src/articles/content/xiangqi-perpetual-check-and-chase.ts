import {
  CHASE_CHECK_AND_CHASE_BOARD,
  CHASE_CHECK_BLOCK_GAME_BOARD,
  CHASE_HORSE_GAME_BOARD,
  CHASE_IDLE_BOARD,
  CHASE_MUTUAL_BOARD,
  CHASE_PERPETUAL_CHECK_BOARD,
  CHASE_PROTECTED_BOARD,
  CHASE_RULE_THUMBNAIL,
  CHASE_UNPROTECTED_BOARD,
} from '../xiangqi-chase-rule-diagrams.js';
import type { Article, ArticleBlock } from '../types.js';
import {
  chaseFlipCount,
  count,
  pawns,
  repetitionRecordAsOf,
  XIANGQI_REPETITION_RECORD as R,
} from './xiangqi-perpetual-check-and-chase-data.js';

// The perpetual check and chase rules, kept to the WXF text. Every rule claim
// is pinned to an article of the WXF World Xiangqi Rules (English edition,
// 2018; read from the federation's scanned PDF on 2026-12-15): definitions
// Art. 19, rulings Art. 20, arbiter procedure Art. 17.3.G, illustrated rulings
// Chapter 5. Five boards are WXF Diagrams 1, 12, 29, 33 and 48; the idle board
// is constructed and says so. The CXA line cites the 2011 trial rules (the
// 2020 edition was not found). Notes: docs-private/research/xiangqi-chase-rule-2026-11.md.
// The diagram test pins every board claim and Mistboard's verdict on each.

const WXF_RULES = 'https://www.wxf-xiangqi.org/images/wxf-rules/2018_World_XiangQi_Rules_English2018.pdf';
const FIDE_LAWS = 'https://handbook.fide.com/chapter/E012023';

export const xiangqiPerpetualCheckAndChaseArticle: Article = {
  slug: 'xiangqi-perpetual-check-and-chase',
  kind: 'article',
  publisher: 'mistboard',
  title: 'Perpetual check and chase in xiangqi',
  cardTitle: 'Perpetual check and chase',
  seoTitle: 'Xiangqi perpetual check and perpetual chase rules, with WXF examples',
  summary:
    'In xiangqi a side may not check or chase forever. The WXF rules, case by case on the board, and how they differ from repetition in chess.',
  showSummaryOnPage: false,
  status: 'draft',
  publishedAt: '2026-12-01',
  thumbnail: { kind: 'svg', svg: CHASE_RULE_THUMBNAIL },
  boardFamily: 'xiangqi',
  audience:
    'Xiangqi players, and chess players learning xiangqi, who want to know when a repetition is a draw and when it loses.',
  readNext: ['banqi-perpetual-chase', 'chariot-cannon-repetition-key'],
  tldr: [
    'In xiangqi a side may not check or chase forever. If only one side does, it must change its moves or lose.',
    'A chase is an attack on an unprotected piece. Attacking a protected piece is allowed, except a horse or cannon attacking a chariot.',
    'Shuffling with idle moves is a draw, and so is both sides checking or both sides chasing.',
    'In chess, every one of these repetitions is a draw.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: 'Xiangqi has a rule that chess does not: a side may not check or chase forever. If one side keeps checking or chasing and the other does not, the side doing it must change its moves or lose. If neither side is doing it, or both are, the repetition is a draw.',
    },
    {
      kind: 'paragraph',
      text: 'A **check** attacks the general (19.1). A **chase** is a move that threatens to capture any other piece on the next move (19.3). An **idle** move does neither, and does not threaten mate or offer a piece either (19.7). When a position comes up three times, a player can ask the arbiter to rule. The arbiter tells the side at fault to change its moves, and if it repeats once more, it loses (17.3.G).',
    },
    {
      kind: 'note',
      label: 'Source',
      text: `The rules and diagrams are from the World Xiangqi Federation's [World Xiangqi Rules](${WXF_RULES}), the 2018 English edition. Numbers in parentheses are its articles. It calls the general and the soldier the King and the Pawn.`,
    },
  ],
  sections: [
    {
      heading: 'Perpetual check',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_PERPETUAL_CHECK_BOARD,
          caption: "Arrows: Red's first check and Black's reply. Dots: where each piece lands.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Red\'s chariot checks along the top edge from h10. The general steps to f9, the chariot follows to h9 and checks again, and the general steps back. Every Red move is a check, so Red must find another move or lose (20.1). The rule holds "under all circumstances", whatever the other side is doing. Only when both sides give perpetual check is it a draw.',
        },
      ],
    },
    {
      heading: 'Chasing an unprotected piece',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_UNPROTECTED_BOARD,
          caption: "Arrows: Red's first attack and the cannon's escape. Dots: where each piece lands. Ring: the cannon under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Red's chariot moves to i7 and attacks the cannon on i1. The cannon steps to h1, the chariot follows to h7, and the cannon steps back. Nothing Black has can recapture on either point, so every attack threatens to win the cannon for free. That is a perpetual chase, and Red must vary or lose (20.3). Black's cannon is only escaping, which is allowed. Two pieces taking turns to chase one piece is the same offense (20.5).",
        },
      ],
    },
    {
      heading: 'Check mixed with chase',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_CHECK_AND_CHASE_BOARD,
          caption: "Arrows: Red's first move and Black's reply. Dots: where each piece lands. Ring: the cannon Red threatens.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Here Red alternates. The cannon goes to e6 and pins the advisor that guards Black's cannon on d8, so Red's chariot on c8 now threatens to win it. The general steps aside to f10, the cannon returns to f6 with check, and the general steps back. Checking on one move and chasing on the next is neither perpetual check nor perpetual chase. It is a draw if neither side varies (20.2). The Chinese Xiangqi Association's 2011 rules disagree and forbid this mix (their 24.13).",
        },
      ],
    },
    {
      heading: 'Idle moves',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_IDLE_BOARD,
          caption: 'An example position, not from the rulebook. Arrows: the first two moves. Dots: where each advisor lands.',
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: 'Neither side can make progress, so both shuffle an advisor between the corner and the center of the palace. No move checks, threatens a piece or does anything else, so every move is idle, and the repetition is a draw (17.3.G). This is the case that works the way chess players expect.',
        },
      ],
    },
    {
      heading: 'Chasing a protected piece',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_PROTECTED_BOARD,
          caption: "Arrows: the chariot's first attack and the cannon's escape. Dots: where each piece lands. Ring: the cannon under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Red's chariot moves to h3 and attacks the cannon on h2. The cannon steps to i2, the chariot follows to i3, and the cannon steps back. Black's chariot on g2 protects the cannon on both points, so taking it would cost Red the chariot. Attacking a protected piece forever is allowed, and this is a draw if neither side varies (20.6).",
        },
        {
          kind: 'paragraph',
          text: 'The protection has to be real. A protector that could not legally recapture, because it is pinned to its general, does not count, and chasing the piece loses (20.6). And a horse or cannon may not chase a chariot forever, even a protected one (20.6).',
        },
      ],
    },
    {
      heading: 'Mutual chase',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_MUTUAL_BOARD,
          caption: 'Arrows: the first two moves. Dot: where the chariot lands.',
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Red's chariot and Black's horse, neither one protected, attack each other on every move as they circle the middle of the board. Both sides are chasing, so it is a draw if neither varies (Chapter 5, section 17). One piece chasing two different pieces in turn is also a draw (20.4).",
        },
      ],
    },
    {
      heading: 'Generals and soldiers',
      blocks: [
        {
          kind: 'paragraph',
          text: 'A general or a soldier attacking a piece forever is a draw, and so is a chariot, horse or cannon attacking together with one (20.9). In the other direction, chasing an enemy soldier that has not yet crossed the river is allowed (20.3, Diagrams 59 and 60).',
        },
      ],
    },
    {
      heading: 'A case the rulebook leaves open',
      blocks: [
        {
          kind: 'raw-svg',
          svg: CHASE_CHECK_BLOCK_GAME_BOARD,
          caption: "A game on Mistboard. Arrows: Red's check and Black's block.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: "Red's cannon goes from a7 to a10 and checks the general on e10, jumping the advisor on d10. Black blocks with the chariot on b10, which also attacks the cannon, and nothing protects the cannon. It drops back to a7, the chariot follows to b7 and attacks it again, and the cycle starts over. Red checks on every other move. Black's chariot attacks the cannon on every move, and half of those moves answer a check.",
        },
        {
          kind: 'paragraph',
          text: "Two open-source engines that apply the chase rules disagree about this game. Fairy-Stockfish counts every attack by Black's chariot as a chase, so Black loses. Pikafish stops looking for chases once it finds a check in the cycle, so the game is a draw. The WXF rules do not say whether a move that answers a check can also be a chase, which leaves it to the arbiter.",
        },
        {
          kind: 'paragraph',
          text: 'On Mistboard it is a draw. A player in check has to answer it, so a move that answers a check never counts as a chase, and Black then chases only on every other move.',
        },
      ],
    },
    {
      heading: 'How often it happens here',
      blocks: [
        {
          kind: 'paragraph',
          text: `As of ${repetitionRecordAsOf(R)}, people had finished ${count(R.finishedGames)} games of standard xiangqi on Mistboard, ${count(R.humanVsHuman)} of them against each other and the rest against a bot. Only ${count(R.repetitionDraws)} ended in a draw by repetition. Perpetual check decided ${count(R.perpetualCheckLosses)} more, each a loss for the side that kept checking. None of the draws hid a perpetual check by one side, and no rated game has ever ended by repetition.`,
        },
        {
          kind: 'raw-svg',
          svg: CHASE_HORSE_GAME_BOARD,
          caption: "A game on Mistboard. Arrows: the horse's first attack and the chariot's escape. Dot: where the chariot lands. Ring: the chariot under attack.",
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: `A chase rule would have turned ${chaseFlipCount(R)} of the ${count(R.repetitionDraws)} draws into losses, fewer than perpetual check already decides. In ${count(R.chaseByPersonAgainstBot)} of them, a person playing a bot was losing, ${pawns(R.chaserBehindCentipawns[0])} to ${pawns(R.chaserBehindCentipawns[1])} pawns behind by Pikafish's count, and escaped by chasing a chariot or cannon with a horse. In the other, the bot chased a person's unprotected cannon with its chariot. Here Black has a horse against a chariot and a crossed soldier. The horse attacks the chariot from a4, and when the chariot steps to b5, attacks it again from c3. The elephant on a3 guards c5. A horse may not chase a chariot forever even when it is protected (20.6), so under the WXF rules Black would have had to vary or lose.`,
        },
      ],
    },
    {
      heading: 'Compared with chess',
      blocks: [
        {
          kind: 'table',
          headers: ['Repetition', 'Chess', 'Xiangqi (WXF)'],
          rows: [
            ['Perpetual check', 'Draw', 'The checking side loses'],
            ['Attacking one piece forever', 'Draw', 'The chasing side loses, unless the piece is protected'],
            ['Both sides shuffling', 'Draw', 'Draw'],
            ['Both sides checking, or both chasing', 'Draw', 'Draw'],
            [
              'How it is ruled',
              "Three times on a player's claim, or five times automatically",
              "Three times on a player's claim, then the side at fault gets one warning",
            ],
          ],
          keyColumn: true,
          wrap: true,
        },
        {
          kind: 'paragraph',
          text: `In chess a repetition is a draw no matter who forces it ([FIDE Laws of Chess](${FIDE_LAWS}), 9.2 and 9.6). Perpetual check is a standard way for a player who is losing to save the game. Xiangqi asks who is forcing the repetition. A side that can only keep the game going by checking, or by hounding one piece, has to find something else to do. If it cannot, it loses.`,
        },
        // Do not date this article before branch agent/xiangqi-chase-rule has
        // shipped: this note and the open-case section describe that branch's
        // referee (WXF chase rule, the warning prompt, a check answer never a
        // chase). Until then Mistboard scores every perpetual chase a draw.
        {
          kind: 'note',
          label: 'On Mistboard',
          text: 'Mistboard plays the WXF rules. With no arbiter online, a game ends at the third repetition, and before a move that would lose by perpetual check or perpetual chase, a prompt warns the player. The case the rulebook leaves open counts as a draw.',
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
