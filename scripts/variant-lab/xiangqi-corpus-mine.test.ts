import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyStandardXiangqiMove,
  createInitialXiangqiState,
  detectXiangqiBlunderCandidates,
  makeXiangqiPuzzleInitial,
  proveXiangqiMateAgainstEveryDefence,
  standardXiangqiEngineFen,
  type XiangqiMove,
  type XiangqiPuzzle,
  xiangqiUciScoreToCp,
} from '../../packages/game/src/index.ts';
import {
  cacheableVerdict,
  DPXQ_RESERVE_MINING_PROFILE,
  DPXQ_RESERVE_MINING_PROFILE_V2,
  DPXQ_RESERVE_MINING_PROFILE_V3,
  DPXQ_RESERVE_MINING_PROFILE_V4,
  DPXQ_RESERVE_MINING_PROFILE_V5,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4,
  DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5,
  longestMatePerLine,
  runXiangqiCorpusMining,
  scanXiangqiCorpusGame,
  toXiangqiPositionOnlyPuzzle,
  type XiangqiCorpusEvidenceRecord,
  XiangqiCorpusEvidenceStore,
  XiangqiCorpusResultStore,
  XiangqiCorpusVerifyCache,
  xiangqiBroadcastBoardIndex,
  xiangqiCorpusBoardEvidenceKey,
  xiangqiCorpusCandidates,
  xiangqiCorpusGatedLine,
  xiangqiCorpusMinerOptions,
  xiangqiCorpusProfileFor,
  xiangqiCorpusProfileHash,
  xiangqiCorpusRederivableFrom,
  xiangqiCorpusShard,
  xiangqiCorpusVerifyPolicyHash,
} from './xiangqi-corpus-mine.ts';
import type { XiangqiScoredLine } from './xiangqi-pikafish-uci.ts';
import {
  buildDefenceProvedLine,
  buildGatedLine,
  buildNodeBoundedDefenceProvedLine,
  buildV5DefenceProvedLine,
  type GatedLineResult,
  loadDpxqJsonlGames,
  type MinedPuzzleRecord,
  parseRungs,
  readDpxqLocalGame,
  replayXiangqiMinerGame,
  type XiangqiGatedLineBuilder,
  type XiangqiPuzzleMinerGame,
} from './xiangqi-puzzle-miner.ts';
import { pikafishXiangqiMateOracle } from './xiangqi-puzzle-verification.ts';

const profile = DPXQ_RESERVE_MINING_PROFILE;

test('the DPXQ Reserve mining profile is frozen and its hash is pinned (#1251)', () => {
  // Changing any setting needs a new profile id, never an edit to this one.
  assert.equal(profile.id, 'dpxq-reserve-2026-11-v1');
  assert.equal(
    xiangqiCorpusProfileHash(profile),
    'a38fe359d7b500c1af8a1590f6489eda52d15b8412d4fd37eea1799db8e6a538',
  );
  assert.throws(() => {
    (profile.candidate as { swingCp: number }).swingCp = 100;
  }, TypeError);
  assert.throws(() => {
    (profile.verification as unknown as { baselineNodes: number[] }).baselineNodes.push(1);
  }, TypeError);
});

test('the v2 profiles admit long mates under new ids and pins; v1 is untouched (#1254)', () => {
  const reserve2 = DPXQ_RESERVE_MINING_PROFILE_V2;
  const site2 = DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2;
  assert.equal(reserve2.id, 'dpxq-reserve-2026-11-v2');
  assert.equal(site2.id, 'dpxq-site-analysis-2026-11-v2');
  assert.equal(
    xiangqiCorpusProfileHash(reserve2),
    '36345c746f3efbcd6f7d04961520b8c6111cb568dbb5bae13260feb181ec6f04',
  );
  assert.equal(
    xiangqiCorpusProfileHash(site2),
    'c8b9e2c68d893395c048c16b6ea299585dbc2bc3f8d40c0e4253820039f06b12',
  );
  // A new verify policy: no v1 verdict is read under v2, and the two v2
  // profiles share one cache as the v1 pair does.
  assert.equal(xiangqiCorpusVerifyPolicyHash(reserve2), '97b7233c1b02fcdf');
  assert.equal(xiangqiCorpusVerifyPolicyHash(site2), '97b7233c1b02fcdf');
  assert.equal(xiangqiCorpusVerifyPolicyHash(profile), '4fa89ddd860ba987');
  assert.equal(
    xiangqiCorpusProfileHash(DPXQ_SITE_ANALYSIS_MINING_PROFILE),
    'bf5c9e38ae8f220c67703d5c649d4b175a5583e109287f2b569d75511d438976',
  );
  // Only the solution, verification and admission change; the scan is v1's.
  assert.deepEqual(reserve2.scan, profile.scan);
  assert.deepEqual(reserve2.candidate, profile.candidate);
  assert.equal(reserve2.solution.maxSolutionPlies, 29);
  assert.equal(reserve2.solution.maxAdvantageSolutionPlies, 7);
  assert.equal(reserve2.verification.version, 'cc0-25m-mate-key-100m-defence-proof-goal-rule-v4');
  assert.equal(reserve2.admission.admissionVersion, 'admission-v2-long-mates');
  assert.throws(() => {
    (reserve2.solution as { maxSolutionPlies: number }).maxSolutionPlies = 7;
  }, TypeError);
  // The builder follows the profile.
  assert.equal(xiangqiCorpusGatedLine(reserve2), buildDefenceProvedLine);
  assert.equal(xiangqiCorpusGatedLine(site2), buildDefenceProvedLine);
  assert.equal(xiangqiCorpusGatedLine(profile), buildGatedLine);
  assert.equal(xiangqiCorpusProfileFor('v2', false), reserve2);
  assert.equal(xiangqiCorpusProfileFor('v2', true), site2);
  assert.equal(xiangqiCorpusProfileFor('v1', false), profile);
  assert.throws(() => xiangqiCorpusProfileFor('v6', false), /Unknown profile/);
});

