import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const NOTATION_CITATION =
  '[A notation for jieqi and banqi](https://zhuanlan.zhihu.com/p/638758588) (《天天象棋》揭棋和翻翻棋的记谱法). Proposes a way to record these games, which does not otherwise exist. Background only.';

// These name banqi, including Tencent's published notation title, never the
// animal game. Match exact sentences in exact files, with occurrence counts:
// exempting an article or translation file would hide a later naming regression.
// FFQ banqi (翻翻棋 is its mainland name) adds its own explicit entries.
const ALLOWED: Record<string, { sentence: string; count: number }[]> = {
  'apps/web/src/i18n/catalogs/play.zh-hans.ts': [
    { sentence: '翻翻棋最多允许连续捉子四次。这步棋会是第五次。请走别的着法。', count: 1 },
    { sentence: "'variant.ffqBanqi.name': '翻翻棋',", count: 1 },
  ],
  'apps/web/src/i18n/catalogs/play.zh-hant.ts': [
    { sentence: '翻翻棋最多允許連續捉子四次。這步棋會是第五次。請走別的著法。', count: 1 },
    { sentence: "'variant.ffqBanqi.name': '翻翻棋',", count: 1 },
  ],
  // Fanfanqi's own play page, and its name in the list of games.
  'apps/web/src/play/copy/fanfanqi.ts': [
    { sentence: '翻翻棋在线玩', count: 2 },
    { sentence: '打开网页就能和电脑下翻翻棋', count: 1 },
    { sentence: '翻翻棋線上玩', count: 2 },
    { sentence: '打開網頁就能和電腦下翻翻棋', count: 1 },
    { sentence: '翻翻棋比的是血量', count: 2 },
  ],
  'apps/web/src/play/play-index-copy.ts': [
    { sentence: '暗棋、翻翻棋、三国暗棋', count: 1 },
    { sentence: '揭棋、翻翻棋、三國暗棋', count: 1 },
  ],
  'apps/web/src/articles/content/fanfanqi.ts': [
    { sentence: 'Fanfanqi (翻翻棋, “flip-flip chess”)', count: 1 },
  ],
  'apps/web/src/articles/content/jieqi-openings.ts': [{ sentence: NOTATION_CITATION, count: 1 }],
  'apps/web/src/articles/content/khai-cuoc-co-up.ts': [
    { sentence: NOTATION_CITATION, count: 1 },
    {
      sentence:
        '[Một cách ghi biên bản cho cờ úp và cờ lật](https://zhuanlan.zhihu.com/p/638758588) (《天天象棋》揭棋和翻翻棋的记谱法). Đề xuất một cách ghi lại các ván cờ này, thứ vốn chưa tồn tại. Chỉ mang tính tham khảo.',
      count: 1,
    },
  ],
  'apps/web/src/article-i18n.ts': [
    // 2026-12 article: playing xiangqi online, the hidden-piece games list, both scripts.
    {
      sentence:
        '六个中局棋盘：鸭子象棋的鸭子停在一个点上，疯狂屋象棋手里有吃来的棋子，揭棋有暗子，之后是暗棋、翻翻棋和三国暗棋，棋盘上仍有暗子。',
      count: 1,
    },
    { sentence: '**翻翻棋。**双方各有 60 点血，在 4×8 的棋盘上对局，吃子会造成伤害。', count: 1 },
    {
      sentence:
        '六個中局棋盤：鴨子象棋的鴨子停在一個點上，瘋狂屋象棋手裡有吃來的棋子，揭棋有暗子，之後是暗棋、翻翻棋和三國暗棋，棋盤上仍有暗子。',
      count: 1,
    },
    { sentence: '**翻翻棋。**雙方各有 60 點血，在 4×8 的棋盤上對局，吃子會造成傷害。', count: 1 },
    // Fanfanqi rules translations: exact new source and translated sentences.
    // The rules title, its search title (翻翻棋规则：玩法、大小顺序与扣血) and the
    // description, which leads with the title (100-character zh floor, #1441).
    { sentence: '翻翻棋规则', count: 3 },
    { sentence: '想学翻翻棋，或想比较其血量规则与暗棋差异的玩家。', count: 1 },
    {
      sentence:
        'Fanfanqi (翻翻棋, “flip-flip chess”) is a shorter form of [banqi](/rules/banqi), scored by HP.',
      count: 2,
    },
    { sentence: '翻翻棋是一种以血量（HP）计分、对局更短的[暗棋](/rules/banqi)。', count: 1 },
    {
      sentence: '腾讯的《天天象棋》App 在 2016 年 7 月加入了以 60 点血计分的翻翻棋模式。',
      count: 1,
    },
    {
      sentence: '暗棋的炮可以像其他棋子一样走一格，翻翻棋的炮却不能：炮只能通过吃子来移动。',
      count: 1,
    },
    { sentence: '翻翻棋与暗棋的区别', count: 1 },
    { sentence: '来下翻翻棋', count: 1 },
    // The rules title, its search title (翻翻棋規則：玩法、大小順序與扣血) and the
    // description, which leads with the title (100-character zh floor, #1441).
    { sentence: '翻翻棋規則', count: 3 },
    { sentence: '想學翻翻棋，或想比較其血量規則與暗棋差異的玩家。', count: 1 },
    { sentence: '翻翻棋是一種以血量（HP）計分、對局更短的[暗棋](/rules/banqi)。', count: 1 },
    {
      sentence: '騰訊的《天天象棋》App 在 2016 年 7 月加入了以 60 點血計分的翻翻棋模式。',
      count: 1,
    },
    {
      sentence: '暗棋的炮可以像其他棋子一樣走一格，翻翻棋的炮卻不能：炮只能透過吃子來移動。',
      count: 1,
    },
    { sentence: '翻翻棋與暗棋的區別', count: 1 },
    { sentence: '來下翻翻棋', count: 1 },
    // Fanfanqi launch (2026-11-15): the banqi house-rules link and the shared
    // comparison table header. The banqi rewrite (2026-11-28) replaced the note
    // that said the house-rules section links to Fanfanqi, and the Three
    // Kingdoms Banqi rewrite (2026-11-30) replaced its comparison-table update
    // note.
    { sentence: '[翻翻棋](/rules/fanfanqi)就是炮可以打暗子的变体。', count: 1 },
    { sentence: '[翻翻棋](/rules/fanfanqi)就是炮可以打暗子的變體。', count: 1 },
    { sentence: "Fanfanqi: '翻翻棋',", count: 2 },
    // The Fanfanqi rules page's annotated engine game (study chapter title).
    { sentence: '翻翻棋：第 7 级对第 8 级，附注解', count: 1 },
    { sentence: '翻翻棋：第 7 級對第 8 級，附註解', count: 1 },
    { sentence: NOTATION_CITATION, count: 2 },
    {
      sentence:
        '[《天天象棋》揭棋和翻翻棋的记谱法](https://zhuanlan.zhihu.com/p/638758588)。提出了一套记谱方式，此前并不存在。仅作背景参考。',
      count: 1,
    },
    {
      sentence:
        '[《天天象棋》揭棋和翻翻棋的記譜法](https://zhuanlan.zhihu.com/p/638758588)。提出了一套記譜方式，此前並不存在。僅作背景參考。',
      count: 1,
    },
    {
      sentence:
        '翻翻棋（暗棋）和揭棋是象棋自己的翻子游戏，翻开一枚棋子是为了揭示它是什么，与它归谁无关。',
      count: 1,
    },
    {
      sentence:
        '翻翻棋（暗棋）和揭棋是象棋自己的翻子游戲，翻開一枚棋子是為了揭示它是什麼，與它歸誰無關。',
      count: 1,
    },
  ],
  'apps/web/src/announcement-i18n.ts': [
    // 2026-12-13 News: rated Fanfanqi, both scripts.
    { sentence: "'Fanfanqi games can be rated.': '翻翻棋对局可以计分了。',", count: 1 },
    { sentence: "'Fanfanqi games can be rated.': '翻翻棋對局可以計分了。',", count: 1 },
    // 2026-12-11 News: the Fanfanqi analysis board, both scripts.
    { sentence: '翻翻棋和三国暗棋有了分析棋盘。', count: 1 },
    { sentence: "'Open the Fanfanqi board': '打开翻翻棋分析棋盘',", count: 1 },
    { sentence: '翻翻棋和三國暗棋有了分析棋盤。', count: 1 },
    { sentence: "'Open the Fanfanqi board': '開啟翻翻棋分析棋盤',", count: 1 },
    // 2026-11-26 News: Fanfanqi review and correspondence, both scripts.
    { sentence: '翻翻棋复盘现在会显示更好的着法。', count: 1 },
    {
      sentence:
        '在翻翻棋对局复盘中，凡是错过好棋的地方，棋盘上都会画出 Misty 给出的更好着法，旁边的评注也会写出这步棋。你可以从对局中分出变化，试走自己的着法，只要不翻子、不吃暗子即可，因为这些着法会揭示的内容是隐藏的。评分加载得更快，电脑上的棋盘也更大。',
      count: 1,
    },
    { sentence: "'Play Fanfanqi': '下翻翻棋',", count: 2 },
    { sentence: '下翻翻棋通信对局。', count: 1 },
    {
      sentence:
        '翻翻棋现在可以下通信对局：每步一天、两天、三天或七天，轮到你走时我们会发邮件提醒你。翻翻棋通信对局都是休闲对局。登录后即可发起一盘，或加入一盘公开对局。',
      count: 1,
    },
    { sentence: '翻翻棋覆盤現在會顯示更好的著法。', count: 1 },
    {
      sentence:
        '在翻翻棋對局覆盤中，凡是錯過好棋的地方，棋盤上都會畫出 Misty 給出的更好著法，旁邊的評註也會寫出這步棋。你可以從對局中分出變化，試走自己的著法，只要不翻子、不吃暗子即可，因為這些著法會揭示的內容是隱藏的。評分載入得更快，電腦上的棋盤也更大。',
      count: 1,
    },
    { sentence: '下翻翻棋通信對局。', count: 1 },
    {
      sentence:
        '翻翻棋現在可以下通信對局：每步一天、兩天、三天或七天，輪到你走時我們會寄信提醒你。翻翻棋通信對局都是休閒對局。登入後即可發起一盤，或加入一盤公開對局。',
      count: 1,
    },
  ],
};

