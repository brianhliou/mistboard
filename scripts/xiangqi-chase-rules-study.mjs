// The study behind "Perpetual check and chase in xiangqi": one chapter per
// example, each played from its position to the third repetition, with a note
// on every move and the WXF ruling as the result. Positions and move cycles
// come from apps/web/src/articles/xiangqi-chase-rule-diagrams.ts (copied here
// as data: this script is plain node and cannot import the web TypeScript);
// xiangqi-chase-rule-diagrams.test.ts checks the two lists agree.
//
//   node scripts/xiangqi-chase-rules-study.mjs --out <plan.json> [--release-at <ISO>]
//   DATABASE_URL=… npm run study:edit -- --plan <plan.json>            # dry run
//   DATABASE_URL=… npm run study:edit -- --plan <plan.json> --apply
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  applyXiangqiRecordMove,
  parseStandardXiangqiFen,
  standardXiangqiFen,
} from '@mistboard/game';

const RULEBOOK = 'WXF World Xiangqi Rules (2018)';
const GAME = 'A game on Mistboard';

// Chinese for every name, tag and note, keyed by the English: a study overlay
// per locale (study-i18n). Machine-drafted 2026-12-16, not native-reviewed;
// terms follow the article's zh strings (长将, 长捉, 闲着, 有根/无根, 变着).
const ZH = {
  'Perpetual check and chase in xiangqi': ['象棋中的长将与长捉', '象棋中的長將與長捉'],
  'The WXF rules on perpetual check and perpetual chase, one example per chapter, each played to the third repetition.':
    [
      'WXF 关于长将和长捉的规则，每章一个例子，每个例子都走到第三次重复为止。',
      'WXF 關於長將和長捉的規則，每章一個例子，每個例子都走到第三次重複為止。',
    ],
  Red: ['红方', '紅方'],
  Black: ['黑方', '黑方'],
  [GAME]: ['Mistboard 上的一盘对局', 'Mistboard 上的一盤對局'],
  'An example position, not from the rulebook': [
    '示例局面，并非出自规则书',
    '示例局面，並非出自規則書',
  ],
  // Chapter names
  'Perpetual check': ['长将', '長將'],
  'Chasing an unprotected piece': ['捉无根子', '捉無根子'],
  'Check and chase in turn': ['一将一捉', '一將一捉'],
  'Idle moves': ['闲着', '閒著'],
  'Chasing a protected piece': ['捉有根子', '捉有根子'],
  'Both sides chasing': ['双方互捉', '雙方互捉'],
  'A check answered with an attack': ['应将同时捉子', '應將同時捉子'],
  'A horse chasing a chariot': ['马捉车', '馬捉車'],
  // Notes used in more than one chapter
  'Check.': ['将军。', '將軍。'],
  'Chase.': ['捉。', '捉。'],
  'Idle.': ['闲着。', '閒著。'],
  'The general steps back.': ['将退回。', '將退回。'],
  'The chariot attacks it again.': ['车再次攻击它。', '車再次攻擊它。'],
  // wxf-1
  'Red has a chariot and a soldier near the general. Red can keep checking, but cannot mate.': [
    '红方在黑将附近有一个车和一个兵。红方可以一直将军，但将不死。',
    '紅方在黑將附近有一個車和一個兵。紅方可以一直將軍，但將不死。',
  ],
  'Check along the top edge.': ['沿黑方底线将军。', '沿黑方底線將軍。'],
  'The general steps up to f9.': ['将上到 f9。', '將上到 f9。'],
  'The chariot follows and checks again.': ['车跟上，再次将军。', '車跟上，再次將軍。'],
  'The general steps back. The position is the same as at the start.': [
    '将退回。局面和开始时一样。',
    '將退回。局面和開始時一樣。',
  ],
  'The same position for the third time. Every Red move was a check, so Red must now play something else (rule 20.1).':
    [
      '同一局面第三次出现。红方每步都是将军，所以红方现在必须变着（第 20.1 条）。',
      '同一局面第三次出現。紅方每步都是將軍，所以紅方現在必須變著（第 20.1 條）。',
    ],
  'Red checks again and repeats the position once more, so Red loses.': [
    '红方再次将军，局面又一次重复，所以红方判负。',
    '紅方再次將軍，局面又一次重複，所以紅方判負。',
  ],
  // wxf-33
  'The chariot attacks the cannon on i1. No black piece can take back on i1, so this threatens to win the cannon for free.':
    [
      '车攻击 i1 的炮。黑方没有子能在 i1 吃回，所以这步威胁白吃这个炮。',
      '車攻擊 i1 的炮。黑方沒有子能在 i1 吃回，所以這步威脅白吃這個炮。',
    ],
  'The cannon runs to h1.': ['炮逃到 h1。', '炮逃到 h1。'],
  'The chariot follows. Nothing guards h1 either.': [
    '车跟上。h1 同样没有子保护。',
    '車跟上。h1 同樣沒有子保護。',
  ],
  'The cannon runs back to i1.': ['炮逃回 i1。', '炮逃回 i1。'],
  'The same position for the third time. Red attacked the same unguarded cannon on every move, a perpetual chase, so Red must now play something else (rule 20.3). Black was only running away, which is allowed.':
    [
      '同一局面第三次出现。红方每步都攻击同一个无根的炮，这是长捉，所以红方现在必须变着（第 20.3 条）。黑方只是在逃，这是允许的。',
      '同一局面第三次出現。紅方每步都攻擊同一個無根的炮，這是長捉，所以紅方現在必須變著（第 20.3 條）。黑方只是在逃，這是允許的。',
    ],
  'Red attacks the cannon again and repeats the position once more, so Red loses.': [
    '红方再次攻击这个炮，局面又一次重复，所以红方判负。',
    '紅方再次攻擊這個炮，局面又一次重複，所以紅方判負。',
  ],
  // wxf-12
  'The cannon now aims up the e-file at the general. The advisor on e9 cannot leave without exposing it, so it no longer guards the cannon on d8, and Red’s chariot on c8 threatens to take that cannon. This move is a chase.':
    [
      '炮现在沿 e 线瞄准黑将。e9 的士一离开就会让将暴露，所以它不再保护 d8 的炮，红方 c8 的车就威胁吃掉这个炮。这步棋是捉。',
      '炮現在沿 e 線瞄準黑將。e9 的士一離開就會讓將暴露，所以它不再保護 d8 的炮，紅方 c8 的車就威脅吃掉這個炮。這步棋是捉。',
    ],
  'The general steps aside.': ['将向旁边躲开。', '將向旁邊躲開。'],
  'Check, with the soldier on f7 as the screen.': [
    '将军，以 f7 的兵作炮架。',
    '將軍，以 f7 的兵作炮架。',
  ],
  'The same position for the third time. Red alternated a chase and a check, which is neither perpetual check nor perpetual chase. If neither side changes, the game is a draw (rule 20.2).':
    [
      '同一局面第三次出现。红方一步捉、一步将，交替进行，这既不是长将也不是长捉。如果双方都不变着，就判和（第 20.2 条）。',
      '同一局面第三次出現。紅方一步捉、一步將，交替進行，這既不是長將也不是長捉。如果雙方都不變著，就判和（第 20.2 條）。',
    ],
  // idle
  'Neither side can get anywhere, so both shuffle an advisor.': [
    '双方都无法取得进展，于是都来回走士。',
    '雙方都無法取得進展，於是都來回走士。',
  ],
  'An idle move: no check, no threat (rule 19.7).': [
    '闲着：不将军，也没有威胁（第 19.7 条）。',
    '閒著：不將軍，也沒有威脅（第 19.7 條）。',
  ],
  'The same position for the third time. Nobody checked or chased, so the game is a draw.': [
    '同一局面第三次出现。双方都没有将军或捉子，所以判和。',
    '同一局面第三次出現。雙方都沒有將軍或捉子，所以判和。',
  ],
  // wxf-29
  'The chariot attacks the cannon on h2. Black’s chariot on g2 guards it: if Red takes, Black takes back and wins a chariot for a cannon.':
    [
      '车攻击 h2 的炮。黑方 g2 的车保护着它：红方如果吃炮，黑方吃回来，等于用一个炮换了一个车。',
      '車攻擊 h2 的炮。黑方 g2 的車保護著它：紅方如果吃炮，黑方吃回來，等於用一個炮換了一個車。',
    ],
  'The cannon steps to i2, where the g2 chariot still guards it.': [
    '炮走到 i2，g2 的车仍然保护着它。',
    '炮走到 i2，g2 的車仍然保護著它。',
  ],
  'The cannon steps back.': ['炮退回。', '炮退回。'],
  'The same position for the third time. Attacking a guarded piece is not a chase, so the game is a draw (rule 20.6).':
    [
      '同一局面第三次出现。攻击有根的子不算捉，所以判和（第 20.6 条）。',
      '同一局面第三次出現。攻擊有根的子不算捉，所以判和（第 20.6 條）。',
    ],
  // wxf-48
  'A chariot against a horse, and nothing guards either one.': [
    '一个车对一个马，双方都没有根。',
    '一個車對一個馬，雙方都沒有根。',
  ],
  'The chariot attacks the horse.': ['车攻击马。', '車攻擊馬。'],
  'The horse jumps away, and from its new point it attacks the chariot.': [
    '马跳开，在新位置上反过来攻击车。',
    '馬跳開，在新位置上反過來攻擊車。',
  ],
  'Each move from here attacks the other side’s piece.': [
    '从这里开始，每步都攻击对方的子。',
    '從這裡開始，每步都攻擊對方的子。',
  ],
  'Remember this position. It comes back every eight moves.': [
    '记住这个局面，它每八步出现一次。',
    '記住這個局面，它每八步出現一次。',
  ],
  'The same position for the second time.': ['同一局面第二次出现。', '同一局面第二次出現。'],
  'The same position for the third time. Both sides chased on every move, so neither is more at fault, and the game is a draw (Chapter 5, section 17 of the rules).':
    [
      '同一局面第三次出现。双方每步都在捉，谁也不比谁更理亏，所以判和（规则第五章第 17 节）。',
      '同一局面第三次出現。雙方每步都在捉，誰也不比誰更理虧，所以判和（規則第五章第 17 節）。',
    ],
  // mistboard-check-block-chase
  'Check: the cannon jumps the advisor on d10 and hits the general.': [
    '将军：炮隔着 d10 的士打将。',
    '將軍：炮隔著 d10 的士打將。',
  ],
  'Black blocks with the chariot. On b10 it also attacks the cannon, which nothing guards. This move answers a check, and it also attacks a piece: is it a chase?':
    [
      '黑方用车垫将。车到 b10 后，同时攻击无根的炮。这步棋是应将，同时又攻击了一个子：它算捉吗？',
      '黑方用車墊將。車到 b10 後，同時攻擊無根的炮。這步棋是應將，同時又攻擊了一個子：它算捉嗎？',
    ],
  'The cannon runs back to a7.': ['炮逃回 a7。', '炮逃回 a7。'],
  'The chariot follows and attacks it again. This move is a plain chase.': [
    '车跟上，再次攻击它。这步是单纯的捉。',
    '車跟上，再次攻擊它。這步是單純的捉。',
  ],
  'Block, and attack.': ['垫将，同时攻击。', '墊將，同時攻擊。'],
  'Retreat.': ['退回。', '退回。'],
  'The same position for the third time. If the blocks count as chases, Black attacked the cannon on every move and loses. If they do not, Black chased on every other move, and the game is a draw. The rules do not say. Mistboard scores it a draw.':
    [
      '同一局面第三次出现。如果垫将的着法算捉，黑方就是每步都在攻击这个炮，判负。如果不算，黑方就是隔一步捉一次，判和。规则没有明说。Mistboard 判为和棋。',
      '同一局面第三次出現。如果墊將的著法算捉，黑方就是每步都在攻擊這個炮，判負。如果不算，黑方就是隔一步捉一次，判和。規則沒有明說。Mistboard 判為和棋。',
    ],
  // mistboard-horse-chase
  'Black has only a horse left against a chariot and a soldier.': [
    '黑方只剩一个马，对红方的车和兵。',
    '黑方只剩一個馬，對紅方的車和兵。',
  ],
  'The horse attacks the chariot on c5. The elephant on a3 guards c5.': [
    '马攻击 c5 的车。a3 的相保护着 c5。',
    '馬攻擊 c5 的車。a3 的相保護著 c5。',
  ],
  'The chariot steps aside to b5.': ['车让到 b5。', '車讓到 b5。'],
  'The horse attacks it again.': ['马再次攻击它。', '馬再次攻擊它。'],
  'The chariot goes back to c5.': ['车回到 c5。', '車回到 c5。'],
  'The same position for the third time. A horse may not chase a chariot forever, even a guarded one, so under the WXF rules Black must now play something else (rule 20.6). The game ended here as a draw, before Mistboard applied the chase rule.':
    [
      '同一局面第三次出现。马不能无休止地捉车，即使车有根也不行，所以按 WXF 规则，黑方现在必须变着（第 20.6 条）。这盘棋下于 Mistboard 实行长捉规则之前，到这里判为和棋。',
      '同一局面第三次出現。馬不能無休止地捉車，即使車有根也不行，所以按 WXF 規則，黑方現在必須變著（第 20.6 條）。這盤棋下於 Mistboard 實行長捉規則之前，到這裡判為和棋。',
    ],
  'This move was not played in the game. Black attacks the chariot again and repeats the position once more, so Black loses.':
    [
      '对局中没有走这一步。黑方再次攻击车，局面又一次重复，所以黑方判负。',
      '對局中沒有走這一步。黑方再次攻擊車，局面又一次重複，所以黑方判負。',
    ],
};