test('the v3 profiles bound every kernel mate proof by nodes, under new ids and pins (#1310)', () => {
  const reserve2 = DPXQ_RESERVE_MINING_PROFILE_V2;
  const reserve3 = DPXQ_RESERVE_MINING_PROFILE_V3;
  const site3 = DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3;
  assert.equal(reserve3.id, 'dpxq-reserve-2026-11-v3');
  assert.equal(site3.id, 'dpxq-site-analysis-2026-11-v3');
  assert.equal(
    xiangqiCorpusProfileHash(reserve3),
    'd231d8b73174f897d81ab5dd266f872b74b2c61534ebee31b0f3712e415bcfe6',
  );
  assert.equal(
    xiangqiCorpusProfileHash(site3),
    'befe54129755eb6aefd627f4a6539dc8b30b3b56e60bace528d86170af9dbc8e',
  );
  // Its own verify policy: no v1 or v2 verdict (a clock-bound one among them)
  // is read under v3, and the two v3 profiles share one cache.
  assert.equal(xiangqiCorpusVerifyPolicyHash(reserve3), '31df4605f52e56dd');
  assert.equal(xiangqiCorpusVerifyPolicyHash(site3), '31df4605f52e56dd');
  assert.notEqual(xiangqiCorpusVerifyPolicyHash(reserve3), xiangqiCorpusVerifyPolicyHash(reserve2));
  assert.notEqual(xiangqiCorpusVerifyPolicyHash(reserve3), xiangqiCorpusVerifyPolicyHash(profile));
  // Only the kernel budgets change: no clock, node caps at what the clock
  // reached on the Mac. Everything else is v2's.
  const { kernelProof, defenceProof, version, ...rest } = reserve3.verification;
  const { kernelProof: k2, defenceProof: d2, version: _v2, ...rest2 } = reserve2.verification;
  assert.deepEqual(rest, rest2);
  assert.equal(version, 'cc0-25m-mate-key-100m-defence-proof-goal-rule-v4-node-bounded');
  assert.deepEqual(kernelProof, {
    version: k2.version,
    maxMateIn: k2.maxMateIn,
    maxNodes: 120_000,
    maxTimeMs: null,
    retryMateIn: 3,
    retryMaxNodes: 1_200_000,
    retryMaxTimeMs: null,
  });
  assert.deepEqual(defenceProof, { ...d2, kernelLeafMaxTimeMs: null });
  for (const key of ['scan', 'candidate', 'solution', 'admission', 'networkSha256'] as const)
    assert.deepEqual(reserve3[key], reserve2[key]);
  assert.throws(() => {
    (reserve3.verification.kernelProof as { maxNodes: number }).maxNodes = 1;
  }, TypeError);
  assert.equal(xiangqiCorpusGatedLine(reserve3), buildNodeBoundedDefenceProvedLine);
  assert.equal(xiangqiCorpusGatedLine(site3), buildNodeBoundedDefenceProvedLine);
  assert.equal(xiangqiCorpusProfileFor('v3', false), reserve3);
  assert.equal(xiangqiCorpusProfileFor('v3', true), site3);
});

test('the v4 profiles end advantage lines at their material, under new ids and pins (2026-12-03)', () => {
  const reserve3 = DPXQ_RESERVE_MINING_PROFILE_V3;
  const reserve4 = DPXQ_RESERVE_MINING_PROFILE_V4;
  const site4 = DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4;
  assert.equal(reserve4.id, 'dpxq-reserve-2026-11-v4');
  assert.equal(site4.id, 'dpxq-site-analysis-2026-11-v4');
  assert.equal(
    xiangqiCorpusProfileHash(reserve4),
    'a9335a1e630aa8cc3cb6f2348b8d28ba5ce25ee822524e3706d11e7b7ae6a541',
  );
  assert.equal(
    xiangqiCorpusProfileHash(site4),
    'c66374f0e9966d31ba00e9869cd54ab79a618342e8050d6e51fcccf4d5754269',
  );
  // Its own verify policy, shared by the two v4 profiles: no v3 verdict is
  // read under v4.
  assert.equal(xiangqiCorpusVerifyPolicyHash(reserve4), 'fcf776485094c724');
  assert.equal(xiangqiCorpusVerifyPolicyHash(site4), 'fcf776485094c724');
  assert.notEqual(xiangqiCorpusVerifyPolicyHash(reserve4), xiangqiCorpusVerifyPolicyHash(reserve3));
  // Only the solution changes, by the material end; everything else is v3's.
  const { advantageEndsAtMaterial, ...solution } = reserve4.solution;
  assert.deepEqual(solution, reserve3.solution);
  assert.deepEqual(advantageEndsAtMaterial, { minMaterialShare: 0.6 });
  for (const key of ['scan', 'candidate', 'verification', 'admission', 'networkSha256'] as const)
    assert.deepEqual(reserve4[key], reserve3[key]);
  assert.deepEqual(xiangqiCorpusMinerOptions(reserve4).advantageEndsAtMaterial, {
    minMaterialShare: 0.6,
  });
  assert.equal(xiangqiCorpusMinerOptions(reserve3).advantageEndsAtMaterial, undefined);
  assert.equal(xiangqiCorpusGatedLine(reserve4), buildNodeBoundedDefenceProvedLine);
  assert.equal(xiangqiCorpusProfileFor('v4', false), reserve4);
  assert.equal(xiangqiCorpusProfileFor('v4', true), site4);
  // v3's (and v2's) stored scans and searches re-derive under v4.
  assert.equal(xiangqiCorpusRederivableFrom(reserve3.id, reserve4), true);
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_RESERVE_MINING_PROFILE_V2.id, reserve4), true);
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3.id, site4), true);
  assert.equal(
    xiangqiCorpusRederivableFrom(DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3.id, reserve4),
    false,
  );
});

test('the v5 profiles drop the automatic 100M search on a mating key, under new ids and pins (2026-12-04)', () => {
  const reserve4 = DPXQ_RESERVE_MINING_PROFILE_V4;
  const reserve5 = DPXQ_RESERVE_MINING_PROFILE_V5;
  const site5 = DPXQ_SITE_ANALYSIS_MINING_PROFILE_V5;
  assert.equal(reserve5.id, 'dpxq-reserve-2026-11-v5');
  assert.equal(site5.id, 'dpxq-site-analysis-2026-11-v5');
  assert.equal(
    xiangqiCorpusProfileHash(reserve5),
    '66fd8f4a0e1d1931397b001af0da9bc7f142a080a1adacd3a77a051864fb56f9',
  );
  assert.equal(
    xiangqiCorpusProfileHash(site5),
    '0fa3ff9df193bb12f8c7c0f4422e73fe5f2018ef7eb2e537a820f2bd6272a650',
  );
  assert.equal(xiangqiCorpusVerifyPolicyHash(reserve5), '58f1d315e0548d30');
  assert.equal(xiangqiCorpusVerifyPolicyHash(site5), xiangqiCorpusVerifyPolicyHash(reserve5));
  assert.notEqual(xiangqiCorpusVerifyPolicyHash(reserve5), xiangqiCorpusVerifyPolicyHash(reserve4));
  // Only the verification's version and its mate-key switch change.
  const { version, mateKeyEscalation, ...rest } = reserve5.verification;
  const { version: v4, mateKeyEscalation: m4, ...rest4 } = reserve4.verification;
  assert.equal(version, 'cc0-25m-defence-proof-goal-rule-v5-node-bounded');
  assert.equal(mateKeyEscalation, false);
  assert.equal(m4, true);
  assert.deepEqual(rest, rest4);
  for (const key of ['scan', 'candidate', 'solution', 'admission', 'networkSha256'] as const)
    assert.deepEqual(reserve5[key], reserve4[key]);
  assert.equal(xiangqiCorpusGatedLine(reserve5), buildV5DefenceProvedLine);
  assert.equal(xiangqiCorpusGatedLine(site5), buildV5DefenceProvedLine);
  assert.equal(xiangqiCorpusProfileFor('v5', false), reserve5);
  assert.equal(xiangqiCorpusProfileFor('v5', true), site5);
  assert.equal(xiangqiCorpusRederivableFrom(reserve4.id, reserve5), true);
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_SITE_ANALYSIS_MINING_PROFILE_V4.id, site5), true);
});

