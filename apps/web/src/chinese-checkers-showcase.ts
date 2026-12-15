// The study the Chinese Checkers rules page shows (#1232), kept apart from the
// page (articles/content/chinese-checkers.ts) so article-i18n.ts can add the
// game section's zh strings only when there is a study, without importing the
// page module.

export type ChineseCheckersShowcase = { readonly study: string; readonly chapter: string };

/**
 * The showcase study's ids on prod: Level 7 against Level 6, built by
 * scripts/chinese-checkers-study.ts (`--plan`, applied with study:edit). A
 * launch-day step fills them in once that study exists on prod; while this is
 * null the page has no game section. A local pair previews one by setting
 * VITE_CHINESE_CHECKERS_SHOWCASE_STUDY and VITE_CHINESE_CHECKERS_SHOWCASE_CHAPTER.
 * Setting it changes the page text, so it also takes an updatedAt and an
 * updateNote on the page, then `npm run articles:fingerprint`.
 */
export const CHINESE_CHECKERS_SHOWCASE_STUDY: ChineseCheckersShowcase | null = {
  study: 'dj8d7ct8',
  chapter: 'mpDtGMtn',
};

const STUDY_ID = /^[A-Za-z0-9_-]{4,32}$/;

/** The constant, else the local preview's env pair, else null. */
export function chineseCheckersShowcase(
  env: Record<string, unknown> = import.meta.env,
  fixed: ChineseCheckersShowcase | null = CHINESE_CHECKERS_SHOWCASE_STUDY,
): ChineseCheckersShowcase | null {
  if (fixed) return fixed;
  const study = env.VITE_CHINESE_CHECKERS_SHOWCASE_STUDY;
  const chapter = env.VITE_CHINESE_CHECKERS_SHOWCASE_CHAPTER;
  if (typeof study !== 'string' || typeof chapter !== 'string') return null;
  return STUDY_ID.test(study) && STUDY_ID.test(chapter) ? { study, chapter } : null;
}

/** The line under the embedded game, linking the whole study. */
export function chineseCheckersShowcaseStudyLine(showcase: ChineseCheckersShowcase): string {
  return `Every move is graded for both sides by the same analysis as a finished game’s review. The [full study](/study/${showcase.study}) has three games between the two bots.`;
}
