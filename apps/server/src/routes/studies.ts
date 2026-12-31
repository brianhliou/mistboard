// Study CRUD API (schema in migration 092; persistence in persistence-studies.ts).
// S2/S3 of the study track: single-author studies, owner-only writes, visibility-
// gated reads. No real-time collaboration — a chapter save carries the chapter
// `version` and loses to a concurrent writer with a 409 rather than clobbering.
//
//   POST   /api/studies                       create (auth) — study + first chapter
//   GET    /api/studies/mine                  list the signed-in owner's studies
//   GET    /api/studies/staff                 list staff-curated public studies (?variant=<game>)
//   GET    /api/studies/classical             list the classical collections, in reading order
//   GET    /api/studies/:id                   read (public/unlisted: anyone; private: owner)
//   PATCH  /api/studies/:id                   update name/description/visibility (owner)
//   DELETE /api/studies/:id                   delete (owner)
//   POST   /api/studies/:id/chapters          add a chapter (owner)
//   PATCH  /api/studies/:id/chapters          reorder all chapters (owner)
//   PATCH  /api/studies/:id/chapters/:cid     save tree (version-guarded), rename, retag (owner)
//   DELETE /api/studies/:id/chapters/:cid     delete a chapter (owner; refuses the last)
//   POST   /api/studies/:id/clone             copy a readable study to the signed-in user (private)
//   GET    /api/studies/:id/chapters/:cid/analysis  stored engine analysis of the chapter (readers)
//   PUT    /api/admin/studies/:id/featured    feature/unfeature a public study (admin)

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ADMIN_ONLY_STUDY_SPEC_IDS,
  createInitialFFQBanqiState,
  FFQ_BANQI_FACE_UP_SQUARES,
  FFQ_BANQI_PUBLIC_REPLAY,
  FLAG_GATED_STUDY_SPEC_IDS,
  initialStartFen,
  isAdminOnlyStudySpecId,
  isGameSpecId,
  isStudyEligibleSpecId,
  parsePracticeGoal,
  startIsDealt,
  THREE_KINGDOMS_BANQI_PUBLIC_REPLAY,
  THREE_KINGDOMS_BANQI_SPEC_ID,
  validateFFQBanqiReplayTree,
} from '@mistboard/game';
import { currentAccountUser } from './../account-session.js';
import { jieqiDecisionsForViewer } from './../jieqi-luck.js';
import * as persistence from './../persistence.js';
import {
  listClassicalStudies,
  STUDY_PAGE_MAX,
  type StudyListAccess,
} from './../persistence-studies.js';
import {
  studyHasAdminOnlyChapter,
  studyHasGatedOffChapter,
  studyVariantGatedOff,
} from './../study-admin-only.js';
import { buildStudyFromGame, studyFromGameWriter } from './../study-from-game.js';
import { variantTenantForRoomId } from './../variant-tenant/registry.js';
import {
  readJsonBody,
  requireAdminSession,
  requireMethod,
  requirePersistence,
  TREE_JSON_BODY_LIMIT,
  writeJson,
} from './lib.js';

const ID = '[A-Za-z0-9]+';
const STUDY_PATH = new RegExp(`^/api/studies/(${ID})$`);
const CHAPTERS_PATH = new RegExp(`^/api/studies/(${ID})/chapters$`);
const CHAPTER_PATH = new RegExp(`^/api/studies/(${ID})/chapters/(${ID})$`);
const CHAPTER_DECISIONS_PATH = new RegExp(`^/api/studies/(${ID})/chapters/(${ID})/decisions$`);
const CHAPTER_ANALYSIS_PATH = new RegExp(`^/api/studies/(${ID})/chapters/(${ID})/analysis$`);
const LIKE_PATH = new RegExp(`^/api/studies/(${ID})/like$`);
const CLONE_PATH = new RegExp(`^/api/studies/(${ID})/clone$`);
const FEATURED_PATH = new RegExp(`^/api/admin/studies/(${ID})/featured$`);
const SLUG_PATH = new RegExp(`^/api/admin/studies/(${ID})/slug$`);

// ── Admin-only study variants (#628) ──
// Who may see a study in an ADMIN_ONLY_STUDY_SPEC_IDS variant: each variant's
// own playtest rule, the one its rooms use. An admin-only variant with no entry
// here admits admins only, so adding an id to the list can never open its
// studies wider than that. Empty since Go launched (#1231).
type StudyAdmit = (user: Awaited<ReturnType<typeof currentAccountUser>>) => boolean;
const ADMIN_ONLY_STUDY_ADMITS: Readonly<Record<string, StudyAdmit>> = {};

export function adminOnlyStudyVariantAdmits(
  variant: string,
  user: Awaited<ReturnType<typeof currentAccountUser>>,
): boolean {
  const admit = ADMIN_ONLY_STUDY_ADMITS[variant];
  return admit ? admit(user) : user?.accountRole === 'admin';
}

async function adminOnlyStudyAdmits(
  request: IncomingMessage,
  variants: readonly string[],
): Promise<boolean> {
  const user = await currentAccountUser(request);
  return variants.every((variant) => adminOnlyStudyVariantAdmits(variant, user));
}

/** Whether the requester may see studies in every one of `variants` (the
 *  admin-only ones a study holds, or the whole list for a list read). */
type AdminOnlyStudyGate = (
  request: IncomingMessage,
  variants: readonly string[],
) => Promise<boolean>;
let adminOnlyStudyGate: AdminOnlyStudyGate = adminOnlyStudyAdmits;