test('a from-store run re-derives only across profiles that share their plies (#1310)', () => {
  const reserve3 = DPXQ_RESERVE_MINING_PROFILE_V3;
  const site3 = DPXQ_SITE_ANALYSIS_MINING_PROFILE_V3;
  // The same profile, and v2's Reserve and v1's Reserve runs: one scan, one candidate rule.
  assert.equal(xiangqiCorpusRederivableFrom(reserve3.id, reserve3), true);
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_RESERVE_MINING_PROFILE_V2.id, reserve3), true);
  assert.equal(xiangqiCorpusRederivableFrom(profile.id, reserve3), true);
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2.id, site3), true);
  // Another source of plies, or an unknown id, is refused.
  assert.equal(
    xiangqiCorpusRederivableFrom(DPXQ_SITE_ANALYSIS_MINING_PROFILE_V2.id, reserve3),
    false,
  );
  assert.equal(xiangqiCorpusRederivableFrom(DPXQ_RESERVE_MINING_PROFILE_V2.id, site3), false);
  assert.equal(xiangqiCorpusRederivableFrom('dpxq-reserve-2026-11-v9', reserve3), false);
  assert.equal(xiangqiCorpusRederivableFrom('', reserve3), false);
});

test('a defence proof cut off by its clock or the run budget is not cached as a verdict', () => {
  const reject = (reason: string) => ({ ok: false, reason, evals: 1 }) as GatedLineResult;
  assert.equal(cacheableVerdict(reject('defence-time-cap')), false);
  assert.equal(cacheableVerdict(reject('defence-run-budget')), false);
  assert.equal(cacheableVerdict(reject('engine timed out')), false);
  // A proof that found an escaping defence is a verdict on the position.
  assert.equal(cacheableVerdict(reject('defence-escapes')), true);
  assert.equal(cacheableVerdict(reject('defence-oracle-cap')), true);
  assert.equal(cacheableVerdict(reject('mate-not-unique')), true);
});

// 炮二平五 then 馬8進7, in DhtmlXQ digits (h3->e3 = 7747, h10->g8 = 7062).
const TWO_PLIES = '77477062';
const localRecord = (id: number, extra: Record<string, unknown> = {}) => ({
  scope: 'local-only',
  moveFormat: 'dhtmlxq',
  source: 'dpxq',
  id,
  start: 'standard',
  moves: TWO_PLIES,
  standardStart: true,
  fullGame: true,
  event: 'Fixture Cup',
  red: 'Team A Red Player',
  black: 'Team B Black Player',
  date: '2001-02-03',
  result: '红胜',
  sourceUrl: `http://www.dpxq.com/hldcg/search/view_m_${id}.html`,
  contentHash: `hash-${id}`,
  ...extra,
});
const classification = (id: number, rung: number, uses: Record<string, boolean> = {}) => ({
  source: 'dpxq',
  id,
  set: 'reserve',
  rung,
  uses: { localMining: true, puzzlePosition: true, ...uses },
});

test('jsonl games load only when classified for local mining and a puzzle position, in rung', () => {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-jsonl-'));
  const games = join(dir, 'local-games.jsonl');
  const classes = join(dir, 'game-classifications.jsonl');
  writeFileSync(
    games,
    [
      localRecord(3),
      localRecord(1),
      localRecord(2), // no puzzle use
      localRecord(4), // rung 9
      localRecord(5, { start: 'custom' }),
      localRecord(6, { moves: 'zz' }),
      localRecord(7), // no classification line at all
      localRecord(8, { scope: 'public' }),
    ]
      .map((r) => JSON.stringify(r))
      .concat(['{"id": 9, truncated'])
      .join('\n'),
  );
  writeFileSync(
    classes,
    [
      classification(1, 1),
      classification(2, 2, { puzzlePosition: false }),
      classification(3, 3),
      classification(4, 9),
      classification(5, 1),
      classification(6, 1),
      classification(8, 1),
      classification(9, 1),
    ]
      .map((r) => JSON.stringify(r))
      .join('\n'),
  );
  const load = loadDpxqJsonlGames(
    { gamesFile: games, classificationFile: classes, rungs: parseRungs('1-3') },
    { plyMin: 2, seed: 0, offset: 0, limit: 0 },
  );
  assert.deepEqual(
    load.games.map((g) => g.id),
    ['dpxq-1', 'dpxq-3'],
  );
  assert.deepEqual(load.skipped, {
    'not-cleared-for-puzzles': 2,
    'outside-rungs': 1,
    'custom-start': 1,
    'unreadable-moves': 1,
    'malformed-record': 2,
  });
  const game = load.games[0] as XiangqiPuzzleMinerGame;
  assert.equal(game.contentHash, 'hash-1');
  assert.deepEqual(game.moves, [
    { from: 'h3', to: 'e3' },
    { from: 'h10', to: 'g8' },
  ]);
  assert.deepEqual(game.meta, {
    event: 'Fixture Cup',
    playedOn: '2001-02-03',
    result: null,
    redName: 'Team A Red Player',
    blackName: 'Team B Black Player',
    sourceSlug: 'dpxq',
    sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_1.html',
    sourceGameId: 'view_m_1',
  });
  assert.deepEqual(readDpxqLocalGame({ ...localRecord(1), contentHash: 7 }), {
    skip: 'malformed-record',
  });
  assert.deepEqual([...parseRungs('1-3,5')], [1, 2, 3, 5]);
  assert.throws(() => parseRungs('3-1'), /Invalid rung range/);
});

// A short game with scores per ply (side to move), red and black to move.
const MOVES: XiangqiMove[] = [
  { from: 'h3', to: 'e3' },
  { from: 'h10', to: 'g8' },
  { from: 'h1', to: 'g3' },
  { from: 'i10', to: 'h10' },
  { from: 'i1', to: 'h1' },
  { from: 'b10', to: 'c8' },
];
const game = (id = 'dpxq-11', hash = 'h-11'): XiangqiPuzzleMinerGame => ({
  id,
  contentHash: hash,
  moves: MOVES,
  meta: {
    event: 'Fixture Cup',
    redName: 'Red Player',
    blackName: 'Black Player',
    sourceSlug: 'dpxq',
    sourceGameId: 'view_m_11',
  },
});
const SCORES = [
  { cp: 10, mate: null },
  { cp: -20, mate: null },
  { cp: 30, mate: null },
  { cp: 300, mate: null },
  { cp: null, mate: 3 },
  { cp: 15, mate: null },
  { cp: null, mate: -2 },
];