function zh(text) {
  const diagram = /^WXF World Xiangqi Rules \(2018\), Diagram (\d+)$/.exec(text);
  if (diagram) {
    return [
      `WXF《世界象棋规则》（2018），图 ${diagram[1]}`,
      `WXF《世界象棋規則》（2018），圖 ${diagram[1]}`,
    ];
  }
  const pair = ZH[text];
  if (!pair) throw new Error(`no Chinese for "${text}"`);
  return pair;
}

const overlay = (build) => ({ 'zh-Hans': build(0), 'zh-Hant': build(1) });

/** A move or root comment with its Chinese. */
const comment = (text) => ({ text, i18n: overlay((k) => zh(text)[k]) });

/**
 * Each chapter: a position, the moves before the cycle (`lead`), one cycle,
 * and how many cycles to play. `notes` is keyed by ply from the chapter's
 * start; a ply with no note shows the bare move. A draw ends when the position
 * stands on the board for the third time. A loss runs one move further: the
 * side at fault loses only by repeating again on its own move.
 */
export const CHAPTERS = [
  {
    id: 'wxf-1',
    name: 'Perpetual check',
    event: `${RULEBOOK}, Diagram 1`,
    fen: 'c2a1k3/2c1a2R1/b6P1/8p/9/9/9/9/4K4/9 w',
    cycle: ['h9h10', 'f10f9', 'h10h9', 'f9f10'],
    result: '0-1',
    notes: {
      0: 'Red has a chariot and a soldier near the general. Red can keep checking, but cannot mate.',
      1: 'Check along the top edge.',
      2: 'The general steps up to f9.',
      3: 'The chariot follows and checks again.',
      4: 'The general steps back. The position is the same as at the start.',
      5: 'Check.',
      7: 'Check.',
      8: 'The same position for the third time. Every Red move was a check, so Red must now play something else (rule 20.1).',
      9: 'Red checks again and repeats the position once more, so Red loses.',
    },
  },
  {
    id: 'wxf-33',
    name: 'Chasing an unprotected piece',
    event: `${RULEBOOK}, Diagram 33`,
    fen: '4kab2/4a4/4b4/3rc2R1/9/9/4n4/4B4/4A4/4KAB1c w',
    cycle: ['h7i7', 'i1h1', 'i7h7', 'h1i1'],
    result: '0-1',
    notes: {
      1: 'The chariot attacks the cannon on i1. No black piece can take back on i1, so this threatens to win the cannon for free.',
      2: 'The cannon runs to h1.',
      3: 'The chariot follows. Nothing guards h1 either.',
      4: 'The cannon runs back to i1.',
      8: 'The same position for the third time. Red attacked the same unguarded cannon on every move, a perpetual chase, so Red must now play something else (rule 20.3). Black was only running away, which is allowed.',
      9: 'Red attacks the cannon again and repeats the position once more, so Red loses.',
    },
  },
  {
    id: 'wxf-12',
    name: 'Check and chase in turn',
    event: `${RULEBOOK}, Diagram 12`,
    fen: '2bak3r/2R1a2C1/2Rcb4/2N2P3/5C2p/9/9/4p4/4p2p1/5K3 w',
    cycle: ['f6e6', 'e10f10', 'e6f6', 'f10e10'],
    result: '1/2-1/2',
    notes: {
      1: 'The cannon now aims up the e-file at the general. The advisor on e9 cannot leave without exposing it, so it no longer guards the cannon on d8, and Red’s chariot on c8 threatens to take that cannon. This move is a chase.',
      2: 'The general steps aside.',
      3: 'Check, with the soldier on f7 as the screen.',
      4: 'The general steps back.',
      5: 'Chase.',
      7: 'Check.',
      8: 'The same position for the third time. Red alternated a chase and a check, which is neither perpetual check nor perpetual chase. If neither side changes, the game is a draw (rule 20.2).',
    },
  },
  {
    id: 'idle',
    name: 'Idle moves',
    event: 'An example position, not from the rulebook',
    fen: '2bakab2/9/6n2/p3p3p/9/9/P3P3P/2N6/9/2BAKAB2 w',
    cycle: ['f1e2', 'f10e9', 'e2f1', 'e9f10'],
    result: '1/2-1/2',
    notes: {
      0: 'Neither side can get anywhere, so both shuffle an advisor.',
      1: 'An idle move: no check, no threat (rule 19.7).',
      2: 'Idle.',
      3: 'Idle.',
      4: 'Idle.',
      8: 'The same position for the third time. Nobody checked or chased, so the game is a draw.',
    },
  },
  {
    id: 'wxf-29',
    name: 'Chasing a protected piece',
    event: `${RULEBOOK}, Diagram 29`,
    fen: '2b1ka3/4a4/4b4/9/9/9/9/4B3R/4A1rc1/4KA3 w',
    cycle: ['i3h3', 'h2i2', 'h3i3', 'i2h2'],
    result: '1/2-1/2',
    notes: {
      1: 'The chariot attacks the cannon on h2. Black’s chariot on g2 guards it: if Red takes, Black takes back and wins a chariot for a cannon.',
      2: 'The cannon steps to i2, where the g2 chariot still guards it.',
      3: 'The chariot attacks it again.',
      4: 'The cannon steps back.',
      8: 'The same position for the third time. Attacking a guarded piece is not a chase, so the game is a draw (rule 20.6).',
    },
  },
  {
    id: 'wxf-48',
    name: 'Both sides chasing',
    event: `${RULEBOOK}, Diagram 48`,
    fen: '3akc3/4a4/9/9/3n5/1R7/9/9/4A4/4KAB2 w',
    lead: ['b5b6', 'd6c4', 'b6c6', 'c4e5', 'c6c5', 'e5d7', 'c5d5'],
    cycle: ['d7f6', 'd5d6', 'f6e4', 'd6e6', 'e4c5', 'e6e5', 'c5d7', 'e5d5'],
    result: '1/2-1/2',
    notes: {
      0: 'A chariot against a horse, and nothing guards either one.',
      1: 'The chariot attacks the horse.',
      2: 'The horse jumps away, and from its new point it attacks the chariot.',
      3: 'Each move from here attacks the other side’s piece.',
      7: 'Remember this position. It comes back every eight moves.',
      15: 'The same position for the second time.',
      23: 'The same position for the third time. Both sides chased on every move, so neither is more at fault, and the game is a draw (Chapter 5, section 17 of the rules).',
    },
  },
  {
    id: 'mistboard-check-block-chase',
    name: 'A check answered with an attack',
    event: GAME,
    fen: '3akab2/9/4b3n/Cr2p1p2/p7p/6P2/P3P2cP/2R1B1N2/9/3AKAB2 w',
    cycle: ['a7a10', 'b7b10', 'a10a7', 'b10b7'],
    result: '1/2-1/2',
    notes: {
      1: 'Check: the cannon jumps the advisor on d10 and hits the general.',
      2: 'Black blocks with the chariot. On b10 it also attacks the cannon, which nothing guards. This move answers a check, and it also attacks a piece: is it a chase?',
      3: 'The cannon runs back to a7.',
      4: 'The chariot follows and attacks it again. This move is a plain chase.',
      5: 'Check.',
      6: 'Block, and attack.',
      7: 'Retreat.',
      8: 'The same position for the third time. If the blocks count as chases, Black attacked the cannon on every move and loses. If they do not, Black chased on every other move, and the game is a draw. The rules do not say. Mistboard scores it a draw.',
    },
  },
  {
    id: 'mistboard-horse-chase',
    name: 'A horse chasing a chariot',
    event: GAME,
    fen: '2baka3/9/b8/9/4P4/2R6/9/B1nA5/9/2B1KA3 b',
    cycle: ['c3a4', 'c5b5', 'a4c3', 'b5c5'],
    result: '1-0',
    notes: {
      0: 'Black has only a horse left against a chariot and a soldier.',
      1: 'The horse attacks the chariot on c5. The elephant on a3 guards c5.',
      2: 'The chariot steps aside to b5.',
      3: 'The horse attacks it again.',
      4: 'The chariot goes back to c5.',
      8: 'The same position for the third time. A horse may not chase a chariot forever, even a guarded one, so under the WXF rules Black must now play something else (rule 20.6). The game ended here as a draw, before Mistboard applied the chase rule.',
      9: 'This move was not played in the game. Black attacks the chariot again and repeats the position once more, so Black loses.',
    },
  },
];

