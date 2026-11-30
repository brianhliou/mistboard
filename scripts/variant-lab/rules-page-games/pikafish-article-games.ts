// Example games for /blog/pikafish:
//   1. Standard xiangqi: Fairy-Stockfish Level 8 vs Pikafish, played at their
//      served Mistboard bot settings and evaluated on every position by both
//      engines (two lines on the study graph).
//   2. Jieqi: Pikafish Level 7 vs Pikafish Level 8, played at their served
//      Mistboard bot settings (public hidden-info FEN only) and evaluated on
//      every public position by both levels, plus flip-luck decisions.
//
// Usage (with local native binaries in ~/projects/tools):
//   MISTBOARD_FSF_XIANGQI_PATH=~/projects/tools/fairy-stockfish/src/stockfish \
//   MISTBOARD_PIKAFISH_XIANGQI_PATH=~/projects/tools/pikafish-6a59ee2f-cc0/src/pikafish \
//   MISTBOARD_PIKAFISH_PATH=~/projects/tools/pikafish-jieqi-wt-pin/src/pikafish \
//     npx tsx scripts/variant-lab/rules-page-games/pikafish-article-games.ts <mode>
//
// Modes:
//   play-xiangqi     [--red fsf8|pikafish] [--black pikafish|fsf8] [--max-plies 140]
//   analyse-xiangqi
//   build-xiangqi
//   play-jieqi       [--seed 1] [--red l7|l8] [--black l8|l7] [--max-plies 140]
//   analyse-jieqi
//   build-jieqi
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyJieqiMove,
  applyStandardXiangqiMove,
  createInitialJieqiState,
  createInitialStandardXiangqiState,
  createJieqiDeal,
  isStandardXiangqiLegalMove,
  type JieqiDeal,
  type JieqiGameState,
  type JieqiSquare,
  jieqiMoveToPikafishUci,
  jieqiPublicDeal,
  jieqiStateToDealtFen,
  jieqiStateToPikafishFen,
  pikafishUciToJieqiMove,
  winPercent,
  type XiangqiGameState,
  type XiangqiSquare,
} from '@mistboard/game';
import { jieqiLiveEngineMove } from '../../../apps/server/src/jieqi-engine.ts';
import { xiangqiFsfLiveEngineMove } from '../../../apps/server/src/xiangqi-fsf-engine.ts';
import { xiangqiLiveEngineMove } from '../../../apps/server/src/xiangqi-pikafish-engine.ts';
import { annotateFromEngine, type EngineSideline, judgedMoves } from '../../study-annotate.ts';
import { cli, PLANS, report, writePlan } from './common.ts';

type Side = 'red' | 'black';

const XQ_GAME = resolve(PLANS, 'pikafish-xiangqi.game.json');
const XQ_FSF_ROWS = resolve(PLANS, 'pikafish-xiangqi.fsf8.rows.jsonl');
const XQ_PIKA_ROWS = resolve(PLANS, 'pikafish-xiangqi.pikafish.rows.jsonl');

const JQ_GAME = resolve(PLANS, 'pikafish-jieqi.game.json');
const JQ_L7_ROWS = resolve(PLANS, 'pikafish-jieqi.level7.rows.jsonl');
const JQ_L8_ROWS = resolve(PLANS, 'pikafish-jieqi.level8.rows.jsonl');
const JQ_LUCK = resolve(PLANS, 'pikafish-jieqi.luck.json');

const XIANGQI_WIN_ENGINE_ID = 'pikafish-xiangqi-analysis@6';

const shiftRank = (u: string, d: number): string =>
  u.replace(
    /^([a-i])(\d+)([a-i])(\d+)$/,
    (_, a, r1, b, r2) => `${a}${Number(r1) + d}${b}${Number(r2) + d}`,
  );

const xqFromEngine = (u: string): string => shiftRank(u, 1);

