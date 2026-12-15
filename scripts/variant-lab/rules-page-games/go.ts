// The Go rules page's sample game (#1231): KataGo Level 7 (Black) against KataGo
// Level 8 (White) on 9x9, 7 komi, played through the bot's own provider at the
// level table in packages/game/src/go-katago.ts, then read by KataGo's analysis
// engine at every position and stored as the chapter's analysis.
//
//   export MISTBOARD_KATAGO_PATH=… MISTBOARD_KATAGO_NET_LARGE=…   # b10 to play
//   npx tsx scripts/variant-lab/rules-page-games/go.ts play --seed 1231
//   export MISTBOARD_KATAGO_NET_LARGE=…   # the 9x9 net (kata9x9-b18c384nbt) to analyse
//   npx tsx scripts/variant-lab/rules-page-games/go.ts analyse --visits 400
//   npx tsx scripts/variant-lab/rules-page-games/go.ts build
//   npx biome check --write scripts/variant-lab/rules-page-games/plans/go.*.json
//   DATABASE_URL=… npx tsx scripts/variant-lab/rules-page-games/go.ts store [--study <id>] [--visibility unlisted]
//
// Deterministic given the seed: one KataGo search thread and one NN thread with
// fixed seeds for play, fixed symmetry for analysis, and every Mistboard-side
// random move drawn from the seed. The game's own result (the bots' playout
// estimate of the dead stones) stays in go.game.json; the study shows the dead
// stones KataGo's ownership names at the final position. `store` without
// --study creates the study from plans/go.plan.json and stores the analysis on
// its chapter; with --study it stores it on that study's Go chapter. Local data
// only: analyse takes about 20 minutes at 400 visits on two cores.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type GoKatagoConfig,
  GoKatagoProvider,
  resolveGoKatagoConfig,
} from '../../../apps/server/src/go-katago-engine.ts';
import type { GoBotLevel } from '../../../packages/game/src/go-bot.ts';
import { estimateGoDeadStones, goBotSeed } from '../../../packages/game/src/go-bot.ts';
import {
  createGoState,
  formatGoMove,
  type GoState,
  goPosition,
  goResultString,
  parseGoMove,
  playGoMove,
  scoreGo,
} from '../../../packages/game/src/variants-go.ts';
import { cli, PLANS, writePlan } from './common.ts';
import {
  checkGoRows,
  GO_STUDY_ANALYSIS_ENGINE_ID,
  type GoEvalRow,
  goDeadFromOwnership,
  goStoredPlies,
  goStudyIntro,
  goStudyIntroI18n,
  goStudyTree,
  gradeGoMoves,
} from './go-study.ts';

type GameRecord = {
  seed: number;
  komi: number;
  rootFen: string;
  black: string;
  white: string;
  levels: { black: GoBotLevel; white: GoBotLevel };
  moves: { ply: number; color: 'black' | 'white'; to: string; reason: string; ms: number }[];
  dead: string[];
  result: string;
};

const GAME = resolve(PLANS, 'go.game.json');
const ROWS = resolve(PLANS, 'go.rows.jsonl');
const ANALYSIS = resolve(PLANS, 'go.analysis.json');
// Go 9x9 plays at 7 komi since 2026-12-09 (packages/game/src/variants-go.ts).
const KOMI = 7;
const CAP = 4 * 81;

function replay(record: GameRecord): GoState[] {
  const states = [createGoState({ size: 9, komi: record.komi })];
  for (const m of record.moves) {
    const move = parseGoMove(m.to, 9);
    const played = move && playGoMove(states.at(-1)!, move);
    if (!played?.ok) throw new Error(`ply ${m.ply}: ${m.to} is illegal`);
    states.push(played.state);
  }
  return states;
}

function katagoConfig(): GoKatagoConfig {
  const config = resolveGoKatagoConfig();
  if (!config?.nets.large)
    throw new Error('set MISTBOARD_KATAGO_PATH and MISTBOARD_KATAGO_NET_LARGE');
  return config;
}

const { mode, arg } = cli();

