// The study card of the /study browse page (study-index.ts), shared with the
// rules pages' Recommended studies section (rules-studies.ts, #1480). The card
// styles live in study-index.css, which this module brings with it.

import './study-index.css';
import type { FlairKey } from './flair.js';
import { variantDisplayLabel } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, localizedHref } from './i18n/locale.js';
import type { PlayerTitle } from './player-titles.js';
import { decorateNameEl, nameDecorationTarget } from './profile-link.js';
import { localizedStudyDescription, localizedStudyName } from './study-i18n.js';
import { buildStudyThumbnail, type StudyPreviewBoard } from './study-thumbnails.js';

export type StudyVisibility = 'private' | 'unlisted' | 'public';

// title and flair (#1238) arrive only for an open, non-private owner.
type StudyOwner = {
  handle: string;
  displayName: string;
  title?: PlayerTitle | null;
  flair?: FlairKey | null;
};

export type StudySummary = {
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

export type StudyCardOptions = {
  /** Under the head, the author's description of the study (in the reader's
   *  language, through the study's own i18n) instead of its chapter names. A
   *  study with no description falls back to the chapter names. The rules
   *  pages' Recommended studies section (#1480) shows this; /study does not. */
  body?: 'chapters' | 'description';
};

/** One study card, as on /study: a list item holding a link to the study. */
export function studyCard(study: StudySummary, options: StudyCardOptions = {}): HTMLElement {
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.className = 'study-index__card';
  link.href = localizedHref(`/study/${study.id}`);

  const description =
    options.body === 'description'
      ? localizedStudyDescription(study.description ?? '', study.i18n).trim()
      : '';
  link.append(cardHead(study), description ? descriptionBody(description) : chapterPreview(study));
  item.append(link);
  return item;
}

function descriptionBody(text: string): HTMLElement {
  const body = document.createElement('p');
  body.className = 'study-index__description';
  body.textContent = text;
  return body;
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
