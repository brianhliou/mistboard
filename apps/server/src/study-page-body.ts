// Server-rendered body for a public study page (/study/:id).
//
// Why this exists: `serveStudyPage` already resolves the study from Postgres and
// injects per-study <title>/description/hreflang, but it shipped the empty SPA
// shell as the document body. A crawler therefore saw a title and nothing else —
// measured 2026-08-08 on prod, /study/<id> served 12 words. The classical-manual
// library is the deepest content on the site and it was entirely non-indexable.
//
// The pattern mirrors the build-time article prerender (apps/web/scripts/
// prerender-articles.mjs): bake real content into #app so crawlers and first
// paint get prose, then the client SPA `replaceChildren()`s it on takeover
// (study.ts::mountStudy clears the root before it renders). The difference is
// that a study is DB-backed, so this renders per request instead of at build.
//
// Deliberately text-only: no board SVG, no scripts, no styles. This markup is
// discarded milliseconds after the client boots, so its only jobs are to be
// crawlable, to be honest about what the study contains, and to be small.

import { maybeGameSpecForId, serializedTreeMainline, serializedTreeRootFen } from '@mistboard/game';
import { boardTextFacts, boardTextLines, boardTextParts } from './board-text-body.js';
import { boardCopy } from './board-text-copy.js';
import { escapeHtml } from './crawler-html.js';
import { DATA_PAGE_COPY } from './data-page-copy.js';
import type { StudyChapterRecord, StudyRecord, StudyWithChapters } from './persistence-studies.js';
import { variantName } from './player-email.js';
import {
  SEO_TITLE_MAX,
  SEO_TITLE_MIN,
  seoMetaLengthProblems,
  seoTextLength,
} from './seo-meta-length.js';

export type StudyPageLocale = 'en' | 'zh-Hans' | 'zh-Hant';

export { escapeHtml } from './crawler-html.js';

/** Pick a localized string off a `115_study_i18n` overlay, falling back to the
 *  base column. Mirrors study-i18n.ts on the client; kept here rather than
 *  importing web code into the server.
 *
 *  NOTE: `en` is a real overlay locale, not a synonym for the base column. The
 *  classical manuals are authored Chinese-first (the base holds what the
 *  woodblock prints, English is the overlay), so short-circuiting on 'en' would
 *  serve Chinese titles to English readers. */
export function localizedField(
  base: string,
  i18n: Record<string, unknown> | null | undefined,
  locale: StudyPageLocale,
  field: 'name' | 'description',
): string {
  if (!i18n || typeof i18n !== 'object' || Array.isArray(i18n)) return base;
  const entry = (i18n as Record<string, unknown>)[locale];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return base;
  const value = (entry as Record<string, unknown>)[field];
  return typeof value === 'string' && value.trim() ? value : base;
}

// Per-locale scaffolding. The zh locales carry the site's organic search
// footprint, so the server-rendered body must not fall back to English chrome
// around Chinese content.
const LABELS: Record<
  StudyPageLocale,
  { chapters: (n: number) => string; moves: (n: number) => string }
> = {
  en: {
    chapters: (n) => `${n} ${n === 1 ? 'chapter' : 'chapters'}`,
    moves: (n) => `${n} ${n === 1 ? 'move' : 'moves'}`,
  },
  'zh-Hans': { chapters: (n) => `${n} 章`, moves: (n) => `${n} 手` },
  'zh-Hant': { chapters: (n) => `${n} 章`, moves: (n) => `${n} 手` },
};

// Bounds. A study is uncapped in principle (卷三 holds 66 chapters, and the
// classical canon runs to hundreds of compositions), but the served document
// must stay small. These caps keep a worst-case body in the tens of kilobytes
// while still giving every chapter its own line and link.
// 1000 covers the largest study we publish (the 600-game AB-JChess vs jqe match);
// a chapter line is about 120 bytes, so a full list stays near 100 KB.
const MAX_CHAPTERS = 1000;
const MAX_COMMENTS_PER_CHAPTER = 2;
const MAX_COMMENT_CHARS = 280;

type SerializedNodeish = {
  uci?: unknown;
  annotations?: { comments?: unknown } | undefined;
  children?: unknown;
};

function nodeChildren(node: SerializedNodeish): SerializedNodeish[] {
  return Array.isArray(node.children) ? (node.children as SerializedNodeish[]) : [];
}

/** The serialized tree stores UCIs only; positions rebuild by replay. Walking
 *  children[0] therefore counts mainline plies without needing the game kernel. */
function treeRoot(root: unknown): SerializedNodeish | null {
  if (!root || typeof root !== 'object') return null;
  const inner = (root as { root?: unknown }).root;
  return inner && typeof inner === 'object' ? (inner as SerializedNodeish) : null;
}

