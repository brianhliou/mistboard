// Length floors for a page's <title> and meta description.
//
// Search engines size a snippet by its rendered width, and a CJK character is
// about two Latin characters wide, so a zh string that reads as a full
// translation is roughly half the character count of its English twin. A raw
// `.length` floor either passes thin zh pages or fails full ones; this one
// counts each CJK character (ideographs, kana, hangul, CJK and fullwidth
// punctuation) as two. Twin of apps/server/src/seo-meta-length.ts, which the
// server's own route tables are checked with; keep the two in step.

const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/** Display length: a CJK character counts as two, everything else as one. */
export function seoTextLength(text: string): number {
  let n = 0;
  for (const ch of text) n += WIDE.test(ch) || (ch.codePointAt(0) ?? 0) >= 0x20000 ? 2 : 1;
  return n;
}

/** Floor for a full <title>, " | Mistboard" included. */
export const SEO_TITLE_MIN = 25;
/**
 * Ceiling for a full <title>, " | Mistboard" included. Google cuts a result's
 * title at about 600px, roughly 60 Latin characters; past 70 the cut lands
 * mid-phrase. The 2026-12-08 review found /bot/misty at 153 (it listed every
 * game) and three articles near 80 (#1349).
 */
export const SEO_TITLE_MAX = 70;
/** Floor for a meta description. */
export const SEO_DESCRIPTION_MIN = 100;
/**
 * Second floor for a description written mostly in Chinese, in characters.
 * Bing counts characters, not width: its 2026-10-15 scan flagged zh
 * descriptions of up to 98 characters (196 wide) and English ones only at 74
 * and below. The floor was 60 (about a full translation of a 140-character
 * English summary) until 2026-12-15, when Bing's scan flagged 185 short
 * descriptions, 46 of its 50 samples zh pages at 61-86 characters (#1441).
 * zh descriptions are now written for the zh reader at 100-150 characters,
 * not translated from the English.
 */
export const SEO_ZH_DESCRIPTION_MIN_CHARS = 100;

export function seoMetaLengthProblems(
  page: string,
  meta: { title: string; description: string },
): string[] {
  const problems: string[] = [];
  const t = seoTextLength(meta.title);
  const d = seoTextLength(meta.description);
  if (t < SEO_TITLE_MIN) problems.push(`${page}: title ${t} < ${SEO_TITLE_MIN}: ${meta.title}`);
  if (t > SEO_TITLE_MAX) problems.push(`${page}: title ${t} > ${SEO_TITLE_MAX}: ${meta.title}`);
  if (d < SEO_DESCRIPTION_MIN) {
    problems.push(`${page}: description ${d} < ${SEO_DESCRIPTION_MIN}: ${meta.description}`);
  } else {
    const chars = [...meta.description];
    const wide = chars.filter((ch) => WIDE.test(ch)).length;
    if (wide * 2 > chars.length && chars.length < SEO_ZH_DESCRIPTION_MIN_CHARS) {
      problems.push(
        `${page}: zh description ${chars.length} chars < ${SEO_ZH_DESCRIPTION_MIN_CHARS}: ${meta.description}`,
      );
    }
  }
  return problems;
}
