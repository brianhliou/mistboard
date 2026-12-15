// Study browse page (/study). Five focused lists:
//   • All studies (default) — the newest public studies
//   • My studies (?tab=mine) — the signed-in owner's studies (/api/studies/mine)
//   • Favorites (?tab=favorites) — public studies liked by the signed-in viewer
//   • Recommended (?tab=recommended; ?tab=staff, from when it was called Staff
//     picks, still opens it) — Mistboard-curated public studies
//   • Classical collections (?tab=classical) — the classical manuals and game
//     collections in a fixed reading order (/api/studies/classical)
// New studies are created through a metadata dialog (name + visibility) that then
// opens the fresh study.
//
// Switching lists (a rail tab or a search) stays on the page: the URL moves by
// pushState, the cards on screen stay up, dimmed, until the next list arrives,
// and a list already seen this visit renders at once from memory and refreshes
// behind. The full "Loading studies" notice is only for a first load with
// nothing on screen; the full-page reload it replaced flashed that notice on
// every click over a slow connection.

import './game-shell.css';
import { localizedStudyName } from './study-i18n.js';
import './study.css';
import './study-index.css';
import { initialStartFen, normalizeStartFen } from '@mistboard/game';
import type { FlairKey } from './flair.js';
import { variantDisplayLabel } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, localizedHref } from './i18n/locale.js';
import type { PlayerTitle } from './player-titles.js';
import { decorateNameEl, nameDecorationTarget } from './profile-link.js';
import { buildNav } from './site-shell.js';
import {
  buildStudyVariantSelect,
  DEFAULT_STUDY_VARIANT,
  type StudyVariantId,
  selectedStudyVariant,
  studyVariantSupportsComposition,
} from './study-catalog.js';
import { buildStudyThumbnail, type StudyPreviewBoard } from './study-thumbnails.js';

// A fresh study starts with one blank chapter at the standard start position.
const EMPTY_TREE = { version: 1, root: { children: [] } };

type StudyVisibility = 'private' | 'unlisted' | 'public';

// title and flair (#1238) arrive only for an open, non-private owner.
type StudyOwner = {
  handle: string;
  displayName: string;
  title?: PlayerTitle | null;
  flair?: FlairKey | null;
};

type StudySummary = {
  id: string;
  name: string;
  description: string;
  /** Per-locale overrides for `name`. */
  i18n?: unknown;
  visibility: StudyVisibility;
  chapterCount: number;
  // Preview slice of the first few chapters, each with its own per-locale name
  // overrides. Older servers send only `chapterNames`, so both are optional and
  // `chapterPreview` wins when present.
  chapterPreview?: { name: string; i18n?: unknown }[];
  previewBoard?: StudyPreviewBoard | null;
  // Preview slice of the first few chapter names (older servers may omit it).
  chapterNames?: string[];
  updatedAt: string;
  // Public listings sort by this, so their cards show it (older servers omit it).
  createdAt?: string;
  featuredAt?: string | null;
  // Present on public listings only (the /api/studies/public shape).
  owner?: StudyOwner;
  likeCount?: number;
};

type StudyTab = 'all' | 'mine' | 'favorites' | 'recommended' | 'classical';

// The left rail mirrors lichess /study. Every tab is backed by a real query.
// shortKey: the label on a phone, where five tabs share one row.
const RAIL_TABS: { labelKey: I18nKey; shortKey?: I18nKey; tab: StudyTab }[] = [
  { labelKey: 'study.indexAll', tab: 'all' },
  { labelKey: 'study.indexMine', tab: 'mine' },
  { labelKey: 'study.indexFavorites', tab: 'favorites' },
  { labelKey: 'study.indexStaff', shortKey: 'study.indexStaffShort', tab: 'recommended' },
  { labelKey: 'study.indexClassical', shortKey: 'study.indexClassicalShort', tab: 'classical' },
];

const TAB_NEEDS_AUTH: Record<StudyTab, boolean> = {
  all: false,
  mine: true,
  favorites: true,
  recommended: false,
  classical: false,
};