function mainlinePlies(root: unknown): number {
  let node = treeRoot(root);
  let plies = 0;
  while (node) {
    const next = nodeChildren(node)[0];
    if (!next || typeof next.uci !== 'string') break;
    plies += 1;
    node = next;
  }
  return plies;
}

/** Mainline comment text, locale-resolved, in move order. These carry the actual
 *  scholarship (vol 1 alone holds 698 annotated nodes) and are the only prose a
 *  study has, so they are what makes the page worth indexing. */
// NOTE: a first chapter's root comment sometimes restates the study blurb (the
// volume preface lives on both). A prefix-match dedupe was tried and reverted:
// the two strings are edited independently and diverge within ~40 characters, so
// catching it needs a threshold loose enough to also drop legitimately distinct
// chapter prose. This track was burned in July by silent content loss that every
// gate approved; a little duplication is the cheaper error.
//
// A gamebook or practice chapter is a drill: its moves and the comments on them
// are the answer, so only the prompt on the starting position is printed.
function mainlineComments(
  chapter: Pick<StudyChapterRecord, 'root' | 'gamebook' | 'practice'>,
  locale: StudyPageLocale,
  limit: number,
): string[] {
  const out: string[] = [];
  let node: SerializedNodeish | null | undefined = treeRoot(chapter.root);
  while (node && out.length < limit) {
    const comments = node.annotations?.comments;
    if (Array.isArray(comments)) {
      for (const raw of comments) {
        if (out.length >= limit) break;
        const text = commentText(raw, locale);
        if (text) out.push(text);
      }
    }
    node = isDrill(chapter) ? null : nodeChildren(node)[0];
  }
  return out;
}

/** Played by the reader, so its line must not be readable before they find it. */
function isDrill(chapter: Pick<StudyChapterRecord, 'gamebook' | 'practice'>): boolean {
  return chapter.gamebook || chapter.practice;
}

function commentText(raw: unknown, locale: StudyPageLocale): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const comment = raw as { text?: unknown; i18n?: unknown };
  let text = typeof comment.text === 'string' ? comment.text : '';
  // `en` is an overlay like any other: these bodies are Chinese-first.
  if (comment.i18n && typeof comment.i18n === 'object') {
    const localized = (comment.i18n as Record<string, unknown>)[locale];
    if (typeof localized === 'string' && localized.trim()) text = localized;
  }
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_COMMENT_CHARS
    ? `${trimmed.slice(0, MAX_COMMENT_CHARS).trimEnd()}…`
    : trimmed;
}

function chapterListItem(
  chapter: StudyChapterRecord,
  params: {
    studyId: string;
    localePath: string;
    locale: StudyPageLocale;
    /** The opened chapter's comments are printed in full beside its moves. */
    withComments: boolean;
  },
): string {
  const { locale, localePath, studyId } = params;
  const name = localizedField(chapter.name, chapter.i18n, locale, 'name');
  const href = `${localePath}/study/${encodeURIComponent(studyId)}/${encodeURIComponent(chapter.id)}`;
  const plies = mainlinePlies(chapter.root);
  const parts = [`<a href="${escapeHtml(href)}">${escapeHtml(name)}</a>`];
  if (plies > 0) parts.push(`<span>${escapeHtml(LABELS[locale].moves(plies))}</span>`);
  if (params.withComments) {
    for (const comment of mainlineComments(chapter, locale, MAX_COMMENTS_PER_CHAPTER)) {
      parts.push(`<p>${escapeHtml(comment)}</p>`);
    }
  }
  return `<li>${parts.join('')}</li>`;
}

// ── The opened chapter (#1442) ───────────────────────────────────────────────
//
// /study/:id opens its first chapter: the board, the move list with each
// authored comment printed under its move and every authored variation printed
// after the move it replaces (wide screens), and the About tab with the
// chapter's introduction (the root comment) and its game details. The hub body
// used to carry only two comments of it, cut at 280 characters, and no moves, so
// crawlers that run little script read a fraction of the page. This prints what
// that view prints: the introduction, the game details, and the move tree with
// every comment in full, labelled by the shared board-text formatter in the
// page's own notation. Like the client it reads each node's first comment only.
// A gamebook or practice chapter opens as a drill whose line is the answer, so
// its moves stay out.
//
// Bounds for a huge chapter: MAX_OPENED_PLIES moves across the mainline and its
// variations, MAX_OPENED_REPLAY plies summed over every line counted from the
// start of the game (lines share positions, so none is replayed twice), and
// comments until MAX_OPENED_COMMENT_CHARS characters (whole comments, never
// cut). The largest public chapter measured (2026-12) has 120
// mainline plies and about 2,400 characters of comments, well inside all three.
const MAX_OPENED_PLIES = 600;
const MAX_OPENED_REPLAY = 6_000;
const MAX_OPENED_COMMENT_CHARS = 30_000;

