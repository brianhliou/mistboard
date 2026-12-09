// Admin-only study variants (#628): the server half of
// ADMIN_ONLY_STUDY_SPEC_IDS (packages/game/src/game-specs.ts). A study with a
// chapter in one of them is created, opened and listed by admins only until
// the variant's public launch; to everyone else it does not exist (404 on a
// read, absent from every list). Crawler surfaces (the SSR page meta, the share
// card, oEmbed, the sitemap) never serve one, admin or not, because a crawler
// is never an admin and a cached card outlives the session that made it.
//
// Flag-gated study variants (#1232) are the same idea keyed on a feature flag
// instead of a role: FLAG_GATED_STUDY_SPEC_IDS. While the variant's flag is off
// a study of it does not exist for anyone, admins included; with it on it
// behaves like any other study. Crawler surfaces never serve one either way
// until launch removes the id from the list.

import {
  CHINESE_CHECKERS_SPEC_ID,
  FLAG_GATED_STUDY_SPEC_IDS,
  isAdminOnlyStudySpecId,
  isFlagGatedStudySpecId,
} from '@mistboard/game';
import { chineseCheckersEnabled } from './feature-flags.js';

/** Whether any chapter of the study is in an admin-only variant. A study is
 *  single-variant, but every chapter is checked so a stray row fails closed. */
export function studyHasAdminOnlyChapter(
  study: { chapters: readonly { variant: string }[] } | null | undefined,
): boolean {
  return !!study && study.chapters.some((chapter) => isAdminOnlyStudySpecId(chapter.variant));
}

/** Whether the flag that admits a flag-gated study variant is on. Fail-closed:
 *  a gated id with no flag named here stays off. */
function flagGatedStudyVariantEnabled(variant: string): boolean {
  switch (variant) {
    case CHINESE_CHECKERS_SPEC_ID:
      return chineseCheckersEnabled();
    default:
      return false;
  }
}

/** True for a variant whose studies are behind a flag that is off now. */
export function studyVariantGatedOff(variant: string): boolean {
  return isFlagGatedStudySpecId(variant) && !flagGatedStudyVariantEnabled(variant);
}

/** The flag-gated variants whose flag is off now: the ids every study list
 *  leaves out (persistence-studies.ts). */
export function gatedOffStudyVariants(): readonly string[] {
  return FLAG_GATED_STUDY_SPEC_IDS.filter(studyVariantGatedOff);
}

/** Whether any chapter of the study is in a variant whose flag is off. */
export function studyHasGatedOffChapter(
  study: { chapters: readonly { variant: string }[] } | null | undefined,
): boolean {
  return !!study && study.chapters.some((chapter) => studyVariantGatedOff(chapter.variant));
}

/** Whether a crawler surface (SSR meta, share card, oEmbed, sitemap) must not
 *  serve the study: a chapter in an admin-only or a flag-gated variant, flag on
 *  or off, since neither has launched. */
export function studyHiddenFromCrawlers(
  study: { chapters: readonly { variant: string }[] } | null | undefined,
): boolean {
  return (
    !!study &&
    study.chapters.some(
      (chapter) =>
        isAdminOnlyStudySpecId(chapter.variant) || isFlagGatedStudySpecId(chapter.variant),
    )
  );
}