const parseXqMove = (t: string): { from: XiangqiSquare; to: XiangqiSquare } => {
  const m = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/.exec(t);
  if (!m) throw new Error(`bad xiangqi move: ${t}`);
  return { from: m[1] as XiangqiSquare, to: m[2] as XiangqiSquare };
};

const parseJqMove = (t: string): { from: JieqiSquare; to: JieqiSquare } => {
  const m = /^([a-i](?:10|[1-9]))([a-i](?:10|[1-9]))$/.exec(t);
  if (!m) throw new Error(`bad jieqi move: ${t}`);
  return { from: m[1] as JieqiSquare, to: m[2] as JieqiSquare };
};

const jqFromEngine = (u: string): string => {
  const m = pikafishUciToJieqiMove(u);
  if (!m) throw new Error(`bad jieqi engine move: ${u}`);
  return `${m.from}${m.to}`;
};

const jqTouchesHidden = (s: JieqiGameState, t: string): boolean => {
  const { from, to } = parseJqMove(t);
  return s.board[from]?.faceDown === true || s.board[to]?.faceDown === true;
};

const jqTurnsOver = (s: JieqiGameState, t: string): boolean =>
  s.board[parseJqMove(t).from]?.faceDown === true;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type EvalRow = {
  id: string;
  ply: number;
  turn: Side;
  best: string | null;
  cp: number | null;
  mate: number | null;
  redScore: number;
  depth: number;
  nodes?: number;
  pv: string[];
};

type XqGameRecord = {
  red: string;
  black: string;
  redEngineId: string;
  blackEngineId: string;
  winner: Side | 'draw';
  reason: string;
  date: string;
  movesEngineUci: string[];
  moves: string[];
};

type JqGameRecord = {
  seed: number;
  red: string;
  black: string;
  redEngineId: string;
  blackEngineId: string;
  winner: Side | 'draw';
  reason: string;
  date: string;
  deal: JieqiDeal;
  movesEngineUci: string[];
  moves: string[];
};

const scoreToRed = (
  turn: Side,
  cp: number | null,
  mate: number | null,
  engineId?: string,
): number => {
  const moverPct = winPercent(cp, mate, engineId ?? undefined) / 100;
  const red = turn === 'red' ? moverPct : 1 - moverPct;
  return Math.round(red * 10000) / 10000;
};

const { mode, arg } = cli();

