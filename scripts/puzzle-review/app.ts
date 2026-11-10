import { renderXiangqiOgBoardSvg } from '../../packages/board-render/src/xiangqi-og-board.ts';
import { formatXiangqiAlgebraicMove } from '../../packages/game/src/xiangqi-notation-format.ts';
import {
  pikafishUciToXiangqiSquares,
  xiangqiMoveToPikafishUci,
} from '../../packages/game/src/xiangqi-uci.ts';
import {
  type AssistantReview,
  chance,
  positionAt,
  type ReviewCase,
  type ReviewSummary,
  scoreLabel,
  traceLine,
  verdictLabels,
} from './model.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);
const select = (id: string) => $<HTMLSelectElement>(id);
const colors = ['#237d5e', '#bc7c2b', '#587dae'];
const dispositionNames: Record<string, string> = {
  keep: 'Passes the filter',
  'withhold-candidate': 'Flagged by the filter',
  'shorter-replacement': 'Filter proposes shortening',
  'needs-review': 'Search is inconclusive',
};
type Data = {
  snapshotSha256: string;
  cases: ReviewCase[];
  sampleIds: string[];
  engine: unknown;
  policy: unknown;
  searchLabels?: string[];
  preferredBudgetIndex?: number;
  budgetExperiment?: unknown;
};
type Saved = { puzzleHash: string; verdict: string; note: string; updatedAt: string };
const requestedCode = decodeURIComponent(location.hash.slice(1));
const data: Data = await fetch('data.json').then((r) => r.json());
let assistant: {
  snapshotSha256: string;
  reviews: Record<string, AssistantReview>;
  summary?: ReviewSummary;
} = await fetch('assistant-reviews.json', { cache: 'no-store' }).then((r) => r.json());
let saved: Record<string, Saved> = await fetch('/api/reviews', { cache: 'no-store' }).then((r) =>
  r.ok ? r.json() : {},
);
let list: ReviewCase[] = [],
  current: ReviewCase,
  positionPly = 0,
  rank = 0,
  forced = false,
  step = 0,
  flip = false;
let trace: ReturnType<typeof traceLine>;
let autoplay: ReturnType<typeof setInterval> | undefined;

const assessment = (c: ReviewCase) => {
  const r = assistant.reviews[c.id];
  return r?.puzzleHash === c.puzzleHash ? r : undefined;
};
const evidence = () => current.positions.find((p) => p.solutionPly === positionPly);
const lines = () => evidence()?.searches[Number(select('budget').value)]?.lines ?? [];
const activeLine = () => (rank < 0 ? undefined : lines()[rank]);
const lastScores = (c: ReviewCase) =>
  c.positions.find((p) => p.solutionPly === (c.decision.firstProblemPly ?? 0))?.searches.at(-1)
    ?.lines ?? [];