const TOKEN = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/;

function start(c) {
  const parsed = parseStandardXiangqiFen(c.fen, c.id);
  if (!parsed.ok) throw new Error(`${c.id}: ${parsed.error}`);
  return parsed.state;
}

/** The chapter's moves: the lead, enough cycles for a third repetition, then in
 *  a loss the move that repeats again. */
export function chapterMoves(c) {
  const again = c.result === '1/2-1/2' ? [] : [c.cycle[0]];
  return [...(c.lead ?? []), ...c.cycle, ...c.cycle, ...again];
}

function tree(c) {
  const root = {
    annotations: c.notes[0] ? { comments: [comment(c.notes[0])] } : {},
    children: [],
  };
  let state = start(c);
  let cursor = root;
  chapterMoves(c).forEach((uci, i) => {
    const m = TOKEN.exec(uci);
    if (!m) throw new Error(`${c.id}: bad move ${uci}`);
    const next = applyXiangqiRecordMove(state, { from: m[1], to: m[2] });
    if (next === state) throw new Error(`${c.id}: illegal ${uci} at ply ${i + 1}`);
    state = next;
    const note = c.notes[i + 1];
    const node = { uci, annotations: note ? { comments: [comment(note)] } : {}, children: [] };
    cursor.children.push(node);
    cursor = node;
  });
  const lastNote = Math.max(...Object.keys(c.notes).map(Number));
  if (lastNote !== chapterMoves(c).length) {
    throw new Error(`${c.id}: last note on ply ${lastNote}, chapter has ${chapterMoves(c).length}`);
  }
  return { version: 1, rootFen: standardXiangqiFen(start(c)), root };
}