/** Tests only: replace the gate (a planted open gate must fail the refusal
 *  test), or pass null to restore the real one. */
export function setAdminOnlyStudyGateForTests(gate: AdminOnlyStudyGate | null): void {
  adminOnlyStudyGate = gate ?? adminOnlyStudyAdmits;
}

// Every route that names one study (read, edit, delete, like, clone, chapters,
// analysis) carries its id in the first path segment after /api/studies/.
const STUDY_ITEM_PATH = new RegExp(`^/api/studies/(${ID})(?:/|$)`);
const STUDY_COLLECTION_SEGMENTS = new Set(['public', 'staff', 'classical', 'favorites', 'mine']);

/** True when the study must read as missing to this requester: it has a
 *  chapter in an admin-only variant and the requester is not admitted. Owner
 *  or not, read or write, the answer is the same 404 a missing study gets, so
 *  the study's existence does not leak either. */
async function hiddenFromRequester(request: IncomingMessage, studyId: string): Promise<boolean> {
  const variants = await persistence.getStudyChapterVariants(studyId);
  const study = variants && { chapters: variants.map((variant) => ({ variant })) };
  // A flag-gated variant (#1232) whose flag is off: hidden from everyone,
  // admins included, exactly as a missing study.
  if (studyHasGatedOffChapter(study)) return true;
  if (!variants || !studyHasAdminOnlyChapter(study)) return false;
  const gated = [...new Set(variants.filter((variant) => isAdminOnlyStudySpecId(variant)))];
  return !(await adminOnlyStudyGate(request, gated));
}

// The lists filter every admin-only variant together, so a list includes them
// only for a requester admitted to all of them.
async function listAccessFor(request: IncomingMessage): Promise<StudyListAccess> {
  return {
    includeAdminOnly: await adminOnlyStudyGate(request, ADMIN_ONLY_STUDY_SPEC_IDS),
    includeFlagGated: FLAG_GATED_STUDY_SPEC_IDS.filter((id) => !studyVariantGatedOff(id)),
  };
}

export function isSerializedTree(value: unknown, variant: string): boolean {
  if (variant === 'ffq-banqi') {
    try {
      validateFFQBanqiReplayTree(value);
      return true;
    } catch {
      return false;
    }
  }
  if (!value || typeof value !== 'object') return false;
  const tree = value as { version?: unknown; root?: unknown; replay?: unknown; rootFen?: unknown };
  if (
    tree.replay !== undefined &&
    (variant !== THREE_KINGDOMS_BANQI_SPEC_ID ||
      tree.replay !== THREE_KINGDOMS_BANQI_PUBLIC_REPLAY ||
      tree.rootFen !== undefined)
  )
    return false;
  if (tree.version !== 1) return false;
  const root = tree.root as { children?: unknown } | null;
  return !!root && typeof root === 'object' && Array.isArray(root.children);
}

/** Read an `i18n` overlay off a request body. Anything that is not a plain
 *  object is treated as absent rather than rejected, so a client that omits or
 *  fumbles the field just gets no translations. */