function fakeEngine() {
  const calls = { analyzeMoves: 0, analyzeFen: 0 };
  return {
    calls,
    engine: {
      newGame: async () => {},
      analyzeMoves: async (moves: readonly string[]): Promise<XiangqiScoredLine[]> => {
        calls.analyzeMoves += 1;
        return [
          { rank: 1, score: SCORES[moves.length]!, pvUci: ['a0a1'] },
          { rank: 2, score: { cp: 0, mate: null }, pvUci: ['b0b1'] },
        ];
      },
      analyzeFen: async (): Promise<XiangqiScoredLine[]> => {
        calls.analyzeFen += 1;
        return [];
      },
    },
  };
}

const identity = { source: 'dpxq', engineId: 'pikafish-test', budget: 'scan-test' };

test('stored scans are Red-POV and give back exactly the live scan candidates', async () => {
  const { engine } = fakeEngine();
  const record = await scanXiangqiCorpusGame(engine, game(), profile, identity);
  assert.equal(record.plies.length, MOVES.length + 1);
  // Black to move at ply 1: side-to-move -20 is Red +20; a black mate flips sign.
  assert.deepEqual(
    record.plies.slice(0, 2).map((p) => [p.cp, p.mate]),
    [
      [10, null],
      [20, null],
    ],
  );
  assert.deepEqual(record.plies[4], {
    ply: 4,
    cp: null,
    mate: 3,
    best: 'a0a1',
    second: { move: 'b0b1', cp: 0, mate: null },
  });
  assert.deepEqual([record.plies[5]?.cp, record.plies[6]?.mate], [-15, -2]);

  const { states } = replayXiangqiMinerGame(game());
  const testProfile = { ...profile, candidate: { ...profile.candidate, minPly: 1 } };
  const live = SCORES.map((s, i) => (i < 1 ? null : xiangqiUciScoreToCp(s)));
  const expected = detectXiangqiBlunderCandidates(live, MOVES.length, testProfile.candidate);
  assert.ok(expected.length > 0, 'fixture must produce a candidate');
  assert.deepEqual(xiangqiCorpusCandidates(record, states, testProfile), expected);
  // Same input, same output: candidates need no engine.
  assert.deepEqual(xiangqiCorpusCandidates(record, states, testProfile), expected);
  // A stored scan that does not match the replay is refused, not misread.
  assert.throws(
    () => xiangqiCorpusCandidates({ ...record, positions: 3 }, states, testProfile),
    /replays to/,
  );
});

test('the result store never overwrites, survives a torn line and is keyed by engine and budget', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-store-'));
  const { engine } = fakeEngine();
  const store = new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test', 'w1');
  const record = await scanXiangqiCorpusGame(engine, game(), profile, identity);
  store.put(record);
  assert.throws(() => store.put(record), /never overwritten/);
  assert.throws(
    () => store.put({ ...record, engineId: 'pikafish-other' }),
    /belongs to another store/,
  );
  // A crash mid-append leaves half a line.
  const [part] = readdirSync(store.dir);
  appendFileSync(join(store.dir, part as string), '{"v":1,"source":"dpxq","gameId":"dpxq-12"');

  const reopened = new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test', 'w2');
  assert.equal(reopened.size, 1);
  assert.equal(reopened.malformedLines, 1);
  assert.deepEqual(reopened.get('dpxq-11', 'h-11'), record);
  // An edited game (new hash) is a new key; another engine is another store.
  assert.equal(reopened.get('dpxq-11', 'h-changed'), undefined);
  assert.equal(new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-other', 'scan-test').size, 0);
  assert.equal(new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-x').size, 0);
});

test('the verify cache reuses verdicts by position and never caches an engine failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-verify-'));
  const { states } = replayXiangqiMinerGame(game());
  const results: GatedLineResult[] = [
    { ok: false, reason: 'near-tie', evals: 4 },
    { ok: false, reason: 'pikafish request timed out: go nodes 25000000', evals: 1 },
    { ok: false, reason: 'near-tie', evals: 4 },
  ];
  let calls = 0;
  const gate = async () => results[calls++] as GatedLineResult;
  const cache = new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-a', 'w1');
  const wrapped = cache.wrap(gate);
  const engine = fakeEngine().engine;
  const opts = {} as never;
  const s2 = states[2] as (typeof states)[number];
  const s3 = states[3] as (typeof states)[number];
  const reason = (r: GatedLineResult) => (r.ok ? null : r.reason);
  assert.equal(reason(await wrapped(engine, s2, opts)), 'near-tie');
  assert.deepEqual(await wrapped(engine, s2, opts), { ok: false, reason: 'near-tie', evals: 0 });
  assert.match(String(reason(await wrapped(engine, s3, opts))), /timed out/);
  assert.equal(reason(await wrapped(engine, s3, opts)), 'near-tie');
  assert.equal(calls, 3);
  assert.deepEqual([cache.hits, cache.misses], [1, 3]);
  // The same board reached by another game, with another history, is the same key.
  const sameBoard = { ...s2, moveNumber: 40, progressClock: 9 };
  assert.equal(XiangqiCorpusVerifyCache.key(sameBoard), XiangqiCorpusVerifyCache.key(s2));
  // Persisted across runs, and scoped by policy.
  const again = new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-a', 'w2');
  assert.equal(again.size, 2);
  assert.equal(new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-b').size, 0);
});

test('a second run resumes from stored scans and runs no scan search', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-run-'));
  const games = [game('dpxq-11', 'h-11'), game('dpxq-12', 'h-12')];
  const run = async () => {
    const fake = fakeEngine();
    const result = await runXiangqiCorpusMining({
      games,
      profile,
      store: new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test'),
      cache: new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-a'),
      concurrency: 2,
      createEngine: async () => fake.engine,
    });
    return { result, calls: fake.calls };
  };
  const first = await run();
  assert.equal(first.result.metrics.scansRun, 2);
  assert.equal(first.result.metrics.scansStoredBefore, 0);
  assert.equal(first.calls.analyzeMoves, 2 * (MOVES.length + 1));
  const second = await run();
  assert.equal(second.result.metrics.scansStoredBefore, 2);
  assert.equal(second.result.metrics.scansRun, 0);
  assert.equal(second.result.metrics.scansReused, 2);
  assert.equal(second.calls.analyzeMoves, 0);
  assert.equal(second.result.metrics.gamesFailed, 0);
  // A from-store re-derivation over the same store scans nothing and calls no engine.
  const fromStore = fakeEngine();
  const rederived = await runXiangqiCorpusMining({
    games,
    profile,
    store: new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test'),
    cache: new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-a'),
    concurrency: 1,
    createEngine: async () => fromStore.engine,
    fromStore: true,
  });
  assert.equal(rederived.metrics.scansReused, 2);
  assert.deepEqual(fromStore.calls, { analyzeMoves: 0, analyzeFen: 0 });
  // Planted: a game with no stored scan fails the from-store run, and the store gains nothing.
  const storedBefore = readdirSync(root, { recursive: true }).length;
  await assert.rejects(
    runXiangqiCorpusMining({
      games: [...games, game('dpxq-13', 'h-13')],
      profile,
      store: new XiangqiCorpusResultStore(root, 'dpxq', 'pikafish-test', 'scan-test'),
      cache: new XiangqiCorpusVerifyCache(root, 'pikafish-test', 'policy-a'),
      concurrency: 1,
      createEngine: async () => fromStore.engine,
      fromStore: true,
    }),
    /from-store run is incomplete: 1 games failed/,
  );
  assert.equal(readdirSync(root, { recursive: true }).length, storedBefore);
  assert.deepEqual(fromStore.calls, { analyzeMoves: 0, analyzeFen: 0 });
  // Shards partition the games.
  const ids = Array.from({ length: 50 }, (_, i) => `dpxq-${i}`);
  const shards = [0, 1, 2].map((s) => ids.filter((id) => xiangqiCorpusShard(id, 3) === s));
  assert.equal(shards.flat().length, 50);
  assert.equal(new Set(shards.flat()).size, 50);
});