function chapter(c) {
  return {
    name: c.name,
    tree: tree(c),
    orientation: 'red',
    tags: { red: 'Red', black: 'Black', result: c.result, event: c.event },
    i18n: overlay((k) => ({
      name: zh(c.name)[k],
      tags: { red: zh('Red')[k], black: zh('Black')[k], event: zh(c.event)[k] },
    })),
  };
}

const STUDY_NAME = 'Perpetual check and chase in xiangqi';
const STUDY_DESCRIPTION =
  'The WXF rules on perpetual check and perpetual chase, one example per chapter, each played to the third repetition.';

export function chaseRulesStudyPlan({ releaseAt } = {}) {
  const [first, ...others] = CHAPTERS.map(chapter);
  return {
    create: {
      owner: 'mistboard',
      name: STUDY_NAME,
      description: STUDY_DESCRIPTION,
      ...(releaseAt ? { releaseAt } : { visibility: 'unlisted' }),
      chapter: { ...first, variant: 'xiangqi' },
    },
    ops: [
      ...others.map((c, i) => ({ op: 'add', ref: `c${i + 2}`, ...c })),
      // create takes no i18n, so the study's own name and description get theirs
      // here. Only i18n: a visibility here would clear the release time.
      {
        op: 'study',
        i18n: overlay((k) => ({ name: zh(STUDY_NAME)[k], description: zh(STUDY_DESCRIPTION)[k] })),
      },
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (flag) =>
    process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined;
  const out = arg('--out');
  if (!out) {
    console.error(
      'usage: node scripts/xiangqi-chase-rules-study.mjs --out <plan.json> [--release-at <ISO>]',
    );
    process.exit(2);
  }
  const plan = chaseRulesStudyPlan({ releaseAt: arg('--release-at') });
  writeFileSync(resolve(out), `${JSON.stringify(plan, null, 1)}\n`);
  console.log(`${plan.ops.filter((o) => o.op === 'add').length + 1} chapters -> ${resolve(out)}`);
}
