import assert from 'node:assert/strict';
import test from 'node:test';
import type { JunglePuzzle, XiangqiPuzzle } from '@mistboard/game';
import { puzzleShortCode } from '@mistboard/game';
import { loadSeedPuzzleRegistry } from '@mistboard/game/puzzle-seed';
import { puzzlePageSource } from './board-pages.js';
import type { BoardLocale } from './board-text-copy.js';
import { puzzlePageMeta } from './puzzle-page-meta.js';
import { seoMetaLengthProblems } from './seo-meta-length.js';

const LOCALES: readonly BoardLocale[] = ['en', 'zh-Hans', 'zh-Hant'];
// #1441 raises the zh description floor to 100 characters; these are written to it.
const ZH_DESCRIPTION_MIN_CHARS = 100;

const seedXiangqi = loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[];
const seedJungle = loadSeedPuzzleRegistry('jungle') as readonly JunglePuzzle[];

function withId<T extends XiangqiPuzzle | JunglePuzzle>(puzzle: T, id: string): T {
  return { ...puzzle, id };
}

/** The shapes the corpus holds: mined from a recorded game (with and without
 *  stored names), an online game, a credited position, no source at all, and
 *  every goal; Red and Black to move. */
function samplePuzzles(): Array<XiangqiPuzzle | JunglePuzzle> {
  const base = seedXiangqi.find((p) => p.sourceGame && p.initial.status.type === 'playing')!;
  const online: XiangqiPuzzle = {
    ...withId(base, 'xq-mined-online-1-41'),
    goal: { type: 'checkmate' },
    sourceGame: {
      gameId: 'ec_123',
      ply: 40,
      event: 'ElephantChess PvP',
      playedOn: '2026-02-13',
      redName: 'ElephantChess:cqM1Apb2GWRD',
      blackName: 'ElephantChess:zz9',
    },
  };
  const onlineAdvantage: XiangqiPuzzle = {
    ...online,
    id: 'xq-mined-online-2-41',
    goal: { type: 'winning-advantage' },
    themes: ['winning', 'crushing', 'endgame'],
  };
  const credited: XiangqiPuzzle = {
    ...withId(base, 'xq-credit-dpxq-1'),
    sourceGame: undefined,
    credit: {
      name: 'DPXQ',
      event: '2019年全国象棋个人赛',
      red: '王天一',
      black: '郑惟桐',
      url: 'https://example.com/game/1',
      year: 2019,
    },
  };
  const bare: XiangqiPuzzle = {
    ...withId(base, 'xq-bare-1'),
    sourceGame: undefined,
    themes: ['checkmate', 'matein2'],
  };
  const teamNames: XiangqiPuzzle = {
    ...withId(base, 'xq-mined-team-1-61'),
    goal: { type: 'checkmate' },
    sourceGame: {
      ...base.sourceGame!,
      ply: 61,
      redName: '山东省棋牌运动管理中心 黄蕾蕾',
      blackName: '北京威凯建设 蒋川',
    },
  };
  return [
    ...seedXiangqi,
    ...seedJungle,
    online,
    onlineAdvantage,
    credited,
    bare,
    teamNames,
    ...seedJungle.slice(0, 2).map((p) => ({
      ...withId(p, `${p.id}-black`),
      initial: { ...p.initial, status: { type: 'playing' as const, turn: 'black' as const } },
    })),
  ].filter((p) => p.initial.status.type === 'playing');
}

async function metaFor(puzzle: XiangqiPuzzle | JunglePuzzle, locale: BoardLocale) {
  return puzzlePageMeta(puzzle, await puzzlePageSource(puzzle, null), locale);
}