/** A node's first comment, as the client's displayComment reads it. */
function firstComment(node: SerializedNodeish, locale: StudyPageLocale): string | null {
  const comments = node.annotations?.comments;
  if (!Array.isArray(comments)) return null;
  const raw = comments[0];
  if (!raw || typeof raw !== 'object') return null;
  const comment = raw as { text?: unknown; i18n?: unknown };
  if (typeof comment.text !== 'string' || !comment.text.trim()) return null;
  let text = comment.text;
  if (comment.i18n && typeof comment.i18n === 'object') {
    const localized = (comment.i18n as Record<string, unknown>)[locale];
    if (typeof localized === 'string' && localized.trim()) text = localized;
  }
  return text.trim() || null;
}

/** Player names and the event in the page's locale, as the client's
 *  localizedChapterTags overlays them. */
function localizedTags(chapter: StudyChapterRecord, locale: StudyPageLocale) {
  const base = (chapter.tags ?? {}) as Record<string, unknown>;
  const entry = (chapter.i18n as Record<string, unknown> | null | undefined)?.[locale];
  const overlay =
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? ((entry as Record<string, unknown>).tags as Record<string, unknown> | undefined)
      : undefined;
  const pick = (key: 'red' | 'black' | 'event' | 'date' | 'result'): string | null => {
    const value = typeof base[key] === 'string' ? (base[key] as string).trim() : '';
    if (!value) return null;
    const over = overlay?.[key];
    return key !== 'date' && key !== 'result' && typeof over === 'string' && over.trim()
      ? over.trim()
      : value;
  };
  return {
    red: pick('red'),
    black: pick('black'),
    event: pick('event'),
    date: pick('date'),
    result: pick('result'),
  };
}

/** The line from `first` down its first children, as nodes and their UCIs. */
function lineFrom(first: SerializedNodeish | undefined): SerializedNodeish[] {
  const out: SerializedNodeish[] = [];
  let node = first;
  while (node && typeof node.uci === 'string') {
    out.push(node);
    node = nodeChildren(node)[0];
  }
  return out;
}

type OpenedTree = {
  locale: StudyPageLocale;
  /** Shared by the mainline and every variation, so none replays the game. */
  line: ReturnType<typeof boardTextLines>;
  plies: number;
  replay: number;
  commentChars: number;
};

/** A comment within the chapter's comment budget, else null. */
function takeComment(tree: OpenedTree, node: SerializedNodeish): string | null {
  const text = firstComment(node, tree.locale);
  if (!text || text.length > tree.commentChars) return null;
  tree.commentChars -= text.length;
  return text;
}

/** Labels for `line`, played after `prefix`, within the ply and replay
 *  bounds. Shorter than `line` when the formatter stops (an illegal move, a
 *  variant it does not print) or a bound is reached. */
function lineLabels(
  tree: OpenedTree,
  prefix: readonly string[],
  line: readonly SerializedNodeish[],
): string[] {
  const room = Math.min(line.length, MAX_OPENED_PLIES - tree.plies);
  if (room <= 0 || tree.replay + prefix.length + room > MAX_OPENED_REPLAY) return [];
  const moves = [...prefix, ...line.slice(0, room).map((node) => node.uci as string)];
  tree.replay += moves.length;
  const labels = tree.line(moves).labels.slice(prefix.length);
  tree.plies += labels.length;
  return labels;
}

/** A variation inline, as the client's variation row flows it: each move, its
 *  comment after it, and nested variations in parentheses. */
function variationText(
  tree: OpenedTree,
  prefix: readonly string[],
  first: SerializedNodeish,
): string {
  const line = lineFrom(first);
  const labels = lineLabels(tree, prefix, line);
  const parts: string[] = [];
  for (const [i, label] of labels.entries()) {
    const node = line[i]!;
    parts.push(escapeHtml(label));
    const comment = takeComment(tree, node);
    if (comment) parts.push(escapeHtml(comment));
    const at = [...prefix, ...line.slice(0, i).map((n) => n.uci as string)];
    // Alternatives to the next move in this line open after this move.
    const next = nodeChildren(node).slice(1);
    for (const alt of next) {
      const text = variationText(tree, [...at, node.uci as string], alt);
      if (text) parts.push(`(${text})`);
    }
  }
  return parts.join(' ');
}