function activeTab(): StudyTab {
  const tab = new URLSearchParams(window.location.search).get('tab');
  // `staff` is the tab's URL from when it was called Staff picks; old links
  // and bookmarks keep opening it.
  if (tab === 'staff') return 'recommended';
  return tab === 'mine' || tab === 'favorites' || tab === 'recommended' || tab === 'classical'
    ? tab
    : 'all';
}

function searchQuery(): string {
  return (new URLSearchParams(window.location.search).get('q') ?? '').trim();
}

// One page of the browse. 30 was the whole list until the classical-manual
// library outgrew it: 42 public studies against a 30-row fetch with no way to
// ask for the rest, so a third of the shelf — including books an announcement
// was pointing at — could not be reached from the index at all.
const PAGE_SIZE = 30;

function endpointFor(tab: StudyTab, q: string, offset = 0): string {
  const params = new URLSearchParams();
  if (tab !== 'mine') params.set('limit', String(PAGE_SIZE));
  if (q) params.set('q', q);
  if (offset > 0) params.set('offset', String(offset));
  const base =
    tab === 'mine'
      ? '/api/studies/mine'
      : tab === 'favorites'
        ? '/api/studies/favorites'
        : tab === 'recommended'
          ? '/api/studies/staff'
          : tab === 'classical'
            ? '/api/studies/classical'
            : '/api/studies/public';
  const suffix = params.toString();
  return suffix ? `${base}?${suffix}` : base;
}

type StudyListBody = { studies: StudySummary[]; hasMore?: boolean };

type StudyListResult =
  | { kind: 'ok'; body: StudyListBody; raw: string }
  | { kind: 'signed-out' }
  | { kind: 'error' };

async function fetchStudyList(tab: StudyTab, url: string): Promise<StudyListResult> {
  try {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (TAB_NEEDS_AUTH[tab] && response.status === 401) return { kind: 'signed-out' };
    if (!response.ok) return { kind: 'error' };
    // The raw text doubles as the cache's change check: a background refresh
    // that brings back the same list leaves the cards (and any page the reader
    // appended) alone.
    const raw = await response.text();
    return { kind: 'ok', body: JSON.parse(raw) as StudyListBody, raw };
  } catch {
    return { kind: 'error' };
  }
}

/** Moves the page to `href` (a /study URL) without a reload. */
type StudyIndexNavigate = (href: string) => void;

export function mountStudyIndex(root: HTMLElement): void {
  root.classList.add('landing-page');
  // One visit's lists, keyed by the request URL (tab + search). Lives as long
  // as this mount: a reload starts clean.
  const cache = new Map<string, { body: StudyListBody; raw: string }>();
  // Each load takes a number; only the newest may draw. A slow answer to an
  // earlier click arrives after the reader has moved on and is dropped.
  let latest = 0;

  const navigate: StudyIndexNavigate = (href) => {
    const target = new URL(href, window.location.href);
    const here = `${window.location.pathname}${window.location.search}`;
    const there = `${target.pathname}${target.search}`;
    if (there === here) window.history.replaceState(window.history.state, '', there);
    else window.history.pushState({ studyIndex: true }, '', there);
    load();
  };

  const load = (): void => {
    const tab = activeTab();
    const q = searchQuery();
    const url = endpointFor(tab, q);
    const request = ++latest;
    const cached = cache.get(url);
    const shown = root.querySelector<HTMLElement>('main.study-index');
    if (cached) {
      renderList(root, tab, q, cached.body, navigate);
    } else if (shown) {
      showPending(shown, tab);
    } else {
      root.replaceChildren(buildNav(), notice(t('study.loadingList')));
    }
    void fetchStudyList(tab, url).then((result) => {
      if (request !== latest) return;
      if (result.kind === 'ok') {
        cache.set(url, { body: result.body, raw: result.raw });
        if (cached?.raw === result.raw) return;
        renderList(root, tab, q, result.body, navigate);
        return;
      }
      // A failed refresh behind a list already drawn from memory keeps it.
      if (cached) return;
      if (result.kind === 'signed-out') {
        renderMessage(
          root,
          tab === 'favorites' ? t('study.signInFavorites') : t('study.signInMine'),
          t('study.signInBody'),
        );
        return;
      }
      renderMessage(root, t('study.unavailable'), t('study.unavailableBody'));
    });
  };

  const onPopState = (): void => {
    if (!root.isConnected) {
      window.removeEventListener('popstate', onPopState);
      return;
    }
    load();
  };
  window.addEventListener('popstate', onPopState);
  load();
}

