import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as game from '@mistboard/game';
import type { StudyChapterRecord, StudyWithChapters } from './persistence-studies.js';
import {
  SEO_TITLE_MAX,
  SEO_TITLE_MIN,
  seoMetaLengthProblems,
  seoTextLength,
} from './seo-meta-length.js';
import {
  chapterPageMeta,
  renderStudyBody,
  studyDescriptionMeetsFloor,
  studyPageMeta,
} from './study-page-body.js';

const NOW = new Date('2026-08-08T00:00:00Z');

function chapter(overrides: Partial<StudyChapterRecord> = {}): StudyChapterRecord {
  return {
    id: 'ch1',
    studyId: 'S1',
    ordinal: 0,
    name: 'Chapter one',
    i18n: {},
    variant: 'xiangqi',
    orientation: 'red',
    root: { version: 1, root: { children: [] } },
    tags: {},
    denorm: {},
    version: 0,
    gamebook: false,
    practice: false,
    practiceGoal: null,
    scoreSeries: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function study(overrides: Partial<StudyWithChapters> = {}): StudyWithChapters {
  return {
    id: 'S1',
    ownerId: 'u1',
    slug: null,
    name: 'A study',
    description: 'About the study.',
    i18n: {},
    visibility: 'public',
    featuredAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    chapters: [chapter()],
    ...overrides,
  };
}

/** A mainline of `n` plies, optionally hanging comments off the first move. */
function mainline(n: number, comments?: { text: string; i18n?: Record<string, string> }[]) {
  let node: Record<string, unknown> = { children: [] };
  for (let i = n; i >= 1; i -= 1) {
    const next: Record<string, unknown> = { uci: `a${i}a${i}`, children: [node] };
    if (i === 1 && comments) next.annotations = { comments };
    node = next;
  }
  return { version: 1, root: { children: n > 0 ? [node] : [] } };
}

test('renders the study heading, description and chapter count', () => {
  const html = renderStudyBody({ study: study(), locale: 'en', localePath: '' });
  assert.match(html, /<h1>A study<\/h1>/);
  assert.match(html, /<p>About the study\.<\/p>/);
  assert.match(html, /<p>1 chapter<\/p>/);
});

test('each chapter links to its own permalink under the active locale', () => {
  const html = renderStudyBody({
    study: study({ chapters: [chapter({ id: 'cAA', name: 'Seven Stars' })] }),
    locale: 'zh-Hant',
    localePath: '/zh-hant',
  });
  assert.match(html, /<a href="\/zh-hant\/study\/S1\/cAA">Seven Stars<\/a>/);
});

// The classical manuals are authored Chinese-first: the base column holds what
// the woodblock prints and English is an OVERLAY. Treating 'en' as a synonym for
// the base column would serve Chinese titles to English readers.
test('the en overlay wins over a Chinese base column', () => {
  const s = study({
    name: '橘中秘 卷一',
    description: '得先',
    i18n: { en: { name: 'Secret in the Tangerine, Vol. 1', description: 'Games at odds' } },
    chapters: [chapter({ name: '大列手砲局', i18n: { en: { name: 'Great Cannon Duel' } } })],
  });
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.match(html, /Secret in the Tangerine, Vol\. 1/);
  assert.match(html, /Games at odds/);
  assert.match(html, /Great Cannon Duel/);
  assert.doesNotMatch(html, /橘中秘/);
});

test('a zh locale falls back to the base column and uses zh scaffolding', () => {
  const s = study({
    name: '橘中秘 卷一',
    description: '',
    i18n: { en: { name: 'Secret in the Tangerine, Vol. 1' } },
    chapters: [chapter({ name: '大列手砲局' })],
  });
  const html = renderStudyBody({ study: s, locale: 'zh-Hant', localePath: '/zh-hant' });
  assert.match(html, /<h1>橘中秘 卷一<\/h1>/);
  assert.match(html, /1 章/);
  assert.doesNotMatch(html, /chapter/);
});

test('counts mainline plies and surfaces mainline comments', () => {
  const s = study({
    chapters: [
      chapter({
        root: mainline(13, [{ text: '紅先勝', i18n: { en: 'Red moves first and wins' } }]),
      }),
    ],
  });
  const en = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.match(en, /13 moves/);
  assert.match(en, /Red moves first and wins/);

  const zh = renderStudyBody({ study: s, locale: 'zh-Hant', localePath: '/zh-hant' });
  assert.match(zh, /13 手/);
  assert.match(zh, /紅先勝/);
});

test('a one-ply chapter reads as one move, not zero', () => {
  const s = study({ chapters: [chapter({ root: mainline(1) })] });
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.match(html, /1 move</);
});

test('a chapter with no moves omits the move count rather than printing zero', () => {
  const html = renderStudyBody({ study: study(), locale: 'en', localePath: '' });
  assert.doesNotMatch(html, /0 moves/);
});

test('chapters render in ordinal order regardless of array order', () => {
  const s = study({
    chapters: [
      chapter({ id: 'c3', ordinal: 2, name: 'Third' }),
      chapter({ id: 'c1', ordinal: 0, name: 'First' }),
      chapter({ id: 'c2', ordinal: 1, name: 'Second' }),
    ],
  });
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.ok(html.indexOf('First') < html.indexOf('Second'));
  assert.ok(html.indexOf('Second') < html.indexOf('Third'));
});

test('author-supplied text is escaped', () => {
  const s = study({
    name: '<script>alert(1)</script>',
    description: 'a & b "quoted"',
    chapters: [chapter({ name: '<img src=x>' })],
  });
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /a &amp; b &quot;quoted&quot;/);
});

// The tree blob is `unknown` at the type level and old/corrupt blobs exist in
// the wild; a study page must degrade rather than 500.
test('a malformed or missing tree blob degrades instead of throwing', () => {
  for (const root of [null, undefined, 'nonsense', {}, { version: 1 }, { root: 42 }]) {
    const s = study({ chapters: [chapter({ root })] });
    const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
    assert.match(html, /Chapter one/);
  }
});

// --- chapter permalinks -------------------------------------------------------

test('a chapter permalink renders the chapter, not the study listing', () => {
  const ch = chapter({
    id: 'cX',
    name: 'Seven Stars',
    root: mainline(61, [{ text: 'Red to play and draw.' }]),
  });
  const s = study({ name: 'Endgames', chapters: [ch, chapter({ id: 'cY', name: 'Other' })] });
  const html = renderStudyBody({ study: s, chapter: ch, locale: 'en', localePath: '' });
  assert.match(html, /<h1>Seven Stars<\/h1>/);
  assert.match(html, /61 moves/);
  assert.match(html, /Red to play and draw\./);
  // Links back to the hub, and does not re-list its sibling chapters.
  assert.match(html, /<a href="\/study\/S1">Endgames<\/a>/);
  assert.doesNotMatch(html, /Other/);
});

test('chapter meta is the chapter title and its own prose', () => {
  const longEn =
    'Red moves first and draws: the seven pieces converge on the palace and every capture is forced, so the line runs to the end.';
  const ch = chapter({
    name: '七星聚會',
    i18n: { en: { name: 'Seven Stars' } },
    root: mainline(61, [{ text: '紅先和', i18n: { en: longEn } }]),
  });
  const s = study({
    name: '排局',
    i18n: { en: { name: 'Compositions' } },
    chapters: [ch],
  });
  const en = chapterPageMeta({ study: s, chapter: ch, locale: 'en' });
  assert.equal(en.title, 'Seven Stars · Compositions | Mistboard');
  // At or above the floor: served exactly as written.
  assert.equal(en.description, longEn);

  const zh = chapterPageMeta({ study: s, chapter: ch, locale: 'zh-Hant' });
  assert.equal(zh.title, '七星聚會 · 排局 | Mistboard');
  // Under the floor: the chapter's own prose leads, then facts the page shows.
  assert.ok(zh.description.startsWith('紅先和。'), zh.description);
  assert.deepEqual(seoMetaLengthProblems('zh chapter', zh), []);
});

test('a chapter with no comment falls back to study name and length, at the floor', () => {
  const ch = chapter({ name: 'Untitled', root: mainline(9) });
  const meta = chapterPageMeta({ study: study({ chapters: [ch] }), chapter: ch, locale: 'en' });
  assert.equal(
    meta.description,
    'Chapter 1 of 1 in A study, a xiangqi study, 9 moves long. Open it on an interactive board and step forward and back through every move.',
  );
  assert.deepEqual(seoMetaLengthProblems('en chapter', meta), []);
});

// serveStudyPage injects the body by string-replacing this exact anchor in the
// shell. If the markup drifts (an added class, a self-closing form, a different
// id) the replace becomes a silent no-op and every study page quietly reverts to
// serving a title and nothing else. Fail here instead, at the source of truth.
test('the SPA shell still carries the exact anchor the body is injected into', async () => {
  const shell = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'index.html');
  const html = await readFile(shell, 'utf-8');
  assert.ok(
    html.includes('<div id="app"></div>'),
    'apps/web/index.html no longer contains `<div id="app"></div>`; update the injection in serveStudyPage',
  );
});

