// Edits to the site's own studies, straight to the database: rename or describe
// a study, rename, add, replace or delete chapters, and reorder them. Written so
// an agent can maintain the @mistboard seeds without anyone signing in as that
// account. It refuses every study owned by anyone else (SITE_OWNED_HANDLES): a
// person's study is theirs to edit, through the site.
//
//   npm run study:edit -- --plan <plan.json>            # dry run: print the plan
//   npm run study:edit -- --plan <plan.json> --apply    # write it
//   npm run study:edit -- --plan <plan.json> --allow-owner <handle> [--apply]
//   npm run study:edit -- --dump <studyId> [--out f]    # the study as JSON
//
// `--allow-owner` admits exactly one more owner handle for that run, for an edit
// the owner approved (2026-10-07: Brian's own @brianhliou solver-audit study). It
// widens edits only, never `create`, and the dry run names the owner it is under.
//
// Prod runs it under `command railway run -s Postgres -- sh -c
// 'DATABASE_URL="$DATABASE_PUBLIC_URL" npm run -s study:edit -- …'`.
//
// Every write goes through the persistence functions the HTTP routes use, as the
// study's owner, after the checks those routes make (tree shape, dealt root,
// single variant). The whole plan is checked against the live study before the
// first write, so a bad op fails the dry run rather than half an apply.
//
// A plan file:
//   { "study": "uMbk76wd",
//     "ops": [
//       { "op": "study", "name": "…", "description": "…", "visibility": "public",
//         "i18n": { "zh-hans": { "name": "…", "description": "…" }, … } },
//       { "op": "rename", "chapter": "ZmPpVH90", "name": "Game 6", "expect": "Game 5",
//         "i18n": { "zh-Hans": { "name": "第六局" }, "zh-Hant": { "name": "第六局" } } },
//       { "op": "tree", "chapter": "squFZ3GM", "tree": "trees/ch2.json" },
//       { "op": "add", "ref": "g7", "name": "Game 7", "tree": { "version": 1, … } },
//       { "op": "delete", "chapter": "Sg3b9nXw" },
//       { "op": "order", "chapters": ["RPLi9LsH", "ref:g7", …] } ] }
// `delete-study` removes the whole study with its chapters. It must be the
// plan's last op and `expect` the study's name, so a plan aimed at one study
// cannot delete another (2026-10-11: a duplicate made by re-running a create).
//       { "op": "delete-study", "expect": "DUPLICATE (delete) …" }
// A `tree` is a SerializedTree, inline or a path relative to the plan file.
// `order` must name every chapter the study has at that point in the plan.
// `add` takes optional chapter `tags` (red, black, result, event, date, …), and
// `"gamebook": true` makes the chapter a guess-the-move lesson: the reader plays
// the chapter's orientation side along the mainline, the other side's replies
// play themselves, and a sideline the reader tries shows its own comment.
// A `rename`'s `i18n` sets the name for each locale it lists, keeping the
// chapter's other locales; `expect` refuses a chapter not named that now.
// Its optional `tags` replace the chapter's tags whole (red, black, result, …),
// so a plan can put versions on player names after the chapter exists.
//
// A plan may make the study instead of naming one: `create` in place of
// `study`, owned by a site handle, with its first chapter; `ops` then run on
// the new study (2026-09-30: the AB-JChess annotated games, made without anyone
// signing in as @mistboard).
//   { "create": { "owner": "mistboard", "name": "…", "description": "…",
//                 "visibility": "public",
//                 "chapter": { "name": "…", "variant": "jieqi", "tree": "…",
//                              "orientation": "red", "tags": { "red": "…" } } },
//     "ops": [ { "op": "add", … } ] }
//
// `"releaseAt": "2026-12-16T16:00:00Z"`, on a `create` or a `study` op, schedules
// an unlisted study to turn public at that moment (migration 230). Use it for a
// study an article embeds: the embed and direct links work from the start, no
// list shows the study until then, and it enters "Latest studies" at the top on
// release. An article dated D goes live at D 16:00 UTC, so give that moment, then
// run `npm run studies:check-release` to compare every scheduled article with its
// studies. The timestamp needs its zone (`Z` or an offset). With `releaseAt`, a
// `create` that leaves `visibility` out is unlisted, and one that says private or
// public is refused; a `study` op needs the study unlisted, already or by the same
// op. `"releaseAt": null` clears it. A `visibility` written without a `releaseAt`
// clears it too, here and in the site's own study settings form, which always
// sends a visibility: reschedule after saving that form.
//       { "op": "study", "visibility": "unlisted", "releaseAt": "2026-12-16T16:00:00Z" }
//
// `series` sets or clears a chapter's win-chance graph (migration 184), drawn
// under the board in the study embed. Values are one side's win chance in
// [0, 1], one per position: index 0 the start, index n after mainline ply n,
// so each series holds exactly mainline plies + 1 values. Colour is a token:
// "a" teal (--eval-compare-a), "b" orange (--eval-compare-b), "c", "d".
//       { "op": "series", "chapter": "ZmPpVH90",
//         "scoreSeries": { "side": "red", "series": [
//           { "name": "AB-JChess", "color": "a", "values": [0.5, 0.52, …] },
//           { "name": "jqe", "color": "b", "values": [0.5, 0.49, …] } ] } }
//       { "op": "series", "chapter": "ref:g2", "scoreSeries": null }   # clear
// `chapter` may be a `ref:` from an earlier add. An `add`, and a create's first
// chapter, also take `"scoreSeries": { … }` inline, checked against its own tree.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { isStudyEligibleSpecId } from '@mistboard/game';
import { close, init } from './persistence-db.js';
import { findUserIdByHandle } from './persistence-dms.js';
import {
  addChapter,
  createStudy,
  deleteChapter,
  deleteStudy,
  getStudyById,
  isStudyVisibility,
  renameChapter,
  reorderStudyChapters,
  type StudyVisibility,
  type StudyWithChapters,
  setChapterGamebook,
  setChapterOrientation,
  setChapterScoreSeries,
  setChapterTags,
  updateChapterTree,
  updateStudyMeta,
} from './persistence-studies.js';
import { ensureDealtRoot, isSerializedTree, parseChapterTags } from './routes/studies.js';
import { type ChapterScoreSeries, parseChapterScoreSeries } from './study-score-series.js';

