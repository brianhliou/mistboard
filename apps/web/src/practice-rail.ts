// The exercise list beside a practice chapter: the set's name and how much of it
// is solved, then its exercises, the wins first and the draws to hold after.
//
// study.ts owns the list itself (study-controls.ts buildStudyRail) and mounts
// this around it. The grouping and the marks are read off the chapters, so a
// practice study nobody curated gets them too.

import { PRACTICE_HARD_BOARDS, type XiangqiPieceRole } from '@mistboard/game';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { localizedStudyName } from './study-i18n.js';
import { renderXiangqiPiece } from './xiangqi-pieces.js';

export interface PracticeRailChapter {
  id: string;
  practice?: boolean;
  practiceGoal?: string | null;
  solved?: boolean;
  root?: { rootFen?: string };
}

const isHold = (chapter: PracticeRailChapter): boolean =>
  /^\s*draw/i.test(chapter.practiceGoal ?? '');

/**
 * The header above the first win and above the first draw. None at all when a
 * chapter is not an exercise, or when the two kinds are interleaved: a header
 * names the run under it, and there would be no run.
 */
export function practiceGroupHeadings(
  chapters: readonly PracticeRailChapter[],
): Map<string, string> {
  const headings = new Map<string, string>();
  if (chapters.length === 0 || !chapters.every((chapter) => chapter.practice)) return headings;
  const holds = chapters.filter(isHold).length;
  const wins = chapters.length - holds;
  const firstHold = chapters.findIndex(isHold);
  if (holds > 0 && chapters.slice(firstHold).some((chapter) => !isHold(chapter))) return headings;
  if (wins > 0) headings.set(chapters[0]!.id, t('practice.group.win', { count: wins }));
  if (holds > 0) {
    headings.set(chapters[firstHold]!.id, t('practice.group.hold', { count: holds }));
  }
  return headings;
}

/** "Hard" on the exercises that take far longer to convert than their set. */
export function practiceChapterNote(chapter: PracticeRailChapter): string | null {
  return chapter.practice && PRACTICE_HARD_BOARDS.includes(chapter.root?.rootFen ?? '')
    ? t('practice.hard')
    : null;
}

function railPiece(slug: string | null | undefined): XiangqiPieceRole {
  const roles: XiangqiPieceRole[] = ['chariot', 'horse', 'cannon', 'soldier'];
  return roles.find((role) => slug?.includes(role)) ?? 'general';
}

export interface PracticeRail {
  card: HTMLElement;
  /** Where "All practice sets" goes, for a set on the /practice page. */
  practiceHref: string | null;
  /** Tick an exercise that was solved while the page is open. */
  markSolved(chapterId: string): void;
}

export function practiceRail(
  study: { name: string; i18n?: unknown; slug?: string | null },
  chapters: readonly PracticeRailChapter[],
  list: HTMLElement,
): PracticeRail {
  // The list is a SECTION of a surrounding panel, not a standalone box: it
  // carries only a border-top and expects a card to supply the rest. The set's
  // name is the card's header, which is where lichess puts it too.
  const card = document.createElement('section');
  card.className = 'practice__panel practice__rail-card';
  const head = document.createElement('header');
  head.className = 'practice__rail-head';
  const icon = document.createElement('div');
  icon.className = 'practice__rail-icon';
  icon.innerHTML = renderXiangqiPiece({ color: 'red', role: railPiece(study.slug) }, { size: 44 });
  const text = document.createElement('div');
  text.className = 'practice__rail-headtext';
  // A set on the /practice page (only those carry a slug) says so, and leads
  // back to it: the reader came from there.
  const practiceHref = study.slug ? localizedHref('/practice') : null;
  if (practiceHref) {
    const back = document.createElement('a');
    back.className = 'practice__rail-back';
    back.href = practiceHref;
    back.textContent = `‹ ${t('practice.allSets')}`;
    text.append(back);
  }
  const title = document.createElement('h2');
  title.className = 'practice__rail-title';
  title.textContent = localizedStudyName(study.name, study.i18n);
  const progress = document.createElement('p');
  progress.className = 'practice__rail-sub';
  const exercises = chapters.filter((chapter) => chapter.practice);
  const solved = new Set(exercises.filter((chapter) => chapter.solved).map(({ id }) => id));
  const paintProgress = (): void => {
    progress.textContent = t('practice.solvedOfTotal', {
      solved: solved.size,
      total: exercises.length,
    });
  };
  paintProgress();
  text.append(title, progress);
  head.append(icon, text);
  card.append(head, list);
  hintMoreBelow(list.querySelector<HTMLElement>('.study-chapters__list'));

  return {
    card,
    practiceHref,
    markSolved(chapterId) {
      solved.add(chapterId);
      paintProgress();
      const num = card.querySelector<HTMLElement>(
        `.study-chapters__row[data-chapter-id="${CSS.escape(chapterId)}"] .study-chapters__num`,
      );
      if (!num) return;
      num.classList.add('study-chapters__num--solved');
      num.textContent = '✓';
    },
  };
}

/** A fade and an arrow over the last rows while the list has more below. */
function hintMoreBelow(list: HTMLElement | null): void {
  if (!list) return;
  // A zero-height sticky row rather than an overlay: it stays at the bottom edge
  // of whatever height the card gives the list, with nothing to measure.
  const more = document.createElement('li');
  more.className = 'practice__rail-more';
  more.setAttribute('role', 'presentation');
  more.setAttribute('aria-hidden', 'true');
  list.append(more);
  const update = (): void => {
    more.classList.toggle('is-shown', list.scrollHeight - list.scrollTop - list.clientHeight > 4);
  };
  list.addEventListener('scroll', update, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(update).observe(list);
}