const boundaryDistance = (c: ReviewCase) => {
  const s = lastScores(c);
  const best = chance(s[0]?.score);
  if (best === null || c.decision.reason === 'no-choice-at-root') return Number.POSITIVE_INFINITY;
  const immediate = s[0]?.score.mate === 1;
  const alternative = immediate ? s.find((line) => line.score.mate !== 1) : s[1];
  const second = chance(alternative?.score);
  if (second === null) return Number.POSITIVE_INFINITY;
  return Math.abs(Math.min(best - 0.8, immediate ? 0.8 - second : best - second - 0.35));
};
const text = (tag: string, content: string, className?: string) => {
  const e = document.createElement(tag);
  e.textContent = content;
  if (className) e.className = className;
  return e;
};
function stop() {
  if (autoplay) clearInterval(autoplay);
  autoplay = undefined;
  $('play').textContent = '▶ Play';
}
function progress() {
  const reviewed = data.sampleIds.filter((id) => assistant.reviews[id]).length;
  $('progress').textContent = `Assistant review: ${reviewed} / ${data.sampleIds.length}`;
}
function showView(evidenceView: boolean) {
  stop();
  $('decision-summary').hidden = evidenceView;
  $('evidence-toolbar').hidden = !evidenceView;
  $('evidence-workspace').hidden = !evidenceView;
  $('summary-tab').setAttribute('aria-pressed', String(!evidenceView));
  $('evidence-tab').setAttribute('aria-pressed', String(evidenceView));
  const url = new URL(location.href);
  url.hash = evidenceView ? current.code : 'summary';
  history.replaceState(null, '', url);
}
function renderSummary() {
  const reviewed = data.cases.filter((c) => data.sampleIds.includes(c.id) && assessment(c));
  const flagged = reviewed.filter((c) => c.decision.disposition === 'withhold-candidate');
  $('summary-counts').replaceChildren();
  for (const [value, label] of [
    [reviewed.length, 'cases reviewed by me'],
    [
      flagged.filter((c) => assessment(c)?.verdict === 'retire').length,
      'flagged cases: recommend retiring',
    ],
    [
      flagged.filter((c) => assessment(c)?.verdict === 'curate').length,
      'flagged cases: preserve for curation',
    ],
    [
      flagged.filter((c) => assessment(c)?.verdict === 'deepen').length,
      'flagged cases: analyze further',
    ],
  ] as const) {
    const card = text('div', '', 'summary-stat');
    card.append(text('strong', String(value)), text('span', label));
    $('summary-counts').append(card);
  }
  $('summary-scope').textContent =
    `${reviewed.length} deliberately selected cases include ${flagged.length} flagged puzzles plus shortening proposals, passing controls and uncertain searches. These counts do not estimate the error rate across all 1,589 puzzles.`;
  const summary = assistant.snapshotSha256 === data.snapshotSha256 ? assistant.summary : undefined;
  $('summary-title').textContent =
    summary?.title ?? 'Detailed reviews are available; synthesis is pending.';
  $('summary-recommendation').textContent = summary?.recommendation ?? '';
  $('summary-findings').replaceChildren();
  for (const finding of summary?.findings ?? []) {
    const c = data.cases.find(
      (c) => c.code === finding.code && c.puzzleHash === finding.puzzleHash,
    );
    if (!c || !assessment(c)) continue;
    const card = text('article', '', 'summary-finding');
    card.append(text('h3', finding.title), text('p', finding.evidence));
    const action = text('p', '', 'finding-action');
    action.append(text('b', 'Recommendation: '), document.createTextNode(finding.action));
    const button = text('button', `Inspect example ${finding.code} →`) as HTMLButtonElement;
    button.type = 'button';
    button.onclick = () => {
      select('scope').value = 'all';
      select('filter').value = '';
      input('search').value = '';
      filterCases();
      choose(c);
      select('position').value = String(finding.ply);
      choosePosition();
      showView(true);
      window.scrollTo(0, 0);
    };
    card.append(action, button);
    $('summary-findings').append(card);
  }
  $('summary-steps').replaceChildren(...(summary?.nextSteps ?? []).map((s) => text('li', s)));
}
function filterCases(preserve = true) {
  const query = input('search').value.trim().toLowerCase(),
    filter = select('filter').value;
  list = data.cases.filter(
    (c) =>
      (select('scope').value === 'all' || data.sampleIds.includes(c.id)) &&
      (!filter ||
        (filter === 'disagree'
          ? ['curate', 'deepen'].includes(assessment(c)?.verdict ?? '')
          : c.decision.disposition === filter)) &&
      `${c.code} ${c.id} ${c.puzzle.title} ${c.decision.reason} ${c.sampleGroup ?? ''} ${assessment(c)?.reason ?? ''}`
        .toLowerCase()
        .includes(query),
  );
  list.sort((a, b) => {
    switch (select('sort').value) {
      case 'code':
        return a.code.localeCompare(b.code);
      case 'borderline':
        return boundaryDistance(a) - boundaryDistance(b);
      case 'alternative':
        return (chance(lastScores(b)[1]?.score) ?? -1) - (chance(lastScores(a)[1]?.score) ?? -1);
      default:
        return (
          (a.sampleGroup ?? 'zz').localeCompare(b.sampleGroup ?? 'zz') ||
          a.code.localeCompare(b.code)
        );
    }
  });
  renderList();
  if (!preserve || !list.some((c) => c.id === current?.id)) {
    const original = list.find((c) => c.code === '48gHj');
    if (original || list[0]) choose(original ?? list[0]!);
    else $('counter').textContent = 'No matching puzzles';
  } else navigation();
}
function renderList() {
  $('case-list').replaceChildren();
  for (const c of list) {
    const button = text('button', '') as HTMLButtonElement;
    button.className = 'case-item';
    button.dataset.code = c.code;
    button.classList.toggle('selected', c.id === current?.id);
    const dot = text('span', '', `status-dot${assessment(c) ? ' done' : ''}`);
    button.append(dot, text('b', c.code));
    button.append(
      text(
        'small',
        assessment(c)
          ? verdictLabels[assessment(c)!.verdict]
          : (dispositionNames[c.decision.disposition] ?? c.decision.disposition),
      ),
    );
    button.append(text('small', c.sampleGroup ?? c.decision.reason));
    button.onclick = () => {
      choose(c);
      $('sidebar').classList.remove('open');
    };
    $('case-list').append(button);
  }
  if (!list.length) $('case-list').append(text('p', 'No matching puzzles.', 'empty'));
}
function navigation() {
  const index = list.findIndex((c) => c.id === current?.id);
  $('counter').textContent = `${index + 1} / ${list.length}`;
  ($('previous') as HTMLButtonElement).disabled = index <= 0;
  ($('next') as HTMLButtonElement).disabled = index < 0 || index >= list.length - 1;
}
function moveCase(delta: number) {
  const i = list.findIndex((c) => c.id === current?.id),
    next = list[i + delta];
  if (next) choose(next);
}
function gameTurn(c: ReviewCase, ply: number) {
  const state = positionAt(c.puzzle, ply);
  return `${state.status.type === 'playing' && state.status.turn === 'black' ? 'Black' : 'Red'} ${c.puzzle.initial.moveNumber + ply / 2}`;
}
function choose(c: ReviewCase) {
  stop();
  current = c;
  const url = new URL(location.href);
  url.hash = c.code;
  history.replaceState(null, '', url);
  $('code').textContent = c.code;
  $('title').textContent = c.puzzle.title;
  $('group').textContent = c.sampleGroup ?? 'Full corpus';
  ($('original') as HTMLAnchorElement).href =
    `https://mistboard.com/puzzles/${encodeURIComponent(c.id)}`;
  flip = c.puzzle.initial.status.type === 'playing' && c.puzzle.initial.status.turn === 'black';
  const wanted =
    assessment(c)?.preferredPly ?? (c.code === '48gHj' ? 2 : (c.decision.firstProblemPly ?? 0));
  select('position').replaceChildren();
  for (let ply = 0; ply < c.puzzle.solution.length; ply += 2) {
    const option = document.createElement('option');
    option.value = String(ply);
    const state = positionAt(c.puzzle, ply);
    option.textContent = `${gameTurn(c, ply)} · ${formatXiangqiAlgebraicMove(state, c.puzzle.solution[ply]!) ?? 'Stored move'}${c.positions.some((p) => p.solutionPly === ply) ? '' : ' · no search'}`;
    select('position').append(option);
  }
  positionPly = Math.min(wanted, c.puzzle.solution.length - 1);
  select('position').value = String(positionPly);
  renderAssessment();
  const note = saved[c.id];
  select('your-verdict').value = note?.puzzleHash === c.puzzleHash ? note.verdict : '';
  $<HTMLTextAreaElement>('your-note').value = note?.puzzleHash === c.puzzleHash ? note.note : '';
  $('save-status').textContent = note ? 'Saved locally' : '';
  renderList();
  navigation();
  choosePosition();
  if (matchMedia('(min-width:761px)').matches)
    $('case-list').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}
