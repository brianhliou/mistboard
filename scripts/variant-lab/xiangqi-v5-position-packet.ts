import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  readXiangqiPositionPacket,
  XIANGQI_POSITION_PACKET_V2_ENGINE,
  XIANGQI_POSITION_PACKET_V2_PROFILE,
  XIANGQI_POSITION_PACKET_V2_VERSION,
  type XiangqiPositionPacketV2,
  type XiangqiPositionV2Proof,
  type XiangqiPositionV2PublicationItem,
  xiangqiPositionPacketHash,
  xiangqiPositionPuzzleHash,
} from '../../apps/server/src/xiangqi-puzzle-position-packet.ts';
import {
  readXiangqiSetupGames,
  withXiangqiPositionSetup,
  type XiangqiSetupGame,
} from '../../apps/server/src/xiangqi-puzzle-setup-backfill.ts';
import {
  standardXiangqiPositionKey,
  xiangqiPuzzleCreditYear,
} from '../../packages/game/src/index.ts';

export type V5RunJudgment = {
  gameId: string;
  postBlunderPly: number;
  verdict: string;
  evidence?: {
    evals?: number;
    verifyBestCp?: number;
    verifySecondCp?: number;
    solutionPlies?: number;
    proofs?: Array<{
      move?: { from: string; to: string };
      mateIn?: number;
      method?: string;
      verdict?: string;
      reason?: string;
      oracleCalls?: number;
      defenderNodes?: number;
      elapsedMs?: number;
      failedAt?: unknown[];
    }>;
  };
};

export type V5RunInput = {
  runId: string;
  profileId: string;
  profileHash: string;
  engineId: string;
  packets: unknown[];
  setupGames: readonly XiangqiSetupGame[];
  judgments: readonly V5RunJudgment[];
};

export type V5PacketBuildStats = {
  total: number;
  withYear: number;
  skippedCrossRun: number;
  skippedExcluded: number;
};

export function parsePlayedOnYear(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4})(?:-|$)/.exec(value.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  return xiangqiPuzzleCreditYear(year) ? year : undefined;
}

export function loadYearsFromGamesJsonl(path: string): Map<string, number> {
  const years = new Map<string, number>();
  const text = readFileSync(path, 'utf8');
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as {
      id?: string | number;
      source?: string;
      date?: unknown;
      playedOn?: unknown;
    };
    const year = parsePlayedOnYear(row.date ?? row.playedOn);
    if (!year || row.id === undefined || row.id === null) continue;
    const rawId = String(row.id);
    const gameId = rawId.startsWith('dpxq-') ? rawId : `dpxq-${rawId}`;
    years.set(gameId, year);
  }
  return years;
}

function normalizeProof(
  raw: NonNullable<NonNullable<V5RunJudgment['evidence']>['proofs']>[number],
): XiangqiPositionV2Proof {
  if (!raw.move || typeof raw.move.from !== 'string' || typeof raw.move.to !== 'string')
    throw new Error('Missing v5 proof move');
  if (raw.method === 'kernel') {
    return {
      move: { from: raw.move.from, to: raw.move.to },
      mateIn: Number(raw.mateIn),
      method: 'kernel',
      verdict: 'pass',
      reason: 'unique-within-mate-goal',
    };
  }
  if (raw.method === 'defences') {
    return {
      move: { from: raw.move.from, to: raw.move.to },
      mateIn: Number(raw.mateIn),
      method: 'defences',
      verdict: 'pass',
      reason: 'proved-against-every-defence',
      oracleCalls: Number(raw.oracleCalls),
      defenderNodes: Number(raw.defenderNodes),
      elapsedMs: Number(raw.elapsedMs),
    };
  }
  throw new Error(`Unsupported v5 proof method: ${String(raw.method)}`);
}

