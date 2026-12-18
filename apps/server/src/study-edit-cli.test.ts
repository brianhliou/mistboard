import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { StudyWithChapters } from './persistence-studies.js';
import {
  checkCreate,
  checkPlan,
  describeStudy,
  editableOwners,
  mainlinePlies,
  parseReleaseAt,
  readPlan,
  renamedI18n,
  type StudyCreateSpec,
  type StudyEditPlan,
} from './study-edit-cli.js';

const line = (plies: number) => {
  let node: { uci?: string; children: unknown[] } = { children: [] };
  const root = node;
  for (let i = 0; i < plies; i += 1) {
    const next = { uci: `m${i}`, children: [] as unknown[] };
    node.children.push(next);
    node = next;
  }
  return { version: 1, root };
};

function study(ownerHandle = 'mistboard'): StudyWithChapters {
  const chapter = (id: string, name: string, plies: number) => ({
    id,
    studyId: 's1',
    ordinal: 0,
    name,
    i18n: {},
    variant: 'duck-xiangqi',
    orientation: 'red',
    root: line(plies),
    denorm: {},
    tags: {},
    version: 0,
    gamebook: false,
    practice: false,
    practiceGoal: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  return {
    id: 's1',
    ownerId: 'u1',
    ownerHandle,
    slug: null,
    name: 'Duck games',
    description: '',
    i18n: {},
    visibility: 'public',
    featuredAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    chapters: [chapter('a', 'Game 1', 120), chapter('b', 'Game 2', 210), chapter('c', 'Game 3', 5)],
  } as StudyWithChapters;
}

const plan = (ops: StudyEditPlan['ops']): StudyEditPlan => ({ study: 's1', ops });

test('mainlinePlies follows the first child to the end', () => {
  assert.equal(mainlinePlies(line(0)), 0);
  assert.equal(mainlinePlies(line(7)), 7);
  assert.equal(mainlinePlies(null), 0);
});

test('refuses a study the site does not own, before looking at the ops', () => {
  assert.throws(
    () => checkPlan(study('someone'), plan([{ op: 'rename', chapter: 'a', name: 'x' }])),
    /owned by @someone; this tool edits only studies owned by @mistboard/,
  );
});

test('--allow-owner admits exactly the one handle it names, and nothing by default', () => {
  const rename = plan([{ op: 'rename', chapter: 'a', name: 'x' }]);
  assert.deepEqual(editableOwners(), ['mistboard']);
  assert.throws(
    () => checkPlan(study('brianhliou'), rename, editableOwners()),
    /owned by @brianhliou; this tool edits only studies owned by @mistboard/,
  );
  assert.deepEqual(checkPlan(study('brianhliou'), rename, editableOwners('brianhliou')), [
    'rename a: "Game 1" -> "x"',
  ]);
  assert.deepEqual(editableOwners('@brianhliou'), ['mistboard', 'brianhliou']);
  assert.throws(
    () => checkPlan(study('brianhliou'), rename, editableOwners('someone')),
    /owned by @brianhliou; this tool edits only studies owned by @mistboard, @someone/,
  );
  assert.throws(() => editableOwners(''), /bad handle/);
  assert.throws(() => editableOwners('a b'), /bad handle/);
});

test('a rename carries locale names, checks the name it expects, and keeps other locales', () => {
  const s = study();
  assert.deepEqual(
    checkPlan(
      s,
      plan([
        {
          op: 'rename',
          chapter: 'a',
          name: 'Unbroken · Game 1',
          i18n: {
            'zh-Hans': { name: '未被推翻 · 第一局' },
            'zh-Hant': { name: '未被推翻 · 第一局' },
          },
          expect: 'Game 1',
        },
      ]),
    ),
    [
      'rename a: "Game 1" -> "Unbroken · Game 1" zh-Hans "未被推翻 · 第一局" zh-Hant "未被推翻 · 第一局"',
    ],
  );
  assert.throws(
    () => checkPlan(s, plan([{ op: 'rename', chapter: 'a', name: 'x', expect: 'Game 2' }])),
    /a is "Game 1", not "Game 2"/,
  );
  for (const i18n of [{ 'zh-Hant': { name: ' ' } }, { 'zh-Hant': {} }, { ZH: { name: 'x' } }]) {
    assert.throws(
      () => checkPlan(s, plan([{ op: 'rename', chapter: 'a', name: 'x', i18n: i18n as never }])),
      /i18n locale|empty zh-Hant name/,
    );
  }
  assert.deepEqual(
    renamedI18n(
      {
        'zh-Hans': { name: '和局成立', note: 'kept' },
        'zh-Hant': { name: '和局成立' },
        vi: { name: 'v' },
      },
      { 'zh-Hans': { name: '未被推翻 ' }, 'zh-Hant': { name: '未被推翻' } },
    ),
    {
      'zh-Hans': { name: '未被推翻', note: 'kept' },
      'zh-Hant': { name: '未被推翻' },
      vi: { name: 'v' },
    },
  );
});

test('a rename can replace a locale’s translated tags, keeping its other fields', () => {
  assert.deepEqual(
    renamedI18n(
      {
        'zh-Hans': { name: '旧', tags: { event: '7 级对 8 级' }, note: 'kept' },
        'zh-Hant': { name: '舊', tags: { event: '7 級對 8 級' } },
      },
      {
        'zh-Hans': { name: '新', tags: { event: ' 每步 100 对 400 ' } },
        'zh-Hant': { name: '新' },
      },
    ),
    {
      'zh-Hans': { name: '新', tags: { event: '每步 100 对 400' }, note: 'kept' },
      'zh-Hant': { name: '新', tags: { event: '7 級對 8 級' } },
    },
  );
  const s = study();
  assert.deepEqual(
    checkPlan(
      s,
      plan([
        {
          op: 'rename',
          chapter: 'a',
          name: 'x',
          i18n: { 'zh-Hans': { name: 'y', tags: { event: 'e' } } },
        },
      ]),
    ),
    ['rename a: "Game 1" -> "x" zh-Hans "y" (tags event "e")'],
  );
  for (const tags of [{ event: ' ' }, ['event'], 'event']) {
    assert.throws(
      () =>
        checkPlan(
          s,
          plan([
            {
              op: 'rename',
              chapter: 'a',
              name: 'x',
              i18n: { 'zh-Hans': { name: 'y', tags } } as never,
            },
          ]),
        ),
      /zh-Hans tags must map/,
    );
  }
});

test('a rename can replace the tags, and refuses tags it would drop', () => {
  const s = study();
  const rename = (tags: unknown) => plan([{ op: 'rename', chapter: 'a', name: 'x', tags }]);
  assert.deepEqual(checkPlan(s, rename({ red: 'AB-JChess 0.2d', black: ' jqe it014 ' })), [
    'rename a: "Game 1" -> "x" tags red "AB-JChess 0.2d", black "jqe it014"',
  ]);
  // Gomoku chapters name their second seat with a white tag (#1146).
  assert.deepEqual(checkPlan(s, rename({ black: 'Rapfi L8', white: 'Rapfi L7' })), [
    'rename a: "Game 1" -> "x" tags black "Rapfi L8", white "Rapfi L7"',
  ]);
  for (const tags of [{}, { blue: 'x' }, { red: 'x', player: 'y' }, ['red'], { red: ' ' }]) {
    assert.throws(() => checkPlan(s, rename(tags)), /tags .*not kept/);
  }
});

test('a rename can turn the board, and refuses a side that is not one', () => {
  const s = study();
  assert.deepEqual(
    checkPlan(s, plan([{ op: 'rename', chapter: 'a', name: 'x', orientation: 'black' }])),
    ['rename a: "Game 1" -> "x", as black'],
  );
  assert.throws(
    () =>
      checkPlan(
        s,
        plan([{ op: 'rename', chapter: 'a', name: 'x', orientation: 'white' as never }]),
      ),
    /orientation "white"/,
  );
});

test('describes a valid plan in order, tracking chapters it adds and deletes', () => {
  const lines = checkPlan(
    study(),
    plan([
      { op: 'study', name: 'Six games' },
      { op: 'tree', chapter: 'b', tree: line(249) },
      { op: 'rename', chapter: 'c', name: 'Game 6' },
      { op: 'delete', chapter: 'a' },
      { op: 'add', ref: 'n', name: 'Game 7', tree: line(9) },
      { op: 'order', chapters: ['ref:n', 'c', 'b'] },
    ]),
  );
  assert.deepEqual(lines, [
    'study name: "Duck games" -> "Six games"',
    'replace b "Game 2": 210 -> 249 plies',
    'rename c: "Game 3" -> "Game 6"',
    'delete a "Game 1"',
    'add "Game 7" (duck-xiangqi, 9 plies)',
    'order: "Game 7", "Game 6", "Game 2"',
  ]);
});

test('an add names its orientation and a gamebook flag, and refuses bad values', () => {
  assert.deepEqual(
    checkPlan(
      study(),
      plan([
        {
          op: 'add',
          ref: 'g',
          name: 'Find the move',
          orientation: 'black',
          gamebook: true,
          tree: line(2),
        },
        { op: 'add', ref: 'h', name: 'Plain', gamebook: false, tree: line(3) },
      ]),
    ),
    [
      'add "Find the move" (duck-xiangqi, 2 plies, as black, gamebook)',
      'add "Plain" (duck-xiangqi, 3 plies)',
    ],
  );
  assert.throws(
    () =>
      checkPlan(
        study(),
        plan([{ op: 'add', ref: 'g', name: 'x', gamebook: 'yes' as never, tree: line(2) }]),
      ),
    /gamebook must be true or false/,
  );
  assert.throws(
    () =>
      checkPlan(
        study(),
        plan([{ op: 'add', ref: 'g', name: 'x', orientation: 'white' as never, tree: line(2) }]),
      ),
    /orientation "white"/,
  );
});

test('a study op names the locales its i18n replaces, and refuses an overlay that would wipe them', () => {
  const zh = { 'zh-Hans': { name: '六局' }, 'zh-Hant': { name: '六局' } };
  assert.deepEqual(checkPlan(study(), plan([{ op: 'study', i18n: zh }])), [
    'study i18n replaced: zh-Hans, zh-Hant',
  ]);
  for (const i18n of [{}, [], 'zh', { 'zh-Hans': 'six' }, { ZH: {} }, { _note: { x: 1 } }]) {
    assert.throws(
      () => checkPlan(study(), plan([{ op: 'study', i18n: i18n as Record<string, unknown> }])),
      /i18n/,
    );
  }
});

test('rejects what the apply would fail on', () => {
  const s = study();
  assert.throws(() => checkPlan(s, plan([{ op: 'rename', chapter: 'zz', name: 'x' }])), /zz/);
  assert.throws(
    () => checkPlan(s, plan([{ op: 'tree', chapter: 'a', tree: { root: {} } }])),
    /SerializedTree/,
  );
  assert.throws(
    () =>
      checkPlan(
        s,
        plan([
          { op: 'delete', chapter: 'a' },
          { op: 'rename', chapter: 'a', name: 'x' },
        ]),
      ),
    /chapter a is not in the study/,
  );
  assert.throws(
    () => checkPlan(s, plan([{ op: 'order', chapters: ['a', 'b'] }])),
    /each of a, b, c/,
  );
  assert.throws(
    () =>
      checkPlan(
        s,
        plan([
          { op: 'delete', chapter: 'a' },
          { op: 'delete', chapter: 'b' },
          { op: 'delete', chapter: 'c' },
        ]),
      ),
    /at least one chapter/,
  );
  assert.throws(
    () => checkPlan(s, plan([{ op: 'study', visibility: 'secret' as never }])),
    /secret/,
  );
});

const createSpec = (over: Partial<StudyCreateSpec> = {}): StudyCreateSpec => ({
  owner: 'mistboard',
  name: 'AB-JChess, annotated',
  visibility: 'public',
  chapter: { name: 'The d3 reveal', variant: 'jieqi', tree: line(28) },
  ...over,
});

// The create step must never make a study for a person: only a site handle may
// own what this tool writes, the same boundary the edit ops hold.
test('create refuses an owner that is not a site handle', () => {
  assert.throws(
    () => checkCreate(createSpec({ owner: 'brianhliou' })),
    /owner @brianhliou is not one of @mistboard/,
  );
});

test('create checks the name, the variant and the first chapter before writing', () => {
  assert.throws(() => checkCreate(createSpec({ name: ' ' })), /empty name/);
  assert.throws(
    () =>
      checkCreate(createSpec({ chapter: { name: 'x', variant: 'not-a-variant', tree: line(1) } })),
    /cannot hold a study/,
  );
  assert.throws(
    () => checkCreate(createSpec({ chapter: { name: 'x', variant: 'jieqi', tree: { nope: 1 } } })),
    /not a SerializedTree/,
  );
});

test('create preserves a first gamebook chapter and rejects a non-boolean flag', () => {
  const spec: StudyCreateSpec = {
    owner: 'mistboard',
    name: 'Fixture lesson',
    chapter: { name: 'Find the move', variant: 'xiangqi', tree: line(2), gamebook: true },
  };
  const checked = checkCreate(spec);
  assert.equal(checked.study.chapters[0].gamebook, true);
  assert.match(checked.lines[0], /2 plies, gamebook/);
  assert.throws(
    () => checkCreate({ ...spec, chapter: { ...spec.chapter, gamebook: 'yes' as never } }),
    /gamebook must be true or false/,
  );
});

test('a create plan is described, and its ops check against the new study', () => {
  const planned = checkCreate(createSpec());
  assert.deepEqual(planned.lines, [
    'create "AB-JChess, annotated" for @mistboard (public), first chapter "The d3 reveal" (jieqi, 28 plies)',
  ]);
  const lines = checkPlan(planned.study, {
    create: createSpec(),
    ops: [
      { op: 'add', ref: 'g2', name: 'The b9 reveal', tree: line(126), tags: { red: 'Pikafish' } },
      { op: 'order', chapters: ['ref:g2', 'first'] },
    ],
  });
  assert.deepEqual(lines, [
    'add "The b9 reveal" (jieqi, 126 plies)',
    'order: "The b9 reveal", "The d3 reveal"',
  ]);
});

test('readPlan takes exactly one of study or create, and inlines a create tree path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'study-edit-'));
  writeFileSync(join(dir, 'g1.json'), JSON.stringify(line(4)));
  const write = (name: string, value: unknown) => {
    writeFileSync(join(dir, name), JSON.stringify(value));
    return join(dir, name);
  };
  const plan = readPlan(
    write('ok.json', {
      create: { ...createSpec(), chapter: { name: 'G1', variant: 'jieqi', tree: 'g1.json' } },
      ops: [],
    }),
  );
  assert.equal(mainlinePlies(plan.create?.chapter.tree), 4);
  assert.throws(
    () => readPlan(write('both.json', { study: 's1', create: createSpec(), ops: [] })),
    /exactly one of "study" \(an id\) or "create"/,
  );
  assert.throws(() => readPlan(write('neither.json', { ops: [] })), /exactly one of/);
});

test('a series op sets or clears a chapter score series, checked against its mainline', () => {
  const values = (n: number, v = 0.5) => Array.from({ length: n }, () => v);
  const scoreSeries = (n: number) => ({
    side: 'red',
    series: [
      { name: 'AB-JChess', color: 'a', values: values(n) },
      { name: 'jqe', color: 'b', values: values(n, 0.25) },
    ],
  });
  const lines = checkPlan(
    study(),
    plan([
      { op: 'series', chapter: 'c', scoreSeries: scoreSeries(6) },
      // A tree op moves the length the next series is checked against.
      { op: 'tree', chapter: 'c', tree: line(7) },
      { op: 'series', chapter: 'c', scoreSeries: scoreSeries(8) },
      { op: 'add', ref: 'n', name: 'Game 4', tree: line(3), scoreSeries: scoreSeries(4) },
      { op: 'series', chapter: 'ref:n', scoreSeries: null },
    ]),
  );
  assert.deepEqual(lines, [
    `series c "Game 3": 2 series from red's view (AB-JChess a, jqe b), 6 values`,
    // The series just set no longer fits the new tree: the dry run says so.
    'replace c "Game 3": 5 -> 7 plies (score series now stale: 6 values for 8 positions)',
    `series c "Game 3": 2 series from red's view (AB-JChess a, jqe b), 8 values`,
    `add "Game 4" (duck-xiangqi, 3 plies, 2 series from red's view (AB-JChess a, jqe b), 4 values)`,
    'series ref:n "Game 4": cleared',
  ]);
  assert.throws(
    () => checkPlan(study(), plan([{ op: 'series', chapter: 'c', scoreSeries: scoreSeries(5) }])),
    /op 1: series\[0\] "AB-JChess": 5 values for a 5-ply mainline \(needs 6\)/,
  );
  assert.throws(
    () => checkPlan(study(), plan([{ op: 'series', chapter: 'zz', scoreSeries: scoreSeries(6) }])),
    /chapter zz is not in the study/,
  );
  const bad = (patch: Record<string, unknown>, pattern: RegExp) =>
    assert.throws(
      () =>
        checkPlan(
          study(),
          plan([{ op: 'series', chapter: 'c', scoreSeries: { ...scoreSeries(6), ...patch } }]),
        ),
      pattern,
    );
  bad({ side: 'white' }, /side must be "red" or "black"/);
  bad({ series: [] }, /expected 1 to 4 series/);
  bad(
    { series: [{ name: 'x', color: 'url(evil)', values: values(6) }] },
    /color must be one of a, b, c, d/,
  );
  bad({ series: [{ name: 'x', color: 'a', values: [0.5, 0.5, 1.2, 0, 0, 0] }] }, /values\[2\]/);
  bad(
    {
      series: [
        { name: 'x', color: 'a', values: values(6) },
        { name: 'x', color: 'b', values: values(6) },
      ],
    },
    /duplicate name "x"/,
  );
});

test('a create can carry its first chapter score series', () => {
  const spec: StudyCreateSpec = {
    owner: 'mistboard',
    name: 'AB-JChess vs jqe',
    chapter: {
      name: 'Game 1',
      variant: 'jieqi',
      tree: line(2),
      scoreSeries: {
        side: 'black',
        series: [{ name: 'jqe', color: 'b', values: [0.5, 0.4, 0.3] }],
      },
    },
  };
  assert.deepEqual(checkCreate(spec).lines, [
    `create "AB-JChess vs jqe" for @mistboard (private), first chapter "Game 1" ` +
      `(jieqi, 2 plies, 1 series from black's view (jqe b), 3 values)`,
  ]);
  assert.throws(
    () => checkCreate({ ...spec, chapter: { ...spec.chapter, tree: line(4) } }),
    /create: series\[0\] "jqe": 3 values for a 4-ply mainline/,
  );
});

test('releaseAt must be a real moment with a zone', () => {
  assert.equal(
    parseReleaseAt('2026-12-16T16:00:00Z', 'x').toISOString(),
    '2026-12-16T16:00:00.000Z',
  );
  assert.equal(
    parseReleaseAt('2026-12-17T00:00+08:00', 'x').toISOString(),
    '2026-12-16T16:00:00.000Z',
  );
  for (const bad of ['2026-12-16T16:00:00', '2026-12-16', 'soon', '', 1_797_000_000_000]) {
    assert.throws(() => parseReleaseAt(bad, 'x'), /ISO timestamp with a zone/);
  }
  for (const bad of ['2026-02-30T16:00:00Z', '2026-13-01T16:00:00Z', '2026-12-16T25:00:00Z']) {
    assert.throws(() => parseReleaseAt(bad, 'x'), /not a real date and time/);
  }
});

test('a create with releaseAt is unlisted, and refuses any other visibility', () => {
  const releaseAt = '2099-01-05T16:00:00Z';
  const { study: planned, lines } = checkCreate(createSpec({ visibility: undefined, releaseAt }));
  assert.equal(planned.visibility, 'unlisted');
  assert.match(lines[0], /\(unlisted, turns public 2099-01-05T16:00:00\.000Z\)/);
  assert.match(describeStudy(planned), /unlisted, turns public 2099-01-05T16:00:00/);
  for (const visibility of ['public', 'private'] as const) {
    assert.throws(
      () => checkCreate(createSpec({ visibility, releaseAt })),
      /releaseAt needs visibility "unlisted"/,
    );
  }
  assert.throws(
    () => checkCreate(createSpec({ visibility: 'unlisted', releaseAt: '2099-01-05T16:00:00' })),
    /create: releaseAt .* ISO timestamp with a zone/,
  );
  // Without one, the default stays private.
  assert.equal(checkCreate(createSpec({ visibility: undefined })).study.visibility, 'private');
});

test('a study op schedules, moves and clears a release, and the dry run says so', () => {
  const unlisted = { ...study(), visibility: 'unlisted' as const };
  const releaseAt = '2099-01-05T16:00:00Z';
  assert.deepEqual(checkPlan(unlisted, plan([{ op: 'study', releaseAt }])), [
    'study release: 2099-01-05T16:00:00.000Z',
  ]);
  assert.throws(
    () => checkPlan(study(), plan([{ op: 'study', releaseAt }])),
    /op 1: releaseAt needs an unlisted study and this one is public/,
  );
  assert.throws(
    () => checkPlan(unlisted, plan([{ op: 'study', visibility: 'private', releaseAt }])),
    /this one is private/,
  );
  // Later ops see what earlier ones left; a visibility alone clears the release.
  assert.deepEqual(
    checkPlan(
      study(),
      plan([
        { op: 'study', visibility: 'unlisted', releaseAt },
        { op: 'study', releaseAt: '2099-01-07T16:00:00Z' },
        { op: 'study', visibility: 'public' },
      ]),
    ),
    [
      'study visibility: public -> unlisted',
      'study release: 2099-01-05T16:00:00.000Z',
      'study release: 2099-01-07T16:00:00.000Z (was 2099-01-05T16:00:00.000Z)',
      'study visibility: unlisted -> public',
      'study release cleared (was 2099-01-07T16:00:00.000Z): now public',
    ],
  );
  // Clearing a release that has passed hides the study again.
  const released = { ...study(), releaseAt: new Date('2026-01-05T16:00:00Z') };
  assert.deepEqual(checkPlan(released, plan([{ op: 'study', releaseAt: null }])), [
    'study release cleared (was 2026-01-05T16:00:00.000Z): now unlisted',
  ]);
  assert.match(
    checkPlan(unlisted, plan([{ op: 'study', releaseAt: '2026-01-05T16:00:00Z' }]))[0]!,
    /already past: public at once/,
  );
});
