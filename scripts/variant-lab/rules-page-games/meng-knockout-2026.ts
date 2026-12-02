// Meng Fanrui's 17 knockout games at the 2026 National Xiangqi Individual
// Championship (Changchun, 24 to 28 November), as one @mistboard study with a
// chapter per game, annotated by the pipeline (scripts/study-annotate.ts). The
// studies behind the article blog/meng-fanrui-2026-national-title.
//
//   npx tsx scripts/variant-lab/rules-page-games/meng-knockout-2026.ts check --evals <evals.jsonl>
//   npx tsx scripts/variant-lab/rules-page-games/meng-knockout-2026.ts build --evals <evals.jsonl>
//   npm run study:edit -- --plan scripts/variant-lab/rules-page-games/plans/meng-knockout-2026.plan.json
//
// The evals are a Pikafish pass (pikafish.ref on the CC0 net, 5M nodes, one
// thread, WDL on) over every position of the 17 records, one line per game with
// cp_red, exp_red, best and played per ply; ranks 0-9 as 01xq writes them. It is
// kept in the private analysis folder beside the script that made it
// (docs-private/analysis/meng-fanrui-2026-knockout/), so this builder takes its
// path. No search here: lines.py adds the full engine line (pv) for each marked
// move, and a sideline is its first 8 plies.
//
// The pass searched each position with the game's moves before it, so a
// position the side to move can repeat may score as a draw. In these records
// that changes no mark: the one repeat with marks around it (round of 16, game
// 2, after moves 69 and 71) scores the same before and after the repeat.
import { readFileSync } from 'node:fs';
import {
  applyXiangqiRecordMove,
  createInitialStandardXiangqiState,
  isStandardXiangqiLegalMove,
  parseJudgmentComment,
  resumeAdjudicatedDraw,
  type XiangqiGameState,
  type XiangqiSquare,
} from '@mistboard/game';
import { judgmentCommentI18n } from '../../../apps/server/src/xiangqi-judgment-comment-i18n.ts';
import {
  annotateFromEngine,
  type EngineSideline,
  judgedMoves,
  type StudyNode,
} from '../../study-annotate.ts';
import { cli, report, writePlan } from './common.ts';

const { mode, arg } = cli();

const EVENT = '2026 National Xiangqi Individual Championship';
const MENG = '孟繁睿';
const NAMES: Record<string, string> = {
  孟繁睿: 'Meng Fanrui',
  杨辉: 'Yang Hui',
  陆伟韬: 'Lu Weitao',
  曹岩磊: 'Cao Yanlei',
  程宇东: 'Cheng Yudong',
  王禹博: 'Wang Yubo',
};
const ROUND: Record<string, string> = {
  R32: 'Round of 32',
  R16: 'Round of 16',
  QF: 'Quarterfinal',
  SF: 'Semifinal',
  Final: 'Final',
};

type Meta = { id: string; date: string; tc: 'slow' | 'rapid' | 'blitz'; guid: string };
/** Play order. Dates, game order and record ids from 01xq's list of Meng's games;
 *  rapid (10+5) and blitz (5+3) follow the event's tie format by game number. */
export const GAMES: readonly Meta[] = [
  { id: 'R32-1', date: '2026-11-24', tc: 'slow', guid: '001093E3D26193' },
  { id: 'R32-2', date: '2026-11-24', tc: 'slow', guid: '001093B4564CF2' },
  { id: 'R16-1', date: '2026-11-25', tc: 'slow', guid: '0010937830D63C' },
  { id: 'R16-2', date: '2026-11-25', tc: 'slow', guid: '00109397371C50' },
  { id: 'R16-3', date: '2026-11-25', tc: 'rapid', guid: '001093CAD3386E' },
  { id: 'R16-4', date: '2026-11-25', tc: 'rapid', guid: '0010934226F340' },
  { id: 'R16-5', date: '2026-11-25', tc: 'blitz', guid: '0010937097958C' },
  { id: 'QF-1', date: '2026-11-26', tc: 'slow', guid: '001093F06A96E0' },
  { id: 'QF-2', date: '2026-11-26', tc: 'slow', guid: '00109338C0B4D1' },
  { id: 'QF-3', date: '2026-11-26', tc: 'rapid', guid: '00109344DA6908' },
  { id: 'QF-4', date: '2026-11-26', tc: 'rapid', guid: '001093505240BE' },
  { id: 'SF-1', date: '2026-11-27', tc: 'slow', guid: '0010938BE7B2CC' },
  { id: 'SF-2', date: '2026-11-27', tc: 'slow', guid: '001093D22FD1BF' },
  { id: 'Final-1', date: '2026-11-28', tc: 'slow', guid: '001093592C4B34' },
  { id: 'Final-2', date: '2026-11-28', tc: 'slow', guid: '0010937DF5346F' },
  { id: 'Final-3', date: '2026-11-28', tc: 'rapid', guid: '001093B2768820' },
  { id: 'Final-4', date: '2026-11-28', tc: 'rapid', guid: '0010938ACF4D44' },
];