// ── Verify evidence (#1310) ─────────────────────────────────────────────────

/** A deterministic engine: its answer is a function of the position and the
 * request, like a cleared-hash Pikafish search. It counts every search. */
function searchingEngine(hashMb = 64) {
  const searches: string[] = [];
  const engine = {
    hashMb,
    lastSearch: undefined as
      | { limits: object; multipv: number; elapsedMs: number; rawInfo: string[] }
      | undefined,
    newGame: async () => {},
    analyzeMoves: async (moves: readonly string[]): Promise<XiangqiScoredLine[]> => [
      { rank: 1, score: SCORES[moves.length]!, pvUci: ['a0a1'] },
      { rank: 2, score: { cp: 0, mate: null }, pvUci: ['b0b1'] },
    ],
    analyzeFen: async (
      fen: string,
      limits: { nodes?: number; movetimeMs?: number },
      multipv: number,
    ): Promise<XiangqiScoredLine[]> => {
      searches.push(`${fen}|${limits.nodes}|${multipv}`);
      const h = Number.parseInt(sha(`${fen}|${limits.nodes}|${multipv}`).slice(0, 6), 16);
      const lines = Array.from({ length: multipv }, (_, i) => ({
        rank: i + 1,
        score: { cp: (h % 600) - 100 * i, mate: null },
        pvUci: ['h2e2'],
        depth: 10 + i,
      }));
      engine.lastSearch = {
        limits,
        multipv,
        elapsedMs: 7,
        rawInfo: [`info depth 10 nodes ${limits.nodes} score cp 1`, 'bestmove h2e2'],
      };
      return lines;
    },
  };
  return { engine, searches };
}
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** A policy: two searches of the position (and a third, deeper one where
 * `deeper` says), then a verdict from the deepest best score and `minCp`. */
function testPolicy(
  minCp: number,
  deeper: (fen: string) => boolean = () => false,
): XiangqiGatedLineBuilder {
  return async (engine, state) => {
    const fen = standardXiangqiEngineFen(state);
    await engine.newGame();
    await engine.analyzeFen(fen, { nodes: 1_000 }, 2);
    await engine.newGame();
    let lines = await engine.analyzeFen(fen, { nodes: 5_000 }, 2);
    if (deeper(fen)) {
      await engine.newGame();
      lines = await engine.analyzeFen(fen, { nodes: 20_000 }, 2);
    }
    const cp = lines[0]?.score.cp ?? 0;
    return {
      ok: false,
      reason: cp >= minCp ? `over-${minCp}:${cp}` : `under-${minCp}:${cp}`,
      evals: 2,
    };
  };
}

const evidenceGames = () => [
  game('dpxq-21', 'h-21'),
  game('dpxq-22', 'h-22'),
  game('dpxq-23', 'h-23'),
];

async function evidenceRun(
  root: string,
  policy: string,
  gatedLine: XiangqiGatedLineBuilder,
  engineId = 'pikafish-test',
  extra: { fromStore?: boolean; evidence?: boolean } = {},
) {
  const fake = searchingEngine();
  const reasons: string[] = [];
  const evidence =
    extra.evidence === false ? undefined : new XiangqiCorpusEvidenceStore(root, engineId, 64, 'w');
  const result = await runXiangqiCorpusMining({
    games: evidenceGames(),
    profile: { ...profile, candidate: { ...profile.candidate, minPly: 1 } },
    store: new XiangqiCorpusResultStore(root, 'dpxq', engineId, 'scan-test'),
    cache: new XiangqiCorpusVerifyCache(root, engineId, policy),
    ...(evidence ? { evidence } : {}),
    gatedLine,
    concurrency: 1,
    createEngine: async () => fake.engine,
    onJudgment: (j) => reasons.push(`${j.gameId}@${j.postBlunderPly}:${j.reason}`),
    ...(extra.fromStore ? { fromStore: true } : {}),
  });
  return { result, searches: fake.searches, reasons, evidence };
}

test('a changed admission threshold re-derives every verdict from evidence with no engine search (#1310)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-'));
  const first = await evidenceRun(root, 'policy-100', testPolicy(100));
  assert.ok(first.result.metrics.candidates > 0);
  assert.ok(first.searches.length > 0);
  assert.equal(first.result.metrics.evidenceSearchesRun, first.searches.length);
  // A new threshold is a new policy hash: its verdict cache starts empty, so
  // its only hits are repeats within the run, as in the first run.
  const second = await evidenceRun(root, 'policy-300', testPolicy(300));
  assert.equal(second.result.metrics.verifyCacheHits, first.result.metrics.verifyCacheHits);
  assert.ok(second.result.metrics.verifyCacheMisses > 0);
  assert.equal(second.searches.length, 0);
  assert.equal(second.result.metrics.evidenceHits, first.searches.length);
  assert.equal(second.result.metrics.evidenceSearchesRun, 0);
  // The verdicts are the ones the engine alone gives under the new policy.
  const fresh = await evidenceRun(
    mkdtempSync(join(tmpdir(), 'corpus-evidence-fresh-')),
    'policy-300',
    testPolicy(300),
    'pikafish-test',
    { evidence: false },
  );
  assert.deepEqual(second.reasons, fresh.reasons);
  assert.notDeepEqual(second.reasons, first.reasons);
  // A from-store re-derivation under a third threshold also searches nothing and writes nothing.
  const files = readdirSync(root, { recursive: true }).length;
  const rederived = await evidenceRun(root, 'policy-200', testPolicy(200), 'pikafish-test', {
    fromStore: true,
  });
  assert.equal(rederived.searches.length, 0);
  assert.equal(rederived.result.metrics.evidenceMissing, 0);
  assert.equal(readdirSync(root, { recursive: true }).length, files);
});