test('a long comment is truncated in a listed chapter the page has not opened', () => {
  const long = 'x'.repeat(500);
  const s = study({
    chapters: [chapter(), chapter({ id: 'ch2', ordinal: 1, root: mainline(2, [{ text: long }]) })],
  });
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.doesNotMatch(html, /x{400}/);
  assert.match(html, /…/);
});

// ── The opened chapter (#1442) ───────────────────────────────────────────────
// /study/:id opens chapter 1: its moves in the site notation with every authored
// comment under its move, in full. The hub body carries the same.

/** A real xiangqi mainline (stored study UCI) with a first comment per ply. */
function annotatedXiangqi(notes: Record<number, { text: string; i18n?: Record<string, string> }>) {
  const moves = ['h3e3', 'h10g8', 'h1g3', 'i10h10', 'i1h1', 'b10c8'];
  let node: Record<string, unknown> = { children: [] };
  for (let i = moves.length; i >= 1; i -= 1) {
    const next: Record<string, unknown> = { uci: moves[i - 1], children: [node] };
    if (notes[i]) next.annotations = { comments: [notes[i]] };
    node = next;
  }
  const root: Record<string, unknown> = { children: [node] };
  if (notes[0]) root.annotations = { comments: [notes[0]] };
  return { version: 1, root };
}

