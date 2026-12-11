/** A published article, live or scheduled, with every study any served version shows. */
export type ArticleStudyRefs = { slug: string; liveAt: string | null; studyIds: string[] };

export type StoredStudyRelease = {
  owner: string;
  name: string;
  visibility: string;
  releaseAt: Date | string | null;
  createdAt: Date | string;
};

export type StudyReleaseVerdict = {
  slug: string;
  studyId: string;
  liveAt: string;
  verdict:
    | 'ok'
    | 'out-of-scope'
    | 'public-early'
    | 'no-release'
    | 'wrong-release'
    | 'private'
    | 'missing';
  name?: string;
  why?: string;
};

export const STUDY_PREP_DAYS: number;
export const STUDY_OWNER: string;
export const FAILING_RELEASE_VERDICTS: ReadonlySet<string>;
export function collectStudyIds(article: unknown): string[];
export function scheduledStudies(
  articles: readonly ArticleStudyRefs[],
  now: number,
): { studyId: string; slug: string; liveAt: number }[];
export function judgeStudyReleases(
  articles: readonly ArticleStudyRefs[],
  studies: Readonly<Record<string, StoredStudyRelease>>,
  now: number,
): StudyReleaseVerdict[];
