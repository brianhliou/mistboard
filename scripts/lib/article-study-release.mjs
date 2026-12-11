// The pure half of scripts/check-article-study-release.mjs: find the studies an
// article embeds or links, and judge whether each one turns public with the
// article. No I/O here; the script reads the database and prints. The workflow
// it guards is in the script header.

const DAY_MS = 86_400_000;

/** A study made within this many days before its article was made for it; an
 *  older one was public already and the article only points at it. */
export const STUDY_PREP_DAYS = 60;

/** The account whose studies the site schedules. */
export const STUDY_OWNER = 'mistboard';

/** Every study id in any string of an article: an embed path, a link in running
 *  text, a full URL. Ids are the 8 base62 characters persistence-studies.ts makes. */
export function collectStudyIds(article) {
  const ids = new Set();
  const seen = new Set();
  const walk = (value) => {
    if (typeof value === 'string') {
      for (const m of value.matchAll(/\/study\/([A-Za-z0-9]{8})(?![A-Za-z0-9_-])/g)) ids.add(m[1]);
      return;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const v of Object.values(value)) walk(v);
  };
  walk(article);
  return [...ids];
}

/**
 * The studies of articles still ahead of `now`, each with the first article that
 * shows it. A study an already live article uses is out in the open, so it is
 * left out; one that two scheduled articles share follows the earlier of them.
 */
export function scheduledStudies(articles, now) {
  const live = new Set();
  const first = new Map();
  for (const { slug, liveAt, studyIds } of articles) {
    const at = liveAt === null ? Number.NaN : Date.parse(liveAt);
    // An undated published article is live, as in articleIsLive.
    const scheduled = at > now;
    for (const studyId of studyIds) {
      if (!scheduled) live.add(studyId);
      else if (!first.has(studyId) || at < first.get(studyId).liveAt) {
        first.set(studyId, { studyId, slug, liveAt: at });
      }
    }
  }
  return [...first.values()].filter(({ studyId }) => !live.has(studyId));
}

/**
 * One verdict per study of a scheduled article. `studies` maps an id to the
 * stored row: `{ owner, name, visibility, releaseAt, createdAt }`, visibility as
 * stored, times as Date, ISO string or null.
 *
 *   ok             unlisted, released at the article's moment
 *   out-of-scope   another owner's, or older than STUDY_PREP_DAYS before the article
 *   public-early   stored public, so every list shows it before the article
 *   no-release     unlisted with no release time: it would stay hidden
 *   wrong-release  released at some other moment than the article's
 *   private        the article's readers could not open it
 *   missing        no such study in this database
 */
export function judgeStudyReleases(articles, studies, now) {
  return scheduledStudies(articles, now).map(({ studyId, slug, liveAt }) => {
    const base = { slug, studyId, liveAt: new Date(liveAt).toISOString() };
    const study = studies[studyId];
    if (!study) return { ...base, verdict: 'missing', why: 'no such study in this database' };
    const named = { ...base, name: study.name };
    const createdAt = new Date(study.createdAt).getTime();
    if (study.owner !== STUDY_OWNER || createdAt < liveAt - STUDY_PREP_DAYS * DAY_MS) {
      return { ...named, verdict: 'out-of-scope' };
    }
    if (study.visibility === 'public') {
      return { ...named, verdict: 'public-early', why: 'already public, ahead of its article' };
    }
    if (study.visibility !== 'unlisted') {
      return {
        ...named,
        verdict: 'private',
        why: `stored ${study.visibility}, no reader can open it`,
      };
    }
    if (study.releaseAt === null || study.releaseAt === undefined) {
      return { ...named, verdict: 'no-release', why: 'unlisted with no release time' };
    }
    const releaseAt = new Date(study.releaseAt).getTime();
    if (releaseAt !== liveAt) {
      const when = releaseAt < liveAt ? 'before' : 'after';
      return {
        ...named,
        verdict: 'wrong-release',
        why: `turns public ${new Date(releaseAt).toISOString()}, ${when} its article`,
      };
    }
    return { ...named, verdict: 'ok' };
  });
}

export const FAILING_RELEASE_VERDICTS = new Set([
  'public-early',
  'no-release',
  'wrong-release',
  'private',
  'missing',
]);