const LONG_NOTES = {
  0: {
    text: `中炮对屏风马。${'红方先手。'.repeat(80)}`,
    i18n: { en: `Central cannon against the screen horses. ${'Red moves first. '.repeat(40)}` },
  },
  1: {
    text: `${'炮二平五，'.repeat(70)}完。`,
    i18n: { en: `${'The cannon goes central. '.repeat(20)}end` },
  },
  2: {
    text: `${'马8进7，'.repeat(70)}完。`,
    i18n: { en: `${'The horse defends. '.repeat(20)}end` },
  },
  4: {
    text: `${'车9平8，'.repeat(70)}完。`,
    i18n: { en: `${'The chariot opens. '.repeat(20)}end` },
  },
  6: { text: `${'马2进3，'.repeat(70)}完。`, i18n: { en: `${'Both horses out. '.repeat(20)}end` } },
};

test('the opened chapter carries its move list and every comment in full', () => {
  const s = study({
    chapters: [
      chapter({ name: 'Opening', root: annotatedXiangqi(LONG_NOTES) }),
      chapter({ id: 'ch2', ordinal: 1, name: 'Second', root: mainline(3) }),
    ],
  });
  const en = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  for (const note of Object.values(LONG_NOTES)) {
    assert.ok(en.includes(note.i18n.en.trim()), `missing in full: ${note.i18n.en.slice(0, 30)}`);
  }
  // The first move in the site's English notation, its comment under it.
  assert.match(en, /<li>Che3<p>The cannon goes central\./);
  assert.equal(en.match(/<li>C|<li>H|<li>R/g)?.length ?? 0, 6, en);
  // Each comment once: the listed opened chapter does not repeat snippets.
  assert.equal(en.split('The horse defends. ').length - 1, 20);

  for (const [locale, path, first] of [
    ['zh-Hans', '/zh-hans', '炮二平五'],
    ['zh-Hant', '/zh-hant', '炮二平五'],
  ] as const) {
    const zh = renderStudyBody({ study: s, locale, localePath: path });
    assert.ok(zh.includes(`<li>${first}<p>`), zh);
    for (const note of Object.values(LONG_NOTES)) assert.ok(zh.includes(note.text.trim()));
    assert.doesNotMatch(zh, /Moves|chapter|Red|Black/);
  }
});