export type StudyEditOp =
  | {
      op: 'study';
      name?: string;
      description?: string;
      visibility?: StudyVisibility;
      /** ISO timestamp with a zone at which the unlisted study turns public; null clears it. */
      releaseAt?: string | null;
      /** The study's whole translation overlay, replaced (not merged), e.g.
       *  { "zh-hans": { "name": "…", "description": "…" }, "zh-hant": { … } }. */
      i18n?: Record<string, unknown>;
    }
  | {
      op: 'rename';
      chapter: string;
      name: string;
      /** Per-locale names; each replaces that locale's name in the chapter's
       *  overlay, other locales untouched. A locale's `tags`, when given,
       *  replace that locale's translated tags (event, player names). */
      i18n?: Record<string, { name: string; tags?: Record<string, string> }>;
      /** The name the chapter must have now, so a plan written against one
       *  copy of a study cannot rename the wrong chapter in another. */
      expect?: string;
      /** The chapter's whole new tag set; tags it leaves out are cleared. */
      tags?: unknown;
      /** Turn the chapter's board to face this side (an added chapter takes it on `add`). */
      orientation?: 'red' | 'black';
    }
  | { op: 'tree'; chapter: string; tree: unknown }
  | {
      op: 'add';
      ref?: string;
      name: string;
      tree: unknown;
      orientation?: 'red' | 'black';
      tags?: Record<string, string>;
      /** The chapter's translation overlay, e.g. { "zh-Hans": { "name": "…", "tags": { … } } }. */
      i18n?: Record<string, unknown>;
      /** A gamebook (guess-the-move) chapter, the same flag the study page's
       *  lesson toggle sets. Absent or false: a plain chapter. */
      gamebook?: boolean;
      /** Optional win-chance graph for the new chapter, as the `series` op takes it. */
      scoreSeries?: unknown;
    }
  | { op: 'delete'; chapter: string }
  | {
      op: 'series';
      chapter: string;
      /** The chapter's whole score series (study-score-series.ts), or null to clear. */
      scoreSeries: unknown;
    }
  | { op: 'order'; chapters: string[] }
  | { op: 'delete-study'; expect: string };

export type StudyCreateSpec = {
  owner: string;
  name: string;
  description?: string;
  /** Private when left out, or unlisted when `releaseAt` is given. */
  visibility?: StudyVisibility;
  /** ISO timestamp with a zone at which the unlisted study turns public. */
  releaseAt?: string | null;
  chapter: {
    name: string;
    variant: string;
    tree: unknown;
    orientation?: 'red' | 'black';
    tags?: Record<string, string>;
    i18n?: Record<string, unknown>;
    scoreSeries?: unknown;
    gamebook?: boolean;
  };
};

/** Either `study` (edit that one) or `create` (make it, then run `ops` on it). */
export type StudyEditPlan = { study?: string; create?: StudyCreateSpec; ops: StudyEditOp[] };

/** The accounts whose studies this tool may edit: the site's own. */
export const SITE_OWNED_HANDLES: readonly string[] = ['mistboard'];