function repoRoot(): string {
  let dir = process.cwd();
  while (!existsSync(join(dir, 'apps/web/src'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`repo root not found from ${process.cwd()}`);
    dir = parent;
  }
  return dir;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(path);
    }
    // Scan every source format, including CSS/JSON and comments, but not tests.
    return /\.(?:test|spec|slowtest)\.[^.]+$/.test(entry.name) ? [] : [path];
  });
}

describe('Flip Jungle Chinese name regression guard', () => {
  it('reserves 翻翻棋 for the exact allowlisted banqi sentences', () => {
    const root = repoRoot();
    const files = new Map(
      sourceFiles(join(root, 'apps/web/src')).map((path) => [
        relative(root, path),
        readFileSync(path, 'utf8'),
      ]),
    );
    expect(files.size, 'scanner found no web source').toBeGreaterThan(500);

    for (const [path, entries] of Object.entries(ALLOWED)) {
      expect(files.has(path), `stale allowlist path: ${path}`).toBe(true);
      let text = files.get(path)!;
      for (const { sentence, count } of entries) {
        expect(text.split(sentence).length - 1, `${path}: ${sentence}`).toBe(count);
        // Keep line numbers intact for the failure report below.
        text = text.replaceAll(sentence, ' '.repeat(sentence.length));
      }
      files.set(path, text);
    }

    const offenders = [...files].flatMap(([path, text]) =>
      text
        .split('\n')
        .flatMap((line, index) =>
          line.includes('翻翻棋') ? [`${path}:${index + 1}: ${line.trim()}`] : [],
        ),
    );
    expect(offenders, 'Flip Jungle must use 翻翻兽棋 / 翻翻獸棋').toEqual([]);
  });
});