/** The mainline, one item per move, each with its comment and the variations
 *  that replace it. Comments past the last labelled move (a variant the
 *  formatter does not print) follow the list, as the page still shows them. */
function openedMoveList(tree: OpenedTree, root: SerializedNodeish): string {
  const main = lineFrom(nodeChildren(root)[0]);
  const labels = lineLabels(tree, [], main);
  const items: string[] = [];
  let parent = root;
  for (const [i, label] of labels.entries()) {
    const node = main[i]!;
    const extra: string[] = [];
    const comment = takeComment(tree, node);
    if (comment) extra.push(`<p>${escapeHtml(comment)}</p>`);
    const prefix = main.slice(0, i).map((n) => n.uci as string);
    for (const alt of nodeChildren(parent).slice(1)) {
      const text = variationText(tree, prefix, alt);
      if (text) extra.push(`<p>${text}</p>`);
    }
    items.push(`<li>${escapeHtml(label)}${extra.join('')}</li>`);
    parent = node;
  }
  const after = main
    .slice(labels.length, MAX_OPENED_PLIES)
    .map((node) => takeComment(tree, node))
    .filter((text): text is string => text !== null)
    .map((text) => `<p>${escapeHtml(text)}</p>`);
  return (
    `<h2>${escapeHtml(boardCopy(tree.locale, 'replay.moves'))}</h2>` +
    `<ol>${items.join('')}</ol>${after.join('')}`
  );
}

function openedChapterSection(chapter: StudyChapterRecord, locale: StudyPageLocale): string {
  const name = localizedField(chapter.name, chapter.i18n, locale, 'name');
  const parts = [`<h2>${escapeHtml(name)}</h2>`];
  const root = treeRoot(chapter.root);
  const tree: OpenedTree = {
    locale,
    line: boardTextLines({
      variant: chapter.variant,
      publicStudy: true,
      fen: serializedTreeRootFen(chapter.root),
      locale,
    }),
    plies: 0,
    replay: 0,
    commentChars: MAX_OPENED_COMMENT_CHARS,
  };
  const intro = root ? takeComment(tree, root) : null;
  if (intro) parts.push(`<p>${escapeHtml(intro)}</p>`);
  if (!isDrill(chapter)) {
    const tags = localizedTags(chapter, locale);
    parts.push(
      boardTextFacts({
        locale,
        ...(tags.red && tags.black ? { players: { red: tags.red, black: tags.black } } : {}),
        event: tags.event,
        date: tags.date,
        result: tags.result,
      }),
    );
    if (root) parts.push(openedMoveList(tree, root));
  }
  return `<section>${parts.join('')}</section>`;
}

// ── Page meta ────────────────────────────────────────────────────────────────
//
// Bing's 2026-10 scan flagged study pages for short titles ("王子耿 | Mistboard
// study", 21 characters) and short descriptions: a zh study blurb of 22
// characters, and ~11k chapter permalinks whose fallback read "<study>. 58
// moves.". A description under the repo floor (seo-meta-length.ts) is extended
// with facts the page already shows (the variant chip, the chapter count, the
// per-chapter move counts, the chapter names) and one sentence of what the page
// offers; one at or above it is served unchanged. Nothing here is new to a
// visitor: hidden-information variants only ever expose counts and names that
// the server-rendered body already lists. Stored data is never rewritten.

/** Cap for an extended description, in characters (Bing counts characters). */
const DESCRIPTION_MAX_CHARS = 160;
/** Cap for a chapter title, in characters. */
const TITLE_MAX_CHARS = 65;
/** The shortest study-name stub worth keeping in a truncated chapter title. */
const MIN_STUDY_STUB_CHARS = 8;
const SITE_SUFFIX = ' | Mistboard';
/** A study name quoted inside a chapter description is cut to this. */
const STUDY_NAME_IN_DESCRIPTION_MAX_CHARS = 60;

type MetaCopy = {
  /** The variant study label in a title ("Xiangqi study"); null variant = mixed or unknown. */
  titleLabel: (variant: string | null) => string;
  /** `name` is set when the study has no stored description to lead with. */
  studyFacts: (p: {
    name: string | null;
    variant: string | null;
    chapters: number;
    plies: number;
  }) => string;
  chapterNames: (names: string[], complete: boolean) => string;
  chapterFacts: (p: {
    variant: string | null;
    studyName: string;
    ordinal: number;
    chapters: number;
    plies: number;
  }) => string;
  offer: string;
  /** The same offer, shorter, for when the long one would pass the cap. */
  offerShort: string;
  /** A last sentence true of every public study, used only when the
   *  description is still under the floor (the zh floor is 100 characters). */
  closing: string;
  /** Joins two sentences: a space in English, nothing in Chinese. */
  join: string;
  period: string;
};