function renderAssessment() {
  const a = assessment(current);
  const context = $('assistant-card').querySelector('.eyebrow');
  if (context)
    context.textContent = data.budgetExperiment
      ? 'EDITORIAL REVIEW · BEFORE BUDGET TEST'
      : 'ASSISTANT ASSESSMENT';
  $('assistant-card').className = `assessment ${a?.verdict ?? ''}`;
  $('assessment-title').textContent = a ? verdictLabels[a.verdict] : 'Review pending';
  $('assessment-reason').textContent = a
    ? a.reason
    : 'I have not yet completed a move-by-move review of this case. The filter result below is automated.';
  $('observations').replaceChildren(...(a?.observations ?? []).map((v) => text('li', v)));
  $('auto-label').textContent =
    `${data.budgetExperiment ? 'Earlier audit: ' : ''}${dispositionNames[current.decision.disposition] ?? current.decision.disposition}`;
  $('auto-reason').textContent =
    `${current.decision.reason.replaceAll('-', ' ')}${current.decision.firstProblemPly === null ? '' : ` · first flagged at ${gameTurn(current, current.decision.firstProblemPly)}`}${a ? ` · Assistant confidence: ${a.confidence}` : ''}`;
}
function choosePosition() {
  stop();
  positionPly = Number(select('position').value);
  const previousBudget = Number(select('budget').value);
  const searches = evidence()?.searches ?? [];
  const labels = data.searchLabels ?? ['1M node cap', '5M node cap'];
  select('budget').replaceChildren(
    ...labels.map((label, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = label;
      option.disabled = !searches[index]?.lines.length;
      return option;
    }),
  );
  select('budget').value = String(
    searches[previousBudget]?.lines.length
      ? previousBudget
      : searches.reduce((last, s, index) => (s?.lines.length ? index : last), -1),
  );
  rank = 0;
  forced = false;
  step = 0;
  renderChoices();
  chooseLine(lines().length ? 0 : -1);
}
function chooseLine(index: number, useForced = false) {
  stop();
  rank = index;
  forced = useForced;
  step = 0;
  const root = positionAt(current.puzzle, positionPly);
  const tokens =
    rank < 0
      ? current.puzzle.solution.slice(positionPly).map(xiangqiMoveToPikafishUci)
      : ((forced ? activeLine()?.forced?.pvUci : activeLine()?.pvUci) ?? []);
  try {
    trace = traceLine(root, tokens);
  } catch (error) {
    trace = traceLine(root, []);
    $('line-label').textContent = String(error);
  }
  renderChoices();
  $('moves').replaceChildren(
    ...trace.steps.map((m, i) => {
      const b = text('button', m.san) as HTMLButtonElement;
      b.onclick = () => {
        stop();
        step = i + 1;
        renderBoard();
      };
      return b;
    }),
  );
  renderBoard();
}
function renderChoices() {
  const root = positionAt(current.puzzle, positionPly),
    available = lines();
  $('choices').replaceChildren();
  for (const [i, line] of available.slice(0, 3).entries()) {
    const move = pikafishUciToXiangqiSquares(line.pvUci[0] ?? ''),
      name = move ? formatXiangqiAlgebraicMove(root, move) : '?';
    const card = text('article', '', 'choice');
    card.style.setProperty('--choice-color', colors[i]!);
    card.classList.toggle('active', rank === i);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Play choice ${i + 1}: ${name}`);
    card.onclick = () => chooseLine(i);
    card.onkeydown = (e) => {
      if (e.target === card && e.key === 'Enter') {
        e.preventDefault();
        chooseLine(i);
      }
    };
    const title = text('div', '', 'choice-title');
    title.append(
      text('span', String(i + 1), 'rank'),
      text('strong', name ?? '?'),
      text('span', scoreLabel(line.score), 'score'),
    );
    card.append(title);
    card.append(text('span', `Completed depth ${line.depth ?? 'unknown'}`, 'depth'));
    try {
      const t = traceLine(root, line.pvUci);
      const captures = t.steps
        .slice(0, 12)
        .filter((s) => s.captured)
        .map((s) => `${s.side === 'red' ? 'Red' : 'Black'} takes ${s.captured}`);
      card.append(
        text('p', captures.length ? captures.join(' · ') : 'No capture in the first 12 plies.'),
      );
      card.append(
        text(
          'p',
          t.steps
            .slice(0, 12)
            .map((s) => s.san)
            .join(' '),
          'pv',
        ),
      );
    } catch {
      card.append(text('p', 'Continuation requires further inspection.'));
    }
    if (line.forced) {
      const b = text(
        'button',
        `5M single-move search: ${scoreLabel(line.forced.score)} →`,
        'forced-button',
      ) as HTMLButtonElement;
      b.onclick = (e) => {
        e.stopPropagation();
        chooseLine(i, true);
      };
      card.append(b);
    }
    $('choices').append(card);
  }
  if (!available.length)
    $('choices').append(
      text(
        'p',
        'This position was not searched: the corpus audit stopped at an earlier turn. You can still play the stored solution.',
        'empty',
      ),
    );
}
function renderBoard() {
  const state = trace.states[step]!,
    height = 520,
    cell = height / 10.16,
    margin = 0.58 * cell,
    width = 9.16 * cell;
  const point = (sq: string) => {
    let f = sq.charCodeAt(0) - 97,
      r = Number(sq.slice(1));
    if (flip) {
      f = 8 - f;
      r = 11 - r;
    }
    return { x: margin + f * cell, y: margin + (10 - r) * cell };
  };
  const pieces = Object.entries(state.board).map(([sq, piece]) => ({
    file: flip ? 8 - (sq.charCodeAt(0) - 97) : sq.charCodeAt(0) - 97,
    rank: flip ? 11 - Number(sq.slice(1)) : Number(sq.slice(1)),
    ...piece,
  }));
  const source = renderXiangqiOgBoardSvg({
    files: 9,
    ranks: 10,
    pieces,
    riverBetweenRanks: [5, 6],
    palaces: [
      { fileLo: 3, fileHi: 5, rankLo: 1, rankHi: 3 },
      { fileLo: 3, fileHi: 5, rankLo: 8, rankHi: 10 },
    ],
    centerX: width / 2,
    y: 0,
    height,
    lineWidth: 1.3,
  });
  const svg = new DOMParser().parseFromString(
    source.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '),
    'image/svg+xml',
  ).documentElement;
  const namespace = 'http://www.w3.org/2000/svg';
  const overlay = document.createElementNS(namespace, 'g');
  const addCircle = (sq: string, color: string) => {
    const p = point(sq);
    const circle = document.createElementNS(namespace, 'circle');
    circle.setAttribute('cx', String(p.x));
    circle.setAttribute('cy', String(p.y));
    circle.setAttribute('r', String(cell * 0.49));
    circle.setAttribute('fill', color);
    overlay.append(circle);
  };
  if (step > 0) {
    const m = trace.steps[step - 1]!.move;
    addCircle(m.from, '#3f997c44');
    addCircle(m.to, '#3f997c66');
  }
  svg.insertBefore(overlay, svg.querySelector('g'));
  if (input('arrows').checked) {
    const arrows =
      step === 0 && rank >= 0
        ? lines()
            .slice(0, 3)
            .map((l, i) => ({ move: pikafishUciToXiangqiSquares(l.pvUci[0] ?? ''), i }))
        : trace.steps[step]
          ? [{ move: trace.steps[step]!.move, i: Math.max(rank, 0) }]
          : [];
    for (const { move, i } of arrows) {
      if (!move) continue;
      const from = point(move.from),
        to = point(move.to),
        angle = Math.atan2(to.y - from.y, to.x - from.x),
        trim = cell * 0.34;
      const x = to.x - Math.cos(angle) * trim,
        y = to.y - Math.sin(angle) * trim;
      const path = document.createElementNS(namespace, 'path');
      const head = cell * 0.22;
      path.setAttribute(
        'd',
        `M ${from.x + Math.cos(angle) * trim} ${from.y + Math.sin(angle) * trim} L ${x} ${y} M ${x - head * Math.cos(angle - 0.55)} ${y - head * Math.sin(angle - 0.55)} L ${x} ${y} L ${x - head * Math.cos(angle + 0.55)} ${y - head * Math.sin(angle + 0.55)}`,
      );
      path.setAttribute('stroke', colors[i]!);
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-width', String(cell * 0.095));
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('opacity', rank === i || step > 0 ? '.9' : '.38');
      svg.append(path);
    }
  }
  svg.setAttribute('viewBox', `-19 -17 ${width + 38} ${height + 34}`);
  for (let f = 0; f < 9; f++) {
    const label = document.createElementNS(namespace, 'text');
    label.setAttribute('x', String(margin + f * cell));
    label.setAttribute('y', String(height + 12));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', '12');
    label.setAttribute('fill', '#657267');
    label.textContent = String.fromCharCode(97 + (flip ? 8 - f : f));
    svg.append(label);
  }
  for (let r = 1; r <= 10; r++) {
    const label = document.createElementNS(namespace, 'text');
    label.setAttribute('x', '-10');
    label.setAttribute('y', String(margin + (10 - r) * cell + 4));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', '12');
    label.setAttribute('fill', '#657267');
    label.textContent = String(flip ? 11 - r : r);
    svg.append(label);
  }
  $('board').replaceChildren(document.importNode(svg, true));
  const searchEvidence = evidence()?.searches[Number(select('budget').value)]?.experiment;
  $('position-label').textContent =
    `${gameTurn(current, positionPly)} · ${searchEvidence ? `${(searchEvidence.nodes / 1_000_000).toFixed(0)}M nodes · ${(searchEvidence.elapsedMs / 1000).toFixed(1)}s · ${searchEvidence.stopReason.replaceAll('-', ' ')}` : evidence()?.source === 'pilot' ? 'earlier CC0 deep dive' : 'corpus audit'}`;
  const line = activeLine();
  $('line-label').textContent =
    rank < 0
      ? 'Stored puzzle solution'
      : `${forced ? 'Single-move search (5M cap)' : `Choice ${rank + 1}`} · ${scoreLabel((forced ? line?.forced?.score : line?.score) ?? { cp: null, mate: null })}`;
  $('ply-count').textContent = `${step} / ${trace.steps.length}`;
  input('slider').max = String(trace.steps.length);
  input('slider').value = String(step);
  for (const [i, b] of [...$('moves').children].entries())
    b.classList.toggle('current', i === step - 1);
  $('stored-label').textContent =
    `Stored answer: ${formatXiangqiAlgebraicMove(positionAt(current.puzzle, positionPly), current.puzzle.solution[positionPly]!)}`;
  $('provenance').textContent = JSON.stringify(
    {
      puzzle: current.id,
      puzzleHash: current.puzzleHash,
      snapshotSha256: data.snapshotSha256,
      evidenceSource: evidence()?.source,
      engine: data.engine,
      policy: data.policy,
      searchExperiment: searchEvidence,
      budgetExperiment: data.budgetExperiment,
      search:
        'Node caps can stop before a depth target. Mate scores are search findings; individual PVs do not prove all replies.',
    },
    null,
    2,
  );
}
for (const id of ['scope', 'filter', 'sort']) select(id).onchange = () => filterCases();
input('search').oninput = () => filterCases();
$('previous').onclick = () => moveCase(-1);
$('next').onclick = () => moveCase(1);
$('browse').onclick = () => $('sidebar').classList.toggle('open');
select('position').onchange = choosePosition;
select('budget').onchange = choosePosition;
input('arrows').onchange = renderBoard;
$('flip').onclick = () => {
  flip = !flip;
  renderBoard();
};
$('stored').onclick = () => chooseLine(-1);
$('first').onclick = () => {
  stop();
  step = 0;
  renderBoard();
};
$('last').onclick = () => {
  stop();
  step = trace.steps.length;
  renderBoard();
};
const advance = (delta: number) => {
  step = Math.max(0, Math.min(trace.steps.length, step + delta));
  renderBoard();
};
$('back').onclick = () => {
  stop();
  advance(-1);
};
$('forward').onclick = () => {
  stop();
  advance(1);
};
input('slider').oninput = () => {
  stop();
  step = Number(input('slider').value);
  renderBoard();
};
$('play').onclick = () => {
  if (autoplay) {
    stop();
    return;
  }
  if (step === trace.steps.length) step = 0;
  $('play').textContent = 'Ⅱ Pause';
  autoplay = setInterval(() => {
    advance(1);
    if (step === trace.steps.length) stop();
  }, 650);
};
document.addEventListener('keydown', (e) => {
  if (
    $('evidence-workspace').hidden ||
    (e.target as HTMLElement).closest('input,textarea,select') ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey
  )
    return;
  if (e.key === ' ' && (e.target as HTMLElement).closest('button,a,summary')) return;
  switch (e.key) {
    case 'ArrowLeft':
      e.preventDefault();
      stop();
      advance(-1);
      break;
    case 'ArrowRight':
      e.preventDefault();
      stop();
      advance(1);
      break;
    case ' ':
      e.preventDefault();
      $('play').click();
      break;
    case 'j':
      moveCase(1);
      break;
    case 'k':
      moveCase(-1);
      break;
  }
});
async function save(clear = false) {
  $('save-status').textContent = 'Saving…';
  try {
    const response = await fetch('/api/reviews', {
      method: clear ? 'DELETE' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: current.id,
        puzzleHash: current.puzzleHash,
        verdict: select('your-verdict').value,
        note: $<HTMLTextAreaElement>('your-note').value,
      }),
    });
    if (!response.ok) throw new Error(`Save failed (${response.status})`);
    saved = await response.json();
    if (clear) {
      select('your-verdict').value = '';
      $<HTMLTextAreaElement>('your-note').value = '';
    }
    $('save-status').textContent = clear ? 'Note cleared' : 'Saved locally';
  } catch (error) {
    $('save-status').textContent = String(error);
  }
}
$('save').onclick = () => save();
$('clear-note').onclick = () => save(true);
$('export').onclick = () => {
  const blob = new Blob(
    [
      JSON.stringify(
        { snapshotSha256: data.snapshotSha256, assistant: assistant.reviews, yourReviews: saved },
        null,
        2,
      ),
    ],
    { type: 'application/json' },
  );
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = 'puzzle-review-notes.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
progress();
renderSummary();
if (data.searchLabels) {
  select('budget').replaceChildren(
    ...data.searchLabels.map((label, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = label;
      return option;
    }),
  );
  select('budget').value = String(data.preferredBudgetIndex ?? 1);
}
filterCases(false);
const start = data.cases.find((c) => c.code === requestedCode);
if (start) {
  if (!data.sampleIds.includes(start.id)) {
    select('scope').value = 'all';
    filterCases();
  }
  choose(start);
}
showView(Boolean(start));
$('summary-tab').onclick = () => showView(false);
$('evidence-tab').onclick = () => showView(true);
setInterval(async () => {
  try {
    const next = await fetch('assistant-reviews.json', { cache: 'no-store' }).then((r) => r.json());
    if (JSON.stringify(next) !== JSON.stringify(assistant)) {
      assistant = next;
      progress();
      renderSummary();
      renderAssessment();
      renderList();
    }
  } catch {
    /* A stopped local server leaves the loaded board usable. */
  }
}, 15000);