/** Notes on turning points, by game and 1-based ply, from the evals alone. */
const NOTES: Record<string, Record<number, string>> = {
  'R16-1': {
    56: 'Three chariot and advisor moves in a row take Black from a level game to a lost one.',
    61: 'Red gives most of it back: after this horse move the game is close to level again.',
    76: 'The losing move. Black does not get another chance.',
  },
  'R16-2': {
    137: 'The engine has the ending level after this advisor move. Black reaches a level position four times in the next twelve moves, and each time lets Red back in.',
    143: 'The same position has come round twice. Red changes course with the horse instead of repeating, and the game is level again.',
    160: 'The last chance goes. From here Red is winning for good.',
  },
  'R16-5': {
    98: 'The turn of the blitz game: this advisor move takes Black from level to lost.',
    99: 'Red lets some of it go, but Black has one more chance.',
    100: 'And misses it. Red finishes the game on move 53.',
  },
  'SF-2': {
    52: 'The first turn: this horse move gives Red a winning position.',
    53: 'Red gives most of it back, and the game stays about level for the next ten moves.',
    74: 'The second turn, and the one that decides it. The engine finds no defence for Black after this.',
  },
  'Final-1': {
    29: 'Red, close to winning, lets Black back into the game with this horse move.',
    30: 'Black answers with a horse move of his own, and this one loses.',
  },
  'Final-2': {
    46: 'The turning point. After this chariot move Red is clearly better, and he never lets it go.',
  },
  'Final-4': {
    81: "Black's best moment of the game: after this horse move he is winning outright.",
    82: 'Black lets the advantage go with this cannon move. The game is about level from here and ends in the draw that decided the title.',
  },
};

type Ply = {
  ply: number;
  cp_red: number | null;
  mate_red: number | null;
  exp_red: number | null;
  best: string | null;
  pv?: string[];
  played: string | null;
};
type Rec = { id: string; red: string; black: string; result: string; nodes: number; plies: Ply[] };

const shift = (u: string): string =>
  u.replace(
    /^([a-i])(\d)([a-i])(\d)$/,
    (_, a, r1, b, r2) => `${a}${Number(r1) + 1}${b}${Number(r2) + 1}`,
  );
const move = (t: string): { from: XiangqiSquare; to: XiangqiSquare } => {
  const m = /^([a-i](?:10|\d))([a-i](?:10|\d))$/.exec(t)!;
  return { from: m[1] as XiangqiSquare, to: m[2] as XiangqiSquare };
};

function load(path: string): Map<string, Rec> {
  return new Map(
    readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Rec)
      .map((r) => [r.id, r]),
  );
}

function replay(rec: Rec): { moves: string[]; states: XiangqiGameState[] } {
  const moves = rec.plies.slice(0, -1).map((p) => shift(p.played!));
  const states = [createInitialStandardXiangqiState(`meng-2026-${rec.id}`)];
  for (const [i, t] of moves.entries()) {
    if (!isStandardXiangqiLegalMove(resumeAdjudicatedDraw(states[i]!), move(t)))
      throw new Error(`${rec.id} ply ${i + 1}: ${t} is illegal`);
    states.push(applyXiangqiRecordMove(states[i]!, move(t)));
  }
  return { moves, states };
}

const englishName = (zh: string): string => {
  const en = NAMES[zh];
  if (!en) throw new Error(`no English name for ${zh}`);
  return en;
};
const gameLabel = (m: Meta): string => {
  const [round, g] = m.id.split('-') as [string, string];
  const tc = m.tc === 'slow' ? '' : `, ${m.tc}`;
  return `${ROUND[round]}, game ${g}${tc}`;
};
const resultFor = (r: string): string => (r === '1/2-1/2' ? '½-½' : r);
const _evalAfter = (p: Ply): string => {
  if (p.mate_red != null) return `mate in ${Math.abs(p.mate_red)}`;
  if (p.cp_red == null) return '';
  const v = p.cp_red / 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
};
function translate(node: StudyNode): void {
  for (const c of node.annotations?.comments ?? []) {
    const j = parseJudgmentComment(c.text);
    if (j) (c as { i18n?: unknown }).i18n = judgmentCommentI18n(j);
  }
  node.children.forEach(translate);
}