test('every sample puzzle gets its own title and description, within the length rules', async () => {
  const puzzles = samplePuzzles();
  assert.ok(puzzles.length > 40, `sample of ${puzzles.length}`);
  for (const locale of LOCALES) {
    const titles = new Map<string, string>();
    const descriptions = new Map<string, string>();
    for (const puzzle of puzzles) {
      const meta = await metaFor(puzzle, locale);
      assert.ok(meta, `${puzzle.id} ${locale}`);
      const label = `${puzzle.id} ${locale}: ${meta.title} / ${meta.description}`;
      assert.deepEqual(seoMetaLengthProblems(`/puzzles/${puzzle.id}`, meta), [], label);
      if (locale !== 'en') {
        assert.ok([...meta.description].length >= ZH_DESCRIPTION_MIN_CHARS, label);
        assert.match(meta.title, /[\p{Script=Han}]/u, label);
      }
      assert.ok(meta.title.includes(`#${puzzleShortCode(puzzle.id)}`), label);
      assert.ok(meta.description.includes(`#${puzzleShortCode(puzzle.id)}`), label);
      assert.doesNotMatch(`${meta.title} ${meta.description}`, /—/, 'no em dashes');
      assert.equal(titles.get(meta.title), undefined, `duplicate title: ${label}`);
      assert.equal(
        descriptions.get(meta.description),
        undefined,
        `duplicate description: ${label}`,
      );
      titles.set(meta.title, puzzle.id);
      descriptions.set(meta.description, puzzle.id);
    }
  }
});

test('the meta says where the position comes from, at the move it was reached', async () => {
  const teamNames = samplePuzzles().find((p) => p.id === 'xq-mined-team-1-61');
  const en = (await metaFor(teamNames!, 'en'))!;
  // Ply 61 played: Black to move at move 31. The team is dropped, the player kept.
  assert.match(en.title, / at move 31 \| Mistboard$/);
  assert.match(en.description, /from move 31 of Huang Leilei vs Jiang Chuan/);
  assert.doesNotMatch(en.description, /Shandong|\(Beijing/);
  const hans = (await metaFor(teamNames!, 'zh-Hans'))!;
  assert.match(hans.title, /第31回合/);
  assert.match(hans.description, /黄蕾蕾对蒋川一局/);
  assert.doesNotMatch(hans.description, /山东省棋牌运动管理中心/);

  const online = samplePuzzles().find((p) => p.id === 'xq-mined-online-1-41')!;
  const onlineEn = (await metaFor(online, 'en'))!;
  assert.match(onlineEn.description, /from move 21 of an online game played 2026-02-13/);
  // The platform and its per-release pseudonyms never go out (puzzle-setup-move.ts).
  assert.doesNotMatch(`${onlineEn.title} ${onlineEn.description}`, /ElephantChess|cqM1/);
  const onlineHant = (await metaFor(online, 'zh-Hant'))!;
  assert.match(onlineHant.description, /2026年2月13日的一盤網路對局的第21回合/);

  const credited = samplePuzzles().find((p) => p.id === 'xq-credit-dpxq-1')!;
  const creditedHans = (await metaFor(credited, 'zh-Hans'))!;
  assert.match(creditedHans.description, /2019年全国象棋个人赛王天一对郑惟桐一局（2019年）/);
});

test('no solution, editorial title, kill pattern or rating reaches the meta', async () => {
  const puzzle = seedXiangqi.find((p) => p.sourceGame && p.goal.type === 'checkmate')!;
  for (const locale of LOCALES) {
    const meta = (await metaFor(puzzle, locale))!;
    const altered = (await metaFor(
      {
        ...puzzle,
        title: 'SOLUTION_HINT: chariot to e9',
        solution: puzzle.solution.map((move) => ({ ...move, from: move.to, to: move.from })),
        initial: { ...puzzle.initial, board: {} } as XiangqiPuzzle['initial'],
      },
      locale,
    ))!;
    assert.deepEqual(altered, meta, `${locale}: only the goal's length is read from the solution`);
    const text = `${meta.title} ${meta.description}`;
    assert.doesNotMatch(text, /SOLUTION_HINT|chariot|cannon|horse|rated|rating|评分|評分/i);
    // Tactical themes name the pattern; only the phase goes out.
    assert.doesNotMatch(text, /crushing|winning material|Winning material|谋子|大优/);
  }
});

test('a puzzle whose position or goal the page cannot state gets no meta', async () => {
  const puzzle = seedXiangqi[0]!;
  assert.equal(
    puzzlePageMeta(
      {
        ...puzzle,
        initial: { ...puzzle.initial, status: { type: 'checkmate', winner: 'red' } },
      } as unknown as XiangqiPuzzle,
      {},
      'en',
    ),
    null,
  );
  assert.equal(
    puzzlePageMeta({ ...puzzle, goal: { type: 'draw' } } as unknown as XiangqiPuzzle, {}, 'en'),
    null,
  );
});
