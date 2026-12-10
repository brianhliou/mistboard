// Holds a built <title> to SEO_TITLE_MAX (#1351). Broadcast rounds and
// events, player and team pages and archive games build their titles from
// stored names, and a sponsor's cup name or a bureau's full name ran them to
// 102 and 143 wide on the 2026-12-08 crawl. Each builder states its frames
// (richest first) and the parts of the name that can go; the cut at a word
// is the last resort. The page's own heading keeps the full name.

import { SEO_TITLE_MAX, seoTextLength } from './seo-meta-length.js';

const ELLIPSIS = '…';
const TRAILING_PUNCTUATION = /[\s,.;:，、。；：·|(（-]+$/u;

export function titleFits(title: string): boolean {
  return seoTextLength(title) <= SEO_TITLE_MAX;
}

/** `text` held to `width` (CJK counts two), cut at a word with an ellipsis
 *  when a word boundary falls in its back half, else at a character (a
 *  Chinese name has no spaces). */
export function cutToWidth(text: string, width: number): string {
  if (seoTextLength(text) <= width) return text;
  const room = Math.max(width - seoTextLength(ELLIPSIS), 1);
  let cut = '';
  for (const ch of text) {
    if (seoTextLength(cut + ch) > room) break;
    cut += ch;
  }
  const atBoundary = /^\s/u.test(text.slice(cut.length));
  const atWord = atBoundary ? cut : cut.replace(/\s+\S*$/u, '');
  const head = (atWord.length >= cut.length / 2 ? atWord : cut).replace(TRAILING_PUNCTUATION, '');
  return `${head}${ELLIPSIS}`;
}

/** The first frame that fits the full name; then, in the leanest frame, the
 *  name with each step applied in turn; then that name cut to the room left. */
export function fitTitle(
  name: string,
  frames: ReadonlyArray<(name: string) => string>,
  steps: ReadonlyArray<(name: string) => string> = [],
): string {
  for (const frame of frames) {
    const title = frame(name);
    if (titleFits(title)) return title;
  }
  const frame = frames[frames.length - 1]!;
  let current = name;
  for (const step of steps) {
    const next = step(current).trim();
    if (!next) continue;
    current = next;
    if (titleFits(frame(current))) return frame(current);
  }
  return frame(cutToWidth(current, SEO_TITLE_MAX - seoTextLength(frame(''))));
}

// ── Event names ───────────────────────────────────────────────────────────────

/** Parts of a tournament name a title can lose, in order: the sponsor's cup
 *  ahead of the edition ("2014 Zhongjun Huangjinhaian Cup 18th Asian ..."),
 *  the edition itself (the year already names it), "Competition" after
 *  "Xiangqi" and "Preliminary" spelled "Prelim", and last "Xiangqi" itself (the page is in the xiangqi
 *  broadcasts), so that a cut does not take the division ("Women",
 *  "Group B") that tells two events' rounds apart. The Chinese forms mirror
 *  the first two. */
export const EVENT_NAME_STEPS: ReadonlyArray<(name: string) => string> = [
  (name) =>
    name
      .replace(/^(\d{4}) (?:[A-Z][\w'’.-]* )+Cup (?=\d+(?:st|nd|rd|th) )/u, '$1 ')
      .replace(/^(\d{4}年)[^第“”\s]+?杯(?=第)/u, '$1'),
  (name) =>
    name
      .replace(/^(\d{4}) \d+(?:st|nd|rd|th) /u, '$1 ')
      .replace(/^(\d{4}年)第[\d一二三四五六七八九十]+[届屆]/u, '$1'),
  (name) =>
    name.replace(/ Xiangqi Competition\b/u, ' Xiangqi').replace(/\bPreliminary\b/u, 'Prelim'),
  (name) => name.replace(/ Xiangqi\b/u, ''),
];
