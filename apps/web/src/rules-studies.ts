// The Recommended studies section of a rules page (#1480): up to three studies
// from /study's Recommended list whose every chapter is the page's game, newest
// pick first, as the same cards /study draws.
//
// The page (articles.ts) leaves a hidden slot where the section goes, before
// the page's Common questions. This fills the slot once the list arrives: a
// heading, the cards, and the heading's entry in the table of contents. With
// no study for the game (or a failed read) the slot is removed and the page
// has no heading, no gap and nothing that moves.

import { type StudySummary, studyCard } from './study-card.js';

export const RULES_STUDIES_SLOT_CLASS = 'article-rules-studies-slot';
export const RULES_STUDIES_HEADING_ID = 'recommended-studies';
export const RULES_STUDIES_LIMIT = 3;

export function rulesStudiesUrl(gameSpecId: string): string {
  return `/api/studies/staff?variant=${encodeURIComponent(gameSpecId)}&limit=${RULES_STUDIES_LIMIT}`;
}

async function fetchRulesStudies(
  gameSpecId: string,
  fetchImpl: typeof fetch,
): Promise<StudySummary[]> {
  try {
    const response = await fetchImpl(rulesStudiesUrl(gameSpecId), {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { studies?: unknown };
    return Array.isArray(body.studies)
      ? (body.studies as StudySummary[]).slice(0, RULES_STUDIES_LIMIT)
      : [];
  } catch {
    return [];
  }
}

/** Replace the slot with the section, or remove it when `studies` is empty.
 *  Returns whether a section was drawn. */
export function renderRulesStudies(slot: HTMLElement, studies: readonly StudySummary[]): boolean {
  if (studies.length === 0) {
    slot.remove();
    return false;
  }
  const heading = document.createElement('h2');
  heading.className = 'article-section-heading';
  heading.id = RULES_STUDIES_HEADING_ID;
  heading.textContent = slot.dataset.heading ?? '';

  const section = document.createElement('div');
  section.className = 'article-rules-studies';
  const grid = document.createElement('ul');
  grid.className = 'study-index__grid';
  for (const study of studies) grid.append(studyCard(study, { body: 'description' }));
  section.append(grid);

  // The table of contents lists the page's h2s in order: the new entry goes
  // before the entry of the next heading on the page, else last.
  const page = slot.closest('.article-page');
  const tocList = page?.querySelector<HTMLUListElement>(
    '.article-toc-sidebar .article-toc-nav > ul',
  );
  let next: Element | null = slot.nextElementSibling;
  while (next && next.tagName !== 'H2') next = next.nextElementSibling;

  slot.replaceWith(heading, section);

  if (tocList) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `#${heading.id}`;
    link.textContent = heading.textContent;
    link.dataset.headingId = heading.id;
    item.append(link);
    const before = next?.id
      ? tocList.querySelector<HTMLAnchorElement>(
          `:scope > li > a[data-heading-id="${CSS.escape(next.id)}"]`,
        )?.parentElement
      : null;
    if (before) before.before(item);
    else tocList.append(item);
  }
  return true;
}

/** Fill the page's slot, if it has one. `onRendered` runs after a section is
 *  drawn (the page re-mounts its table-of-contents tracking). Returns the
 *  teardown: a list that arrives after it is ignored. */
export function mountRulesStudies(
  page: HTMLElement,
  onRendered: () => void,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): () => void {
  const slot = page.querySelector<HTMLElement>(`.${RULES_STUDIES_SLOT_CLASS}`);
  const gameSpecId = slot?.dataset.gameSpecId;
  if (!slot || !gameSpecId) return () => {};
  let live = true;
  void fetchRulesStudies(gameSpecId, fetchImpl).then((studies) => {
    if (!live || !slot.parentElement) return;
    if (renderRulesStudies(slot, studies)) onRendered();
  });
  return () => {
    live = false;
  };
}