test('the opened chapter shows its game details in the page locale', () => {
  const ch = chapter({
    root: annotatedXiangqi({}),
    tags: {
      red: 'Lu Qin',
      black: 'Xu Tianhong',
      event: 'National',
      date: '2026-11-25',
      result: '1-0',
    },
    i18n: { 'zh-Hans': { tags: { red: '吕钦', black: '许天红', event: '全国赛' } } },
  });
  const en = renderStudyBody({ study: study({ chapters: [ch] }), locale: 'en', localePath: '' });
  assert.match(en, /<dd>Lu Qin<\/dd>/);
  assert.match(en, /<dd>National<\/dd>/);
  const zh = renderStudyBody({
    study: study({ chapters: [ch] }),
    locale: 'zh-Hans',
    localePath: '/zh-hans',
  });
  assert.match(zh, /<dd>吕钦<\/dd>/);
  assert.match(zh, /<dd>全国赛<\/dd>/);
  assert.match(zh, /<dd>2026-11-25<\/dd>/);
});

test('a gamebook or practice first chapter keeps its line out of the hub body', () => {
  for (const flags of [{ gamebook: true }, { practice: true, practiceGoal: 'win' }]) {
    const s = study({
      chapters: [chapter({ root: annotatedXiangqi({ 0: { text: 'Find the win.' } }), ...flags })],
    });
    const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
    assert.match(html, /Find the win\./);
    assert.doesNotMatch(html, /Che3/);
  }
});

test('a drill chapter shows no moves or later comments on its own page, in the list or in its meta', () => {
  const root = annotatedXiangqi({ 0: { text: 'Find the win.' }, 1: { text: 'The cannon wins.' } });
  for (const flags of [{ gamebook: true }, { practice: true, practiceGoal: 'win' }]) {
    const drill = chapter({ id: 'ch2', ordinal: 1, name: 'Drill', root, ...flags });
    const s = study({ chapters: [chapter(), drill] });
    const page = renderStudyBody({ study: s, chapter: drill, locale: 'en', localePath: '' });
    const hub = renderStudyBody({ study: s, locale: 'en', localePath: '' });
    const meta = chapterPageMeta({ study: s, chapter: drill, locale: 'en' });
    for (const text of [page, hub, meta.description]) {
      assert.match(text, /Find the win\./);
      assert.doesNotMatch(text, /The cannon wins|Che3/);
    }
  }
  // The same chapter read, not played, still prints both.
  const read = chapter({ root });
  const open = renderStudyBody({
    study: study({ chapters: [read] }),
    chapter: read,
    locale: 'en',
    localePath: '',
  });
  assert.match(open, /The cannon wins/);
  assert.match(open, /Che3/);
});

test('the opened chapter prints each variation after the move it replaces', () => {
  const root = {
    version: 1,
    root: {
      children: [
        { uci: 'h3e3', children: [{ uci: 'h10g8', children: [] }] },
        {
          uci: 'b3e3',
          annotations: { comments: [{ text: 'Left cannon instead.' }] },
          children: [
            { uci: 'h10g8', children: [] },
            { uci: 'b10c8', annotations: { comments: [{ text: 'Or this.' }] }, children: [] },
          ],
        },
      ],
    },
  };
  const html = renderStudyBody({
    study: study({ chapters: [chapter({ root })] }),
    locale: 'en',
    localePath: '',
  });
  // The client's order: the move, its comment, alternatives to the next move in
  // parentheses, then the next move.
  assert.match(
    html,
    /<li>Che3<p>Cbe3 Left cannon instead\. \(Hc8 Or this\.\) Hg8<\/p><\/li><li>Hg8<\/li>/,
  );
});