function parseI18nField(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function studyView(study: persistence.StudyRecord, isOwner: boolean) {
  return {
    id: study.id,
    // Curated identity, when the study has one. The practice player uses it to
    // pick the piece its rail header illustrates.
    slug: study.slug,
    name: study.name,
    description: study.description,
    // Per-locale overrides; the client resolves against its current locale and
    // falls back to name/description (study-i18n.ts).
    i18n: study.i18n,
    visibility: study.visibility,
    featuredAt: study.featuredAt?.toISOString() ?? null,
    isOwner,
    createdAt: study.createdAt.toISOString(),
    updatedAt: study.updatedAt.toISOString(),
    // Public identity, already shown on every study card. The detail view needs
    // it so an exported PGN can name the author of the commentary it carries.
    ...(study.ownerHandle
      ? {
          owner: {
            handle: study.ownerHandle,
            displayName: study.ownerDisplayName ?? study.ownerHandle,
            // Gated like the profile link (#1238): null for a private or closed
            // account, and for an owner with none.
            title: study.ownerTitle ?? null,
            flair: study.ownerFlair ?? null,
          },
        }
      : {}),
  };
}

// Public listing card view (All studies / Favorites): owner + likes on top of the
// base study view, so cards can show "♥ N · author · date".
function publicStudyView(study: persistence.PublicStudySummary) {
  return {
    ...studyView(study, false),
    // The card's age and the list's order use the same moment: a study made ahead
    // of its article is as old as its release (migration 230). Only a passed one,
    // so no payload announces an unreleased study.
    ...(study.releaseAt && study.releaseAt.getTime() <= Date.now()
      ? { createdAt: study.releaseAt.toISOString() }
      : {}),
    chapterCount: study.chapterCount,
    // `chapterPreview` carries each chapter's i18n overlay so a card can localize
    // its chapter names the way the detail page does; `chapterNames` is the same
    // slice as bare strings, kept for clients cached before the overlay shipped.
    chapterPreview: study.chapterPreview,
    chapterNames: study.chapterNames,
    // Chapter 1's board for the card thumbnail; null when there is none to draw.
    previewBoard: study.previewBoard,
    owner: {
      handle: study.ownerHandle,
      displayName: study.ownerDisplayName,
      title: study.ownerTitle ?? null,
      flair: study.ownerFlair ?? null,
    },
    likeCount: study.likeCount,
  };
}

function parseLimit(params: URLSearchParams, fallback: number): number {
  const value = Number(params.get('limit'));
  return Number.isFinite(value) && value > 0
    ? Math.min(Math.trunc(value), STUDY_PAGE_MAX)
    : fallback;
}

function parseOffset(params: URLSearchParams): number {
  const value = Number(params.get('offset'));
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

/** Ask for one past the page so the client knows whether to offer another.
 *  The extra row is dropped before it is served. */
async function pageOf(
  list: (limit: number, q: string | undefined, offset: number) => Promise<unknown[]>,
  params: URLSearchParams,
  fallbackLimit: number,
): Promise<{ studies: unknown[]; hasMore: boolean }> {
  const limit = parseLimit(params, fallbackLimit);
  const rows = await list(limit + 1, params.get('q') ?? undefined, parseOffset(params));
  return { studies: rows.slice(0, limit), hasMore: rows.length > limit };
}

// Banqi, jieqi and flip jungle have no standard opening: a chapter that stores
// only moves replays into a different deal every time it is opened, so it does
// not open at all. Every chapter of those variants therefore needs a root, and
// this is the one place that guarantees it rather than trusting each client
// path to remember. The create-study flow already mints one; the add-chapter
// flow did not, which shipped a study whose second chapter would not load.
export function ensureDealtRoot(variant: string, root: unknown): unknown {
  if (variant === 'ffq-banqi') {
    const tree = root as {
      version?: unknown;
      replay?: unknown;
      rootFen?: unknown;
      root?: { children?: unknown[] };
    } | null;
    // The existing create/add-chapter dialogs submit an empty tree. Persist
    // only the four public setup observations, never the rest of that deal.
    if (
      tree?.version === 1 &&
      tree.replay === undefined &&
      tree.rootFen === undefined &&
      !('initialRevealed' in tree) &&
      Array.isArray(tree.root?.children) &&
      tree.root.children.length === 0
    ) {
      const state = createInitialFFQBanqiState('study', Math.random);
      return {
        ...tree,
        replay: FFQ_BANQI_PUBLIC_REPLAY,
        initialRevealed: FFQ_BANQI_FACE_UP_SQUARES.map((square) => {
          const piece = state.board[square]!;
          return { color: piece.color, role: piece.role };
        }),
      };
    }
    return root;
  }
  if (
    variant === 'three-kingdoms-banqi' &&
    root &&
    typeof root === 'object' &&
    (root as { replay?: unknown }).replay === THREE_KINGDOMS_BANQI_PUBLIC_REPLAY
  )
    return root;
  if (!startIsDealt(variant)) return root;
  if (
    root &&
    typeof root === 'object' &&
    typeof (root as { rootFen?: unknown }).rootFen === 'string'
  ) {
    return root;
  }
  const rootFen = initialStartFen(variant);
  return rootFen ? { ...(root as object), rootFen } : root;
}

function chapterView(chapter: persistence.StudyChapterRecord) {
  return {
    id: chapter.id,
    name: chapter.name,
    i18n: chapter.i18n,
    variant: chapter.variant,
    orientation: chapter.orientation,
    root: chapter.root,
    denorm: chapter.denorm,
    tags: chapter.tags,
    version: chapter.version,
    gamebook: chapter.gamebook,
    practice: chapter.practice,
    practiceGoal: chapter.practiceGoal,
    // Only when set: the field is rare, and leaving it off keeps every other
    // chapter's payload exactly as it was.
    ...(chapter.scoreSeries ? { scoreSeries: chapter.scoreSeries } : {}),
  };
}

/**
 * PGN-style chapter tags off a request body. Whitelisted and length-capped: a
 * chapter tag renders straight into a player bar, so it is untrusted display
 * text like any other user field, and an open-ended object would let a client
 * store whatever it liked on our row.
 */
// `white` is the second seat where the first mover is Black (Gomoku): the embed
// names that seat from it.
const CHAPTER_TAG_KEYS = [
  'red',
  'black',
  'white',
  'result',
  'event',
  'date',
  'round',
  'site',
  'ply',
  'dead',
] as const;
const CHAPTER_TAG_MAX = 120;
// `dead` lists the stones a finished Go game scored as dead, space-separated
// points ("C3 D4"), so a replay draws the score the result was counted from.
// Up to 81 points of three characters each on a 9x9 board.
const CHAPTER_TAG_MAX_BY_KEY: Partial<Record<(typeof CHAPTER_TAG_KEYS)[number], number>> = {
  dead: 400,
};

export function parseChapterTags(value: unknown): persistence.StudyChapterTags {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const tags: Record<string, string> = {};
  for (const key of CHAPTER_TAG_KEYS) {
    const raw = source[key];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim().slice(0, CHAPTER_TAG_MAX_BY_KEY[key] ?? CHAPTER_TAG_MAX);
    if (trimmed) tags[key] = trimmed;
  }
  return tags;
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const featuredMatch = FEATURED_PATH.exec(pathname);
  const slugMatch = SLUG_PATH.exec(pathname);
  if (
    pathname !== '/api/studies' &&
    !pathname.startsWith('/api/studies/') &&
    !featuredMatch &&
    !slugMatch
  ) {
    return false;
  }

  // ── Curated slug write (admin) ──
  // Admin-only because the slug is what the /practice catalogue points at:
  // a user able to set their own could claim a curated card's slot.
  if (slugMatch) {
    if (!requireMethod(request, response, 'PUT')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const body = await readJsonBody(request);
    const raw = typeof body.slug === 'string' ? body.slug.trim() : null;
    if (raw !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw)) {
      writeJson(response, 400, { error: 'invalid_slug' });
      return true;
    }
    const result = await persistence.setStudySlug(slugMatch[1]!, raw);
    if (!result.ok) {
      writeJson(response, result.error === 'slug_taken' ? 409 : 404, { error: result.error });
      return true;
    }
    writeJson(response, 200, { slug: result.study.slug });
    return true;
  }

  // ── Staff curation write ──
  if (featuredMatch) {
    if (!requireMethod(request, response, 'PUT')) return true;
    if (!(await requireAdminSession(request, response))) return true;
    if (!requirePersistence(response)) return true;
    const body = await readJsonBody(request);
    if (typeof body.featured !== 'boolean') {
      writeJson(response, 400, { error: 'invalid_featured' });
      return true;
    }
    const result = await persistence.setStudyFeatured(featuredMatch[1]!, body.featured);
    if (!result.ok) {
      writeJson(response, result.error === 'not_public' ? 409 : 404, { error: result.error });
      return true;
    }
    writeJson(response, 200, {
      featuredAt: result.featuredAt?.toISOString() ?? null,
    });
    return true;
  }

  // ── Public collection ──
  if (pathname === '/api/studies/public') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    // ?limit lets the /study "All studies" browse ask for more than the homepage
    // widget's default 5. ?q filters by study name. listTopPublicStudies clamps.
    const params = new URL(request.url ?? '', 'http://localhost').searchParams;
    const access = await listAccessFor(request);
    const page = await pageOf(
      (limit, q, offset) => persistence.listTopPublicStudies(limit, q, offset, access),
      params,
      5,
    );
    writeJson(response, 200, {
      studies: (page.studies as persistence.PublicStudySummary[]).map(publicStudyView),
      hasMore: page.hasMore,
    });
    return true;
  }

  // ── Recommended (formerly Staff picks): curated public studies ──
  if (pathname === '/api/studies/staff') {
    if (!requireMethod(request, response, 'GET')) return true;
    const params = new URL(request.url ?? '', 'http://localhost').searchParams;
    // ?variant keeps the picks whose every chapter is that game (a rules page's
    // section, #1480). Fail closed: an unknown id is refused, never mapped to
    // another game or read as "no filter".
    const variant = params.get('variant') ?? undefined;
    if (variant !== undefined && !isGameSpecId(variant)) {
      writeJson(response, 400, { error: 'invalid_variant' });
      return true;
    }
    if (!requirePersistence(response)) return true;
    const access = await listAccessFor(request);
    const page = await pageOf(
      (limit, q, offset) => persistence.listFeaturedStudies(limit, q, offset, access, variant),
      params,
      30,
    );
    writeJson(response, 200, {
      studies: (page.studies as persistence.PublicStudySummary[]).map(publicStudyView),
      hasMore: page.hasMore,
    });
    return true;
  }

  // ── Classical collections: the archival and seeded manuals, in reading order ──
  if (pathname === '/api/studies/classical') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const params = new URL(request.url ?? '', 'http://localhost').searchParams;
    const access = await listAccessFor(request);
    const page = await pageOf(
      (limit, q, offset) => listClassicalStudies(limit, q, offset, access),
      params,
      30,
    );
    writeJson(response, 200, {
      studies: (page.studies as persistence.PublicStudySummary[]).map(publicStudyView),
      hasMore: page.hasMore,
    });
    return true;
  }

  // ── Favorites: public studies the signed-in user has liked ──
  if (pathname === '/api/studies/favorites') {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const params = new URL(request.url ?? '', 'http://localhost').searchParams;
    const studies = await persistence.listFavoriteStudies(
      user.id,
      parseLimit(params, 30),
      params.get('q') ?? undefined,
      await listAccessFor(request),
    );
    writeJson(response, 200, { studies: studies.map(publicStudyView) });
    return true;
  }

  // ── A finished hidden-deal game as a new study, or as a chapter of one (#1363) ──
  if (pathname === '/api/studies/from-game') {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    return createStudyFromGame(request, response, user.id);
  }

  // ── Collection: create + list-mine ──
  if (pathname === '/api/studies' || pathname === '/api/studies/mine') {
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    if (pathname === '/api/studies/mine') {
      if (!requireMethod(request, response, 'GET')) return true;
      const q = new URL(request.url ?? '', 'http://localhost').searchParams.get('q') ?? undefined;
      const studies = await persistence.listStudiesForOwner(
        user.id,
        q,
        await listAccessFor(request),
      );
      writeJson(response, 200, {
        studies: studies.map((s) => ({
          ...studyView(s, true),
          // The game this study holds: "Add to study" lists only the ones a
          // finished game can join.
          variant: s.variant,
          chapterCount: s.chapterCount,
          chapterPreview: s.chapterPreview,
          chapterNames: s.chapterNames,
          previewBoard: s.previewBoard,
        })),
      });
      return true;
    }
    if (!requireMethod(request, response, 'POST')) return true;
    return createStudy(request, response, user.id);
  }

  // ── Like a public study ──
  // ── Admin-only variants (#628): one door for every single-study route ──
  const itemMatch = STUDY_ITEM_PATH.exec(pathname);
  if (
    itemMatch &&
    !STUDY_COLLECTION_SEGMENTS.has(itemMatch[1]!) &&
    persistence.isInitialized() &&
    (await hiddenFromRequester(request, itemMatch[1]!))
  ) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }

  const likeMatch = LIKE_PATH.exec(pathname);
  if (likeMatch) {
    if (!requireMethod(request, response, 'PUT')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const body = await readJsonBody(request);
    if (typeof body.liked !== 'boolean') {
      writeJson(response, 400, { error: 'invalid_liked' });
      return true;
    }
    const state = await persistence.setStudyLike(likeMatch[1]!, user.id, body.liked);
    writeJson(response, state ? 200 : 404, state ?? { error: 'not_found' });
    return true;
  }

  // ── Copy a study into the reader's own studies ──
  // Anyone who can read the study can take a private copy of it and edit that;
  // the source (and its likes, slug, featured pick) is untouched.
  const cloneMatch = CLONE_PATH.exec(pathname);
  if (cloneMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const result = await persistence.cloneStudy(cloneMatch[1]!, user.id);
    if (!result.ok) {
      writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
      return true;
    }
    writeJson(response, 201, { study: { id: result.study.id, name: result.study.name } });
    return true;
  }

  const decisionsMatch = CHAPTER_DECISIONS_PATH.exec(pathname);
  if (decisionsMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const found = await persistence.getStudyChapterDecisionsForRead(
      decisionsMatch[1]!,
      decisionsMatch[2]!,
    );
    const user = found?.visibility === 'private' ? await currentAccountUser(request) : null;
    if (!found || (found.visibility === 'private' && user?.id !== found.ownerId)) {
      writeJson(response, 404, { error: 'not_found' });
    } else if (!found.decisions) {
      response.writeHead(204);
      response.end();
    } else {
      const { engineId, source, decisions } = found.decisions;
      writeJson(response, 200, {
        engineId,
        source,
        decisions: jieqiDecisionsForViewer(decisions, user ?? (await currentAccountUser(request))),
      });
    }
    return true;
  }

  // ── A chapter's stored engine analysis ──
  const analysisMatch = CHAPTER_ANALYSIS_PATH.exec(pathname);
  if (analysisMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    return readChapterAnalysis(request, response, analysisMatch[1]!, analysisMatch[2]!);
  }

  // ── Add a chapter ──
  const chaptersMatch = CHAPTERS_PATH.exec(pathname);
  if (chaptersMatch) {
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    if (request.method === 'POST') return addChapter(request, response, chaptersMatch[1]!, user.id);
    if (request.method === 'PATCH') {
      const body = await readJsonBody(request);
      if (
        !Array.isArray(body.chapterIds) ||
        !body.chapterIds.every((id) => typeof id === 'string')
      ) {
        writeJson(response, 400, { error: 'invalid_chapter_order' });
        return true;
      }
      const result = await persistence.reorderStudyChapters(
        chaptersMatch[1]!,
        user.id,
        body.chapterIds,
      );
      if (!result.ok) {
        const status =
          result.error === 'forbidden' ? 403 : result.error === 'not_found' ? 404 : 409;
        writeJson(response, status, { error: result.error });
        return true;
      }
      writeJson(response, 200, { ok: true });
      return true;
    }
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  // ── Chapter: tree save / rename / delete ──
  const chapterMatch = CHAPTER_PATH.exec(pathname);
  if (chapterMatch) {
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    if (!user) {
      writeJson(response, 401, { error: 'not_signed_in' });
      return true;
    }
    const chapterId = chapterMatch[2]!;
    if (request.method === 'PATCH')
      return patchChapter(request, response, chapterMatch[1]!, chapterId, user.id);
    if (request.method === 'DELETE') return removeChapter(response, chapterId, user.id);
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  // ── Single study: read / meta update / delete ──
  const studyMatch = STUDY_PATH.exec(pathname);
  if (studyMatch) {
    const id = studyMatch[1]!;
    if (request.method === 'GET') return readStudy(request, response, id);
    if (request.method === 'PATCH') return updateMeta(request, response, id);
    if (request.method === 'DELETE') return deleteStudy(request, response, id);
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  writeJson(response, 404, { error: 'not_found' });
  return true;
}

async function createStudy(
  request: IncomingMessage,
  response: ServerResponse,
  ownerId: string,
): Promise<boolean> {
  // Carries the first chapter's whole annotated tree.
  const body = await readJsonBody(request, TREE_JSON_BODY_LIMIT);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    writeJson(response, 400, { error: 'invalid_name' });
    return true;
  }
  const chapter = body.chapter as Record<string, unknown> | undefined;
  if (!chapter) {
    writeJson(response, 400, { error: 'missing_chapter' });
    return true;
  }
  const variant = typeof chapter.variant === 'string' ? chapter.variant : '';
  // An admin-only variant answers a non-admin exactly as an unknown one does,
  // so the refusal does not announce the variant.
  if (
    !isStudyEligibleSpecId(variant) ||
    studyVariantGatedOff(variant) ||
    (isAdminOnlyStudySpecId(variant) && !(await adminOnlyStudyGate(request, [variant])))
  ) {
    writeJson(response, 400, { error: 'unsupported_variant' });
    return true;
  }
  const chapterRoot =
    variant === 'ffq-banqi' ? ensureDealtRoot(variant, chapter.root) : chapter.root;
  if (!isSerializedTree(chapterRoot, variant)) {
    writeJson(response, 400, { error: 'invalid_tree' });
    return true;
  }
  const visibility = body.visibility;
  if (visibility !== undefined && !persistence.isStudyVisibility(visibility)) {
    writeJson(response, 400, { error: 'invalid_visibility' });
    return true;
  }
  const chapterName =
    typeof chapter.name === 'string' && chapter.name.trim() ? chapter.name.trim() : 'Chapter 1';
  const orientation = chapter.orientation === 'black' ? 'black' : 'red';
  const created = await persistence.createStudy({
    ownerId,
    name,
    description: typeof body.description === 'string' ? body.description : '',
    i18n: parseI18nField(body.i18n),
    visibility: persistence.isStudyVisibility(visibility) ? visibility : 'private',
    chapter: {
      name: chapterName,
      i18n: parseI18nField(chapter.i18n),
      variant,
      orientation,
      root: ensureDealtRoot(variant, chapterRoot),
      denorm: chapter.denorm ?? {},
      tags: parseChapterTags(chapter.tags),
    },
  });
  if (!created) {
    writeJson(response, 503, { error: 'persistence_disabled' });
    return true;
  }
  writeJson(response, 201, {
    study: studyView(created, true),
    chapters: created.chapters.map(chapterView),
  });
  return true;
}

const STUDY_FROM_GAME_STATUS = { not_found: 404, no_site_deal: 422, replay_mismatch: 422 } as const;

// A private study whose first chapter is a finished game from its dealt start,
// or, when the body names a `studyId` the caller owns, that study's next chapter.
// The deal is read from the stored game, never the request, and only once the
// stored summary and event log agree the game finished (finalized-tenant-game.ts):
// a live, unfinished, private or imported game answers with no tree at all.
async function createStudyFromGame(
  request: IncomingMessage,
  response: ServerResponse,
  ownerId: string,
): Promise<boolean> {
  const body = await readJsonBody(request);
  const gameId = typeof body.gameId === 'string' ? body.gameId : '';
  const variant = (gameId && variantTenantForRoomId(gameId)?.gameSpecId) || '';
  // Only a variant with a writer; xiangqi and the other open-board games build
  // their study in the browser from the public move list.
  if (
    !studyFromGameWriter(variant) ||
    !isStudyEligibleSpecId(variant) ||
    studyVariantGatedOff(variant) ||
    (isAdminOnlyStudySpecId(variant) && !(await adminOnlyStudyGate(request, [variant])))
  ) {
    writeJson(response, 400, { error: 'unsupported_variant' });
    return true;
  }
  const studyId = body.studyId;
  if (studyId !== undefined) {
    const study = typeof studyId === 'string' ? await persistence.getStudyById(studyId) : null;
    // Someone else's study answers like a missing one, so a private id stays unknown.
    if (!study || study.ownerId !== ownerId) {
      writeJson(response, 404, { error: 'study_not_found' });
      return true;
    }
    if (study.chapters[0]?.variant !== variant) {
      writeJson(response, 400, { error: 'variant_mismatch' });
      return true;
    }
  }
  const built = await buildStudyFromGame(variant, gameId);
  if (!built.ok) {
    writeJson(response, STUDY_FROM_GAME_STATUS[built.error], { error: built.error });
    return true;
  }
  if (!isSerializedTree(built.tree, variant)) {
    writeJson(response, 422, { error: 'replay_mismatch' });
    return true;
  }
  const requested = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : '';
  if (typeof studyId === 'string') {
    const added = await persistence.addChapter(studyId, ownerId, {
      name: requested || built.name,
      variant,
      orientation: 'red',
      root: built.tree,
      denorm: {},
      tags: parseChapterTags(built.tags),
    });
    if (!added.ok) {
      writeJson(response, 404, { error: 'study_not_found' });
      return true;
    }
    writeJson(response, 201, { chapter: chapterView(added.chapter) });
    return true;
  }
  const created = await persistence.createStudy({
    ownerId,
    name: requested || built.name,
    description: '',
    visibility: 'private',
    chapter: {
      name: requested || built.name,
      variant,
      orientation: 'red',
      root: built.tree,
      denorm: {},
      tags: parseChapterTags(built.tags),
    },
  });
  if (!created) {
    writeJson(response, 503, { error: 'persistence_disabled' });
    return true;
  }
  writeJson(response, 201, {
    study: studyView(created, true),
    chapters: created.chapters.map(chapterView),
  });
  return true;
}

async function readStudy(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<boolean> {
  if (!requirePersistence(response)) return true;
  const study = await persistence.getStudyById(id);
  const user = await currentAccountUser(request);
  const isOwner = !!user && !!study && study.ownerId === user.id;
  // Private studies are invisible to everyone but the owner (same 404-on-miss shape
  // so existence isn't leaked). Unlisted + public are readable by anyone with the id.
  if (!study || (study.visibility === 'private' && !isOwner)) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const likeState = await persistence.getStudyLikeState(id, user?.id);
  // Which practice chapters this reader has solved, so the rail can tick them.
  // Asked only when the study actually has practice chapters and someone is
  // signed in -- a plain study should not pay for a progress query.
  const practiceChapterIds = study.chapters
    .filter((chapter) => chapter.practice)
    .map((chapter) => chapter.id);
  const solved =
    user && practiceChapterIds.length > 0
      ? await persistence.solvedChapterIds(user.id, practiceChapterIds)
      : new Set<string>();
  // Which chapters have a stored engine analysis, so the page fetches one only
  // where there is one to show (one indexed read for the whole study).
  const analysed = await persistence.analysedStudyChapterIds(
    study.chapters.map((chapter) => chapter.id),
  );
  const decided = await persistence.decidedStudyChapterIds(
    study.chapters.map((chapter) => chapter.id),
  );
  writeJson(response, 200, {
    study: {
      ...studyView(study, isOwner),
      ...likeState,
      canFeature: user?.accountRole === 'admin',
    },
    chapters: study.chapters.map((chapter) => ({
      ...chapterView(chapter),
      ...(solved.has(chapter.id) ? { solved: true } : {}),
      ...(analysed.has(chapter.id) ? { hasAnalysis: true } : {}),
      ...(decided.has(chapter.id) ? { hasDecisions: true } : {}),
    })),
  });
  return true;
}

/**
 * The chapter's stored whole-game analysis, readable by anyone who can read the
 * study. It is served as stored, with the line it ran on: the reader compares
 * that line with the chapter it has open and charts only the prefix they share
 * (studyAnalysisCoveredPlies), so an edit after the run, saved or not, leaves
 * later moves uncovered rather than showing evals for positions no longer
 * there. 204 when the chapter has none. Who can CREATE analysis is decided
 * elsewhere (study:analyse today, #510 later); this path serves whatever exists.
 */
async function readChapterAnalysis(
  request: IncomingMessage,
  response: ServerResponse,
  studyId: string,
  chapterId: string,
): Promise<boolean> {
  const found = await persistence.getStudyChapterAnalysisForRead(studyId, chapterId);
  // A private study's analysis is its owner's, with the same 404-on-miss shape
  // as the study read so existence is not leaked.
  const user = found?.visibility === 'private' ? await currentAccountUser(request) : null;
  if (!found || (found.visibility === 'private' && user?.id !== found.ownerId)) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const analysis = found.analysis;
  if (!analysis) {
    response.writeHead(204);
    response.end();
    return true;
  }
  writeJson(response, 200, {
    engineId: analysis.engineId,
    depth: analysis.depth,
    rootFen: analysis.rootFen,
    moves: analysis.moves,
    plies: analysis.plies,
  });
  return true;
}

async function addChapter(
  request: IncomingMessage,
  response: ServerResponse,
  studyId: string,
  ownerId: string,
): Promise<boolean> {
  const body = await readJsonBody(request, TREE_JSON_BODY_LIMIT);
  // A study is single-variant: the variant is fixed at create time and every
  // later chapter inherits it. The column stays per-chapter (it is what the board
  // dispatch reads), but the API is the enforcement point — a request may omit
  // `variant` entirely, and one that names a different variant is refused rather
  // than silently coerced.
  const study = await persistence.getStudyById(studyId);
  if (!study) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const variant = study.chapters[0]?.variant ?? '';
  if (!isStudyEligibleSpecId(variant) || studyVariantGatedOff(variant)) {
    writeJson(response, 400, { error: 'unsupported_variant' });
    return true;
  }
  if (typeof body.variant === 'string' && body.variant !== variant) {
    writeJson(response, 400, { error: 'variant_mismatch' });
    return true;
  }
  const chapterRoot = variant === 'ffq-banqi' ? ensureDealtRoot(variant, body.root) : body.root;
  if (!isSerializedTree(chapterRoot, variant)) {
    writeJson(response, 400, { error: 'invalid_tree' });
    return true;
  }
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'New chapter';
  const orientation = body.orientation === 'black' ? 'black' : 'red';
  const result = await persistence.addChapter(studyId, ownerId, {
    name,
    i18n: parseI18nField(body.i18n),
    variant,
    orientation,
    root: ensureDealtRoot(variant, chapterRoot),
    denorm: body.denorm ?? {},
    tags: parseChapterTags(body.tags),
  });
  if (!result.ok) {
    writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
    return true;
  }
  writeJson(response, 201, { chapter: chapterView(result.chapter) });
  return true;
}

// PATCH a chapter: a `root` body saves the tree (version-guarded); `name` and/or
// `i18n` rename or retranslate it. A body may carry BOTH: the tree save used to
// return first and silently drop the metadata alongside it, which looked like a
// successful write that lost half the payload. Metadata is applied first so the
// tree save still owns the version guard and the response.
async function patchChapter(
  request: IncomingMessage,
  response: ServerResponse,
  studyId: string,
  chapterId: string,
  ownerId: string,
): Promise<boolean> {
  const body = await readJsonBody(request, TREE_JSON_BODY_LIMIT);
  // Orientation is applied first and does NOT return, so a body carrying both a
  // rename and a flip lands both. Returning here would reproduce the combined
  // name+root bug described above with different fields.
  let reorientedChapter: persistence.StudyChapterRecord | null = null;
  if (body.orientation === 'red' || body.orientation === 'black') {
    const result = await persistence.setChapterOrientation(chapterId, ownerId, body.orientation);
    if (!result.ok) {
      writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
      return true;
    }
    reorientedChapter = result.chapter;
  }
  // Tags follow orientation's shape: applied first, no early return, so a body
  // carrying tags alongside a tree save lands both. An explicit `{}` clears
  // them, which is the only way to remove a tag that should not be there.
  let retaggedChapter: persistence.StudyChapterRecord | null = null;
  if (body.tags !== undefined) {
    if (!body.tags || typeof body.tags !== 'object' || Array.isArray(body.tags)) {
      writeJson(response, 400, { error: 'invalid_tags' });
      return true;
    }
    const result = await persistence.setChapterTags(
      chapterId,
      ownerId,
      parseChapterTags(body.tags),
    );
    if (!result.ok) {
      writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
      return true;
    }
    retaggedChapter = result.chapter;
  }
  if ('root' in body && (typeof body.name === 'string' || parseI18nField(body.i18n))) {
    const combinedI18n = parseI18nField(body.i18n);
    const combinedName = typeof body.name === 'string' ? body.name.trim() : null;
    if (combinedName === '') {
      writeJson(response, 400, { error: 'invalid_name' });
      return true;
    }
    const meta = await persistence.renameChapter(chapterId, ownerId, combinedName, combinedI18n);
    if (!meta.ok) {
      writeJson(response, meta.error === 'forbidden' ? 403 : 404, { error: meta.error });
      return true;
    }
  }
  if ('root' in body) {
    const study = await persistence.getStudyById(studyId);
    const chapter = study?.chapters.find((candidate) => candidate.id === chapterId);
    if (!chapter) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    if (!isSerializedTree(body.root, chapter.variant)) {
      writeJson(response, 400, { error: 'invalid_tree' });
      return true;
    }
    const baseVersion = typeof body.baseVersion === 'number' ? body.baseVersion : undefined;
    const result = await persistence.updateChapterTree(chapterId, ownerId, {
      root: body.root,
      denorm: body.denorm,
      baseVersion,
    });
    if (!result.ok) {
      const status = result.error === 'forbidden' ? 403 : result.error === 'conflict' ? 409 : 404;
      writeJson(response, status, { error: result.error });
      return true;
    }
    writeJson(response, 200, { chapter: chapterView(result.chapter) });
    return true;
  }
  if (typeof body.gamebook === 'boolean') {
    const result = await persistence.setChapterGamebook(chapterId, ownerId, body.gamebook);
    if (!result.ok) {
      writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
      return true;
    }
    writeJson(response, 200, { chapter: chapterView(result.chapter) });
    return true;
  }
  if (typeof body.practice === 'boolean') {
    // The goal is validated HERE rather than trusted as free text, because it is
    // what decides whether a learner has won or lost. An unparseable goal that
    // reaches storage becomes a silent fallback later; lila's regex-with-default
    // is precisely how 27 of its practice chapters lost their authored goal.
    const rawGoal = typeof body.practiceGoal === 'string' ? body.practiceGoal.trim() : '';
    if (body.practice && !parsePracticeGoal(rawGoal)) {
      writeJson(response, 400, { error: 'invalid_goal' });
      return true;
    }
    const result = await persistence.setChapterPractice(
      chapterId,
      ownerId,
      body.practice,
      body.practice ? rawGoal : null,
    );
    if (!result.ok) {
      const status =
        result.error === 'forbidden' ? 403 : result.error === 'invalid_goal' ? 400 : 404;
      writeJson(response, status, { error: result.error });
      return true;
    }
    writeJson(response, 200, { chapter: chapterView(result.chapter) });
    return true;
  }
  // Rename and/or replace the chapter's locale overrides. An i18n-only body is
  // valid: translating a chapter should not require restating its base name.
  const chapterI18n = parseI18nField(body.i18n);
  if (typeof body.name === 'string' || chapterI18n !== undefined) {
    let name: string | null = null;
    if (typeof body.name === 'string') {
      name = body.name.trim();
      if (!name) {
        writeJson(response, 400, { error: 'invalid_name' });
        return true;
      }
    }
    const result = await persistence.renameChapter(chapterId, ownerId, name, chapterI18n);
    if (!result.ok) {
      writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
      return true;
    }
    writeJson(response, 200, { chapter: chapterView(result.chapter) });
    return true;
  }
  const applied = retaggedChapter ?? reorientedChapter;
  if (applied) {
    writeJson(response, 200, { chapter: chapterView(applied) });
    return true;
  }
  writeJson(response, 400, { error: 'nothing_to_update' });
  return true;
}

async function removeChapter(
  response: ServerResponse,
  chapterId: string,
  ownerId: string,
): Promise<boolean> {
  const result = await persistence.deleteChapter(chapterId, ownerId);
  if (!result.ok) {
    const status = result.error === 'forbidden' ? 403 : result.error === 'last_chapter' ? 409 : 404;
    writeJson(response, status, { error: result.error });
    return true;
  }
  writeJson(response, 200, { ok: true });
  return true;
}

async function updateMeta(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<boolean> {
  if (!requirePersistence(response)) return true;
  const user = await currentAccountUser(request);
  if (!user) {
    writeJson(response, 401, { error: 'not_signed_in' });
    return true;
  }
  const body = await readJsonBody(request);
  if (body.visibility !== undefined && !persistence.isStudyVisibility(body.visibility)) {
    writeJson(response, 400, { error: 'invalid_visibility' });
    return true;
  }
  const name = typeof body.name === 'string' ? body.name.trim() : undefined;
  if (name !== undefined && !name) {
    writeJson(response, 400, { error: 'invalid_name' });
    return true;
  }
  const result = await persistence.updateStudyMeta(id, user.id, {
    name,
    description: typeof body.description === 'string' ? body.description : undefined,
    i18n: parseI18nField(body.i18n),
    visibility: persistence.isStudyVisibility(body.visibility) ? body.visibility : undefined,
  });
  if (!result.ok) {
    writeJson(response, result.error === 'forbidden' ? 403 : 404, { error: result.error });
    return true;
  }
  writeJson(response, 200, { study: studyView(result.study, true) });
  return true;
}

async function deleteStudy(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
): Promise<boolean> {
  if (!requirePersistence(response)) return true;
  const user = await currentAccountUser(request);
  if (!user) {
    writeJson(response, 401, { error: 'not_signed_in' });
    return true;
  }
  const deleted = await persistence.deleteStudy(id, user.id);
  writeJson(response, deleted ? 200 : 404, deleted ? { ok: true } : { error: 'not_found' });
  return true;
}
