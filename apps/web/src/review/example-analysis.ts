// What an analysis looks like, for a signed-out viewer who has none: a fixed
// example from another game, shown above the sign-in button in the slot the
// viewer's own analysis would fill. Loaded on demand by tree-review.ts, so a
// signed-in viewer and an analysed game never pay for it.
//
// It takes no arguments on purpose: nothing here can read the viewer's game.
import { formatXiangqiMoves, winPercentK, type XiangqiMove } from '@mistboard/game';
import { t } from '../i18n/catalog.js';
import { currentXiangqiNotationStyle } from '../xiangqi-notation.js';
import { createAdvantageChart } from './advantage-chart.js';
import { formatEval } from './engine/eval-format.js';
import './example-analysis.css';
import {
  EXAMPLE_BEST_MOVE,
  EXAMPLE_BEST_PLAYED_PLIES,
  EXAMPLE_CENTIPAWNS,
  EXAMPLE_DEPTH,
  EXAMPLE_ENGINE_ID,
  EXAMPLE_MOVES,
  EXAMPLE_PHASES,
} from './example-analysis-data.js';
import { computeGameAnalysis, judgmentGlyph } from './game-analysis.js';
import { adviceJudgment, bestMoveQuote, defaultFormatBestMove } from './move-advice-text.js';

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createExampleAnalysis(): HTMLElement {
  const analysis = computeGameAnalysis(
    {
      engineId: EXAMPLE_ENGINE_ID,
      depth: EXAMPLE_DEPTH,
      plies: EXAMPLE_CENTIPAWNS.map((cp, ply) => ({ ply, cp, mate: null, best: null })),
    },
    { bestPlayedPlies: new Set(EXAMPLE_BEST_PLAYED_PLIES) },
  );
  const moves = EXAMPLE_MOVES.split(' ').map((uci) => {
    const [, from, to] = /^([a-i]\d+)([a-i]\d+)$/.exec(uci)!;
    return { from, to } as XiangqiMove;
  });
  const cursor = moves.length;

  const root = el('section', 'review-example-analysis');
  // Its own inks: a jungle or gomoku page must not recolour a xiangqi game.
  root.dataset.seatInkFamily = 'xiangqi';
  root.setAttribute('aria-label', t('replay.exampleAnalysisTitle'));
  root.append(el('p', 'review-example-analysis__title', t('replay.exampleAnalysisTitle')));

  const chart = createAdvantageChart(analysis.evals, {
    onJump: () => {},
    winK: winPercentK(EXAMPLE_ENGINE_ID),
    phases: EXAMPLE_PHASES,
    phaseLabels: {
      opening: t('summary.opening'),
      middlegame: t('summary.middlegame'),
      endgame: t('summary.endgame'),
    },
  });
  chart.setPly(cursor);
  // A picture, not a control: CSS takes the pointer off it.
  const plot = el('div', 'review-example-analysis__chart');
  plot.setAttribute('role', 'img');
  plot.setAttribute('aria-label', t('replay.exampleAnalysisChart'));
  plot.append(chart.el);

  const judgment = analysis.moves[cursor - 1]?.judgment ?? null;
  const label = formatXiangqiMoves(moves, currentXiangqiNotationStyle()).at(-1) ?? '';
  const note = el('p', 'review-example-analysis__note');
  note.append(
    el(
      'strong',
      'review-example-analysis__move',
      `${Math.ceil(cursor / 2)} ${label}${judgmentGlyph(judgment)?.suffix ?? ''}`,
    ),
    ' ',
    el(
      'span',
      'review-example-analysis__score',
      formatEval(EXAMPLE_CENTIPAWNS[cursor] ?? null, null),
    ),
    ' ',
    el(
      'span',
      'review-example-analysis__advice',
      (judgment ? adviceJudgment(judgment) : '') +
        bestMoveQuote(defaultFormatBestMove(EXAMPLE_BEST_MOVE)),
    ),
  );

  root.append(plot, note, accuracyTable(analysis));
  return root;
}

/** Above 600px only (example-analysis.css): a phone's real analysis shows none. */
function accuracyTable(analysis: ReturnType<typeof computeGameAnalysis>): HTMLElement {
  const table = el('table', 'review-example-analysis__table') as HTMLTableElement;
  const head = table.createTHead().insertRow();
  head.append(document.createElement('td'));
  for (const heading of [
    t('summary.accuracy'),
    t('summary.inaccuracyMany'),
    t('summary.mistakeMany'),
    t('summary.blunderMany'),
  ]) {
    const cell = el('th', '', heading);
    cell.setAttribute('scope', 'col');
    head.append(cell);
  }
  const body = table.createTBody();
  for (const [name, side] of [
    [t('summary.red'), analysis.red],
    [t('summary.black'), analysis.black],
  ] as const) {
    const row = body.insertRow();
    const cell = el('th', '', name);
    cell.setAttribute('scope', 'row');
    row.append(cell);
    for (const value of [
      `${Math.round(side.accuracy)}%`,
      side.inaccuracies,
      side.mistakes,
      side.blunders,
    ])
      row.insertCell().textContent = String(value);
  }
  return table;
}