export function buildXiangqiV5PositionPacket(input: {
  runs: readonly V5RunInput[];
  reviewNote: string;
  yearsByGameId?: ReadonlyMap<string, number>;
  excludePositionKeys?: ReadonlySet<string>;
}): { packet: XiangqiPositionPacketV2; packetSha256: string; stats: V5PacketBuildStats } {
  const note = input.reviewNote.trim();
  if (!note || note.length > 1000) throw new Error('An editorial review note is required');
  if (input.runs.length === 0) throw new Error('At least one v5 run is required');

  const seenPositionKeys = new Set<string>();
  const items: XiangqiPositionV2PublicationItem[] = [];
  let withYear = 0;
  let skippedCrossRun = 0;
  let skippedExcluded = 0;

  for (const run of input.runs) {
    if (
      run.profileId !== XIANGQI_POSITION_PACKET_V2_PROFILE.profileId ||
      run.profileHash !== XIANGQI_POSITION_PACKET_V2_PROFILE.profileHash ||
      run.engineId !== XIANGQI_POSITION_PACKET_V2_ENGINE.engineId
    ) {
      throw new Error(`Run ${run.runId} does not match pinned v5 profile or engine`);
    }
    const passingById = new Map<string, V5RunJudgment>();
    for (const j of run.judgments) {
      if (j.verdict === 'pass') {
        passingById.set(`xq-mined-${j.gameId}-${j.postBlunderPly}`, j);
      }
    }
    const setupById = new Map(run.setupGames.map((g) => [g.id, g]));

    for (const value of run.packets) {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid review puzzle');
      const { kind, publishable, policyVersion, ...core } = value as Record<string, unknown>;
      if (
        (kind !== undefined && kind !== 'puzzle-review') ||
        (publishable !== undefined && publishable !== false) ||
        (policyVersion !== undefined && typeof policyVersion !== 'string')
      )
        throw new Error('Invalid review envelope');

      const id = String(core.id ?? '');
      const match = /^xq-mined-(dpxq-.+)-([1-9]\d*)$/.exec(id);
      if (!match) throw new Error(`Unexpected DPXQ puzzle id: ${id}`);
      const gameId = match[1]!;
      const setupGame = setupById.get(gameId);
      if (!setupGame) throw new Error(`Missing local setup source for ${id}`);

      const enriched = { ...core };
      const rawCredit = enriched.credit as Record<string, unknown> | undefined;
      if (rawCredit && typeof rawCredit === 'object' && !('year' in rawCredit)) {
        const year = input.yearsByGameId?.get(gameId);
        if (year !== undefined) {
          enriched.credit = { ...rawCredit, year };
        }
      }

      const puzzle = withXiangqiPositionSetup(enriched, [setupGame]);
      const posKey = standardXiangqiPositionKey(puzzle.initial);
      if (seenPositionKeys.has(posKey)) {
        skippedCrossRun++;
        continue;
      }
      seenPositionKeys.add(posKey);
      if (input.excludePositionKeys?.has(posKey)) {
        skippedExcluded++;
        continue;
      }

      const judgment = passingById.get(puzzle.id);
      if (!judgment?.evidence) throw new Error(`Missing passing v5 judgment for ${puzzle.id}`);
      const ev = judgment.evidence;
      const puzzleHash = xiangqiPositionPuzzleHash(puzzle);
      const proofs = puzzle.goal.type === 'checkmate' ? (ev.proofs ?? []).map(normalizeProof) : [];
      if (puzzle.credit?.year !== undefined) withYear++;

      items.push({
        puzzle,
        verdict: {
          puzzleHash,
          runId: run.runId,
          evals: Number(ev.evals),
          verifyBestCp: Number(ev.verifyBestCp),
          verifySecondCp: Number(ev.verifySecondCp),
          solutionPlies: Number(ev.solutionPlies),
          proofs,
        },
        review: { puzzleHash, note },
      });
    }
  }

  const packet = readXiangqiPositionPacket({
    version: XIANGQI_POSITION_PACKET_V2_VERSION,
    source: 'dpxq',
    profile: { ...XIANGQI_POSITION_PACKET_V2_PROFILE },
    engine: { ...XIANGQI_POSITION_PACKET_V2_ENGINE },
    items,
  }) as XiangqiPositionPacketV2;

  return {
    packet,
    packetSha256: xiangqiPositionPacketHash(packet),
    stats: {
      total: packet.items.length,
      withYear,
      skippedCrossRun,
      skippedExcluded,
    },
  };
}

function loadRunDir(dirPath: string): V5RunInput {
  const dir = resolve(dirPath);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as {
    runId?: string;
  };
  const review = JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8')) as {
    profileId?: string;
    profileHash?: string;
    engineId?: string;
    packets?: unknown[];
  };
  if (!manifest.runId || !review.profileId || !review.profileHash || !review.engineId)
    throw new Error(`Incomplete run metadata in ${dir}`);
  if (!Array.isArray(review.packets)) throw new Error(`Missing review packets in ${dir}`);
  const setupGames = readXiangqiSetupGames(
    JSON.parse(readFileSync(join(dir, 'setup-games.json'), 'utf8')),
  );
  const judgments = readFileSync(join(dir, 'judgments.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as V5RunJudgment);
  return {
    runId: manifest.runId,
    profileId: review.profileId,
    profileHash: review.profileHash,
    engineId: review.engineId,
    packets: review.packets,
    setupGames,
    judgments,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: 'string', multiple: true },
      'games-jsonl': { type: 'string' },
      'exclude-positions': { type: 'string' },
      'review-note': { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    process.stdout.write(
      '--run RUN_DIR [--run RUN_DIR ...] --review-note NOTE --out PACKET.json [--games-jsonl FILE] [--exclude-positions JSON]\n',
    );
    return;
  }
  if (!values.run?.length || !values['review-note'] || !values.out) {
    throw new Error('At least one --run dir, --review-note, and --out are required');
  }
  const runs = values.run.map(loadRunDir);
  const yearsByGameId = values['games-jsonl']
    ? loadYearsFromGamesJsonl(values['games-jsonl'])
    : undefined;
  const excludePositionKeys = values['exclude-positions']
    ? new Set<string>(JSON.parse(readFileSync(values['exclude-positions'], 'utf8')) as string[])
    : undefined;
  const { packet, packetSha256, stats } = buildXiangqiV5PositionPacket({
    runs,
    reviewNote: values['review-note'],
    yearsByGameId,
    excludePositionKeys,
  });
  const serialized =
    packet.items.length <= 100
      ? `${JSON.stringify(packet, null, 2)}\n`
      : `${JSON.stringify(packet)}\n`;
  writeFileSync(values.out, serialized, { flag: 'wx' });
  process.stdout.write(
    `${JSON.stringify({
      out: resolve(values.out),
      packetSha256,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      ...stats,
    })}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