// #1470: a variation replayed the game from move one, so twenty variations late
// in a game cost twenty games and one study page held the event loop.
test('an opened chapter replays each move of its tree once', (t) => {
  const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  const plies = 40;
  let node: Record<string, unknown> | null = null;
  for (let i = plies; i >= 1; i -= 1) {
    const next: Record<string, unknown>[] = node ? [node] : [];
    // From ply 21 on, every White move has a two-move alternative.
    if (i >= 20 && i < plies && i % 2 === 0) {
      next.push({ uci: 'a2a3', children: [{ uci: 'a7a6', children: [] }] });
    }
    node = { uci: shuffle[(i - 1) % 4], children: next };
  }
  const variations = 10;
  const applied = t.mock.method(game.standardChessVariant, 'applyMove');
  const html = renderStudyBody({
    study: study({
      chapters: [chapter({ variant: 'chess', root: { version: 1, root: { children: [node] } } })],
    }),
    locale: 'en',
    localePath: '',
  });
  assert.equal(html.match(/<p>a3 a6<\/p>/g)?.length, variations);
  assert.equal(applied.mock.callCount(), plies + variations * 2);
});

test('a huge opened chapter is bounded', () => {
  const big = 'y'.repeat(2_000);
  const cycle = ['h3e3', 'h10g8', 'e3h3', 'g8h10'];
  let node: Record<string, unknown> = { children: [] };
  for (let i = 1000; i >= 1; i -= 1) {
    const alt = { uci: i % 4 === 1 ? 'b3e3' : cycle[(i - 1) % 4], children: [] };
    node = {
      uci: cycle[(i - 1) % 4],
      annotations: { comments: [{ text: `${i} ${big}` }] },
      children: [node, alt],
    };
  }
  const s = study({ chapters: [chapter({ root: { version: 1, root: { children: [node] } } })] });
  const started = performance.now();
  const html = renderStudyBody({ study: s, locale: 'en', localePath: '' });
  assert.ok(performance.now() - started < 2_000, 'a huge chapter renders quickly');
  assert.ok(html.length < 60_000, `body is ${html.length} bytes`);
  // At most 600 moves are labelled, and comments are whole or absent, never cut.
  assert.equal(html.split('<li>').length - 1, 1 + 600);
  assert.doesNotMatch(html, /y…/);
});

// Hidden information: a jieqi study's opened chapter prints the public move
// labels only. Swapping two still-covered pieces in the dealt start must not
// change one byte of the body, in any locale.
test('a jieqi hub body does not depend on still-hidden identities', () => {
  const state = game.createInitialJieqiState(
    'test',
    game.createJieqiDeal(() => 0.5),
  );
  const a = state.board.a1!;
  const b = state.board.b1!;
  const other: game.JieqiGameState = { ...state, board: { ...state.board, a1: b, b1: a } };
  const body = (s: game.JieqiGameState, locale: 'en' | 'zh-Hans' | 'zh-Hant') => {
    const root = {
      version: 1,
      rootFen: game.jieqiStateToDealtFen(s),
      root: {
        annotations: { comments: [{ text: 'A dealt game.' }] },
        children: [
          { uci: 'h3e3', annotations: { comments: [{ text: 'Cannon central.' }] }, children: [] },
          { uci: 'b3e3', annotations: { comments: [{ text: 'The other cannon.' }] }, children: [] },
        ],
      },
    };
    return renderStudyBody({
      study: study({ chapters: [chapter({ variant: 'jieqi', root })] }),
      locale,
      localePath: '',
    });
  };
  for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const html = body(state, locale);
    assert.equal(
      html,
      body(other, locale),
      'a planted hidden-identity change must not reach the body',
    );
    assert.match(html, /<li>h3-e3/);
    assert.match(html, /Cannon central\./);
    assert.match(html, /<p>b3-e3 The other cannon\.<\/p>/);
    assert.ok(!html.includes(game.jieqiStateToDealtFen(state)));
  }
});

// ── Page meta floors (Bing, 2026-10) ─────────────────────────────────────────
// The three pages the crawl named: a 22-character zh blurb, a one-chapter study
// with a 21-character title, and a chapter whose fallback read "<study>. 58 moves.".

const HORSE_ZH = '马走得慢，还会被蹩腿。用马取胜，考的是时机。';

function horseEndgames(): StudyWithChapters {
  return study({
    name: 'Horse endgames',
    description:
      'The horse is slow and its leg can be blocked. Converting with one is a question of timing.',
    i18n: { 'zh-Hans': { name: '马类残局', description: HORSE_ZH } },
    chapters: [
      chapter({
        id: 'a',
        ordinal: 0,
        name: 'Horse vs advisor',
        i18n: { 'zh-Hans': { name: '马胜单士' } },
        root: mainline(23),
      }),
      chapter({
        id: 'b',
        ordinal: 1,
        name: 'Horse vs elephant',
        i18n: { 'zh-Hans': { name: '马胜单象' } },
        root: mainline(31),
      }),
    ],
  });
}

