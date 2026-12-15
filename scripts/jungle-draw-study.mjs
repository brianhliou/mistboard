// The study behind "Is Jungle a draw?": KataGo's one loss and its 19 draws
// against people, from the article's own data file. Writes a study:edit plan.
//
//   node scripts/jungle-draw-study.mjs --out <plan.json>
//   DATABASE_URL=… npm run study:edit -- --plan <plan.json>            # dry run
//   DATABASE_URL=… npm run study:edit -- --plan <plan.json> --apply
//
// Opponents are tagged "Player": the article is about the positions.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInitialJungleState, jungleStateToEngineFen } from '@mistboard/game';

const DATA = new URL('../apps/web/src/articles/content/jungle-draws.json', import.meta.url);
const arrow = (orig, dest) => ({ kind: 'arrow', brush: 'green', orig, dest });

/** Study text in both Chinese scripts, keyed by the English. Machine-drafted
 *  2026-12-11 with the article's translation. */
const ZH = {
  'Is Jungle a draw?': ['斗兽棋是和棋吗？', '鬥獸棋是和棋嗎？'],
  'KataGo’s 19 draws and one loss against people at Jungle on Mistboard, up to December 11, 2026.':
    [
      'KataGo 在 Mistboard 斗兽棋上对人类的 19 局和棋和 1 局负棋，截至 2026 年 12 月 11 日。',
      'KataGo 在 Mistboard 鬥獸棋上對人類的 19 局和棋和 1 局負棋，截至 2026 年 12 月 11 日。',
    ],
  '100 moves each, no captures': ['各走 100 步，没有吃子', '各走 100 步，沒有吃子'],
  'Drawn: 100 moves each without a capture. All 16 animals are still on the board.': [
    '和棋：双方各走 100 步，没有吃子。16 只动物都还在棋盘上。',
    '和棋：雙方各走 100 步，沒有吃子。16 隻動物都還在棋盤上。',
  ],
  'The loss on the clock': ['超时输掉的那局', '超時輸掉的那局'],
  'The only capture of the game: Blue’s lion takes Red’s tiger.': [
    '全局唯一的一次吃子：蓝方的狮吃掉红方的虎。',
    '全局唯一的一次吃子：藍方的獅吃掉紅方的虎。',
  ],
  'KataGo’s time ran out here, a tiger ahead. Red wins on time.': [
    'KataGo 在这里时间用完，当时还多一只虎。红方因对方超时获胜。',
    'KataGo 在這裡時間用完，當時還多一隻虎。紅方因對方超時獲勝。',
  ],
  'Six moves each': ['各走六步', '各走六步'],
  'The same position for the third time. Drawn.': [
    '同一局面第三次出现，和棋。',
    '同一局面第三次出現，和棋。',
  ],
  'The lion and the wolf': ['狮与狼', '獅與狼'],
  'The lion can step to c8 and attack the wolf on c9.': [
    '狮可以走到 c8，攻击 c9 的狼。',
    '獅可以走到 c8，攻擊 c9 的狼。',
  ],
  'The wolf has to move or be taken.': ['狼不走就会被吃。', '狼不走就會被吃。'],
  'The wolf goes to b9, and the lion goes back to b8 to attack it again.': [
    '狼走到 b9，狮退回 b8，再次攻击它。',
    '狼走到 b9，獅退回 b8，再次攻擊它。',
  ],
  'The same position as two moves ago.': ['和两回合前的局面相同。', '和兩回合前的局面相同。'],
  'Draw by repetition': ['重复局面和棋', '重複局面和棋'],
  'Draw by 100 moves without a capture': ['100 步无吃子和棋', '100 步無吃子和棋'],
  Player: ['玩家', '玩家'],
  'KataGo on Mistboard': ['Mistboard 上的 KataGo', 'Mistboard 上的 KataGo'],
};

function zh(text) {
  const pair = ZH[text];
  if (!pair) throw new Error(`no Chinese for "${text}"`);
  return pair;
}

const overlay = (build) => ({ 'zh-Hans': build(0), 'zh-Hant': build(1) });