/** The owners an edit may touch: the site's own, plus the one handle an
 *  `--allow-owner` names for this run. */
export function editableOwners(allowOwner?: string): readonly string[] {
  if (allowOwner === undefined) return SITE_OWNED_HANDLES;
  const handle = allowOwner.trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(handle))
    throw new Error(`--allow-owner: bad handle "${allowOwner}"`);
  return SITE_OWNED_HANDLES.includes(handle) ? SITE_OWNED_HANDLES : [...SITE_OWNED_HANDLES, handle];
}

// " tags red \"…\", black \"…\"" for the dry run. Tags replace the whole set, so a
// key the sanitizer would drop is refused rather than silently clearing a tag.
function renameTags(op: { tags?: unknown }, i: number): string {
  if (op.tags === undefined) return '';
  const tags = parseChapterTags(op.tags);
  const given =
    op.tags && typeof op.tags === 'object' && !Array.isArray(op.tags) ? Object.keys(op.tags) : [];
  const dropped = given.filter((key) => !(key in tags));
  if (given.length === 0 || dropped.length > 0) {
    throw new Error(
      `op ${i + 1}: tags ${dropped.length ? `"${dropped.join('", "')}" ` : ''}not kept`,
    );
  }
  return ` tags ${Object.entries(tags)
    .map(([key, value]) => `${key} "${value}"`)
    .join(', ')}`;
}

/** The chapter's overlay with each locale's name set from a rename's `i18n`. */
export function renamedI18n(
  current: Record<string, unknown>,
  names: Record<string, { name: string; tags?: Record<string, string> }>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const [locale, entry] of Object.entries(names)) {
    const was = current[locale];
    next[locale] = {
      ...(was && typeof was === 'object' && !Array.isArray(was) ? was : {}),
      name: entry.name.trim(),
      ...(entry.tags === undefined
        ? {}
        : { tags: Object.fromEntries(Object.entries(entry.tags).map(([k, v]) => [k, v.trim()])) }),
    };
  }
  return next;
}

/** Plies along the first-child line: what the chapter plays when opened. */
export function mainlinePlies(tree: unknown): number {
  let node = (tree as { root?: { children?: unknown[] } } | null)?.root;
  let plies = 0;
  while (node && Array.isArray(node.children) && node.children.length > 0) {
    node = node.children[0] as { children?: unknown[] };
    plies += 1;
  }
  return plies;
}

/** The dry-run line's tail for a score series: `2 series from red's view
 *  (AB-JChess a, jqe b), 121 values`. Throws what the parser throws, with the op. */
function describeSeries(value: unknown, plies: number, label: string): string {
  let parsed: ChapterScoreSeries;
  try {
    parsed = parseChapterScoreSeries(value, plies);
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}`);
  }
  return (
    `${parsed.series.length} series from ${parsed.side}'s view ` +
    `(${parsed.series.map((s) => `${s.name} ${s.color}`).join(', ')}), ` +
    `${parsed.series[0]!.values.length} values`
  );
}

/** Load a plan file, inlining any `tree` given as a path (relative to the plan). */
export function readPlan(path: string): StudyEditPlan {
  const plan = JSON.parse(readFileSync(path, 'utf8')) as StudyEditPlan;
  const target = (typeof plan?.study === 'string' ? 1 : 0) + (plan?.create ? 1 : 0);
  if (!plan || target !== 1 || !Array.isArray(plan.ops)) {
    throw new Error(
      `${path}: a plan needs exactly one of "study" (an id) or "create", and "ops" (a list)`,
    );
  }
  if (plan.create && typeof plan.create.chapter?.tree === 'string') {
    plan.create.chapter.tree = JSON.parse(
      readFileSync(resolve(dirname(path), plan.create.chapter.tree), 'utf8'),
    );
  }
  for (const op of plan.ops) {
    if ((op.op === 'tree' || op.op === 'add') && typeof op.tree === 'string') {
      op.tree = JSON.parse(readFileSync(resolve(dirname(path), op.tree), 'utf8'));
    }
  }
  return plan;
}

/** A study op's `i18n` replaces the whole overlay, so a typo would wipe every
 *  translation: require an object of locale -> object, and name the locales. */
function studyI18nLocales(i18n: unknown, i: number): string[] {
  if (!i18n || typeof i18n !== 'object' || Array.isArray(i18n)) {
    throw new Error(`op ${i + 1}: i18n must be an object of locale -> { name, description }`);
  }
  const locales = Object.keys(i18n);
  if (locales.length === 0) throw new Error(`op ${i + 1}: empty i18n would drop every translation`);
  for (const locale of locales) {
    const value = (i18n as Record<string, unknown>)[locale];
    if (!/^[a-z]{2}(-[A-Za-z]+)?$/.test(locale) || !value || typeof value !== 'object') {
      throw new Error(`op ${i + 1}: i18n.${locale} must be a locale holding an object`);
    }
  }
  return locales;
}