test('a zh study blurb under the floor is extended to meet it, keeping its own text first', () => {
  const meta = studyPageMeta({ study: horseEndgames(), locale: 'zh-Hans' });
  assert.ok(meta.description.startsWith(HORSE_ZH), meta.description);
  assert.deepEqual(seoMetaLengthProblems('zh study', meta), []);
  assert.ok([...meta.description].length <= 160, meta.description);
  assert.match(meta.description, /象棋研习，共 2 章、54 手/);
  assert.doesNotMatch(meta.description, /[A-Za-z]{3,}/, 'zh page, zh scaffolding');
});

test('a study description at or above the floor is served unchanged', () => {
  const long =
    'Twelve classical horse endgames from the Ming manuals, each with the winning method explained move by move and the common defensive tries refuted.';
  const meta = studyPageMeta({ study: study({ description: long }), locale: 'en' });
  assert.equal(meta.description, long);
  assert.ok(studyDescriptionMeetsFloor(long));
});

test('a study with no description gets a localized one, not English on a zh page', () => {
  const s = study({ name: '王子耿', description: '', chapters: [chapter({ root: mainline(40) })] });
  for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const meta = studyPageMeta({ study: s, locale });
    assert.deepEqual(seoMetaLengthProblems(locale, meta), [], locale);
  }
  assert.doesNotMatch(studyPageMeta({ study: s, locale: 'zh-Hant' }).description, /study/);
});

test('a short study title gets a variant suffix, stays under 65 and ends in Mistboard', () => {
  const s = study({ name: '王子耿', description: '', chapters: [chapter()] });
  const en = studyPageMeta({ study: s, locale: 'en' });
  assert.equal(en.title, '王子耿 · Xiangqi study | Mistboard');
  assert.equal(
    studyPageMeta({ study: s, locale: 'zh-Hans' }).title,
    '王子耿 · 象棋研习 | Mistboard',
  );
  for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const { title } = studyPageMeta({ study: s, locale });
    assert.ok(seoTextLength(title) >= SEO_TITLE_MIN, title);
    assert.ok([...title].length <= 65, title);
    assert.ok(title.endsWith('| Mistboard'), title);
  }
  // A title already long enough keeps its old form.
  assert.equal(
    studyPageMeta({ study: horseEndgames(), locale: 'en' }).title,
    'Horse endgames | Mistboard study',
  );
});

test('a long study title stays within the title ceiling, the full name kept as far as it fits', () => {
  const title = (name: string) =>
    studyPageMeta({ study: study({ name, chapters: [chapter()] }), locale: 'en' }).title;
  // Planted failures: titles served on prod before #1349.
  const cases: [string, string][] = [
    [
      'Elegant Pastime Manual, Vol. 3: 97 classical compositions',
      'Elegant Pastime Manual, Vol. 3: 97 classical compositions | Mistboard',
    ],
    [
      'Banqi: the flips that dealt the game (@brianhliou-dev vs @rebirthfox333)',
      'Banqi: the flips that dealt the game | Mistboard',
    ],
    [
      'Game of the Week #1: Yin Sheng vs Zhang Xuechao, 2026 National Xiangqi Individual Championship round 5',
      'Game of the Week #1: Yin Sheng vs Zhang Xuechao, 2026… | Mistboard',
    ],
  ];
  for (const [name, expected] of cases) {
    assert.equal(title(name), expected);
    assert.ok(seoTextLength(expected) <= SEO_TITLE_MAX, expected);
  }
  // CJK counts double: a long zh name is cut by width, not character count.
  const zh = title('左'.repeat(40));
  assert.ok(seoTextLength(zh) <= SEO_TITLE_MAX, zh);
  assert.ok(zh.endsWith('… | Mistboard'), zh);
});

const JQE_STUDY = 'jqe vs AB-JChess 0.2d: 300 games at 4 s a move';
const JQE_CHAPTER = 'Pair 5b: jqe it014 (red) vs AB-JChess 0.2d, 0-1, checkmate';