/** The four games the article shows, in its order, with a note per ply. */
const FEATURED = [
  {
    id: 'jgl_6fcae124',
    name: '100 moves each, no captures',
    notes: {
      200: 'Drawn: 100 moves each without a capture. All 16 animals are still on the board.',
    },
  },
  {
    id: 'jgl_29484585',
    name: 'The loss on the clock',
    notes: {
      42: 'The only capture of the game: Blue’s lion takes Red’s tiger.',
      63: 'KataGo’s time ran out here, a tiger ahead. Red wins on time.',
    },
  },
  {
    id: 'jgl_6618c20d',
    name: 'Six moves each',
    notes: { 12: 'The same position for the third time. Drawn.' },
  },
  {
    id: 'jgl_35df1df7',
    name: 'The lion and the wolf',
    notes: {
      38: 'The lion can step to c8 and attack the wolf on c9.',
      39: 'The wolf has to move or be taken.',
      40: 'The wolf goes to b9, and the lion goes back to b8 to attack it again.',
      42: 'The same position as two moves ago.',
      46: 'The same position for the third time. Drawn.',
    },
    shapes: { 38: [arrow('b8', 'c8')], 40: [arrow('c8', 'b8')] },
  },
];

const END = {
  repetition: 'repetition',
  'progress-clock': '100 moves without a capture',
  timeout: 'time',
};

function tree(moves, rootFen, notes = {}, shapes = {}) {
  const root = { annotations: {}, children: [] };
  let cursor = root;
  moves.forEach((uci, i) => {
    const ply = i + 1;
    const annotations = {
      ...(notes[ply]
        ? { comments: [{ text: notes[ply], i18n: overlay((k) => zh(notes[ply])[k]) }] }
        : {}),
      ...(shapes[ply] ? { shapes: shapes[ply] } : {}),
    };
    const node = { uci, annotations, children: [] };
    cursor.children.push(node);
    cursor = node;
  });
  return { version: 1, rootFen, root };
}

export function jungleDrawStudyPlan(games) {
  const rootFen = jungleStateToEngineFen(createInitialJungleState('jungle-draw-study'));
  const shown = games.filter((g) => g.moves);
  const featured = FEATURED.map((f) => {
    const game = shown.find((g) => g.id.startsWith(f.id));
    if (!game) throw new Error(`no game ${f.id}`);
    return { ...f, game };
  });
  const rest = shown
    .filter((g) => !featured.some((f) => f.game === g))
    .map((game) => ({
      game,
      title: `Draw by ${END[game.end]}`,
      name: `Draw by ${END[game.end]}, ${game.date}`,
    }));
  const chapters = [...featured, ...rest].map(({ game, name, title, notes, shapes }) => ({
    name,
    i18n: overlay((k) => ({
      name: title ? `${zh(title)[k]}，${game.date}` : zh(name)[k],
      tags: {
        ...(game.katago === 'red' ? {} : { red: zh('Player')[k] }),
        ...(game.katago === 'black' ? {} : { black: zh('Player')[k] }),
        event: zh('KataGo on Mistboard')[k],
      },
    })),
    tree: tree(game.moves.split(' '), rootFen, notes, shapes),
    orientation: 'red',
    tags: {
      red: game.katago === 'red' ? 'KataGo' : 'Player',
      black: game.katago === 'black' ? 'KataGo' : 'Player',
      result: game.result === 'draw' ? '1/2-1/2' : game.katago === 'black' ? '1-0' : '0-1',
      event: 'KataGo on Mistboard',
      date: game.date,
    },
  }));
  const [first, ...others] = chapters;
  const name = 'Is Jungle a draw?';
  const description =
    'KataGo’s 19 draws and one loss against people at Jungle on Mistboard, up to December 11, 2026.';
  return {
    create: {
      owner: 'mistboard',
      name,
      description,
      // Unlisted, so the homepage does not show it before the article is live.
      visibility: 'unlisted',
      chapter: { ...first, variant: 'jungle' },
    },
    ops: [
      ...others.map((c, i) => ({ op: 'add', ref: `g${i + 2}`, ...c })),
      {
        op: 'study',
        i18n: overlay((k) => ({ name: zh(name)[k], description: zh(description)[k] })),
      },
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = process.argv[process.argv.indexOf('--out') + 1];
  if (!process.argv.includes('--out') || !out) {
    console.error('usage: node scripts/jungle-draw-study.mjs --out <plan.json>');
    process.exit(2);
  }
  const plan = jungleDrawStudyPlan(JSON.parse(readFileSync(DATA, 'utf8')).games);
  writeFileSync(resolve(out), `${JSON.stringify(plan, null, 1)}\n`);
  console.log(`${plan.ops.length} chapters -> ${resolve(out)}`);
}
