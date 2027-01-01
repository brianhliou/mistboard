import type { Locale } from './i18n/locale.js';
import { prerenderMount } from './prerender-copy.js';
// /practice — the front door for engine-adjudicated exercises.
//
// A curated shelf, not a directory: the server resolves a hardcoded catalogue
// (@mistboard/game practice-catalog.ts) and returns the sets in teaching order.
// Each set is drawn as one of its own positions with how many of its exercises
// are wins and how many are draws to hold, because that question (win or draw?)
// is what the page teaches. Redrawn 2027-01-01; before that it was the /learn
// tile shelf, whose stock icons said nothing about endgames.
//
// A set's TITLE comes from the study it opens, which carries its own per-locale
// name, with the catalogue's English as the fallback: reading it off the
// catalogue instead is what once left this shelf in English while every study
// behind it was translated. Everything else is app-catalog copy.

import {
  getStandardXiangqiPlayerView,
  PRACTICE_LEAD,
  parseStandardXiangqiFen,
  type XiangqiColor,
} from '@mistboard/game';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { loadSolvedExercises } from './practice-solved-storage.js';
import { buildNav } from './site-shell.js';
import { localizedStudyName } from './study-i18n.js';
import { renderXiangqiBoardSvg } from './xiangqi-board.js';
import './live-xiangqi.css';
import './practice-index.css';

export interface PracticeExerciseDto {
  /** Chapter id. */
  id: string;
  /** The learner holds a draw; otherwise converts a win. */
  hold: boolean;
  /** Solved by the signed-in reader. A guest's are kept in the browser. */
  solved: boolean;
}

export interface PracticeCardDto {
  slug: string;
  /** The catalogue's English, the fallback when the study has no text for this
   *  reader's locale. */
  title: string;
  level: 'start' | 'harder';
  /** FEN of the position the card draws. */
  board: string;
  /** The study's own name, and its locale overlay. */
  name?: string;
  i18n?: unknown;
  studyId: string;
  exercises: PracticeExerciseDto[];
}

export interface PracticeSectionDto {
  id: string;
  title: string;
  cards: PracticeCardDto[];
}

/** A card with its counts, browser solves included. */
export interface PracticeSetProgress {
  card: PracticeCardDto;
  win: number;
  hold: number;
  solved: number;
  /** The first exercise not solved yet, or null when the set is finished. */
  next: string | null;
}

export function practiceSetProgress(
  card: PracticeCardDto,
  solvedHere: ReadonlySet<string>,
): PracticeSetProgress {
  const isSolved = (exercise: PracticeExerciseDto) =>
    exercise.solved || solvedHere.has(exercise.id);
  const hold = card.exercises.filter((exercise) => exercise.hold).length;
  return {
    card,
    win: card.exercises.length - hold,
    hold,
    solved: card.exercises.filter(isSolved).length,
    next: card.exercises.find((exercise) => !isSolved(exercise))?.id ?? null,
  };
}

export function mountPracticeIndex(root: HTMLElement): void {
  root.classList.add('landing-page');
  root.replaceChildren(buildNav(), notice(t('practice.loading')));
  void load()
    .then((sections) => render(root, sections))
    .catch(() => {
      root.replaceChildren(buildNav(), notice(t('practice.failed')));
    });
}