function jqeStudy(root = mainline(58)): { s: StudyWithChapters; ch: StudyChapterRecord } {
  const ch = chapter({ id: 'N4moIgkd', ordinal: 9, name: JQE_CHAPTER, variant: 'jieqi', root });
  const others = Array.from({ length: 11 }, (_, i) =>
    chapter({ id: `c${i}`, ordinal: i < 9 ? i : i + 1, name: `Pair ${i}`, variant: 'jieqi' }),
  );
  return { s: study({ name: JQE_STUDY, chapters: [...others, ch] }), ch };
}

test('a chapter title keeps the chapter whole, cuts the study, and ends in Mistboard', () => {
  // A chapter name too long to share the cap with any of the study: served whole.
  const { s, ch } = jqeStudy();
  assert.equal(
    chapterPageMeta({ study: s, chapter: ch, locale: 'en' }).title,
    `${JQE_CHAPTER} | Mistboard`,
  );
  // Room for a stub of the study: the study is cut, the chapter is not.
  for (const name of ['Pair 1a', 'Pair 5b: jqe it014 (red) vs AB-JChess']) {
    const c = chapter({ id: 'x', name, variant: 'jieqi' });
    const { title } = chapterPageMeta({
      study: study({ name: JQE_STUDY, chapters: [c] }),
      chapter: c,
      locale: 'en',
    });
    assert.ok(title.startsWith(`${name} · jqe vs`), title);
    assert.ok(title.endsWith('… | Mistboard'), title);
    assert.ok([...title].length <= 65, title);
  }
  // Too short for the floor: the variant study label joins it.
  const tiny = chapter({ id: 't', name: '1', variant: 'jieqi' });
  const { title } = chapterPageMeta({
    study: study({ name: 'Jq', chapters: [tiny] }),
    chapter: tiny,
    locale: 'en',
  });
  assert.equal(title, '1 · Jq · Jieqi study | Mistboard');
});

test('a chapter fallback names its place in the study and meets the floor in every locale', () => {
  const { s, ch } = jqeStudy();
  const en = chapterPageMeta({ study: s, chapter: ch, locale: 'en' });
  assert.match(
    en.description,
    /^Chapter 10 of 12 in jqe vs AB-JChess 0\.2d.*a jieqi study, 58 moves long\./,
  );
  for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const meta = chapterPageMeta({ study: s, chapter: ch, locale });
    assert.deepEqual(seoMetaLengthProblems(locale, meta), [], locale);
    assert.ok([...meta.description].length <= 160, meta.description);
  }
});

// Hidden information: the meta is built from counts and names only. Two jieqi
// chapters with the same length but different moves (different reveals) must
// produce identical meta, so nothing about the hidden pieces can reach it.
test('a hidden-information study meta does not depend on the moves themselves', () => {
  const swapped = (n: number) => {
    const tree = mainline(n) as { version: number; root: { children: Record<string, unknown>[] } };
    let node = tree.root.children[0];
    while (node && typeof node.uci === 'string') {
      node.uci = `${String(node.uci)}x`;
      node = (node.children as Record<string, unknown>[])[0];
    }
    return tree;
  };
  for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
    const a = jqeStudy(mainline(58));
    const b = jqeStudy(swapped(58));
    assert.deepEqual(
      chapterPageMeta({ study: a.s, chapter: a.ch, locale }),
      chapterPageMeta({ study: b.s, chapter: b.ch, locale }),
    );
    assert.deepEqual(studyPageMeta({ study: a.s, locale }), studyPageMeta({ study: b.s, locale }));
  }
});

test('a 600-chapter study lists every chapter in the served body', () => {
  const chapters = Array.from({ length: 600 }, (_, i) =>
    chapter({ id: `ch${i + 1}`, ordinal: i, name: `Deal ${Math.floor(i / 2) + 1} game ${i + 1}` }),
  );
  const html = renderStudyBody({ study: study({ chapters }), locale: 'en', localePath: '' });
  assert.equal(html.match(/<li/g)?.length, 600);
  assert.ok(html.includes('Deal 300 game 600'));
  assert.ok(html.length < 150_000, `body is ${html.length} bytes`);
});
