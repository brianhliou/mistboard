// The floor check for one study's sitemap entries (#1447). A study page prints
// its opened chapter's whole move tree, and labelling the tree replays the game
// from the start once per variation: on a much-annotated chapter that is 98% of
// the render, up to 0.2 s for each of the three languages. The sitemap keeps
// none of that text, only whether there is enough of it, and moves only ever
// add text. So the page is judged first with those moves left out: when its
// prose alone meets the floor, the full page does too. Only a study short on
// prose is rendered in full.
import type { StudyWithChapters } from './persistence.js';
import { bodyMeetsSitemapFloor } from './sitemap-records.js';
import { renderStudyBody } from './study-page-body.js';

type StudyLocalePage = Pick<Parameters<typeof renderStudyBody>[0], 'locale' | 'localePath'>;

/** The study with its opened (first) chapter cut to the root comment. Its body
 *  is the full body with text removed and nothing added. */
function withoutOpenedMoves(study: StudyWithChapters): StudyWithChapters {
  const opened = [...study.chapters].sort((a, b) => a.ordinal - b.ordinal)[0];
  const tree = opened?.root as { root?: unknown } | null | undefined;
  if (!opened || !tree?.root || typeof tree.root !== 'object') return study;
  const root = { ...tree, root: { ...tree.root, children: [] } } as typeof opened.root;
  return {
    ...study,
    chapters: study.chapters.map((chapter) =>
      chapter === opened ? { ...chapter, root } : chapter,
    ),
  };
}

/** Whether every one of the study's language pages meets the sitemap's body
 *  floor. `yieldSlice` runs before each render, so no two share a slice that is
 *  already spent. */
export async function studyMeetsSitemapFloor(
  study: StudyWithChapters,
  pages: readonly StudyLocalePage[],
  yieldSlice: () => Promise<void>,
): Promise<boolean> {
  const prose = withoutOpenedMoves(study);
  for (const page of pages) {
    const path = `${page.localePath}/study/${encodeURIComponent(study.id)}`;
    await yieldSlice();
    if (bodyMeetsSitemapFloor(path, renderStudyBody({ study: prose, ...page }))) continue;
    await yieldSlice();
    if (!bodyMeetsSitemapFloor(path, renderStudyBody({ study, ...page }))) return false;
  }
  return true;
}