async function load(): Promise<PracticeSectionDto[]> {
  const response = await fetch('/api/practice', { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`practice ${response.status}`);
  const body = (await response.json()) as { sections: PracticeSectionDto[] };
  return body.sections ?? [];
}

function render(root: HTMLElement, sections: PracticeSectionDto[]): void {
  const solvedHere = loadSolvedExercises();
  const sets = sections
    .flatMap((section) => section.cards)
    .map((card) => practiceSetProgress(card, solvedHere));

  const page = document.createElement('main');
  page.className = 'practice-index';
  page.append(hero(sets));
  page.append(sets.length > 0 ? shelf(sets) : notice(t('practice.empty')));
  page.append(footer());
  root.replaceChildren(buildNav(), page);
}

function hero(sets: PracticeSetProgress[]): HTMLElement {
  const block = document.createElement('div');
  block.className = 'practice-index__hero';
  block.append(intro(sets));
  // The position at the top is an exercise in the chariot set; without the set
  // its link leads nowhere.
  if (sets.some((set) => PRACTICE_LEAD.path.startsWith(`/practice/${set.card.slug}/`))) {
    block.append(leadPosition());
  }
  return block;
}

function intro(sets: PracticeSetProgress[]): HTMLElement {
  const box = document.createElement('div');
  box.className = 'practice-index__intro';
  const title = document.createElement('h1');
  title.textContent = t('practice.section.endgames');
  const lead = document.createElement('p');
  lead.className = 'practice-index__lead';
  lead.textContent = t('practice.lead');
  box.append(title, lead);

  const sum = (pick: (set: PracticeSetProgress) => number) =>
    sets.reduce((total, set) => total + pick(set), 0);
  const total = sum((set) => set.card.exercises.length);
  if (total === 0) return box;
  lead.textContent += ` ${t('practice.leadCounts', {
    total,
    win: sum((set) => set.win),
    hold: sum((set) => set.hold),
  })}`;

  const go = document.createElement('div');
  go.className = 'practice-index__go';
  const solved = sum((set) => set.solved);
  const next = sets.find((set) => set.next !== null);
  if (next) {
    const button = document.createElement('a');
    button.className = 'practice-index__start';
    button.href = setHref(next);
    button.textContent =
      solved === 0 && next.card.slug === 'endgames-soldier'
        ? t('practice.startSoldier')
        : t('practice.continueSet', { set: setTitle(next.card) });
    go.append(button);
  }
  const progress = document.createElement('span');
  progress.className = 'practice-index__progress';
  progress.textContent = t('practice.solvedOfTotal', { solved, total });
  go.append(progress);
  box.append(go);
  return box;
}

function leadPosition(): HTMLElement {
  const figure = document.createElement('div');
  figure.className = 'practice-index__figure';
  const caption = document.createElement('p');
  caption.className = 'practice-index__caption';
  const claim = document.createElement('b');
  claim.textContent = t('practice.claim');
  const link = document.createElement('a');
  link.href = PRACTICE_LEAD.path;
  link.textContent = t('practice.tryIt');
  caption.append(claim, ` ${t('practice.claimRest')} `, link);
  figure.append(board(PRACTICE_LEAD.board, PRACTICE_LEAD.orientation), caption);
  return figure;
}

function shelf(sets: PracticeSetProgress[]): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'practice-index__sets';
  for (const level of ['start', 'harder'] as const) {
    const inLevel = sets.filter((set) => set.card.level === level);
    if (inLevel.length === 0) continue;
    const group = document.createElement('section');
    group.className = 'practice-index__level';
    const label = document.createElement('h2');
    label.textContent = t(level === 'start' ? 'practice.level.start' : 'practice.level.harder');
    const row = document.createElement('div');
    row.className = 'practice-index__row';
    row.append(...inLevel.map(setCard));
    group.append(label, row);
    grid.append(group);
  }
  return grid;
}

function setTitle(card: PracticeCardDto): string {
  return card.name ? localizedStudyName(card.name, card.i18n) : card.title;
}

/** A started set opens where the reader stopped; any other opens at its start. */
function setHref(set: PracticeSetProgress): string {
  const study = `/study/${encodeURIComponent(set.card.studyId)}`;
  return set.solved > 0 && set.next ? `${study}/${encodeURIComponent(set.next)}` : study;
}

function setCard(set: PracticeSetProgress): HTMLElement {
  const link = document.createElement('a');
  link.className = 'practice-index__set';
  link.href = setHref(set);
  const title = document.createElement('h3');
  title.textContent = setTitle(set.card);

  // Red wins, black holds: the colours of the side the learner plays.
  const bar = document.createElement('div');
  bar.className = 'practice-index__bar';
  bar.setAttribute('aria-hidden', 'true');
  for (const [kind, count] of [
    ['win', set.win],
    ['hold', set.hold],
  ] as const) {
    if (count === 0) continue;
    const part = document.createElement('i');
    part.className = `practice-index__bar-${kind}`;
    part.style.flexGrow = String(count);
    bar.append(part);
  }

  const counts = document.createElement('p');
  counts.className = 'practice-index__counts';
  counts.append(...boldNumbers(t('practice.winHold', { win: set.win, hold: set.hold })));
  link.append(board(set.card.board, 'red'), title, bar, counts);

  if (set.solved > 0) {
    const solved = document.createElement('p');
    solved.className = 'practice-index__solved';
    const total = set.card.exercises.length;
    solved.textContent = `${set.solved === total ? '✓ ' : ''}${t('practice.solvedOfTotal', {
      solved: set.solved,
      total,
    })}`;
    link.append(solved);
  }
  return link;
}

function boldNumbers(text: string): Node[] {
  return text.split(/(\d+)/).map((part) => {
    if (!/^\d+$/.test(part)) return document.createTextNode(part);
    const bold = document.createElement('b');
    bold.textContent = part;
    return bold;
  });
}

function board(fen: string, orientation: XiangqiColor): HTMLElement {
  const box = document.createElement('div');
  box.className = 'practice-index__board';
  // Decoration beside text that names the set; the SVG has no useful reading.
  box.setAttribute('aria-hidden', 'true');
  const parsed = parseStandardXiangqiFen(fen);
  if (!parsed.ok) return box;
  const view = getStandardXiangqiPlayerView(parsed.state, orientation);
  box.innerHTML = renderXiangqiBoardSvg({ ...view, legalMoves: [] }, orientation, {
    coordinates: false,
  });
  return box;
}

function footer(): HTMLElement {
  const foot = document.createElement('div');
  foot.className = 'practice-index__foot';
  for (const [href, text] of [
    ['/blog/xiangqi-endgames', t('practice.fullTable')],
    ['/editor/xiangqi', t('practice.ownPosition')],
  ] as const) {
    const link = document.createElement('a');
    link.href = localizedHref(href);
    link.textContent = text;
    foot.append(link);
  }
  return foot;
}

function notice(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'practice-index__notice';
  p.textContent = text;
  return p;
}

export function renderPracticeShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, (root) => {
    root.append(intro([]));
  });
}