function article(phrase: string): 'a' | 'an' {
  return /^[aeiou]/i.test(phrase) ? 'an' : 'a';
}

function withArticle(phrase: string): string {
  return `${article(phrase) === 'an' ? 'An' : 'A'} ${phrase}`;
}

/** "jieqi study", or "study" when the variant is unknown. */
function variantStudy(variant: string | null): string {
  return variant ? `${variant} study` : 'study';
}

function englishList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const META_COPY: Record<StudyPageLocale, MetaCopy> = {
  en: {
    titleLabel: (v) => (v ? `${v} study` : 'Study'),
    studyFacts: ({ name, variant, chapters, plies }) =>
      `${name ? `${name} is ${article(variantStudy(variant))} ${variantStudy(variant)}` : withArticle(variantStudy(variant))}` +
      ` with ${LABELS.en.chapters(chapters)}` +
      `${plies > 0 ? ` and ${LABELS.en.moves(plies)}` : ''}.`,
    chapterNames: (names, complete) =>
      names.length === 1 && complete
        ? `Chapter: ${names[0]}.`
        : `Chapters${complete ? ':' : ' include'} ${englishList(names)}.`,
    chapterFacts: ({ variant, studyName, ordinal, chapters, plies }) =>
      `Chapter ${ordinal} of ${chapters} in ${studyName}, ${article(variantStudy(variant))} ` +
      `${variantStudy(variant)}${plies > 0 ? `, ${LABELS.en.moves(plies)} long` : ''}.`,
    offer: 'Open it on an interactive board and step forward and back through every move.',
    offerShort: 'Step through every move on an interactive board.',
    closing: 'Free to read on Mistboard, no account needed.',
    join: ' ',
    period: '.',
  },
  'zh-Hans': {
    titleLabel: (v) => `${v ?? ''}研习`,
    studyFacts: ({ name, variant, chapters, plies }) =>
      `${name ? `《${name}》是` : '这是'}一份${variant ?? ''}研习，共 ${chapters} 章${plies > 0 ? `、${plies} 手` : ''}。`,
    chapterNames: (names, complete) => `章节${complete ? '' : '包括'}：${names.join('、')}。`,
    chapterFacts: ({ variant, studyName, ordinal, chapters, plies }) =>
      `本章是${variant ?? ''}研习《${studyName}》的第 ${ordinal} 章（共 ${chapters} 章）${plies > 0 ? `，共 ${plies} 手` : ''}。`,
    offer: '可在互动棋盘上打开研习，逐手前进或后退，查看每一步之后的局面。',
    offerShort: '可在互动棋盘上逐手查看。',
    closing: '本站研习免费公开，无需注册即可浏览；也可以在本站与真人或电脑对弈中国象棋及其变体。',
    join: '',
    period: '。',
  },
  'zh-Hant': {
    titleLabel: (v) => `${v ?? ''}研習`,
    studyFacts: ({ name, variant, chapters, plies }) =>
      `${name ? `《${name}》是` : '這是'}一份${variant ?? ''}研習，共 ${chapters} 章${plies > 0 ? `、${plies} 手` : ''}。`,
    chapterNames: (names, complete) => `章節${complete ? '' : '包括'}：${names.join('、')}。`,
    chapterFacts: ({ variant, studyName, ordinal, chapters, plies }) =>
      `本章是${variant ?? ''}研習《${studyName}》的第 ${ordinal} 章（共 ${chapters} 章）${plies > 0 ? `，共 ${plies} 手` : ''}。`,
    offer: '可在互動棋盤上打開研習，逐手前進或後退，查看每一步之後的局面。',
    offerShort: '可在互動棋盤上逐手查看。',
    closing: '本站研習免費公開，無需註冊即可瀏覽；也可以在本站與真人或電腦對弈中國象棋及其變體。',
    join: '',
    period: '。',
  },
};

/** A long enough title, so only the description is judged. */
const TITLE_PROBE = 'x'.repeat(SEO_TITLE_MIN);

/** The repo floor for a meta description (width, plus the zh character floor). */
export function studyDescriptionMeetsFloor(text: string): boolean {
  return seoMetaLengthProblems('', { title: TITLE_PROBE, description: text }).length === 0;
}

function charLength(text: string): number {
  return [...text].length;
}