/** Read a plan's `releaseAt`. The zone is required: a bare "2026-12-16T16:00"
 *  would mean this machine's local time, hours away from the article's moment. */
export function parseReleaseAt(value: unknown, label: string): Date {
  const parts =
    typeof value === 'string'
      ? /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
          value,
        )
      : null;
  if (!parts) {
    throw new Error(
      `${label}: releaseAt ${JSON.stringify(value)} must be an ISO timestamp with a zone, ` +
        'like "2026-12-16T16:00:00Z"',
    );
  }
  // Date.parse rolls a day the month lacks into the next month.
  const day = Date.parse(`${parts[1]}T00:00:00Z`);
  const at = new Date(value as string);
  if (
    Number.isNaN(at.getTime()) ||
    Number.isNaN(day) ||
    new Date(day).toISOString().slice(0, 10) !== parts[1]
  ) {
    throw new Error(`${label}: releaseAt "${value}" is not a real date and time`);
  }
  return at;
}

/** A release time as the dry run and `--dump` print it. */
function describeRelease(at: Date, now = Date.now()): string {
  return at.getTime() <= now ? `released ${at.toISOString()}` : `turns public ${at.toISOString()}`;
}

/** The visibility a `create` writes: its own, else unlisted for a scheduled study. */
function createVisibility(spec: StudyCreateSpec): StudyVisibility {
  return spec.visibility ?? (spec.releaseAt == null ? 'private' : 'unlisted');
}

/** Check every op against the study as it will stand when that op runs, and
 *  describe it. Throws on the first op that the apply would fail or refuse. */