test('a policy with one deeper search on a subset runs only those searches (#1310)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-deeper-'));
  const first = await evidenceRun(root, 'policy-100', testPolicy(100));
  const positions = [...new Set(first.searches.map((s) => s.split('|')[0] as string))];
  assert.ok(positions.length >= 2);
  const subset = new Set(positions.slice(0, 1));
  const deeper = await evidenceRun(
    root,
    'policy-100-deep',
    testPolicy(100, (fen) => subset.has(fen)),
  );
  assert.deepEqual(
    deeper.searches,
    [...subset].map((fen) => `${fen}|20000|2`),
  );
  // A from-store run of a policy that needs a search never made fails, and writes nothing.
  const files = readdirSync(root, { recursive: true }).length;
  await assert.rejects(
    evidenceRun(
      root,
      'policy-100-deeper-all',
      testPolicy(100, () => true),
      'pikafish-test',
      {
        fromStore: true,
      },
    ),
    /from-store run is incomplete: \d+ games failed, \d+ searches not in evidence/,
  );
  assert.equal(readdirSync(root, { recursive: true }).length, files);
});

test('planted: evidence from another engine, hash or history is refused, never reused (#1310)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-planted-'));
  const first = await evidenceRun(root, 'policy-100', testPolicy(100));
  const store = first.evidence as XiangqiCorpusEvidenceStore;
  const rows = readdirSync(store.dir)
    .flatMap((name) => readFileSync(join(store.dir, name), 'utf8').split('\n'))
    .filter(Boolean);
  assert.equal(rows.length, first.searches.length);
  const planted = (engineId: string, edit: (row: XiangqiCorpusEvidenceRecord) => object) => {
    const dir = join(root, 'evidence', engineId, 'h64-t1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'part-planted.jsonl'),
      rows.map((r) => JSON.stringify(edit(JSON.parse(r)))).join('\n'),
    );
  };
  // Another engine's rows copied verbatim into this engine's directory.
  planted('pikafish-other', (row) => row);
  // Rows relabelled as this engine without the key that engine would write.
  planted('pikafish-relabelled', (row) => ({ ...row, engineId: 'pikafish-relabelled' }));
  for (const engineId of ['pikafish-other', 'pikafish-relabelled']) {
    const other = new XiangqiCorpusEvidenceStore(root, engineId, 64);
    assert.equal(other.refusedRows, rows.length);
    assert.equal(other.size, 0);
    // The other engine's run searches everything again (it fails if a row is reused).
    const scans = join(root, 'engine-results', 'dpxq', 'pikafish-test', 'scan-test');
    const scanDir = join(root, 'engine-results', 'dpxq', engineId, 'scan-test');
    mkdirSync(scanDir, { recursive: true });
    for (const name of readdirSync(scans))
      writeFileSync(
        join(scanDir, name),
        readFileSync(join(scans, name), 'utf8').replaceAll('"pikafish-test"', `"${engineId}"`),
      );
    const run = await evidenceRun(root, 'policy-100', testPolicy(100), engineId);
    assert.equal(run.searches.length, first.searches.length);
    assert.equal(run.result.metrics.evidenceHits, 0);
  }
  // Another history of the same board: a different no-progress clock is
  // another position command, so another key.
  const fen = (first.searches[0] as string).split('|')[0] as string;
  const parts = fen.split(' ');
  const otherHistory = [...parts.slice(0, 4), '9', '40'].join(' ');
  assert.notEqual(otherHistory, fen);
  const fake = searchingEngine();
  const wrapped = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64).engine(fake.engine);
  await wrapped.newGame();
  await wrapped.analyzeFen(fen, { nodes: 1_000 }, 2);
  assert.equal(fake.searches.length, 0);
  await wrapped.newGame();
  await wrapped.analyzeFen(otherHistory, { nodes: 1_000 }, 2);
  assert.deepEqual(fake.searches, [`${otherHistory}|1000|2`]);
  // A row whose position was edited to the other history keeps its old key: refused.
  planted('pikafish-history', (row) => ({
    ...row,
    engineId: 'pikafish-history',
    request: { ...row.request, position: `position fen ${otherHistory}` },
  }));
  assert.equal(new XiangqiCorpusEvidenceStore(root, 'pikafish-history', 64).size, 0);
  // Evidence for a 64 MB hash is not gathered on a 16 MB engine.
  assert.throws(
    () =>
      new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64).engine(searchingEngine(16).engine),
    /64 MB hash cannot come from a 16 MB engine/,
  );
});

test('a board searched at one move number answers it at another, never at another no-progress clock (#1310)', async () => {
  // The 12-03 re-mine: dpxq-45437 reached one board at moves 69 and 71. The
  // verdict cache, keyed on the history-free board, answered 71 from 69, so
  // only 69's searches were recorded and the v4 replay found 71's missing.
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-move-number-'));
  const fen = (clock: number, move: number) =>
    `3k5/5P3/3a5/9/3r5/9/9/4B4/1R2K4/2B6 w - - ${clock} ${move}`;
  const fake = searchingEngine();
  const writer = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'w1').engine(
    fake.engine,
  );
  await writer.newGame();
  const lines = await writer.analyzeFen(fen(0, 69), { nodes: 5_000, movetimeMs: 30_000 }, 3);
  const store = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'w2');
  const replay = store.engine(searchingEngine().engine, { readOnly: true });
  await replay.newGame();
  assert.deepEqual(
    await replay.analyzeFen(fen(0, 71), { nodes: 5_000, movetimeMs: 30_000 }, 3),
    lines,
  );
  assert.equal(store.hits, 1);
  assert.equal(store.moveNumberHits, 1);
  // The no-progress clock changes what the engine may claim, so it stays in the key.
  await replay.newGame();
  await assert.rejects(
    replay.analyzeFen(fen(7, 71), { nodes: 5_000, movetimeMs: 30_000 }, 3),
    /evidence missing/,
  );
  // So do the search budget and a move list.
  await replay.newGame();
  await assert.rejects(
    replay.analyzeFen(fen(0, 71), { nodes: 25_000, movetimeMs: 90_000 }, 3),
    /evidence missing/,
  );
  assert.equal(store.missing, 2);
  assert.equal(
    xiangqiCorpusBoardEvidenceKey('e', 64, {
      position: `position fen ${fen(0, 69)} moves b1b9`,
      go: 'go nodes 1',
      multipv: 1,
    }),
    null,
  );
});