const TAB_TITLE_KEYS: Record<StudyTab, I18nKey> = {
  all: 'study.indexAll',
  mine: 'study.indexMine',
  favorites: 'study.indexFavorites',
  recommended: 'study.indexStaff',
  classical: 'study.indexClassical',
};

// Draws a list. When the page already shows one, only the panel is swapped and
// the rail is updated in place, so the site nav is not rebuilt and keyboard
// focus stays on the tab the reader pressed.
function renderList(
  root: HTMLElement,
  tab: StudyTab,
  q: string,
  body: StudyListBody,
  navigate: StudyIndexNavigate,
): void {
  const content = buildContent(tab, q, body.studies, body.hasMore === true, navigate);
  const shown = root.querySelector<HTMLElement>('main.study-index');
  const shownRail = shown?.querySelector<HTMLElement>('.study-index__rail');
  const shownContent = shown?.querySelector<HTMLElement>('.study-index__content');
  if (shown && shownRail && shownContent) {
    shown.classList.remove('is-pending');
    markActiveTab(shownRail, tab);
    shownContent.replaceWith(content);
    return;
  }
  const main = document.createElement('main');
  main.className = 'study-index';
  main.append(buildRail(tab, navigate), content);
  root.replaceChildren(buildNav(), main);
}

// Waiting on a list not seen yet: the pressed tab lights at once and the cards
// already up stay, dimmed under a thin progress bar, until the answer lands.
function showPending(shown: HTMLElement, tab: StudyTab): void {
  const rail = shown.querySelector<HTMLElement>('.study-index__rail');
  if (rail) markActiveTab(rail, tab);
  shown.classList.add('is-pending');
  shown.querySelector('.study-index__content')?.setAttribute('aria-busy', 'true');
}

function markActiveTab(rail: HTMLElement, active: StudyTab): void {
  for (const link of rail.querySelectorAll<HTMLAnchorElement>('.study-index__rail-tab')) {
    const isActive = link.dataset.tab === active;
    link.classList.toggle('is-active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

// A plain left click stays on the page; a modified click (new tab, new
// window) keeps the browser's own handling of the real href.
function isPlainClick(event: MouseEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

// Switching tabs starts a fresh browse (drops any active search query).
function tabHref(tab: StudyTab): string {
  return localizedHref(tab === 'all' ? '/study' : `/study?tab=${tab}`);
}

function buildRail(active: StudyTab, navigate: StudyIndexNavigate): HTMLElement {
  const rail = document.createElement('aside');
  rail.className = 'study-index__rail';

  const list = document.createElement('ul');
  list.className = 'study-index__rail-list';
  for (const tab of RAIL_TABS) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'study-index__rail-tab';
    const label = t(tab.labelKey);
    if (tab.shortKey) {
      // Both labels render; CSS shows one per width. The full name stays the
      // accessible name at every width.
      link.setAttribute('aria-label', label);
      const full = document.createElement('span');
      full.className = 'study-index__rail-label';
      full.textContent = label;
      const short = document.createElement('span');
      short.className = 'study-index__rail-label-short';
      short.textContent = t(tab.shortKey);
      link.append(full, short);
    } else link.textContent = label;
    link.href = tabHref(tab.tab);
    link.dataset.tab = tab.tab;
    link.addEventListener('click', (event) => {
      if (!isPlainClick(event)) return;
      event.preventDefault();
      navigate(link.href);
    });
    item.append(link);
    list.append(item);
  }
  rail.append(list);
  markActiveTab(rail, active);

  return rail;
}

function buildContent(
  tab: StudyTab,
  q: string,
  studies: StudySummary[],
  hasMore: boolean,
  navigate: StudyIndexNavigate,
): HTMLElement {
  const content = document.createElement('section');
  content.className = 'study-index__content';

  // One header row (lichess grammar): search box (its placeholder names the active
  // list) + the green create button. Sort control (Hot/New) is deferred.
  const toolbar = document.createElement('header');
  toolbar.className = 'study-index__toolbar';
  toolbar.append(searchForm(tab, q, navigate), newStudyButton());
  content.append(toolbar);
  if (tab === 'recommended') content.append(recommendedIntro());

  if (studies.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'study-index__empty';
    empty.textContent = emptyMessage(tab, q);
    content.append(empty);
  } else {
    const grid = document.createElement('ul');
    grid.className = 'study-index__grid';
    for (const study of studies) grid.append(studyCard(study));
    content.append(grid);
    if (hasMore) content.append(showMoreButton(tab, q, grid, studies.length));
  }

  return content;
}

// Appends the next page to the grid in place rather than paging the URL: the
// browse is one scrolling shelf, and a reader who has scrolled to the bottom of
// forty cards should not lose their place to see the next ten.
function showMoreButton(tab: StudyTab, q: string, grid: HTMLElement, loaded: number): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'study-index__more';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'study-index__more-button';
  button.textContent = t('study.indexMore');
  let offset = loaded;
  button.addEventListener('click', () => {
    button.disabled = true;
    button.textContent = t('study.loadingList');
    void fetch(endpointFor(tab, q, offset), { headers: { accept: 'application/json' } })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        return (await response.json()) as { studies: StudySummary[]; hasMore?: boolean };
      })
      .then((body) => {
        for (const study of body.studies) grid.append(studyCard(study));
        offset += body.studies.length;
        if (body.hasMore === true && body.studies.length > 0) {
          button.disabled = false;
          button.textContent = t('study.indexMore');
        } else {
          wrap.remove();
        }
      })
      .catch(() => {
        button.disabled = false;
        button.textContent = t('study.indexMore');
      });
  });
  wrap.append(button);
  return wrap;
}