export function checkPlan(
  study: StudyWithChapters,
  plan: StudyEditPlan,
  siteHandles: readonly string[] = SITE_OWNED_HANDLES,
): string[] {
  if (!study.ownerHandle || !siteHandles.includes(study.ownerHandle)) {
    throw new Error(
      `study ${study.id} is owned by @${study.ownerHandle ?? '?'}; this tool edits only ` +
        `studies owned by ${siteHandles.map((h) => `@${h}`).join(', ')}`,
    );
  }
  const variant = study.chapters[0]?.variant ?? '';
  const names = new Map(study.chapters.map((c) => [c.id, c.name]));
  const order = study.chapters.map((c) => c.id);
  // Mainline length per chapter as it stands at each op, so a series is checked
  // against the tree it will sit beside (after any earlier tree or add op).
  const plyCount = new Map(study.chapters.map((c) => [c.id, mainlinePlies(c.root)]));
  const seriesLength = new Map(
    study.chapters.map((c) => [c.id, c.scoreSeries?.series[0]?.values.length ?? null]),
  );
  const refs = new Set<string>();
  const lines: string[] = [];
  let studyName = study.name;
  let visibility = study.visibility;
  let releaseAt = study.releaseAt ?? null;
  const known = (id: string, i: number) => {
    if (!names.has(id)) throw new Error(`op ${i + 1}: chapter ${id} is not in the study here`);
    return names.get(id)!;
  };
  const tree = (value: unknown, i: number) => {
    if (!isSerializedTree(value, variant)) throw new Error(`op ${i + 1}: not a SerializedTree`);
    return mainlinePlies(value);
  };
  plan.ops.forEach((op, i) => {
    switch (op.op) {
      case 'study': {
        if (op.visibility !== undefined && !isStudyVisibility(op.visibility)) {
          throw new Error(`op ${i + 1}: visibility "${op.visibility}"`);
        }
        if (op.name !== undefined && !op.name.trim()) throw new Error(`op ${i + 1}: empty name`);
        if (op.name !== undefined) {
          lines.push(`study name: "${studyName}" -> "${op.name}"`);
          studyName = op.name.trim();
        }
        if (op.description !== undefined) lines.push(`study description -> "${op.description}"`);
        if (op.visibility !== undefined) {
          lines.push(`study visibility: ${visibility} -> ${op.visibility}`);
          visibility = op.visibility;
        }
        if (op.releaseAt !== undefined && op.releaseAt !== null) {
          const at = parseReleaseAt(op.releaseAt, `op ${i + 1}`);
          if (visibility !== 'unlisted') {
            throw new Error(
              `op ${i + 1}: releaseAt needs an unlisted study and this one is ${visibility}; ` +
                'add "visibility": "unlisted"',
            );
          }
          const was = releaseAt ? ` (was ${releaseAt.toISOString()})` : '';
          const past = at.getTime() <= Date.now();
          lines.push(
            `study release: ${at.toISOString()}${was}${past ? ', already past: public at once' : ''}`,
          );
          releaseAt = at;
          if (past) visibility = 'public';
        } else if (releaseAt && (op.releaseAt === null || op.visibility !== undefined)) {
          // A released study is stored unlisted, so taking the time away hides it again.
          if (op.visibility === undefined) visibility = 'unlisted';
          lines.push(`study release cleared (was ${releaseAt.toISOString()}): now ${visibility}`);
          releaseAt = null;
        }
        if (op.i18n !== undefined) {
          const locales = studyI18nLocales(op.i18n, i);
          lines.push(`study i18n replaced: ${locales.join(', ')}`);
        }
        return;
      }
      case 'rename': {
        if (!op.name?.trim()) throw new Error(`op ${i + 1}: empty name`);
        const current = known(op.chapter, i);
        if (op.expect !== undefined && current !== op.expect) {
          throw new Error(`op ${i + 1}: ${op.chapter} is "${current}", not "${op.expect}"`);
        }
        if (op.i18n !== undefined && (typeof op.i18n !== 'object' || Array.isArray(op.i18n))) {
          throw new Error(`op ${i + 1}: i18n must be an object of locale -> { name }`);
        }
        for (const [locale, entry] of Object.entries(op.i18n ?? {})) {
          if (!/^[a-z]{2}(-[A-Za-z]+)?$/.test(locale)) {
            throw new Error(`op ${i + 1}: i18n locale "${locale}"`);
          }
          if (typeof entry?.name !== 'string' || !entry.name.trim()) {
            throw new Error(`op ${i + 1}: empty ${locale} name`);
          }
          const localeTags: unknown = entry.tags;
          if (
            localeTags !== undefined &&
            (!localeTags ||
              typeof localeTags !== 'object' ||
              Array.isArray(localeTags) ||
              Object.values(localeTags).some((v) => typeof v !== 'string' || !v.trim()))
          ) {
            throw new Error(`op ${i + 1}: ${locale} tags must map names to non-empty text`);
          }
        }
        if (
          op.orientation !== undefined &&
          op.orientation !== 'red' &&
          op.orientation !== 'black'
        ) {
          throw new Error(`op ${i + 1}: orientation "${op.orientation}"`);
        }
        const locales = Object.entries(op.i18n ?? {})
          .map(
            ([locale, entry]) =>
              ` ${locale} "${entry.name}"${
                entry.tags === undefined
                  ? ''
                  : ` (tags ${Object.entries(entry.tags)
                      .map(([k, v]) => `${k} "${v.trim()}"`)
                      .join(', ')})`
              }`,
          )
          .join('');
        const turned = op.orientation === undefined ? '' : `, as ${op.orientation}`;
        lines.push(
          `rename ${op.chapter}: "${current}" -> "${op.name}"${locales}${renameTags(op, i)}${turned}`,
        );
        names.set(op.chapter, op.name);
        return;
      }
      case 'tree': {
        const before = study.chapters.find((c) => c.id === op.chapter);
        const plies = tree(op.tree, i);
        const stored = seriesLength.get(op.chapter);
        // A tree that changes the mainline length strands a stored series: the
        // embed then draws no graph. Say so, so the plan can reset it.
        const stale =
          stored != null && stored !== plies + 1
            ? ` (score series now stale: ${stored} values for ${plies + 1} positions)`
            : '';
        lines.push(
          `replace ${op.chapter} "${known(op.chapter, i)}": ` +
            `${before ? mainlinePlies(before.root) : '?'} -> ${plies} plies${stale}`,
        );
        plyCount.set(op.chapter, plies);
        return;
      }
      case 'add': {
        if (!op.name?.trim()) throw new Error(`op ${i + 1}: empty name`);
        if (op.ref !== undefined) {
          if (refs.has(op.ref)) throw new Error(`op ${i + 1}: ref "${op.ref}" used twice`);
          refs.add(op.ref);
        }
        if (op.gamebook !== undefined && typeof op.gamebook !== 'boolean') {
          throw new Error(`op ${i + 1}: gamebook must be true or false`);
        }
        if (
          op.orientation !== undefined &&
          op.orientation !== 'red' &&
          op.orientation !== 'black'
        ) {
          throw new Error(`op ${i + 1}: orientation "${op.orientation}"`);
        }
        const plies = tree(op.tree, i);
        const id = op.ref === undefined ? `new${i + 1}` : `ref:${op.ref}`;
        names.set(id, op.name);
        order.push(id);
        plyCount.set(id, plies);
        const extras = [
          ...(op.orientation === undefined ? [] : [`as ${op.orientation}`]),
          ...(op.gamebook ? ['gamebook'] : []),
          ...(op.scoreSeries === undefined || op.scoreSeries === null
            ? []
            : [describeSeries(op.scoreSeries, plies, `op ${i + 1}`)]),
        ];
        lines.push(`add "${op.name}" (${[variant, `${plies} plies`, ...extras].join(', ')})`);
        return;
      }
      case 'delete': {
        lines.push(`delete ${op.chapter} "${known(op.chapter, i)}"`);
        if (order.length <= 1) throw new Error(`op ${i + 1}: a study keeps at least one chapter`);
        names.delete(op.chapter);
        order.splice(order.indexOf(op.chapter), 1);
        return;
      }
      case 'series': {
        const name = known(op.chapter, i);
        if (op.scoreSeries === null) {
          lines.push(`series ${op.chapter} "${name}": cleared`);
          seriesLength.set(op.chapter, null);
          return;
        }
        const plies = plyCount.get(op.chapter) ?? 0;
        lines.push(
          `series ${op.chapter} "${name}": ${describeSeries(op.scoreSeries, plies, `op ${i + 1}`)}`,
        );
        seriesLength.set(op.chapter, plies + 1);
        return;
      }
      case 'delete-study': {
        if (i !== plan.ops.length - 1) {
          throw new Error(`op ${i + 1}: delete-study must be the plan's last op`);
        }
        if (op.expect !== studyName) {
          throw new Error(`op ${i + 1}: the study is named "${studyName}", not "${op.expect}"`);
        }
        lines.push(`DELETE study ${study.id} "${studyName}" with its ${order.length} chapters`);
        return;
      }
      case 'order': {
        const want = op.chapters;
        if (
          want.length !== order.length ||
          new Set(want).size !== want.length ||
          want.some((id) => !order.includes(id))
        ) {
          throw new Error(`op ${i + 1}: order must name each of ${order.join(', ')} once`);
        }
        order.splice(0, order.length, ...want);
        lines.push(`order: ${want.map((id) => `"${names.get(id)}"`).join(', ')}`);
        return;
      }
      default:
        throw new Error(`op ${i + 1}: unknown op ${JSON.stringify((op as { op?: unknown }).op)}`);
    }
  });
  return lines;
}