test('the evidence store is append-only, survives a torn line and records only cleared-hash searches (#1310)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-store-'));
  const fen = standardXiangqiEngineFen(createInitialXiangqiState('k'));
  const fake = searchingEngine();
  const store = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'w1');
  const engine = store.engine(fake.engine, { gameId: 'dpxq-1' });
  await engine.newGame();
  const lines = await engine.analyzeFen(fen, { nodes: 1_000, movetimeMs: 9_000 }, 2);
  // The transcript the ladders read comes back on a hit as it was.
  const again = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'w2');
  const replay = again.engine(searchingEngine().engine);
  await replay.newGame();
  assert.deepEqual(await replay.analyzeFen(fen, { nodes: 1_000, movetimeMs: 9_000 }, 2), lines);
  assert.equal(replay.lastSearch?.elapsedMs, 7);
  assert.match(String(replay.lastSearch?.rawInfo[0]), /nodes 1000\b/);
  // A different request (MultiPV, nodes, movetime) is a different search.
  for (const [limits, multipv] of [
    [{ nodes: 1_000, movetimeMs: 9_000 }, 3],
    [{ nodes: 2_000, movetimeMs: 9_000 }, 2],
    [{ nodes: 1_000, movetimeMs: 8_000 }, 2],
  ] as const) {
    assert.equal(
      again.get({
        position: `position fen ${fen}`,
        go: `go nodes ${limits.nodes} movetime ${limits.movetimeMs}`,
        multipv,
      }),
      undefined,
    );
  }
  const record = again.get({
    position: `position fen ${fen}`,
    go: 'go nodes 1000 movetime 9000',
    multipv: 2,
  });
  assert.equal(record?.gameId, 'dpxq-1');
  assert.equal(record?.result.bestmove, 'h2e2');
  // Searching it again adds nothing; a torn last line is skipped.
  await engine.newGame();
  await engine.analyzeFen(fen, { nodes: 1_000, movetimeMs: 9_000 }, 2);
  assert.equal(fake.searches.length, 1);
  appendFileSync(join(store.dir, readdirSync(store.dir)[0] as string), '{"v":1,"key":"x');
  const torn = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'w3');
  assert.deepEqual([torn.size, torn.malformedLines, torn.refusedRows], [1, 1, 0]);
  // A search with no cleared hash first depends on what ran before: it goes
  // to the engine unrecorded, and a read-only store refuses it.
  await engine.analyzeFen(fen, { nodes: 3_000 }, 1);
  assert.deepEqual(
    [store.passthrough, new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64).size],
    [1, 1],
  );
  const readOnly = torn.engine(searchingEngine().engine, { readOnly: true });
  await assert.rejects(
    readOnly.analyzeFen(fen, { nodes: 1_000, movetimeMs: 9_000 }, 2),
    /evidence missing/,
  );
  await readOnly.newGame();
  await assert.rejects(readOnly.analyzeFen(fen, { nodes: 4_000 }, 2), /evidence missing/);
  // A missing search is never cached as a verdict.
  assert.equal(
    cacheableVerdict({ ok: false, reason: 'evidence missing: position fen x', evals: 0 }),
    false,
  );
});

// A mined record shaped as assembly returns it: game history, link, last move.
function minedRecord(): { record: MinedPuzzleRecord; game: XiangqiPuzzleMinerGame } {
  const moves: XiangqiMove[] = [
    { from: 'h3', to: 'h10' },
    { from: 'i10', to: 'h10' },
    { from: 'b3', to: 'b10' },
    { from: 'a7', to: 'a6' },
    { from: 'b10', to: 'd10' },
  ];
  let state = createInitialXiangqiState('dpxq-7');
  for (const move of moves.slice(0, 2)) state = applyStandardXiangqiMove(state, move);
  const id = 'xq-mined-dpxq-7-2';
  const puzzle = {
    id,
    variant: 'xiangqi',
    title: 'Red winning advantage',
    initial: { ...makeXiangqiPuzzleInitial(state, id), lastMove: { from: 'i10', to: 'h10' } },
    solution: moves.slice(2),
    goal: { type: 'winning-advantage', winner: 'red', centipawns: 1000 },
    themes: ['winning', 'winning-material'],
    sourceGame: { gameId: 'dpxq-7', ply: 2 },
  } as unknown as XiangqiPuzzle;
  return {
    record: {
      puzzle,
      gameId: 'dpxq-7',
      blunderPly: 1,
      swingCp: 900,
      verifyBestCp: 1000,
      verifySecondCp: 0,
    },
    game: {
      id: 'dpxq-7',
      moves,
      meta: {
        event: 'Fixture Cup',
        redName: 'Red Player',
        blackName: 'Black Player',
        sourceSlug: 'dpxq',
        sourceGameId: 'view_m_7',
      },
    },
  };
}

test('a mined Reserve puzzle becomes position-only with its credit, and planted gaps are refused', () => {
  const { record, game: source } = minedRecord();
  const puzzle = toXiangqiPositionOnlyPuzzle(record, source);
  assert.equal(puzzle.sourceGame, undefined);
  assert.equal(puzzle.initial.moveNumber, 1);
  assert.deepEqual(puzzle.initial.positionCounts, {});
  assert.deepEqual(puzzle.credit, {
    name: 'DPXQ',
    event: 'Fixture Cup',
    red: 'Red Player',
    black: 'Black Player',
    url: 'http://www.dpxq.com/hldcg/search/view_m_7.html',
  });
  assert.deepEqual(puzzle.setupMove, {
    from: 'i10',
    to: 'h10',
    captured: { color: 'red', role: 'cannon' },
  });
  const planted: [string, Partial<NonNullable<XiangqiPuzzleMinerGame['meta']>>, RegExp][] = [
    ['no red player', { redName: null }, /credit/],
    ['blank event', { event: '' }, /credit/],
    ['no archive id', { sourceGameId: null }, /credit/],
    ['foreign archive id', { sourceGameId: 'game-7' }, /credit/],
  ];
  for (const [label, meta, error] of planted) {
    assert.throws(
      () => toXiangqiPositionOnlyPuzzle(record, { ...source, meta: { ...source.meta, ...meta } }),
      error,
      label,
    );
  }
  // The setup move must come from the game the id names.
  assert.throws(
    () => toXiangqiPositionOnlyPuzzle(record, { ...source, moves: source.moves.slice(0, 1) }),
    /Missing local setup source/,
  );
});

test('a Reserve credit carries the year the archive dates the game, and only the year', () => {
  const { record, game: source } = minedRecord();
  const dated = (playedOn: string | null) =>
    toXiangqiPositionOnlyPuzzle(record, { ...source, meta: { ...source.meta, playedOn } }).credit;
  assert.equal(dated('1998-04-12')?.year, 1998);
  assert.equal(dated('1998')?.year, 1998);
  assert.equal(dated(null)?.year, undefined);
  assert.equal(dated('')?.year, undefined);
  assert.equal(dated('unknown')?.year, undefined);
  assert.equal(dated('19980412')?.year, undefined);
});