function emptyMessage(tab: StudyTab, q: string): string {
  if (q) return t('study.emptySearch', { query: q });
  if (tab === 'mine') {
    return t('study.emptyMine');
  }
  if (tab === 'favorites') return t('study.emptyFavorites');
  if (tab === 'recommended') return t('study.emptyStaff');
  return t('study.emptyPublic');
}

function recommendedIntro(): HTMLElement {
  const intro = document.createElement('div');
  intro.className = 'study-index__staff-intro';
  const title = document.createElement('strong');
  title.textContent = t('study.staffIntroTitle');
  const copy = document.createElement('span');
  copy.textContent = t('study.staffIntroBody');
  intro.append(title, copy);
  return intro;
}

// Search by study name. Submitting navigates with ?q= (scoped to the current tab);
// an empty term clears the search. The placeholder names the active list, lichess-
// style, standing in for a panel heading.
const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
  '<circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<line x1="16.5" y1="16.5" x2="21" y2="21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>';

function searchForm(tab: StudyTab, q: string, navigate: StudyIndexNavigate): HTMLElement {
  const form = document.createElement('form');
  form.className = 'study-index__search';
  form.setAttribute('role', 'search');

  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'study-index__search-input';
  input.placeholder = t(TAB_TITLE_KEYS[tab]);
  input.value = q;
  input.setAttribute('aria-label', t('study.searchByName'));

  const button = document.createElement('button');
  button.type = 'submit';
  button.className = 'study-index__search-button';
  button.setAttribute('aria-label', t('study.search'));
  // Static markup (no interpolation) — safe innerHTML for the inline icon.
  button.innerHTML = SEARCH_ICON;

  form.append(input, button);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    const term = input.value.trim();
    if (term) params.set('q', term);
    const query = params.toString();
    navigate(localizedHref(query ? `/study?${query}` : '/study'));
  });
  return form;
}

// A single green button (lichess grammar) opens the create-study dialog rather
// than an always-visible name field.
function newStudyButton(): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'study-index__create';
  button.textContent = t('study.newStudy');
  button.addEventListener('click', () => openCreateStudyDialog());
  return button;
}