/** Check a `create` and describe it. Returns the study as it will stand right
 *  after creation, so the plan's `ops` can be checked against it too. Refuses
 *  any owner outside the site handles: this never makes a person's study. */
export function checkCreate(
  spec: StudyCreateSpec,
  siteHandles: readonly string[] = SITE_OWNED_HANDLES,
): { lines: string[]; study: StudyWithChapters } {
  if (!siteHandles.includes(spec.owner)) {
    throw new Error(
      `create: owner @${spec.owner} is not one of ${siteHandles.map((h) => `@${h}`).join(', ')}`,
    );
  }
  if (!spec.name?.trim()) throw new Error('create: empty name');
  if (spec.visibility !== undefined && !isStudyVisibility(spec.visibility)) {
    throw new Error(`create: visibility "${spec.visibility}"`);
  }
  const chapter = spec.chapter;
  if (!chapter?.name?.trim()) throw new Error('create: the first chapter needs a name');
  if (!isStudyEligibleSpecId(chapter.variant)) {
    throw new Error(`create: variant "${chapter.variant}" cannot hold a study`);
  }
  if (!isSerializedTree(chapter.tree, chapter.variant))
    throw new Error('create: first chapter is not a SerializedTree');
  if (chapter.gamebook !== undefined && typeof chapter.gamebook !== 'boolean')
    throw new Error('create: gamebook must be true or false');
  const visibility = createVisibility(spec);
  const releaseAt = spec.releaseAt == null ? null : parseReleaseAt(spec.releaseAt, 'create');
  if (releaseAt && visibility !== 'unlisted') {
    throw new Error(`create: releaseAt needs visibility "unlisted", not "${visibility}"`);
  }
  const plies = mainlinePlies(chapter.tree);
  const series =
    chapter.scoreSeries === undefined || chapter.scoreSeries === null
      ? ''
      : `, ${describeSeries(chapter.scoreSeries, plies, 'create')}`;
  const study = {
    id: '(new)',
    ownerId: '(new)',
    ownerHandle: spec.owner,
    name: spec.name.trim(),
    visibility: releaseAt && releaseAt.getTime() <= Date.now() ? 'public' : visibility,
    releaseAt,
    chapters: [
      {
        id: 'first',
        name: chapter.name.trim(),
        variant: chapter.variant,
        root: chapter.tree,
        gamebook: chapter.gamebook ?? false,
      },
    ],
  } as unknown as StudyWithChapters;
  return {
    lines: [
      `create "${study.name}" for @${spec.owner} (${visibility}${releaseAt ? `, ${describeRelease(releaseAt)}` : ''}), first chapter ` +
        `"${chapter.name.trim()}" (${chapter.variant}, ${plies} plies${series}${chapter.gamebook ? ', gamebook' : ''})`,
    ],
    study,
  };
}

