import { CHASE_RULE_THUMBNAIL } from '../xiangqi-chase-rule-diagrams.js';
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
// Chapter 5. The examples are chapters of one @mistboard study, built by
// scripts/xiangqi-chase-rules-study.mjs from the positions in
// ../xiangqi-chase-rule-diagrams.ts: WXF Diagrams 1, 12, 29, 33 and 48, one
// constructed idle position, and two games played on Mistboard. The CXA line
// cites the 2011 trial rules (the 2020 edition was not found). Notes:
// docs-private/research/xiangqi-chase-rule-2026-11.md.

const WXF_RULES = 'https://www.wxf-xiangqi.org/images/wxf-rules/2018_World_XiangQi_Rules_English2018.pdf';
const FIDE_LAWS = 'https://handbook.fide.com/chapter/E012023';

// The study and its chapters. These are the LOCAL ids; the prod study gets new
// ones, swapped in here after its create (study:edit prints them).
const STUDY = 'IHD2kGtG';
const CHAPTER = {
  perpetualCheck: 'zW1qr1y4',
  unprotected: 'tKcsUwgz',
  checkAndChase: 'LeFCniti',
  idle: 'x5CAL1EG',
  protected: 'uwj3FwW0',
  mutual: '4KcXk9XW',
  checkBlock: 'H9D64vAV',
  horse: 'gCP7Uwpb',
} as const;

const example = (chapter: keyof typeof CHAPTER, title: string): ArticleBlock => ({
  kind: 'embed',
  path: `/embed/study/${STUDY}/${CHAPTER[chapter]}`,
  title,
  aspect: [702, 692],
});

