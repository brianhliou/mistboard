/**
 * Proves every problem in scripts/data/weekly-problems.json.
 *
 *   node scripts/weekly-problems/check.mjs            # exit 1 if any is unsound
 *   node scripts/weekly-problems/check.mjs --write    # also refresh the proved fields
 *
 * The test (scripts/weekly-problems.test.mjs) runs the same function, so a
 * problem added without a sound proof fails CI.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inCheck, judge, moveCode, parseFen, play, ROLE_NAMES } from './solver.mjs';

export const DATA_FILE = new URL('../data/weekly-problems.json', import.meta.url);
export const loadProblems = () => JSON.parse(readFileSync(DATA_FILE, 'utf8'));

const LOCALES = ['en', 'zh-Hans', 'zh-Hant'];
const BLACK = -1;

function positionAfter(fen, moves) {
  let { board } = parseFen(fen);
  for (const move of moves) board = play(board, moveCode(move));
  return board;
}

/** The proved tree as `{ reply, answer, next }`, plus any other mating last moves. */
function compact(defences) {
  return defences.map(({ reply, answers }) => ({
    reply,
    answer: answers[0].move,
    ...(answers.length > 1 ? { alsoMates: answers.slice(1).map((a) => a.move) } : {}),
    ...(answers[0].defences.length > 0 ? { next: compact(answers[0].defences) } : {}),
  }));
}

/** Every line of the tree, as move lists from the first move to the last. */
export function allLines(key, defences) {
  const out = [];
  const walk = (nodes, path) => {
    for (const node of nodes) {
      for (const answer of [node.answer, ...(node.alsoMates ?? [])]) {
        const line = [...path, node.reply, answer];
        if (node.next && answer === node.answer) walk(node.next, line);
        else out.push(line);
      }
    }
  };
  walk(defences, [key]);
  return out;
}

/** What is wrong with one problem (empty when it is sound), and what was proved. */
export function checkProblem(problem) {
  const faults = [];
  const { board, side } = parseFen(problem.fen);
  if (side !== 1) return { faults: ['Red is not to move'], proved: null };
  if (![2, 3].includes(problem.mateIn)) faults.push(`mate in ${problem.mateIn} is outside 2 to 3`);
  const report = judge(problem.fen, problem.mateIn);
  faults.push(...report.faults);
  if (!report.sound) return { faults, proved: null };

  const defences = compact(report.tree.defences);
  const lines = allLines(report.tree.key, defences);
  if (!lines.some((line) => line.join(' ') === problem.solution.join(' '))) {
    faults.push(`the printed solution is not in the proved tree: ${problem.solution.join(' ')}`);
  }
  if (problem.solution.length !== problem.mateIn * 2 - 1) {
    faults.push(`the printed solution is ${problem.solution.length} plies, not the full length`);
  }
  // No legal move also wins in xiangqi, but a reader told "mate" expects a check.
  for (const line of lines) {
    if (!inCheck(positionAfter(problem.fen, line), BLACK)) {
      faults.push(`${line.join(' ')} ends without a check`);
    }
  }
  return {
    faults,
    proved: {
      defences,
      exact: {
        method:
          'Exhaustive full-width search: every legal first move, quiet moves and captures as well as checks, against every reply.',
        firstMovesTried: report.firstMoves,
        onlyFirstMove: report.keys[0].move,
        firstMoveIsCheck: report.keys[0].check,
        fasterMate: false,
        choiceOnlyAtLastMove: report.lastMoveChoices,
        endsIn: 'checkmate in every line',
      },
      matingPieces: [
        ...new Set(
          lines.map((line) => {
            const last = moveCode(line.at(-1));
            return ROLE_NAMES[positionAfter(problem.fen, line)[last & 127]];
          }),
        ),
      ],
      pieces: board.filter((p) => p !== 0).length,
    },
  };
}

/** Faults in the texts: a missing language, or the wrong number of hints. */
export function checkTexts(problem) {
  const faults = [];
  const texts = [
    ['title', problem.title],
    ['fun', problem.fun],
    ['success', problem.lesson.success],
    ...problem.lesson.hints.map((hint, i) => [`hint ${i + 1}`, hint]),
  ];
  for (const [name, text] of texts) {
    for (const locale of LOCALES) if (!text?.[locale]?.trim()) faults.push(`${name}: no ${locale}`);
    if (/—/.test(text.en)) faults.push(`${name}: em dash`);
    if (/\b(king|rook|knight|pawn|bishop|square)s?\b/i.test(text.en)) {
      faults.push(`${name}: a chess word in "${text.en}"`);
    }
  }
  // Read before the first move: a coordinate there points at the answer.
  for (const text of [problem.title, problem.fun]) {
    if (/\b[a-i](10|[1-9])\b/.test(text.en)) faults.push(`names a point: "${text.en}"`);
  }
  if (problem.lesson.hints.length !== problem.mateIn) faults.push('needs one hint per red move');
  return faults;
}

function main() {
  const data = loadProblems();
  const write = process.argv.includes('--write');
  let bad = 0;
  for (const problem of data.problems) {
    const { faults, proved } = checkProblem(problem);
    faults.push(...checkTexts(problem));
    if (faults.length > 0) bad += 1;
    console.log(
      `${faults.length > 0 ? 'BAD ' : 'ok  '} ${problem.order}. ${problem.title.en}: mate in ${problem.mateIn}` +
        (proved
          ? `, ${proved.exact.onlyFirstMove} only (${proved.exact.firstMovesTried.total} first moves tried, ${proved.exact.firstMovesTried.quiet} quiet), ${allLines(proved.exact.onlyFirstMove, proved.defences).length} lines`
          : ''),
    );
    for (const fault of faults) console.log(`       ${fault}`);
    if (write && proved) {
      problem.pieces = proved.pieces;
      problem.matingPieces = proved.matingPieces;
      problem.defences = proved.defences;
      problem.verification = { ...problem.verification, exact: proved.exact };
    }
  }
  if (write) writeFileSync(DATA_FILE, `${JSON.stringify(data, null, 2)}\n`);
  process.exit(bad > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