/** Make the study a checked `create` describes, as its site owner. */
export async function applyCreate(
  spec: StudyCreateSpec,
  siteHandles: readonly string[] = SITE_OWNED_HANDLES,
): Promise<StudyWithChapters> {
  checkCreate(spec, siteHandles);
  const ownerId = await findUserIdByHandle(spec.owner);
  if (!ownerId) throw new Error(`create: no account @${spec.owner}`);
  const { chapter } = spec;
  const created = await createStudy({
    ownerId,
    name: spec.name.trim(),
    description: spec.description ?? '',
    visibility: createVisibility(spec),
    releaseAt: spec.releaseAt == null ? null : parseReleaseAt(spec.releaseAt, 'create'),
    chapter: {
      name: chapter.name.trim(),
      variant: chapter.variant,
      orientation: chapter.orientation === 'black' ? 'black' : 'red',
      root: ensureDealtRoot(chapter.variant, chapter.tree),
      tags: parseChapterTags(chapter.tags),
      ...(chapter.i18n === undefined ? {} : { i18n: chapter.i18n }),
    },
  });
  if (!created) throw new Error('create: persistence is not initialized');
  const first = created.chapters[0];
  if (first && chapter.gamebook) {
    must('create gamebook', await setChapterGamebook(first.id, ownerId, true));
  }
  if (first && chapter.scoreSeries !== undefined && chapter.scoreSeries !== null) {
    const scoreSeries = parseChapterScoreSeries(chapter.scoreSeries, mainlinePlies(first.root));
    must('create series', await setChapterScoreSeries(first.id, ownerId, scoreSeries));
  }
  if (chapter.gamebook || (chapter.scoreSeries !== undefined && chapter.scoreSeries !== null))
    return (await getStudyById(created.id)) ?? created;
  return created;
}

function must<T extends { ok: boolean }>(label: string, result: T): T {
  if (!result.ok) throw new Error(`${label}: ${(result as { error?: string }).error}`);
  return result;
}

/** Run a checked plan as the study's owner. */
export async function applyPlan(
  study: StudyWithChapters,
  plan: StudyEditPlan,
  siteHandles: readonly string[] = SITE_OWNED_HANDLES,
): Promise<void> {
  checkPlan(study, plan, siteHandles);
  const owner = study.ownerId;
  const variant = study.chapters[0]?.variant ?? '';
  const refIds = new Map<string, string>();
  const idOf = (id: string) => (id.startsWith('ref:') ? refIds.get(id.slice(4))! : id);
  for (const op of plan.ops) {
    switch (op.op) {
      case 'study':
        must(
          'study',
          await updateStudyMeta(study.id, owner, {
            ...(op.name === undefined ? {} : { name: op.name.trim() }),
            ...(op.description === undefined ? {} : { description: op.description }),
            ...(op.visibility === undefined ? {} : { visibility: op.visibility }),
            ...(op.releaseAt === undefined
              ? {}
              : {
                  releaseAt: op.releaseAt === null ? null : parseReleaseAt(op.releaseAt, 'study'),
                }),
            ...(op.i18n === undefined ? {} : { i18n: op.i18n }),
          }),
        );
        break;
      case 'rename': {
        const chapter = study.chapters.find((c) => c.id === op.chapter);
        const i18n = op.i18n === undefined ? undefined : renamedI18n(chapter?.i18n ?? {}, op.i18n);
        must(op.chapter, await renameChapter(op.chapter, owner, op.name.trim(), i18n));
        if (op.tags !== undefined) {
          must(op.chapter, await setChapterTags(op.chapter, owner, parseChapterTags(op.tags)));
        }
        if (op.orientation !== undefined) {
          must(op.chapter, await setChapterOrientation(op.chapter, owner, op.orientation));
        }
        break;
      }
      case 'tree':
        must(
          op.chapter,
          await updateChapterTree(op.chapter, owner, { root: ensureDealtRoot(variant, op.tree) }),
        );
        break;
      case 'add': {
        const added = must(
          `add ${op.name}`,
          await addChapter(study.id, owner, {
            name: op.name.trim(),
            variant,
            orientation: op.orientation === 'black' ? 'black' : 'red',
            root: ensureDealtRoot(variant, op.tree),
            ...(op.tags === undefined ? {} : { tags: parseChapterTags(op.tags) }),
            ...(op.i18n === undefined ? {} : { i18n: op.i18n }),
          }),
        );
        if (added.ok && op.scoreSeries !== undefined && op.scoreSeries !== null) {
          const scoreSeries = parseChapterScoreSeries(
            op.scoreSeries,
            mainlinePlies(added.chapter.root),
          );
          must(
            `series ${op.name}`,
            await setChapterScoreSeries(added.chapter.id, owner, scoreSeries),
          );
        }
        if (added.ok && op.gamebook) {
          must(`gamebook ${op.name}`, await setChapterGamebook(added.chapter.id, owner, true));
        }
        if (added.ok && op.ref !== undefined) refIds.set(op.ref, added.chapter.id);
        if (added.ok) console.log(`added ${added.chapter.id} "${added.chapter.name}"`);
        break;
      }
      case 'delete':
        must(op.chapter, await deleteChapter(op.chapter, owner));
        break;
      case 'series': {
        const id = idOf(op.chapter);
        let value: ChapterScoreSeries | null = null;
        if (op.scoreSeries !== null) {
          // Checked against the tree as stored now, which is the tree this plan
          // left it with: checkPlan already refused a length that would not fit.
          const current = await getStudyById(study.id);
          const chapter = current?.chapters.find((c) => c.id === id);
          if (!chapter) throw new Error(`series: chapter ${op.chapter} is gone`);
          value = parseChapterScoreSeries(op.scoreSeries, mainlinePlies(chapter.root));
        }
        must(`series ${op.chapter}`, await setChapterScoreSeries(id, owner, value));
        break;
      }
      case 'order':
        must('order', await reorderStudyChapters(study.id, owner, op.chapters.map(idOf)));
        break;
      case 'delete-study':
        if (!(await deleteStudy(study.id, owner)))
          throw new Error(`delete-study: ${study.id} refused`);
        break;
    }
  }
}