/** The engine's line from a position: its principal variation, cut at
 *  LINE_PLIES and at the first move our rules reject. Falls back to the best
 *  move alone when the pass kept no line. */
const LINE_PLIES = 12;
function engineLine(rec: Rec, from: XiangqiGameState, ply: number, best: string): string[] {
  const pv = (rec.plies[ply]?.pv ?? []).map(shift);
  if (pv[0] !== best) return [best];
  const line: string[] = [];
  let state = from;
  for (const t of pv.slice(0, LINE_PLIES)) {
    const live = resumeAdjudicatedDraw(state);
    if (!isStandardXiangqiLegalMove(live, move(t))) break;
    line.push(t);
    state = applyXiangqiRecordMove(live, move(t));
  }
  return line.length ? line : [best];
}

function chapter(meta: Meta, rec: Rec, log: boolean) {
  const { moves, states } = replay(rec);
  const side = rec.red === MENG ? 'red' : rec.black === MENG ? 'black' : null;
  if (!side) throw new Error(`${rec.id}: Meng on neither side`);
  const redScore = rec.plies.map((p) => {
    if (p.exp_red == null) throw new Error(`${rec.id} ply ${p.ply}: no expected score`);
    return p.exp_red;
  });
  const best = rec.plies.slice(0, -1).map((p) => (p.best ? shift(p.best) : null));
  const base = { rootFen: '', moves, redScore, best };
  const marks = judgedMoves(base);
  const sidelines: EngineSideline[] = marks
    .filter(
      (m) =>
        m.best &&
        isStandardXiangqiLegalMove(resumeAdjudicatedDraw(states[m.ply - 1]!), move(m.best)),
    )
    .map((m) => ({
      ply: m.ply - 1,
      moves: engineLine(rec, states[m.ply - 1]!, m.ply - 1, m.best!),
      redScoreEnd: redScore[m.ply - 1]!,
    }));
  const red = englishName(rec.red);
  const black = englishName(rec.black);
  const url = `https://www.01xq.com/xqgame/gview.asp?id=${meta.guid}`;
  const intro =
    `Game record from 01xq.com (${url}). ${EVENT}, Changchun, ${gameLabel(meta).toLowerCase()}: ` +
    `${red} (red) vs ${black} (black), ${resultFor(rec.result)}. ` +
    `Marks and branches from Pikafish at ${(rec.nodes / 1e6).toLocaleString('en-US')} million nodes a position.`;
  const tree = annotateFromEngine({
    ...base,
    sidelines,
    comments: NOTES[rec.id] ?? {},
    intro,
  });
  translate(tree.root);
  if (log) {
    console.log(
      `\n== ${rec.id} ${red} vs ${black} ${rec.result}, Meng ${side}, ${moves.length} plies`,
    );
    report(marks, sidelines);
  }
  const meng = side === 'red' ? redScore : redScore.map((x) => 1 - x);
  return {
    name: `${gameLabel(meta)}: ${red} vs ${black}, ${resultFor(rec.result)}`,
    variant: 'xiangqi',
    orientation: side,
    tree,
    tags: {
      red,
      black,
      result: rec.result,
      event: EVENT,
      date: meta.date,
      round: gameLabel(meta),
      site: url,
    },
    scoreSeries: {
      side,
      series: [
        { name: 'Pikafish', color: 'a', values: meng.map((x) => Math.round(x * 1e4) / 1e4) },
      ],
    },
  };
}

const recs = load(arg('--evals'));
if (mode === 'check' || mode === 'build') {
  const chapters = GAMES.map((m) => {
    const rec = recs.get(m.id);
    if (!rec) throw new Error(`no evals for ${m.id}`);
    return chapter(m, rec, mode === 'check');
  });
  if (mode === 'build') {
    const [first, ...rest] = chapters;
    const path = writePlan('meng-knockout-2026', 'plan', {
      create: {
        owner: 'mistboard',
        name: 'Meng Fanrui: the 2026 national knockout, all 17 games',
        description:
          'Every game of Meng Fanrui’s run to the 2026 National Xiangqi Individual Championship title in Changchun, round of 32 to the final, slow games and tiebreaks. Game records from 01xq.com; marks and branches from Pikafish.',
        visibility: 'public',
        chapter: first,
      },
      ops: rest.map(({ variant: _variant, ...c }, i) => ({ op: 'add', ref: `g${i + 2}`, ...c })),
    });
    console.log(path);
  }
} else {
  throw new Error('mode: check | build');
}