if (mode === 'play-xiangqi') {
  const redChoice = arg('--red', 'fsf8');
  const blackChoice = arg('--black', 'pikafish');
  const maxPlies = Number(arg('--max-plies', '260'));
  const resume = process.argv.includes('--resume');
  const opening = arg('--opening', '');
  const sideCfg = (c: string) =>
    c === 'fsf8'
      ? {
          id: 'fairy-stockfish-xiangqi-level-8',
          name: 'Fairy-Stockfish Level 8',
          kind: 'fsf' as const,
        }
      : { id: 'pikafish-xiangqi-level-8', name: 'Pikafish', kind: 'pika' as const };
  const red = sideCfg(redChoice);
  const black = sideCfg(blackChoice);
  let state = createInitialStandardXiangqiState('pikafish-article-xq');
  const movesEngineUci: string[] = [];
  const moves: string[] = [];
  if (resume) {
    const prev = JSON.parse(readFileSync(XQ_GAME, 'utf8')) as XqGameRecord;
    for (let i = 0; i < prev.moves.length; i += 1) {
      const m = parseXqMove(prev.moves[i]!);
      state = applyStandardXiangqiMove(state, m);
      movesEngineUci.push(prev.movesEngineUci[i]!);
      moves.push(prev.moves[i]!);
    }
    console.log(`resumed ${XQ_GAME} at ply ${moves.length}`);
  } else if (opening) {
    for (const t of opening.split(/\s+/).filter(Boolean)) {
      const m = parseXqMove(t);
      if (!isStandardXiangqiLegalMove(state, m)) throw new Error(`illegal opening move: ${t}`);
      state = applyStandardXiangqiMove(state, m);
      moves.push(t);
      movesEngineUci.push(shiftRank(t, -1));
    }
    console.log(`seeded opening (${moves.length} plies): ${moves.join(' ')}`);
  }

  while (state.status.type === 'playing' && moves.length < maxPlies) {
    const turn = state.status.turn;
    const cfg = turn === 'red' ? red : black;
    const ev =
      cfg.kind === 'fsf'
        ? await xiangqiFsfLiveEngineMove(cfg.id, movesEngineUci)
        : await xiangqiLiveEngineMove(cfg.id, movesEngineUci);
    if (!ev.best) throw new Error(`no move from ${cfg.name} at ply ${moves.length + 1}`);
    const t = xqFromEngine(ev.best);
    const m = parseXqMove(t);
    if (!isStandardXiangqiLegalMove(state, m)) {
      throw new Error(`illegal move ${ev.best} (${t}) at ply ${moves.length + 1}`);
    }
    movesEngineUci.push(ev.best);
    moves.push(t);
    state = applyStandardXiangqiMove(state, m);
    console.log(
      `xq ply ${moves.length} ${turn} (${cfg.name}): ${t} cp=${ev.cp} mate=${ev.mate} d${ev.depth} n=${ev.nodes ?? '?'}`,
    );
  }
  const winner: Side | 'draw' =
    state.status.type === 'finished' ? (state.status.winner ?? 'draw') : 'draw';
  const reason = state.status.type === 'finished' ? state.status.reason : 'max-plies';
  const record: XqGameRecord = {
    red: red.name,
    black: black.name,
    redEngineId: red.id,
    blackEngineId: black.id,
    winner,
    reason,
    date: new Date().toISOString().slice(0, 10),
    movesEngineUci,
    moves,
  };
  writeFileSync(XQ_GAME, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${XQ_GAME}: winner=${winner} (${reason}) in ${moves.length} plies`);
  process.exit(0);
} else if (mode === 'analyse-xiangqi') {
  const record = JSON.parse(readFileSync(XQ_GAME, 'utf8')) as XqGameRecord;
  writeFileSync(XQ_FSF_ROWS, '');
  writeFileSync(XQ_PIKA_ROWS, '');
  for (let i = 0; i < record.movesEngineUci.length; i += 1) {
    const prefix = record.movesEngineUci.slice(0, i);
    const turn: Side = i % 2 === 0 ? 'red' : 'black';
    const [fsfEv, pikaEv] = await Promise.all([
      xiangqiFsfLiveEngineMove('fairy-stockfish-xiangqi-level-8', prefix, { movetimeMs: 15_000 }),
      xiangqiLiveEngineMove('pikafish-xiangqi-level-8', prefix, { movetimeMs: 15_000 }),
    ]);
    const fsfRow: EvalRow = {
      id: `p${i}`,
      ply: i,
      turn,
      best: fsfEv.best,
      cp: fsfEv.cp,
      mate: fsfEv.mate,
      redScore: scoreToRed(turn, fsfEv.cp, fsfEv.mate),
      depth: fsfEv.depth,
      nodes: fsfEv.nodes,
      pv: fsfEv.pv ?? [],
    };
    const pikaRow: EvalRow = {
      id: `p${i}`,
      ply: i,
      turn,
      best: pikaEv.best,
      cp: pikaEv.cp,
      mate: pikaEv.mate,
      redScore: scoreToRed(turn, pikaEv.cp, pikaEv.mate, XIANGQI_WIN_ENGINE_ID),
      depth: pikaEv.depth,
      nodes: pikaEv.nodes,
      pv: pikaEv.pv ?? [],
    };
    appendFileSync(XQ_FSF_ROWS, `${JSON.stringify(fsfRow)}\n`);
    appendFileSync(XQ_PIKA_ROWS, `${JSON.stringify(pikaRow)}\n`);
    console.log(
      `xq eval ply ${i}/${record.movesEngineUci.length}: fsf8=${fsfRow.redScore} (d${fsfRow.depth}) pika=${pikaRow.redScore} (d${pikaRow.depth})`,
    );
  }
  console.log(`wrote ${XQ_FSF_ROWS} and ${XQ_PIKA_ROWS}`);
  process.exit(0);
} else if (mode === 'build-xiangqi') {
  const record = JSON.parse(readFileSync(XQ_GAME, 'utf8')) as XqGameRecord;
  const readEvalRows = (p: string): EvalRow[] =>
    readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as EvalRow)
      .sort((a, b) => a.ply - b.ply);
  const fsfRows = readEvalRows(XQ_FSF_ROWS);
  const pikaRows = readEvalRows(XQ_PIKA_ROWS);
  const states: XiangqiGameState[] = [createInitialStandardXiangqiState('pikafish-article-xq')];
  for (const [i, t] of record.moves.entries()) {
    const m = parseXqMove(t);
    if (!isStandardXiangqiLegalMove(states[i]!, m)) throw new Error(`illegal move at ply ${i + 1}`);
    states.push(applyStandardXiangqiMove(states[i]!, m));
  }
  const finalScore = record.winner === 'red' ? 1 : record.winner === 'black' ? 0 : 0.5;
  const fsfRedScore = [...fsfRows.map((r) => r.redScore), finalScore];
  const pikaRedScore = [...pikaRows.map((r) => r.redScore), finalScore];
  const best = pikaRows.map((r) => (r.best ? xqFromEngine(r.best) : ''));
  const base = { rootFen: '', moves: record.moves, redScore: pikaRedScore, best };
  const marks = judgedMoves(base);
  const sidelines: EngineSideline[] = [];
  for (const m of marks) {
    const i = m.ply - 1;
    let s = states[i]!;
    const line: string[] = [];
    for (const u of pikaRows[i]!.pv.slice(0, 6)) {
      const t = xqFromEngine(u);
      const parsed = parseXqMove(t);
      if (!isStandardXiangqiLegalMove(s, parsed)) break;
      line.push(t);
      s = applyStandardXiangqiMove(s, parsed);
    }
    if (line.length) sidelines.push({ ply: i, moves: line, redScoreEnd: pikaRedScore[i]! });
  }
  const intro =
    `${record.red} (Red) against ${record.black} (Black), played at their served Mistboard bot settings ` +
    `(Fairy-Stockfish Level 8 at 1 million nodes per move; Pikafish at 3 million nodes on the CC0 xiangqi net). ` +
    `The graph shows both engines' evaluation of every position.`;
  const tree = annotateFromEngine({
    ...base,
    sidelines,
    intro,
  });
  const resultTag = record.winner === 'red' ? '1-0' : record.winner === 'black' ? '0-1' : '1/2-1/2';
  const orientation: Side = record.winner === 'black' ? 'black' : 'red';
  writePlan('pikafish-xiangqi', 'plan', {
    create: {
      owner: 'mistboard',
      name: 'Xiangqi: Fairy-Stockfish Level 8 vs Pikafish',
      description:
        'A full game between Fairy-Stockfish Level 8 and Pikafish at Mistboard server settings, with both engines evaluating every position. From mistboard.com/blog/pikafish.',
      visibility: 'public',
      chapter: {
        name: `${record.red} vs ${record.black}`,
        variant: 'xiangqi',
        orientation,
        tree,
        tags: {
          red: record.red,
          black: record.black,
          result: resultTag,
          event: 'Mistboard bot match, served settings',
          date: record.date,
        },
        scoreSeries: {
          side: 'red',
          series: [
            { name: 'Fairy-Stockfish Level 8', color: 'a', values: fsfRedScore },
            { name: 'Pikafish', color: 'b', values: pikaRedScore },
          ],
        },
      },
    },
    ops: [],
  });
  report(marks, sidelines);
  process.exit(0);
} else if (mode === 'play-jieqi') {
  const seed = Number(arg('--seed', '1'));
  const redChoice = arg('--red', 'l7');
  const blackChoice = arg('--black', 'l8');
  const maxPlies = Number(arg('--max-plies', '140'));
  const sideCfg = (c: string) =>
    c === 'l7'
      ? { id: 'pikafish-jieqi-level-7', name: 'Pikafish Level 7' }
      : { id: 'pikafish-jieqi-strongest', name: 'Pikafish Level 8' };
  const red = sideCfg(redChoice);
  const black = sideCfg(blackChoice);
  const rng = mulberry32(seed);
  const deal = createJieqiDeal(rng);
  let state = createInitialJieqiState(`pikafish-article-jq-${seed}`, deal);
  const movesEngineUci: string[] = [];
  const moves: string[] = [];

  while (state.status.type === 'playing' && moves.length < maxPlies) {
    const turn = state.status.turn;
    const cfg = turn === 'red' ? red : black;
    const publicFen = jieqiStateToPikafishFen(state, { public: true });
    const ev = await jieqiLiveEngineMove(cfg.id, publicFen, {
      newGame: moves.length < 2,
      rng,
      adjudicationRule: 'jqe-v1',
    });
    if (!ev.best) throw new Error(`no move from ${cfg.name} at ply ${moves.length + 1}`);
    const t = jqFromEngine(ev.best);
    const m = parseJqMove(t);
    const next = applyJieqiMove(state, m);
    if (next === state)
      throw new Error(`illegal jieqi move ${ev.best} (${t}) at ply ${moves.length + 1}`);
    movesEngineUci.push(ev.best);
    moves.push(t);
    state = next;
    console.log(
      `jq seed=${seed} ply ${moves.length} ${turn} (${cfg.name}): ${t} cp=${ev.cp} mate=${ev.mate} d${ev.depth}`,
    );
  }
  const winner: Side | 'draw' =
    state.status.type === 'finished' ? (state.status.winner ?? 'draw') : 'draw';
  const reason = state.status.type === 'finished' ? state.status.reason : 'max-plies';
  const record: JqGameRecord = {
    seed,
    red: red.name,
    black: black.name,
    redEngineId: red.id,
    blackEngineId: black.id,
    winner,
    reason,
    date: new Date().toISOString().slice(0, 10),
    deal,
    movesEngineUci,
    moves,
  };
  writeFileSync(JQ_GAME, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${JQ_GAME}: winner=${winner} (${reason}) in ${moves.length} plies`);
  process.exit(0);
} else if (mode === 'analyse-jieqi') {
  const record = JSON.parse(readFileSync(JQ_GAME, 'utf8')) as JqGameRecord;
  const pub = jieqiPublicDeal(record.deal, record.moves.map(parseJqMove));
  const states: JieqiGameState[] = [createInitialJieqiState('pikafish-article-jq-eval', pub)];
  for (const [i, t] of record.moves.entries()) {
    const next = applyJieqiMove(states[i]!, parseJqMove(t));
    if (next === states[i]) throw new Error(`ply ${i + 1}: ${t} illegal from public root`);
    states.push(next);
  }
  writeFileSync(JQ_L7_ROWS, '');
  writeFileSync(JQ_L8_ROWS, '');
  for (let i = 0; i < record.moves.length; i += 1) {
    const turn: Side = i % 2 === 0 ? 'red' : 'black';
    const fen = jieqiStateToPikafishFen(states[i]!, { public: true });
    // Level 7 served budget (depth 13, 500ms); Level 8 served budget (2500ms on Apple Silicon
    // reaches depth 25+ cleanly; keeps the whole game fast while showing the real L7 vs L8 gap).
    const l7Ev = await jieqiLiveEngineMove('pikafish-jieqi-level-7', fen, {
      newGame: i === 0,
      adjudicationRule: 'jqe-v1',
    });
    const l8Ev = await jieqiLiveEngineMove('pikafish-jieqi-strongest', fen, {
      movetimeMs: 2_000,
      newGame: i === 0,
      adjudicationRule: 'jqe-v1',
    });
    const l7Row: EvalRow = {
      id: `p${i}`,
      ply: i,
      turn,
      best: l7Ev.best,
      cp: l7Ev.cp,
      mate: l7Ev.mate,
      redScore: scoreToRed(turn, l7Ev.cp, l7Ev.mate),
      depth: l7Ev.depth,
      nodes: l7Ev.nodes,
      pv: l7Ev.pv ?? [],
    };
    const l8Row: EvalRow = {
      id: `p${i}`,
      ply: i,
      turn,
      best: l8Ev.best,
      cp: l8Ev.cp,
      mate: l8Ev.mate,
      redScore: scoreToRed(turn, l8Ev.cp, l8Ev.mate),
      depth: l8Ev.depth,
      nodes: l8Ev.nodes,
      pv: l8Ev.pv ?? [],
    };
    appendFileSync(JQ_L7_ROWS, `${JSON.stringify(l7Row)}\n`);
    appendFileSync(JQ_L8_ROWS, `${JSON.stringify(l8Row)}\n`);

    if (jqTouchesHidden(states[i]!, record.moves[i]!)) {
      const mUci = jieqiMoveToPikafishUci(parseJqMove(record.moves[i]!));
      const mEv = await jieqiLiveEngineMove('pikafish-jieqi-strongest', fen, {
        movetimeMs: 1_500,
        searchMoves: [mUci],
        adjudicationRule: 'jqe-v1',
      });
      const mRow: EvalRow = {
        id: `m${i}`,
        ply: i,
        turn,
        best: mEv.best,
        cp: mEv.cp,
        mate: mEv.mate,
        redScore: scoreToRed(turn, mEv.cp, mEv.mate),
        depth: mEv.depth,
        nodes: mEv.nodes,
        pv: mEv.pv ?? [],
      };
      appendFileSync(JQ_L8_ROWS, `${JSON.stringify(mRow)}\n`);
    }
    console.log(
      `jq eval ply ${i}/${record.moves.length}: L7=${l7Row.redScore} (d${l7Row.depth}) L8=${l8Row.redScore} (d${l8Row.depth})`,
    );
  }
  console.log(`wrote ${JQ_L7_ROWS} and ${JQ_L8_ROWS}`);
  process.exit(0);
} else if (mode === 'build-jieqi') {
  const record = JSON.parse(readFileSync(JQ_GAME, 'utf8')) as JqGameRecord;
  const pub = jieqiPublicDeal(record.deal, record.moves.map(parseJqMove));
  const root = createInitialJieqiState('pikafish-article-jq-build', pub);
  const states: JieqiGameState[] = [root];
  for (const [i, t] of record.moves.entries()) {
    const next = applyJieqiMove(states[i]!, parseJqMove(t));
    if (next === states[i]) throw new Error(`ply ${i + 1}: ${t} illegal from public root`);
    states.push(next);
  }
  const readMap = (p: string): Map<string, EvalRow> =>
    new Map(
      readFileSync(p, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as EvalRow)
        .map((r) => [r.id, r]),
    );
  const l7Map = readMap(JQ_L7_ROWS);
  const l8Map = readMap(JQ_L8_ROWS);
  const finalScore = record.winner === 'red' ? 1 : record.winner === 'black' ? 0 : 0.5;
  const l7RedScore = [...record.moves.map((_, i) => l7Map.get(`p${i}`)!.redScore), finalScore];
  const l8RedScore = [...record.moves.map((_, i) => l8Map.get(`p${i}`)!.redScore), finalScore];
  const best = record.moves.map((_, i) => {
    const u = l8Map.get(`p${i}`)!.best;
    return u ? jqFromEngine(u) : '';
  });
  const moveScore = record.moves.map((t, i) =>
    jqTouchesHidden(states[i]!, t) ? (l8Map.get(`m${i}`)?.redScore ?? null) : null,
  );
  const base = { rootFen: '', moves: record.moves, redScore: l8RedScore, best, moveScore };
  const marks = judgedMoves(base);
  const sidelines: EngineSideline[] = [];
  for (const m of marks) {
    const i = m.ply - 1;
    let s = states[i]!;
    const line: string[] = [];
    for (const u of (l8Map.get(`p${i}`)?.pv ?? []).slice(0, 6)) {
      const t = jqFromEngine(u);
      if (jqTouchesHidden(s, t)) break;
      const next = applyJieqiMove(s, parseJqMove(t));
      if (next === s) break;
      line.push(t);
      s = next;
    }
    if (line.length) sidelines.push({ ply: i, moves: line, redScoreEnd: l8RedScore[i]! });
  }
  const shapes: Record<number, { kind: 'arrow'; brush: string; orig: string; dest: string }[]> = {};
  for (const m of marks) {
    if (sidelines.some((s) => s.ply === m.ply - 1) || !m.best) continue;
    const { from, to } = parseJqMove(m.best);
    shapes[m.ply - 1] = [{ kind: 'arrow', brush: 'green', orig: from, dest: to }];
  }
  const rootFen = jieqiStateToDealtFen(root);
  const intro =
    `${record.red} (Red) against ${record.black} (Black), played at their served Mistboard jieqi settings ` +
    `with both engines reading only the public face-down board. The graph compares Level 7's and Level 8's evaluation of every position.`;
  const tree = annotateFromEngine({
    ...base,
    rootFen,
    sidelines,
    shapes,
    intro,
  });
  const resultTag = record.winner === 'red' ? '1-0' : record.winner === 'black' ? '0-1' : '1/2-1/2';
  const orientation: Side = record.winner === 'black' ? 'black' : 'red';
  writePlan('pikafish-jieqi', 'plan', {
    create: {
      owner: 'mistboard',
      name: 'Jieqi: Pikafish Level 7 vs Level 8',
      description:
        'A full jieqi game between Pikafish Level 7 and Pikafish Level 8 at Mistboard server settings, evaluated on public positions by both levels. From mistboard.com/blog/pikafish.',
      visibility: 'public',
      chapter: {
        name: `${record.red} vs ${record.black}`,
        variant: 'jieqi',
        orientation,
        tree,
        tags: {
          red: record.red,
          black: record.black,
          result: resultTag,
          event: 'Mistboard jieqi bot match, served settings',
          date: record.date,
        },
        scoreSeries: {
          side: 'red',
          series: [
            { name: 'Pikafish Level 7', color: 'a', values: l7RedScore },
            { name: 'Pikafish Level 8', color: 'b', values: l8RedScore },
          ],
        },
      },
    },
    ops: [],
  });
  const pct = (x: number) => Math.round(x * 1000) / 10;
  const mover = (i: number): Side => (i % 2 === 0 ? 'red' : 'black');
  const decisions = record.moves.flatMap((t, i) => {
    if (!jqTurnsOver(states[i]!, t)) return [];
    const forMover = (r: number) => (mover(i) === 'red' ? r : 1 - r);
    return [
      {
        ply: i + 1,
        mover: mover(i),
        playedWin: pct(forMover(moveScore[i]!)),
        realizedWin: pct(forMover(l8RedScore[i + 1]!)),
      },
    ];
  });
  writeFileSync(
    JQ_LUCK,
    `${JSON.stringify(
      {
        engineId: 'jieqi-engine',
        source: 'PikaJieQi Level 8 (bc398e6e), public positions',
        decisions,
      },
      null,
      2,
    )}\n`,
  );
  report(marks, sidelines);
  console.log(`${decisions.length} turn-overs graded; wrote ${JQ_LUCK}`);
  process.exit(0);
} else {
  throw new Error(
    'mode: play-xiangqi | analyse-xiangqi | build-xiangqi | play-jieqi | analyse-jieqi | build-jieqi',
  );
}