// Create-study dialog: name + visibility, then create and open the study. Our
// study model has no chat/analysis/cloning/sync/member controls (single-author),
// so the dialog is the two fields the backend actually supports.
function openCreateStudyDialog(): void {
  document.querySelector<HTMLDialogElement>('dialog[data-create-study]')?.remove();

  const dialog = document.createElement('dialog');
  dialog.dataset.createStudy = '';
  dialog.className = 'study-create-dialog';

  const heading = document.createElement('h2');
  heading.className = 'study-create-dialog__title';
  heading.textContent = t('study.createTitle');

  const form = document.createElement('form');
  form.className = 'study-create-dialog__form';

  const nameField = dialogField(t('study.fieldName'));
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'study-create-dialog__control';
  nameInput.maxLength = 100;
  nameInput.value = t('study.untitled');
  nameInput.setAttribute('aria-label', t('study.nameAria'));
  nameField.append(nameInput);

  const visField = dialogField(t('study.fieldVisibility'));
  const visSelect = document.createElement('select');
  visSelect.className = 'study-create-dialog__control';
  visSelect.setAttribute('aria-label', t('study.visibilityAria'));
  for (const [value, labelKey] of [
    ['private', 'study.visibilityPrivate'],
    ['unlisted', 'study.visibilityUnlisted'],
    ['public', 'study.visibilityPublic'],
  ] as const satisfies readonly (readonly [string, I18nKey])[]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = t(labelKey);
    visSelect.append(option);
  }
  visSelect.value = 'private';
  visField.append(visSelect);

  // The study's variant, chosen once here: every chapter inherits it (the server
  // refuses a chapter that names a different one).
  const variantField = dialogField(t('study.fieldVariant'));
  const variantSelect = buildStudyVariantSelect(t('study.variantAria'), DEFAULT_STUDY_VARIANT);
  variantField.append(variantSelect);

  // Optional hand-set start position (a composition / endgame study). Left
  // empty, the chapter opens at the standard start. Only shown for variants that
  // can parse a FEN back into a position.
  const fenField = dialogField(t('study.fieldStartFen'));
  const fenInput = document.createElement('input');
  fenInput.type = 'text';
  fenInput.className = 'study-create-dialog__control';
  fenInput.placeholder = t('study.startFenPlaceholder');
  fenInput.setAttribute('aria-label', t('study.startFenAria'));
  fenField.append(fenInput);
  const fenError = document.createElement('p');
  fenError.className = 'study-create-dialog__error';

  const grid = document.createElement('div');
  grid.className = 'study-create-dialog__grid';
  grid.append(nameField, visField, variantField);

  const actions = document.createElement('div');
  actions.className = 'study-create-dialog__actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'study-create-dialog__cancel';
  cancel.textContent = t('study.cancel');
  cancel.addEventListener('click', () => dialog.close('cancel'));
  const start = document.createElement('button');
  start.type = 'submit';
  start.className = 'study-create-dialog__start';
  start.textContent = t('study.start');
  actions.append(cancel, start);

  const syncFenField = (): void => {
    fenField.hidden = !studyVariantSupportsComposition(selectedStudyVariant(variantSelect));
    // A FEN is variant-specific, so switching variants drops whatever was typed
    // rather than carrying a string the new board would reject.
    fenInput.value = '';
    fenError.textContent = '';
  };
  variantSelect.addEventListener('change', syncFenField);
  syncFenField();

  form.append(grid, fenField, fenError, actions);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    fenError.textContent = '';
    const variant = selectedStudyVariant(variantSelect);
    let rootFen: string | undefined;
    const fenRaw = studyVariantSupportsComposition(variant) ? fenInput.value.trim() : '';
    if (fenRaw) {
      // Store the CANONICAL spelling, not what was pasted: the board replays the
      // stored string, so one position must have exactly one stored form.
      const parsed = normalizeStartFen(variant, fenRaw);
      if (!parsed.ok) {
        fenError.textContent = parsed.error;
        return;
      }
      rootFen = parsed.fen;
    }
    start.disabled = true;
    start.textContent = t('study.creating');
    void createStudy(
      nameInput.value.trim() || t('study.untitled'),
      visSelect.value as StudyVisibility,
      variant,
      rootFen,
    ).catch(() => {
      start.disabled = false;
      start.textContent = t('study.signInToCreate');
    });
  });

  dialog.append(heading, form);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close('cancel');
  });
  dialog.addEventListener('close', () => dialog.remove());

  document.body.append(dialog);
  dialog.showModal();
  nameInput.focus();
  nameInput.select();
}