test('a game whose event is a broadcast here names its board, beside the archive link (#1251)', () => {
  const { record, game: source } = minedRecord();
  const url = 'http://www.dpxq.com/hldcg/search/view_m_7.html';
  const boards = xiangqiBroadcastBoardIndex([
    {
      ok: true,
      boards: [
        { id: 'fixture-cup-2019-fixture-cup-2019-r01-r01t01', sourceUrl: url },
        {
          id: 'fixture-cup-2019-fixture-cup-2019-r01-r01t02',
          sourceUrl: 'http://www.dpxq.com/hldcg/search/view_m_8.html',
          recordWithheld: true,
        },
      ],
    },
    { ok: false },
  ]);
  // A board published without its record links nothing; neither does a refused plan.
  assert.deepEqual([...boards], [[url, 'fixture-cup-2019-fixture-cup-2019-r01-r01t01']]);
  const linked = toXiangqiPositionOnlyPuzzle(record, source, boards);
  assert.deepEqual(linked.credit, {
    name: 'DPXQ',
    event: 'Fixture Cup',
    red: 'Red Player',
    black: 'Black Player',
    url,
    boardId: 'fixture-cup-2019-fixture-cup-2019-r01-r01t01',
  });
  // Another archive game in no broadcast keeps only the archive link.
  const other = toXiangqiPositionOnlyPuzzle(record, {
    ...source,
    meta: { ...source.meta, sourceGameId: 'view_m_9' },
  } as XiangqiPuzzleMinerGame);
  assert.equal(other.credit?.boardId, undefined);
  // Planted: one archive game on two boards is refused, not guessed.
  assert.throws(
    () =>
      xiangqiBroadcastBoardIndex([
        { ok: true, boards: [{ id: 'a-r01-r01t01', sourceUrl: url }] },
        { ok: true, boards: [{ id: 'b-r01-r01t01', sourceUrl: url }] },
      ]),
    /two broadcast boards/,
  );
});

// The three same-game pairs from the 2026-11-29 sample (dpxq-123581, 36418, 72522).
const mateRecord = (ply: number, plies: number, type = 'checkmate') =>
  ({
    gameId: 'g',
    blunderPly: ply,
    swingCp: 0,
    verifyBestCp: 0,
    verifySecondCp: null,
    puzzle: {
      id: `p-${ply}`,
      goal: { type },
      solution: Array.from({ length: plies }, () => 'a1a2'),
    },
  }) as unknown as Parameters<typeof longestMatePerLine>[0][number];

test('one mate puzzle per forced line: overlapping mates keep the longest (#1254)', () => {
  const ids = (rs: { puzzle: { id: string } }[]) => rs.map((r) => r.puzzle.id);
  // The same mate in 2 repeated two plies later, after the attacker slipped.
  assert.deepEqual(ids(longestMatePerLine([mateRecord(83, 3), mateRecord(85, 3)]).kept), ['p-83']);
  // A mate in 3 entered inside a mate in 8 that started four plies earlier.
  assert.deepEqual(ids(longestMatePerLine([mateRecord(55, 15), mateRecord(59, 5)]).kept), ['p-55']);
  // A mate in 2 twenty plies after a mate in 5 ended is its own chance.
  assert.deepEqual(ids(longestMatePerLine([mateRecord(53, 9), mateRecord(73, 3)]).kept), [
    'p-53',
    'p-73',
  ]);
  // Planted: the shorter mate comes first; the longer one that overlaps it wins.
  const late = longestMatePerLine([mateRecord(40, 3), mateRecord(41, 9)]);
  assert.deepEqual(ids(late.kept), ['p-41']);
  assert.deepEqual(ids(late.dropped), ['p-40']);
  // Advantage puzzles are never grouped, even when they overlap a mate.
  assert.deepEqual(
    ids(longestMatePerLine([mateRecord(10, 9), mateRecord(12, 5, 'winning-advantage')]).kept),
    ['p-10', 'p-12'],
  );
});

test('a defence proof cut off by its time cap stops at the same answer live and replayed from evidence (#1310)', async () => {
  // xq_7c2dbfde after 52 moves, i5-h7 mates in 6; the fixture holds the
  // witness's recorded move for every position the proof asks about.
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/long-mate-xq-7c2dbfde-52.json', import.meta.url), 'utf8'),
  ) as { moves: string[]; key: string; oracle: Record<string, string> };
  const square = (text: string): XiangqiMove => {
    const [from, to] = text.split('-') as [XiangqiMove['from'], XiangqiMove['to']];
    return { from, to };
  };
  let state = createInitialXiangqiState('xq-7c2dbfde');
  for (const move of fixture.moves) state = applyStandardXiangqiMove(state, square(move));
  state = makeXiangqiPuzzleInitial(state, 'xq-7c2dbfde-52');
  const key = square(fixture.key);
  // A live witness: each search takes real time and its transcript says how long.
  const searchMs = 40;
  const witness = {
    hashMb: 64,
    lastSearch: undefined as
      | { limits: object; multipv: number; elapsedMs: number; rawInfo: string[] }
      | undefined,
    newGame: async () => {},
    analyzeFen: async (fen: string, limits: object, multipv: number) => {
      const started = Date.now();
      await new Promise((resolve) => setTimeout(resolve, searchMs));
      const uci = fixture.oracle[fen];
      witness.lastSearch = {
        limits,
        multipv,
        elapsedMs: Date.now() - started,
        rawInfo: ['info depth 20 nodes 1000000 score mate 1', `bestmove ${uci ?? '(none)'}`],
      };
      return uci ? [{ rank: 1, score: { cp: null, mate: 1 }, pvUci: [uci], depth: 20 }] : [];
    },
  };
  // Four searches spend the cap, so the proof (222 searches to finish) stops.
  const limits = { maxTimeMs: 3.5 * searchMs };
  const root = mkdtempSync(join(tmpdir(), 'corpus-evidence-time-cap-'));
  const live = await proveXiangqiMateAgainstEveryDefence(
    state,
    key,
    6,
    pikafishXiangqiMateOracle(
      new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'live').engine(witness),
      standardXiangqiEngineFen,
    ),
    limits,
  );
  assert.equal(live.reason, 'time-cap');
  assert.ok(live.oracleCalls < 222);
  assert.ok(live.elapsedMs >= limits.maxTimeMs);

  // The replay reads evidence only, so its searches arrive in no time; they
  // are charged what they were recorded with and the cap falls at the same answer.
  const replayStore = new XiangqiCorpusEvidenceStore(root, 'pikafish-test', 64, 'replay');
  const noEngine = {
    hashMb: 64,
    newGame: async () => {},
    analyzeFen: async (): Promise<XiangqiScoredLine[]> => {
      throw new Error('a replay must not search');
    },
  };
  const started = performance.now();
  const replay = await proveXiangqiMateAgainstEveryDefence(
    state,
    key,
    6,
    pikafishXiangqiMateOracle(
      replayStore.engine(noEngine, { readOnly: true }),
      standardXiangqiEngineFen,
    ),
    limits,
  );
  assert.ok(performance.now() - started < live.oracleCalls * searchMs);
  assert.deepEqual(replay, live);
  assert.equal(replayStore.hits, live.oracleCalls);
  assert.equal(replayStore.missing, 0);
});