if (mode === 'play') {
  const seed = Number(arg('--seed', '1231'));
  const levels = {
    black: Number(arg('--black', '7')) as GoBotLevel,
    white: Number(arg('--white', '8')) as GoBotLevel,
  };
  const provider = GoKatagoProvider.fromConfig({
    ...katagoConfig(),
    // A seeded search on one search thread, and seeded net symmetries on one NN
    // thread: KataGo gives each NN thread its own random stream, so with two the
    // symmetry an evaluation gets, and so the move, depends on which thread is free.
    overrides: `searchRandSeed=mistboard-go-rules-${seed},nnRandSeed=mistboard-go-rules-${seed},numSearchThreads=1,numEigenThreadsPerModel=1`,
  });
  const salts = { black: 0x51, white: 0xa3 } as const;
  let state = createGoState({ size: 9, komi: KOMI });
  const root = goPosition(state);
  const moves: GameRecord['moves'] = [];
  try {
    while (state.phase === 'play' && moves.length < CAP) {
      const color = state.turn;
      const level = levels[color];
      const spec = provider.specFor(state, level);
      if (!spec) throw new Error(`KataGo does not play level ${level} here`);
      // No fallback to the TypeScript bot: a failed search stops the run, so
      // the recorded game is always the one the seed gives.
      const decision = await provider.decide(state, spec, {
        level,
        seed: goBotSeed(seed ^ salts[color], moves.length),
        timeMs: 60_000,
      });
      const played = playGoMove(state, decision.move);
      if (!played.ok)
        throw new Error(`illegal ${formatGoMove(decision.move, 9)}: ${played.reason}`);
      const to = formatGoMove(decision.move, 9);
      moves.push({
        ply: moves.length + 1,
        color,
        to,
        reason: decision.info.reason,
        ms: decision.info.elapsedMs,
      });
      console.log(moves.length, color, `L${level}`, to, decision.info.reason);
      state = played.state;
    }
  } finally {
    provider.close();
  }
  if (state.phase === 'play') throw new Error(`no two passes in ${CAP} plies`);
  const dead = estimateGoDeadStones(state, { seed: goBotSeed(seed, 0x7fff), playouts: 1000 });
  const scored = scoreGo(state, dead);
  if (!scored.ok) throw new Error('scoring failed');
  const record: GameRecord = {
    seed,
    komi: KOMI,
    rootFen: root,
    black: `KataGo Level ${levels.black}`,
    white: `KataGo Level ${levels.white}`,
    levels,
    moves,
    dead: dead.map((point) => formatGoMove({ type: 'place', point }, 9)),
    result: goResultString(scored.score),
  };
  mkdirSync(PLANS, { recursive: true });
  writeFileSync(arg('--out', GAME), `${JSON.stringify(record, null, 2)}\n`);
  console.log('result', record.result, moves.length, 'moves', 'dead', record.dead.join(' '));
} else if (mode === 'analyse') {
  const config = katagoConfig();
  const visits = Number(arg('--visits', '250'));
  const record = JSON.parse(readFileSync(GAME, 'utf8')) as GameRecord;
  replay(record);
  const cfg = resolve(arg('--tmp', resolve(PLANS, '../../../../tmp/go-replay')), 'go-analysis.cfg');
  mkdirSync(resolve(cfg, '..'), { recursive: true });
  // One analysis thread with one search thread and two NN threads: at most two
  // busy cores. With nnRandomize off every evaluation uses the same symmetry, so
  // which NN thread serves it does not matter; forDeterministicTesting fixes the
  // seed of the search's own noise (wideRootNoise), so the read is repeatable.
  writeFileSync(
    cfg,
    [
      'logToStderr = false',
      'logSearchInfo = false',
      'reportAnalysisWinratesAs = BLACK',
      'numAnalysisThreads = 1',
      'numSearchThreadsPerAnalysisThread = 1',
      'numEigenThreadsPerModel = 2',
      'nnMaxBatchSize = 8',
      'nnCacheSizePowerOfTwo = 18',
      'nnMutexPoolSizePowerOfTwo = 14',
      'nnRandomize = false',
      'forDeterministicTesting = true',
      '',
    ].join('\n'),
  );
  const query = {
    id: 'go-rules',
    moves: record.moves.map((m) => [m.color === 'black' ? 'B' : 'W', m.to]),
    rules: 'chinese-ogs',
    komi: record.komi,
    boardXSize: 9,
    boardYSize: 9,
    analyzeTurns: Array.from({ length: record.moves.length + 1 }, (_, i) => i),
    maxVisits: visits,
    // Only the final position's is kept: it names the dead stones.
    includeOwnership: true,
  };
  const child = spawn(config.binary, ['analysis', '-model', config.nets.large!, '-config', cfg], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const rows: GoEvalRow[] = [];
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      const reply = JSON.parse(line) as {
        error?: string;
        warning?: string;
        turnNumber: number;
        rootInfo: { winrate: number; scoreLead: number; currentPlayer: 'B' | 'W'; visits: number };
        moveInfos: { move: string; order: number; pv: string[] }[];
        ownership?: number[];
      };
      if (reply.error) throw new Error(`KataGo: ${reply.error}`);
      if (reply.warning) {
        console.warn(`KataGo: ${reply.warning}`);
        continue;
      }
      const top = [...reply.moveInfos].sort((a, b) => a.order - b.order)[0];
      const ply = reply.turnNumber;
      const row: GoEvalRow = {
        ply,
        turn: reply.rootInfo.currentPlayer === 'B' ? 'black' : 'white',
        played: record.moves[ply]?.to ?? null,
        winrate: Math.round(reply.rootInfo.winrate * 10000) / 10000,
        scoreLead: Math.round(reply.rootInfo.scoreLead * 100) / 100,
        best: top ? (top.move.toLowerCase() === 'pass' ? 'pass' : top.move) : 'pass',
        pv: (top?.pv ?? []).map((m) => (m.toLowerCase() === 'pass' ? 'pass' : m)),
        visits: reply.rootInfo.visits,
        ...(ply === record.moves.length && reply.ownership
          ? { ownership: reply.ownership.map((o) => Math.round(o * 1000) / 1000) }
          : {}),
      };
      rows.push(row);
      console.log(ply, row.turn, row.played, row.best, row.winrate, row.scoreLead);
      if (rows.length === query.analyzeTurns.length) child.stdin.end();
    }
  });
  child.stdin.write(`${JSON.stringify(query)}\n`);
  await new Promise<void>((done, fail) => {
    child.once('exit', (code) =>
      rows.length === query.analyzeTurns.length ? done() : fail(new Error(`KataGo exited ${code}`)),
    );
  });
  rows.sort((a, b) => a.ply - b.ply);
  writeFileSync(arg('--out', ROWS), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
} else if (mode === 'build') {
  const record = JSON.parse(readFileSync(GAME, 'utf8')) as GameRecord;
  const states = replay(record);
  if (states.at(-1)!.phase === 'play') throw new Error('the recorded game ends in two passes');
  const moves = record.moves.map((m) => m.to);
  const rows = checkGoRows(
    readFileSync(ROWS, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as GoEvalRow),
    moves,
  );
  const visits = Math.min(...rows.map((r) => r.visits));
  const final = states.at(-1)!;
  const ownership = rows.at(-1)!.ownership;
  if (!ownership) throw new Error('the final row has no ownership: re-run analyse');
  const dead = goDeadFromOwnership(final.board, 9, ownership);
  const scored = scoreGo(final, dead);
  if (!scored.ok) throw new Error('scoring failed');
  const result = goResultString(scored.score);
  const deadText = dead.map((point) => formatGoMove({ type: 'place', point }, 9)).join(' ');
  const graded = gradeGoMoves(rows, moves);
  const tree = goStudyTree({
    rootFen: record.rootFen,
    moves,
    graded,
    intro: goStudyIntro({ black: record.black, white: record.white, komi: record.komi, visits }),
    introI18n: goStudyIntroI18n({ blackLevel: 7, whiteLevel: 8, komi: record.komi, visits }),
  });
  writePlan('go', 'plan', {
    create: {
      owner: 'mistboard',
      name: 'Go 9x9: Level 7 versus Level 8, analysed',
      description:
        'KataGo at Level 7 (Black) against KataGo at Level 8 (White) on a 9x9 board, read by KataGo at every position for both players. From the Go rules page.',
      visibility: 'public',
      chapter: {
        name: `${record.black} vs ${record.white}`,
        variant: 'go',
        orientation: 'black',
        tree,
        i18n: {
          'zh-Hans': {
            name: 'KataGo 7 级对 KataGo 8 级',
            tags: { event: 'KataGo 7 级对 8 级，本站电脑设置' },
          },
          'zh-Hant': {
            name: 'KataGo 7 級對 KataGo 8 級',
            tags: { event: 'KataGo 7 級對 8 級，本站電腦設定' },
          },
        },
        tags: {
          black: record.black,
          white: record.white,
          result,
          dead: deadText,
          event: 'KataGo Level 7 vs Level 8, Mistboard bot settings',
          date: '2026-12-10',
        },
        scoreSeries: {
          // Go's first ('red') seat is Black: these are Black's chances.
          side: 'red',
          series: [{ name: 'KataGo', color: 'a', values: rows.map((r) => r.winrate) }],
        },
      },
    },
    ops: [
      {
        op: 'study',
        i18n: {
          'zh-Hans': {
            name: '9 路围棋：7 级对 8 级，附分析',
            description:
              'KataGo 7 级（黑）对 KataGo 8 级（白），9 路棋盘，每个局面都由 KataGo 为双方分析。出自围棋规则页。',
          },
          'zh-Hant': {
            name: '9 路圍棋：7 級對 8 級，附分析',
            description:
              'KataGo 7 級（黑）對 KataGo 8 級（白），9 路棋盤，每個局面都由 KataGo 為雙方分析。出自圍棋規則頁。',
          },
        },
      },
    ],
  });
  writeFileSync(
    ANALYSIS,
    `${JSON.stringify(
      {
        engineId: GO_STUDY_ANALYSIS_ENGINE_ID,
        depth: visits,
        rootFen: record.rootFen,
        moves,
        plies: goStoredPlies(rows),
      },
      null,
      2,
    )}\n`,
  );
  for (const move of graded.filter((m) => m.judgment)) {
    console.log(
      `${move.ply} ${move.mover} ${move.played} ${move.judgment} -${move.pointsLost} (best ${move.best})`,
    );
  }
  const last = rows.at(-1)!;
  console.log(`dead (KataGo ownership) ${deadText}`);
  console.log(
    `result ${result}; KataGo's final lead ${last.scoreLead > 0 ? 'B' : 'W'}+${Math.abs(last.scoreLead)}; the playout estimate at play time said ${record.result}`,
  );
} else if (mode === 'store') {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const [
    { close, init },
    { getStudyById, isStudyVisibility, updateStudyMeta },
    { saveStudyChapterAnalysis },
    edit,
  ] = await Promise.all([
    import('../../../apps/server/src/persistence-db.ts'),
    import('../../../apps/server/src/persistence-studies.ts'),
    import('../../../apps/server/src/persistence-study-analysis.ts'),
    import('../../../apps/server/src/study-edit-cli.ts'),
  ]);
  const analysis = JSON.parse(readFileSync(ANALYSIS, 'utf8')) as {
    engineId: string;
    depth: number;
    rootFen: string;
    moves: string[];
    plies: ReturnType<typeof goStoredPlies>;
  };
  init(url);
  try {
    const studyId = arg('--study', '');
    let study = studyId ? await getStudyById(studyId) : null;
    if (studyId && !study) throw new Error(`no study ${studyId}`);
    if (!study) {
      const plan = JSON.parse(readFileSync(resolve(PLANS, 'go.plan.json'), 'utf8'));
      // `--visibility unlisted` puts it on production before Go is public.
      const visibility = arg('--visibility', plan.create.visibility);
      if (!isStudyVisibility(visibility)) throw new Error(`visibility "${visibility}"`);
      study = await edit.applyCreate({ ...plan.create, visibility });
      for (const op of plan.ops) {
        if (op.op !== 'study') throw new Error(`store does not run "${op.op}"`);
        const updated = await updateStudyMeta(study.id, study.ownerId, { i18n: op.i18n });
        if (!updated.ok) throw new Error(`study i18n: ${updated.error}`);
      }
    }
    const chapter = study.chapters.find((c) => c.variant === 'go');
    if (!chapter) throw new Error(`study ${study.id} has no Go chapter`);
    await saveStudyChapterAnalysis({ chapterId: chapter.id, ...analysis, source: 'rules-page:go' });
    console.log(
      `study ${study.id} chapter ${chapter.id}: ${analysis.plies.length} positions stored`,
    );
  } finally {
    await close();
  }
} else {
  throw new Error('mode: play | analyse | build | store');
}