function truncateChars(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join('')
    .replace(/[\s,.;:，、。；：·|-]+$/u, '')}…`;
}

/** `${name} | Mistboard study`, held to SEO_TITLE_MAX (#1349): a long name
 *  first loses " study", then a trailing "(@a vs @b)" parenthetical, then is
 *  cut at a word boundary with an ellipsis. Width is counted the CJK-aware way
 *  the ceiling is. The page's own heading keeps the full name. */
function longStudyTitle(name: string): string {
  const fits = (title: string) => seoTextLength(title) <= SEO_TITLE_MAX;
  const studyTitle = `${name} | Mistboard study`;
  if (fits(studyTitle)) return studyTitle;
  if (fits(`${name}${SITE_SUFFIX}`)) return `${name}${SITE_SUFFIX}`;
  const bare = name.replace(/\s*\([^()]*\)$/u, '').trim();
  if (bare && fits(`${bare}${SITE_SUFFIX}`)) return `${bare}${SITE_SUFFIX}`;
  const room = SEO_TITLE_MAX - seoTextLength(`…${SITE_SUFFIX}`);
  let cut = '';
  for (const ch of bare || name) {
    if (seoTextLength(cut + ch) > room) break;
    cut += ch;
  }
  const atWord = cut.replace(/\s+\S*$/u, '');
  const head = (atWord.length >= cut.length / 2 ? atWord : cut).replace(
    /[\s,.;:，、。；：·|-]+$/u,
    '',
  );
  return `${head}…${SITE_SUFFIX}`;
}

/** A study is single-variant (routes/studies.ts refuses a mismatched chapter),
 *  so the first chapter's variant is the study's; it is the chip on the page.
 *  `prose` lowercases common-noun names for English running text. */
function studyVariantName(
  study: StudyWithChapters,
  locale: StudyPageLocale,
  prose: boolean,
): string | null {
  const variants = new Set(study.chapters.map((c) => c.variant));
  if (variants.size !== 1) return null;
  const [id] = variants;
  if (!id || !maybeGameSpecForId(id)) return null;
  return variantName(id, locale, prose);
}

/** Close a stored sentence so a fact can follow it. */
function closeSentence(text: string, copy: MetaCopy): string {
  return /[.!?…。！？:：)）"”」』]$/u.test(text) ? text : `${text}${copy.period}`;
}

/** Append whole segments, in order, until the description meets the floor; a
 *  segment that would pass the cap is skipped, never cut. A segment given as a
 *  list is alternatives, longest first: the first that fits is used. */
function extendDescription(
  base: string,
  segments: readonly (string | readonly string[])[],
  copy: MetaCopy,
): string {
  let out = base ? closeSentence(base, copy) : '';
  for (const segment of segments) {
    if (out && studyDescriptionMeetsFloor(out)) break;
    for (const option of typeof segment === 'string' ? [segment] : segment) {
      const next = out ? `${out}${copy.join}${option}` : option;
      if (charLength(next) <= DESCRIPTION_MAX_CHARS) {
        out = next;
        break;
      }
    }
  }
  return out;
}

function sortedChapters(study: StudyWithChapters): StudyChapterRecord[] {
  return [...study.chapters].sort((a, b) => a.ordinal - b.ordinal);
}

/** The chapter-names sentence with as many of the first three names as fit. */
function chapterNamesSegment(
  chapters: StudyChapterRecord[],
  locale: StudyPageLocale,
  room: number,
): string | null {
  const names = chapters
    .slice(0, 3)
    .map((c) => localizedField(c.name, c.i18n, locale, 'name').trim())
    .filter(Boolean);
  for (let n = names.length; n > 0; n -= 1) {
    const segment = META_COPY[locale].chapterNames(names.slice(0, n), n === chapters.length);
    if (charLength(segment) <= room) return segment;
  }
  return null;
}

/** Title and description for a study root (/study/:id). */
export function studyPageMeta(params: { study: StudyWithChapters; locale: StudyPageLocale }): {
  title: string;
  description: string;
} {
  const { locale, study } = params;
  const copy = META_COPY[locale];
  const name = localizedField(study.name, study.i18n, locale, 'name').trim();
  const chapters = sortedChapters(study);
  const plies = chapters.reduce((sum, c) => sum + mainlinePlies(c.root), 0);
  const titleVariant = studyVariantName(study, locale, false);

  let title = longStudyTitle(name);
  if (seoTextLength(title) < SEO_TITLE_MIN) {
    title = `${name} · ${copy.titleLabel(titleVariant)}${SITE_SUFFIX}`;
    if (seoTextLength(title) < SEO_TITLE_MIN) {
      title = `${name} · ${copy.titleLabel(titleVariant)} · ${LABELS[locale].chapters(chapters.length)}${SITE_SUFFIX}`;
    }
  }

  const stored = localizedField(study.description, study.i18n, locale, 'description').trim();
  if (stored && studyDescriptionMeetsFloor(stored)) return { title, description: stored };
  const facts = copy.studyFacts({
    name: stored ? null : name,
    variant: studyVariantName(study, locale, true),
    chapters: chapters.length,
    plies,
  });
  const head = extendDescription(stored, [facts], copy);
  const names = chapterNamesSegment(
    chapters,
    locale,
    DESCRIPTION_MAX_CHARS - charLength(head) - charLength(copy.join) - charLength(copy.offer),
  );
  const description = extendDescription(
    head,
    [[copy.offer, copy.offerShort], ...(names ? [names] : []), copy.closing],
    copy,
  );
  return { title, description };
}

/** `${chapter} · ${study} | Mistboard`, at most TITLE_MAX_CHARS: the study name
 *  is cut first, then dropped. The chapter is never cut: it is what tells one
 *  chapter of a 300-game study from the next, so a chapter name that alone
 *  passes the cap serves whole as `${chapter} | Mistboard`. */
function chapterTitle(chapterName: string, studyName: string, label: string): string {
  const full = `${chapterName} · ${studyName}${SITE_SUFFIX}`;
  let title = full;
  if (charLength(full) > TITLE_MAX_CHARS) {
    const room = TITLE_MAX_CHARS - charLength(`${chapterName} · ${SITE_SUFFIX}`);
    title =
      room >= MIN_STUDY_STUB_CHARS
        ? `${chapterName} · ${truncateChars(studyName, room)}${SITE_SUFFIX}`
        : `${chapterName}${SITE_SUFFIX}`;
  }
  if (seoTextLength(title) < SEO_TITLE_MIN) {
    const labelled = `${title.slice(0, -SITE_SUFFIX.length)} · ${label}${SITE_SUFFIX}`;
    if (charLength(labelled) <= TITLE_MAX_CHARS) title = labelled;
  }
  return title;
}

/** Per-chapter page meta for a chapter permalink. Without this every chapter of
 *  a 66-composition study serves the study's own title and description, which is
 *  a set of near-identical pages. */
export function chapterPageMeta(params: {
  study: StudyWithChapters;
  chapter: StudyChapterRecord;
  locale: StudyPageLocale;
}): { title: string; description: string } {
  const { chapter, locale, study } = params;
  const copy = META_COPY[locale];
  const chapterName = localizedField(chapter.name, chapter.i18n, locale, 'name').trim();
  const studyName = localizedField(study.name, study.i18n, locale, 'name').trim();
  const comment = mainlineComments(chapter, locale, 1)[0];
  const plies = mainlinePlies(chapter.root);
  const chapters = sortedChapters(study);
  const title = chapterTitle(
    chapterName,
    studyName,
    copy.titleLabel(studyVariantName(study, locale, false)),
  );
  if (comment && studyDescriptionMeetsFloor(comment)) return { title, description: comment };
  const facts = copy.chapterFacts({
    variant: studyVariantName(study, locale, true),
    // Cut so the sentence always fits the cap; the title carries the full name.
    studyName: truncateChars(studyName, STUDY_NAME_IN_DESCRIPTION_MAX_CHARS),
    ordinal: chapters.findIndex((c) => c.id === chapter.id) + 1,
    chapters: chapters.length,
    plies,
  });
  return {
    title,
    description: extendDescription(
      comment ?? '',
      [facts, [copy.offer, copy.offerShort], copy.closing],
      copy,
    ),
  };
}

/** Render the crawlable body for a public study, or for one chapter of it when
 *  `chapter` is given. Returns markup destined for `<div id="app">`; the client
 *  replaces it wholesale on boot. */
export function renderStudyBody(params: {
  study: StudyWithChapters;
  chapter?: StudyChapterRecord;
  locale: StudyPageLocale;
  /** '' for en, '/zh-hans' or '/zh-hant' otherwise. */
  localePath: string;
}): string {
  if (params.chapter) {
    return renderChapterBody({
      study: params.study,
      chapter: params.chapter,
      locale: params.locale,
      localePath: params.localePath,
    });
  }
  const { locale, localePath, study } = params;
  const name = localizedField(study.name, study.i18n, locale, 'name');
  const description = localizedField(study.description, study.i18n, locale, 'description');
  const chapters = [...study.chapters].sort((a, b) => a.ordinal - b.ordinal);

  const parts = [`<h1>${escapeHtml(name)}</h1>`];
  if (description.trim()) parts.push(`<p>${escapeHtml(description.trim())}</p>`);
  parts.push(`<p>${escapeHtml(LABELS[locale].chapters(chapters.length))}</p>`);
  if (chapters.length > 0) {
    const shown = chapters.slice(0, MAX_CHAPTERS);
    const items = shown.map((chapter, i) =>
      chapterListItem(chapter, { studyId: study.id, localePath, locale, withComments: i > 0 }),
    );
    parts.push(`<ol>${items.join('')}</ol>`);
    parts.push(openedChapterSection(chapters[0]!, locale));
  }
  return `<main>${parts.join('')}</main>`;
}

// A chapter permalink gets the chapter's own heading and its own prose, plus a
// link back to the study so the hub still collects the internal links. Comments
// run deeper here than in the study listing: this page exists to carry ONE
// composition's commentary, which is the only unique text it has.
const MAX_CHAPTER_PAGE_COMMENTS = 12;

function renderChapterBody(params: {
  study: StudyWithChapters;
  chapter: StudyChapterRecord;
  locale: StudyPageLocale;
  localePath: string;
}): string {
  const { chapter, locale, localePath, study } = params;
  const chapterName = localizedField(chapter.name, chapter.i18n, locale, 'name');
  const studyName = localizedField(study.name, study.i18n, locale, 'name');
  const studyHref = `${localePath}/study/${encodeURIComponent(study.id)}`;
  const plies = mainlinePlies(chapter.root);

  const parts = [
    `<h1>${escapeHtml(chapterName)}</h1>`,
    `<p><a href="${escapeHtml(studyHref)}">${escapeHtml(studyName)}</a></p>`,
  ];
  if (plies > 0) parts.push(`<p>${escapeHtml(LABELS[locale].moves(plies))}</p>`);
  for (const comment of mainlineComments(chapter, locale, MAX_CHAPTER_PAGE_COMMENTS)) {
    parts.push(`<p>${escapeHtml(comment)}</p>`);
  }
  if (!isDrill(chapter)) {
    parts.push(
      boardTextParts({
        variant: chapter.variant,
        publicStudy: true,
        heading: chapterName,
        moves: serializedTreeMainline(chapter.root),
        fen: serializedTreeRootFen(chapter.root),
        locale,
      }),
    );
  }
  return `<main>${parts.join('')}</main>`;
}

// The study list (/study, /zh-hans/study, /zh-hant/study). Until 2026-10-17 it
// served the empty shell with no canonical, so the one page that links every
// study gave a crawler nothing to follow, and the Chinese lists did not exist.
// This lists the same studies sitemap-studies.xml does, each with its title in
// the page's locale and its chapter count, linking the same-locale study page;
// the client's mountStudyIndex() clears the root before it draws the tabs and
// cards.
export type StudyIndexEntry = Pick<StudyRecord, 'id' | 'name' | 'i18n'> & {
  chapterCount: number;
  chapterPreview?: { name: string; i18n: Record<string, unknown> }[];
  chapterNames?: string[];
  ownerDisplayName?: string;
  likeCount?: number;
};

/** The three study list URLs, each with the locale it renders in. */
export const STUDY_INDEX_PAGES: Readonly<
  Record<string, { locale: StudyPageLocale; localePath: string }>
> = {
  '/study': { locale: 'en', localePath: '' },
  '/zh-hans/study': { locale: 'zh-Hans', localePath: '/zh-hans' },
  '/zh-hant/study': { locale: 'zh-Hant', localePath: '/zh-hant' },
};

export function renderStudyIndexBody(
  studies: readonly StudyIndexEntry[],
  page: { locale: StudyPageLocale; localePath: string } = { locale: 'en', localePath: '' },
): string {
  const { locale, localePath } = page;
  const copy = DATA_PAGE_COPY[locale];
  const items = studies.map((study) => {
    const name = localizedField(study.name, study.i18n, locale, 'name');
    const href = `${localePath}/study/${encodeURIComponent(study.id)}`;
    const previews =
      study.chapterPreview ?? (study.chapterNames ?? []).map((name) => ({ name, i18n: {} }));
    const chapters = previews
      .slice(0, 4)
      .map(
        (chapter) =>
          `<li>${escapeHtml(localizedField(chapter.name, chapter.i18n, locale, 'name'))}</li>`,
      );
    const remaining = study.chapterCount - chapters.length;
    if (remaining > 0)
      chapters.push(
        `<li>${escapeHtml(copy['study.chapterPreviewMore'].replace('{count}', String(remaining)))}</li>`,
      );
    const owner = study.ownerDisplayName
      ? ` · ♥ ${study.likeCount ?? 0} · ${escapeHtml(study.ownerDisplayName)}`
      : '';
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(name)}</a>${owner}<ol>${chapters.join('')}</ol></li>`;
  });
  return (
    `<main><h1>${escapeHtml(copy['study.indexAll'])}</h1>` +
    (items.length > 0 ? `<ul>${items.join('')}</ul>` : '') +
    '</main>'
  );
}