function dialogField(labelText: string): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'study-create-dialog__field';
  const label = document.createElement('span');
  label.className = 'study-create-dialog__label';
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

async function createStudy(
  name: string,
  visibility: StudyVisibility,
  variant: StudyVariantId,
  rootFen?: string,
): Promise<void> {
  // rootFen rides inside the serialized tree blob (SerializedTree.rootFen), so a
  // composition chapter needs no dedicated column or route change.
  //
  // A dealt variant (banqi, jieqi, flip jungle, three kingdoms banqi) has no
  // standard start, so an author who leaves the position box empty still needs
  // a deal: without one the chapter would have nothing to replay from and would
  // not open at all. Mint a fresh one, exactly as visiting /analysis/<variant>
  // with no fen does.
  const effectiveRootFen = rootFen || initialStartFen(variant) || undefined;
  const root = effectiveRootFen ? { ...EMPTY_TREE, rootFen: effectiveRootFen } : EMPTY_TREE;
  const response = await fetch('/api/studies', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      visibility,
      chapter: { name: t('study.firstChapter'), variant, root },
    }),
  });
  if (!response.ok) throw new Error(`create failed: ${response.status}`);
  const body = (await response.json()) as { study: { id: string } };
  window.location.href = localizedHref(`/study/${body.study.id}`);
}

// Cards mirror the lichess /study anatomy: a header (title + meta) over a
// preview list of the first few chapters. Flair emoji were dropped 2026-07-21
// (derived glyphs read as noise); restore only as a user-picked field.
//
// The chapter names flow inline and wrap (study-index.css), so short names
// share a line and the list is only as tall as its names. A card names up to
// CHAPTER_PREVIEW_NAMES chapters, the slice the server sends (CHAPTER_PREVIEW
// in apps/server/src/persistence-studies.ts, LIMIT 6), and a study with more
// adds "+N more" after them inline. Cards in a desktop grid row still share
// the row's height, through subgrid in CSS, not a reserved row count.
const CHAPTER_PREVIEW_NAMES = 6;
// A name wider than this takes a line of its own (and is cut with an ellipsis
// past the card's width), so six of them made a card twice the height of its
// row neighbours. A card names at most this many long chapters; short names
// still run to the full six, three to a line.
const CHAPTER_PREVIEW_LONG_NAMES = 3;
const CHAPTER_PREVIEW_LONG_WIDTH = 16;