export function describeStudy(study: StudyWithChapters): string {
  return [
    `${study.id} "${study.name}" by @${study.ownerHandle ?? '?'} (${study.visibility}${study.releaseAt ? `, ${describeRelease(study.releaseAt)}` : ''})`,
    ...study.chapters.map(
      (c, i) =>
        `  ${i + 1}. ${c.id} "${c.name}" ${mainlinePlies(c.root)} plies` +
        (c.scoreSeries
          ? `, score series ${c.scoreSeries.series.map((s) => s.name).join(' + ')}`
          : ''),
    ),
  ].join('\n');
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      plan: { type: 'string' },
      dump: { type: 'string' },
      out: { type: 'string' },
      apply: { type: 'boolean', default: false },
      'allow-owner': { type: 'string' },
    },
  });
  const allowOwner = values['allow-owner'];
  const owners = editableOwners(allowOwner);
  const url = process.env.DATABASE_URL;
  if (!url || (!values.plan && !values.dump)) {
    console.error(
      'usage: DATABASE_URL=… study-edit --plan <file> [--apply] | --dump <id> [--out f]',
    );
    process.exit(2);
  }
  init(url, { maxPoolConnections: 2 });
  try {
    if (values.dump) {
      const study = await getStudyById(values.dump);
      if (!study) throw new Error(`study ${values.dump} not found`);
      const json = `${JSON.stringify(study, null, 2)}\n`;
      if (values.out) writeFileSync(values.out, json);
      console.log(values.out ? describeStudy(study) : json);
      return;
    }
    const plan = readPlan(values.plan!);
    if (plan.create) {
      if (allowOwner !== undefined)
        throw new Error('--allow-owner edits a study; it never creates one');
      const planned = checkCreate(plan.create);
      for (const line of planned.lines) console.log(`- ${line}`);
      for (const line of checkPlan(planned.study, plan)) console.log(`- ${line}`);
      if (!values.apply) {
        console.log('dry run: nothing written (pass --apply)');
        return;
      }
      const created = await applyCreate(plan.create);
      console.log(`created ${created.id}`);
      await applyPlan(created, plan);
      const after = await getStudyById(created.id);
      console.log(`applied. now:\n${after ? describeStudy(after) : '(study gone)'}`);
      return;
    }
    const study = await getStudyById(plan.study!);
    if (!study) throw new Error(`study ${plan.study} not found`);
    console.log(describeStudy(study));
    const handle = study.ownerHandle ?? '';
    if (!SITE_OWNED_HANDLES.includes(handle) && owners.includes(handle)) {
      console.log(
        `owner override: editing @${study.ownerHandle}'s study (--allow-owner ${allowOwner})`,
      );
    }
    for (const line of checkPlan(study, plan, owners)) console.log(`- ${line}`);
    if (!values.apply) {
      console.log('dry run: nothing written (pass --apply)');
      return;
    }
    await applyPlan(study, plan, owners);
    const after = await getStudyById(plan.study!);
    console.log(`applied. now:\n${after ? describeStudy(after) : '(study gone)'}`);
  } finally {
    await close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
