// Build a local, interactive review from preserved evidence; never calls an engine or database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import type { XiangqiGameState } from '../packages/game/src/variants-xiangqi.ts';
import { standardXiangqiProgressClockLimit } from '../packages/game/src/variants-xiangqi-standard.ts';
import { chance, positionAt, type ReviewCase, type ReviewLine } from './puzzle-review/model.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const stableBoard = (board: Record<string, unknown>) =>
  JSON.stringify(Object.entries(board).sort(([a], [b]) => a.localeCompare(b)));
const anchors = [
  '48gHj',
  'KjiUr',
  'pPdSk',
  'Jvhes',
  '8nTmJ',
  'KslJf',
  'ZGi8g',
  'dRQjQ',
  'HCfFJ',
  'MHTdb',
  'eFH1h',
  'YAK1n',
  'zHNIm',
  'MleJ5',
  '1Je5x',
  'LvVTi',
  'iegpp',
  'EWMRF',
];

export function selectReviewSample(cases: ReviewCase[]) {
  const picked = new Set<string>();
  const last = (c: ReviewCase) =>
    c.positions.find((p) => p.solutionPly === (c.decision.firstProblemPly ?? 0))?.searches.at(-1)
      ?.lines ?? [];
  const groups: [string, number, (c: ReviewCase) => boolean][] = [
    ['Forced starting move', 4, (c) => c.decision.reason === 'no-choice-at-root'],
    [
      'Alternative mating routes',
      8,
      (c) =>
        c.decision.disposition === 'withhold-candidate' && c.decision.reason === 'mate-not-unique',
    ],
    [
      'Later mate-goal failure',
      6,
      (c) =>
        c.decision.disposition === 'withhold-candidate' && c.decision.reason === 'goal-incomplete',
    ],
    [
      'Below the winning-score floor',
      8,
      (c) =>
        c.decision.disposition === 'withhold-candidate' && c.decision.reason === 'best-not-winning',
    ],
    [
      'Several decisive wins',
      12,
      (c) => {
        const lines = last(c);
        const best = chance(lines[0]?.score),
          second = chance(lines[1]?.score);
        return (
          c.decision.disposition === 'withhold-candidate' &&
          c.decision.reason === 'insufficient-separation' &&
          best !== null &&
          second !== null &&
          second >= 0.85 &&
          best - second < 0.2
        );
      },
    ],
    [
      'Borderline separation',
      12,
      (c) =>
        c.decision.disposition === 'withhold-candidate' &&
        c.decision.reason === 'insufficient-separation',
    ],
    ['Shorter exercises', 5, (c) => c.decision.disposition === 'shorter-replacement'],
    ['Passing controls', 5, (c) => c.decision.disposition === 'keep'],
    ['Uncertain searches', 4, (c) => c.decision.disposition === 'needs-review'],
  ];
  for (const [name, size, predicate] of groups) {
    const pool = cases.filter((c) => !picked.has(c.id) && predicate(c));
    pool.sort((a, b) => {
      const ai = anchors.indexOf(a.code),
        bi = anchors.indexOf(b.code);
      if (ai >= 0 || bi >= 0) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
      return hash(`review-1110:${a.id}`).localeCompare(hash(`review-1110:${b.id}`));
    });
    assert.ok(pool.length >= size, `Insufficient sample group ${name}`);
    for (const c of pool.slice(0, size)) {
      c.sampleGroup = name;
      picked.add(c.id);
    }
  }
  return cases.filter((c) => picked.has(c.id)).map((c) => c.id);
}

type EngineProfile = Record<string, unknown>;
type Report = {
  entries: (Omit<ReviewCase, 'positions' | 'sampleGroup'> & {
    evidence: Omit<ReviewCase['positions'][number], 'source'>[];
  })[];
  engine: EngineProfile;
  snapshotSha256: string;
  executionId: string;
  policy: unknown;
  sourcePolicy: unknown;
  decisions: Record<string, number>;
};
type PilotLine = { rank: number; score: ReviewLine['score']; depth: number; tokens: string[] };
type Pilot = {
  summary: { profile: EngineProfile };
  cases: {
    id: string;
    positions: {
      error: string | null;
      complete: boolean;
      ply: number;
      state: XiangqiGameState;
      searches: { lines: PilotLine[] }[];
      forcedSearches: { forcedUci: string; lines: PilotLine[] }[];
    }[];
  }[];
};