// Rough rendered width in Latin letters: a CJK character counts as two.
function previewNameWidth(name: string): number {
  let width = 0;
  for (const char of name) width += /[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(char) ? 2 : 1;
  return width;
}

const VISIBILITY_KEYS: Record<StudyVisibility, I18nKey> = {
  private: 'study.visibilityPrivate',
  unlisted: 'study.visibilityUnlisted',
  public: 'study.visibilityPublic',
};

function studyCard(study: StudySummary): HTMLElement {
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.className = 'study-index__card';
  link.href = localizedHref(`/study/${study.id}`);

  link.append(cardHead(study), chapterPreview(study));
  item.append(link);
  return item;
}

function cardHead(study: StudySummary): HTMLElement {
  const head = document.createElement('div');
  head.className = 'study-index__card-head';
  const thumbnail = buildStudyThumbnail(
    study.id,
    'study-index__thumbnail',
    'lazy',
    study.previewBoard ?? null,
  );

  const heading = document.createElement('div');
  heading.className = 'study-index__heading';

  const name = document.createElement('span');
  name.className = 'study-index__name';
  name.textContent = localizedStudyName(study.name, study.i18n);
  // The title is clamped to two lines; the full name stays a hover away.
  name.title = name.textContent;

  const meta = document.createElement('span');
  meta.className = 'study-index__meta';
  const ownerDecoration = study.owner ? nameDecorationTarget(study.owner) : null;
  if (study.owner && ownerDecoration) {
    // The owner's title badge and flair ride beside their name. A span, not a
    // link: the whole card is already one.
    const [before = '', after = ''] = metaLine(study, OWNER_SLOT).split(OWNER_SLOT);
    const owner = document.createElement('span');
    owner.className = 'study-index__owner';
    owner.textContent = study.owner.displayName;
    meta.append(before, decorateNameEl(owner, study.owner.displayName, ownerDecoration), after);
  } else {
    meta.textContent = metaLine(study);
  }

  heading.append(name, meta);
  head.append(...(thumbnail ? [thumbnail] : []), heading);
  return head;
}

// Public cards read like lichess: variant · likes · author · date. Own-studies
// cards, where author + likes aren't shown, fall back to variant · chapter count
// · visibility · date. The variant leads because eleven of them share this list
// and four look like xiangqi at thumbnail size (fortress, atomic, duck, jieqi);
// it is a word in the line, not a chip on its own line, because a third line
// per card head was the whole grid's height. It rides on the preview board
// (chapter 1's), so a study with no chapter yet has none to show.
// Where metaLine puts the owner's name when the card draws it as an element.
const OWNER_SLOT = '\u0000';

function metaLine(study: StudySummary, ownerText?: string): string {
  // A public card (it has an owner) shows when the study was created, the
  // order the list is in; your own list sorts by and shows the last edit.
  const when = timeAgo(study.owner ? (study.createdAt ?? study.updatedAt) : study.updatedAt);
  const variant = study.previewBoard?.variant;
  const lead = variant ? `${variantDisplayLabel(variant)} · ` : '';
  if (study.owner) {
    return `${lead}♥ ${study.likeCount ?? 0} · ${ownerText ?? study.owner.displayName} · ${when}`;
  }
  const chapters =
    study.chapterCount === 1
      ? t('study.chapterCountOne')
      : t('study.chapterCount', { count: study.chapterCount });
  return `${lead}${chapters} · ${t(VISIBILITY_KEYS[study.visibility])} · ${when}`;
}

function chapterPreview(study: StudySummary): HTMLElement {
  const list = document.createElement('ol');
  list.className = 'study-index__chapters';

  // Prefer the overlay-carrying shape; an older server (or a cached response from
  // before it shipped) still sends bare names, which localize to themselves.
  const chapters =
    study.chapterPreview ?? (study.chapterNames ?? []).map((name) => ({ name, i18n: undefined }));
  // Up to the cap; "+N more" counts the rest. Fall back to the count alone
  // when an older server sent no names at all.
  let shown = 0;
  let long = 0;
  for (const chapter of chapters.slice(0, CHAPTER_PREVIEW_NAMES)) {
    const text = localizedStudyName(chapter.name, chapter.i18n);
    if (previewNameWidth(text) > CHAPTER_PREVIEW_LONG_WIDTH) {
      if (long === CHAPTER_PREVIEW_LONG_NAMES) break;
      long += 1;
    }
    const row = document.createElement('li');
    row.className = 'study-index__chapter';
    row.textContent = text;
    row.title = text;
    list.append(row);
    shown += 1;
  }

  const remaining = study.chapterCount - shown;
  if (remaining > 0) {
    const more = document.createElement('li');
    more.className = 'study-index__chapter study-index__chapter--more';
    more.textContent = t('study.chapterPreviewMore', { count: remaining });
    list.append(more);
  }

  return list;
}

// Card freshness, in the reader's locale. `style: 'narrow'` keeps the compact
// look the cards were built around ("15d ago" / "15天前") instead of the long
// form, and Intl covers all four locales without catalog plumbing (following.ts
// does the same).
function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const locale = currentLocale();
  const rtf = new Intl.RelativeTimeFormat(LOCALE_META[locale].dateLocale, {
    numeric: 'auto',
    style: 'narrow',
  });
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return rtf.format(0, 'second');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  return rtf.format(-Math.round(hours / 24), 'day');
}

function notice(text: string): HTMLElement {
  const shell = document.createElement('main');
  shell.className = 'dxq-postgame__notice';
  const heading = document.createElement('h1');
  heading.textContent = text;
  shell.append(heading);
  return shell;
}

function renderMessage(root: HTMLElement, titleText: string, bodyText: string): void {
  const shell = document.createElement('main');
  shell.className = 'dxq-postgame__error';
  const title = document.createElement('h1');
  title.textContent = titleText;
  const body = document.createElement('p');
  body.textContent = bodyText;
  shell.append(title, body);
  root.replaceChildren(buildNav(), shell);
}