export const xiangqiPerpetualCheckAndChaseArticle: Article = {
  slug: 'xiangqi-perpetual-check-and-chase',
  kind: 'article',
  publisher: 'mistboard',
  title: 'Perpetual check and chase: the xiangqi repetition rules',
  cardTitle: 'Perpetual check and chase',
  seoTitle: 'Xiangqi repetition rules: perpetual check and chase',
  summary:
    'In xiangqi (Chinese chess), the side that checks or chases forever loses. The WXF repetition rules in eight examples you can play through, and how they differ from chess.',
  showSummaryOnPage: false,
  status: 'published',
  publishedAt: '2026-12-22',
  updatedAt: '2026-12-30',
  updateNote: 'A player on Mistboard now loses by perpetual check or chase only on their own move. The three losing examples play one move further to show it.',
  thumbnail: { kind: 'svg', svg: CHASE_RULE_THUMBNAIL },
  boardFamily: 'xiangqi',
  game: 'xiangqi',
  audience:
    'Xiangqi players, and chess players learning xiangqi, who want to know when a repetition is a draw and when it loses.',
  readNext: ['banqi-perpetual-chase', 'chariot-cannon-repetition-key'],
  tldr: [
    'In xiangqi a side may not check or chase forever. If only one side does, it must change its moves or lose.',
    'Attacking a protected piece is allowed, except a horse or cannon attacking a chariot.',
    'Shuffling with idle moves is a draw, and so is both sides checking or both sides chasing.',
    'In chess, every one of these repetitions is a draw.',
  ],
  intro: [
    {
      kind: 'paragraph',
      text: "When a position repeats in xiangqi, the rules ask who is forcing it. What decides that is the kind of move each side keeps making. The World Xiangqi Federation's rulebook names them, and the numbers in parentheses below are its rule numbers:",
    },
    {
      kind: 'list',
      items: [
        '**Check** (rule 19.1): a move that attacks the general.',
        '**Chase** (rule 19.3): a move that threatens to capture any other piece on the next move.',
        '**Idle move** (rule 19.7): a move that does neither, and does not threaten mate or offer a piece either.',
        '**The rulings** (rules 20.1 to 20.9): which repetitions lose and which are draws. Each example below names the one it uses.',
        '**The procedure** (rule 17.3.G): when a position comes up three times, a player can ask the arbiter to rule. The side at fault is told to change its moves, and if it repeats once more, it loses.',
      ],
    },
    {
      kind: 'paragraph',
      text: 'Each example is a short study. Step through it with the arrows under the board: every move has a note, and the result is the ruling.',
    },
    {
      kind: 'note',
      label: 'Source',
      text: `The rules and the positions marked "Diagram" are from the World Xiangqi Federation's [World Xiangqi Rules](${WXF_RULES}), the 2018 English edition. It calls the general and the soldier the King and the Pawn.`,
    },
  ],
  sections: [
    {
      heading: 'Perpetual check loses',
      blocks: [
        example('perpetualCheck', 'Perpetual check'),
        {
          kind: 'paragraph',
          text: 'In the example above, Red\'s chariot checks the general on every move but can never mate it. That is perpetual check, so Red has to play something else or lose (rule 20.1). The rule holds "under all circumstances", whatever the other side is doing. Only when both sides give perpetual check is it a draw.',
        },
      ],
    },
    {
      heading: 'Chasing an unprotected piece loses',
      blocks: [
        example('unprotected', 'Chasing an unprotected piece'),
        {
          kind: 'paragraph',
          text: "In the example above, Red's chariot attacks the same cannon on every move, and no black piece could take back if Red captured. That is perpetual chase, so Red has to play something else or lose (rule 20.3). Black is only running away, which is allowed. Two pieces taking turns to chase one piece counts the same (rule 20.5).",
        },
      ],
    },
    {
      heading: 'Checking and chasing in turn is a draw',
      blocks: [
        example('checkAndChase', 'Check and chase in turn'),
        {
          kind: 'paragraph',
          text: "In the example above, Red chases on one move and checks on the next. That is neither perpetual check nor perpetual chase, so if neither side changes, the game is a draw (rule 20.2). The Chinese Xiangqi Association's 2011 rules disagree and forbid this mix (their rule 24.13).",
        },
      ],
    },
    {
      heading: 'Idle moves are a draw',
      blocks: [
        example('idle', 'Idle moves'),
        {
          kind: 'paragraph',
          text: 'In the example above, neither side can make progress, so both shuffle an advisor. No move checks or threatens anything, so the repetition is a draw (rule 17.3.G). The rulebook has no diagram for it, so this position is our own.',
        },
      ],
    },
    {
      heading: 'Chasing a protected piece is a draw',
      blocks: [
        example('protected', 'Chasing a protected piece'),
        {
          kind: 'paragraph',
          text: "In the example above, Red's chariot keeps attacking a cannon, but Black's other chariot protects it. If Red takes, Black takes back and wins a chariot for a cannon. Attacking a protected piece forever is allowed, so the game is a draw if neither side changes (rule 20.6). There are two exceptions, and in both the chasing side loses (rule 20.6):",
        },
        {
          kind: 'list',
          items: [
            'The protector is pinned: it cannot take back, because moving it would expose its own general.',
            'A horse or a cannon chases a chariot. A chariot is worth more than either, so it may not be chased forever even when it is protected.',
          ],
        },
        example('horse', 'A horse chasing a chariot'),
        {
          kind: 'paragraph',
          text: "The example above, from a game on Mistboard, is the second exception. Black has only a horse left, and it attacks Red's chariot on every move. Under the WXF rules Black has to play something else or lose. The game was played before Mistboard applied the chase rule, and it was scored a draw.",
        },
      ],
    },
    {
      heading: 'Both sides chasing is a draw',
      blocks: [
        example('mutual', 'Both sides chasing'),
        {
          kind: 'paragraph',
          text: 'In the example above, a chariot and a horse, neither one protected, attack each other on every move as they circle. Both sides are chasing, so neither is more at fault, and the game is a draw if neither changes (Chapter 5, section 17). One piece chasing two different pieces in turn is also a draw (rule 20.4).',
        },
      ],
    },
    {
      heading: 'Generals and soldiers may chase',
      blocks: [
        {
          kind: 'paragraph',
          text: 'The chase rule does not apply to every piece:',
        },
        {
          kind: 'list',
          items: [
            'A general or a soldier may attack the same piece forever. That is a draw, and so is a chariot, horse or cannon chasing together with a general or soldier (rule 20.9).',
            'A soldier that has not yet crossed the river may be attacked forever. Attacking it does not count as a chase (rule 20.3).',
          ],
        },
      ],
    },
    {
      heading: 'A case the rulebook leaves open',
      blocks: [
        example('checkBlock', 'A check answered with an attack'),
        {
          kind: 'paragraph',
          text: "The example above is from a game on Mistboard. Red's cannon gives check. Black blocks with the chariot, and from its new point the chariot also attacks the cannon, which nothing protects. The cannon steps back, the chariot follows and attacks it again, and the cycle repeats. Everything turns on one question: when a move answers a check, can it also be a chase?",
        },
        {
          kind: 'list',
          items: [
            "**If it can,** Black attacked the cannon on every move. That is perpetual chase, and Black loses. Fairy-Stockfish, an open-source engine that applies the chase rules, scores the game this way.",
            "**If it cannot,** Black chased on every other move, and Red checked on every other move. Neither side is at fault, so the game is a draw. Pikafish, another open-source engine, scores it this way.",
          ],
        },
        {
          kind: 'paragraph',
          text: "The WXF rules do not say, so at a tournament the arbiter would decide. On Mistboard it is a draw. A player in check has to answer it, so we never count an answer to a check as a chase.",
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
          kind: 'paragraph',
          text: `A chase rule would have turned ${chaseFlipCount(R)} of the ${count(R.repetitionDraws)} draws into losses, fewer than perpetual check already decides. In ${count(R.chaseByPersonAgainstBot)} of them, a person playing a bot was losing, ${pawns(R.chaserBehindCentipawns[0])} to ${pawns(R.chaserBehindCentipawns[1])} pawns behind by Pikafish's count, and escaped by chasing a chariot or cannon with a horse, like the game in the protected-piece section. In the other, the bot chased a person's unprotected cannon with its chariot.`,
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
        } as ArticleBlock,
        {
          kind: 'paragraph',
          text: `In chess a repetition is a draw no matter who forces it ([FIDE Laws of Chess](${FIDE_LAWS}), 9.2 and 9.6). Perpetual check is a standard way for a losing player to save the game. In xiangqi that player has to find something else to do, or lose. A chess player new to xiangqi needs one habit: before repeating, ask whether every one of your moves is a check or an attack on the same piece.`,
        },
        {
          kind: 'note',
          label: 'On Mistboard',
          text: 'Mistboard plays the WXF rules. With no arbiter online, a game ends at the third repetition, but a player loses only on their own move: if the other player makes the third repetition, the game goes on. Before a move that would lose by perpetual check or perpetual chase, a prompt warns the player. The case the rulebook leaves open counts as a draw.',
        },
        {
          kind: 'cta',
          buttons: [
            { label: 'Play xiangqi against a bot', href: '/?play=computer&gameSpecId=xiangqi', emphasis: 'primary' },
            { label: 'Open the study', href: `/study/${STUDY}`, emphasis: 'secondary' },
            { label: 'Xiangqi rules', href: '/rules/xiangqi', emphasis: 'secondary' },
          ],
        },
      ],
    },
  ],
};