export function attachPilotEvidence(cases: ReviewCase[], engine: EngineProfile, pilot?: Pilot) {
  if (pilot)
    for (const name of ['engineRef', 'patchSha256', 'networkSha256', 'binarySha256']) {
      assert.ok(
        typeof engine[name] === 'string' && engine[name],
        `Missing engine profile: ${name}`,
      );
      assert.equal(pilot.summary.profile[name], engine[name], `Pilot profile mismatch: ${name}`);
    }
  for (const pCase of pilot?.cases ?? []) {
    const current = cases.find((c) => c.id === pCase.id);
    if (!current) continue;
    for (const position of pCase.positions) {
      if (position.error || !position.complete) continue;
      const state = positionAt(current.puzzle, position.ply);
      assert.equal(
        stableBoard(state.board),
        stableBoard(position.state.board),
        `Pilot position changed: ${current.code}`,
      );
      assert.deepEqual(state.status, position.state.status, `Pilot turn changed: ${current.code}`);
      const convert = (line: PilotLine): ReviewLine => {
        const forced = position.forcedSearches.find((s) => s.forcedUci === line.tokens[0])
          ?.lines?.[0];
        return {
          rank: line.rank,
          score: line.score,
          depth: line.depth,
          pvUci: line.tokens,
          ...(forced
            ? { forced: { score: forced.score, depth: forced.depth, pvUci: forced.tokens } }
            : {}),
        };
      };
      assert.equal(
        standardXiangqiProgressClockLimit(state),
        standardXiangqiProgressClockLimit(position.state),
        `Pilot rules changed: ${current.code}`,
      );
      const existing = current.positions.find((p) => p.solutionPly === position.ply);
      if (existing) {
        for (const search of existing.searches)
          for (const line of search.lines) {
            const forced = position.forcedSearches.find((s) => s.forcedUci === line.pvUci[0])
              ?.lines?.[0];
            if (forced)
              line.forced = { score: forced.score, depth: forced.depth, pvUci: forced.tokens };
          }
      } else
        current.positions.push({
          solutionPly: position.ply,
          source: 'pilot',
          searches: position.searches.map((s) => ({ lines: s.lines.map(convert) })),
        });
    }
    current.positions.sort((a, b) => a.solutionPly - b.solutionPly);
  }
}

export function buildReviewData(report: Report, pilot?: Pilot) {
  const cases: ReviewCase[] = report.entries.map((entry) => ({
    id: entry.id,
    code: entry.code,
    puzzleHash: entry.puzzleHash,
    puzzle: entry.puzzle,
    decision: entry.decision,
    positions: entry.evidence.map((p) => ({
      solutionPly: p.solutionPly,
      source: 'corpus',
      searches: p.searches.map((s) => ({ lines: s.lines })),
    })),
  }));
  attachPilotEvidence(cases, report.engine, pilot);
  const sampleIds = selectReviewSample(cases);
  return {
    format: 'mistboard-board-review-v1',
    snapshotSha256: report.snapshotSha256,
    executionId: report.executionId,
    engine: report.engine,
    policy: report.policy,
    sourcePolicy: report.sourcePolicy,
    decisions: report.decisions,
    sampleIds,
    cases,
  };
}

async function main() {
  const { values } = parseArgs({
    options: { report: { type: 'string' }, pilot: { type: 'string' }, out: { type: 'string' } },
  });
  if (!values.report || !values.out) throw new Error('--report PATH --out DIRECTORY required');
  const report = JSON.parse(readFileSync(values.report, 'utf8'));
  const pilot = values.pilot ? JSON.parse(readFileSync(values.pilot, 'utf8')) : undefined;
  const data = buildReviewData(report, pilot);
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'data.json.next'), JSON.stringify(data));
  renameSync(join(out, 'data.json.next'), join(out, 'data.json'));
  const sources = resolve(dirname(fileURLToPath(import.meta.url)), 'puzzle-review');
  for (const name of ['index.html', 'style.css'])
    copyFileSync(join(sources, name), join(out, name));
  await build({
    entryPoints: [join(sources, 'app.ts')],
    outfile: join(out, 'app.js.next'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: ['chrome100'],
    minify: true,
  });
  renameSync(join(out, 'app.js.next'), join(out, 'app.js'));
  const reviews = join(out, 'assistant-reviews.json');
  try {
    readFileSync(reviews);
  } catch {
    writeFileSync(reviews, JSON.stringify({ snapshotSha256: data.snapshotSha256, reviews: {} }));
  }
  console.log(JSON.stringify({ cases: data.cases.length, sample: data.sampleIds.length, out }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
