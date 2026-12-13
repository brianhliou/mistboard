// "Save this line as a study" for the tree review surfaces.
//
// The tree controller already hands back exactly the blob POST /api/studies wants
// for its first chapter (TreeReviewHandle.serialize() -> SerializedTree), so this
// is a thin call: create, then navigate to the new study. The same two sources
// (a tree, or a finished hidden-deal game) can also join a study the reader
// already has, as its next chapter (add-to-study-dialog.ts offers both).
//
// Auth is resolved by the response, not by asking first — the same idiom the
// study index uses (a 401 becomes a message, not a thrown error). There is no
// name prompt: the study is created private under a derived name and the study
// page owns renaming (PATCH /api/studies/:id). One click here, edit there.

import { t } from '../i18n/catalog.js';
import type { StudyVariantId } from '../study-catalog.js';
import type { SerializedTree } from './tree-serialize.js';

export interface StudyExportRequest {
  variant: StudyVariantId;
  /** Study + first-chapter name, e.g. "Xiangqi analysis". */
  name: string;
  tree: SerializedTree;
  /** Chapter tags the tree cannot hold, e.g. a scored Go game's dead stones
   *  (`dead: "C3 D4"`), so the study counts the score the game was counted
   *  from. The server whitelists the keys (routes/studies.ts parseChapterTags). */
  tags?: Record<string, string>;
}

export type StudyExportResult =
  | { ok: true; id: string; chapterId?: string }
  | { ok: false; reason: 'unauthenticated' | 'failed' };

/** Create a private study from a serialized tree. Does NOT navigate — the caller
 *  decides, so this stays testable without stubbing window.location. */
export async function createStudyFromTree(request: StudyExportRequest): Promise<StudyExportResult> {
  return postStudy('/api/studies', {
    name: request.name,
    // Private by default: this is a one-click write to the user's account,
    // so it must not publish anything. The study page can widen it.
    visibility: 'private',
    // Named like the chapters added later, so a study of games lists games.
    chapter: {
      name: request.name,
      variant: request.variant,
      root: request.tree,
      ...(request.tags ? { tags: request.tags } : {}),
    },
  });
}

/** Create a private study from a finished hidden-deal game (#1363). The browser
 *  never holds the deal, so it sends only the game id: the server reads the
 *  dealt start and the moves from the stored game once it is final, and the
 *  study's flips turn up what the game turned up. */
export async function createStudyFromGame(request: {
  gameId: string;
  name: string;
}): Promise<StudyExportResult> {
  return postStudy('/api/studies/from-game', { gameId: request.gameId, name: request.name });
}

/** Add a serialized tree to a study the reader owns, as its next chapter. */
export async function addTreeToStudy(
  studyId: string,
  request: StudyExportRequest,
): Promise<StudyExportResult> {
  return postChapter(studyId, `/api/studies/${encodeURIComponent(studyId)}/chapters`, {
    name: request.name,
    variant: request.variant,
    root: request.tree,
    ...(request.tags ? { tags: request.tags } : {}),
  });
}

/** Add a finished hidden-deal game to a study the reader owns. Like
 *  createStudyFromGame it sends only ids: the server reads the deal. */
export async function addGameToStudy(
  studyId: string,
  request: { gameId: string; name: string },
): Promise<StudyExportResult> {
  return postChapter(studyId, '/api/studies/from-game', {
    gameId: request.gameId,
    name: request.name,
    studyId,
  });
}

/** The fields of GET /api/studies/mine the picker reads. */
export interface OwnStudy {
  id: string;
  name: string;
  i18n?: unknown;
  variant?: string | null;
  chapterCount: number;
}

export async function fetchOwnStudies(): Promise<
  { ok: true; studies: OwnStudy[] } | { ok: false; reason: 'unauthenticated' | 'failed' }
> {
  try {
    const response = await fetch('/api/studies/mine');
    if (response.status === 401) return { ok: false, reason: 'unauthenticated' };
    if (!response.ok) return { ok: false, reason: 'failed' };
    const body = (await response.json()) as { studies?: OwnStudy[] };
    return body.studies ? { ok: true, studies: body.studies } : { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

/** The "Add to study" action's source for a finished hidden-deal
 *  game, or nothing for an imported game: its deal was never the site's, so
 *  there is none to copy. One helper for every hidden-deal postgame page. */
export function studyFromGameExport(options: {
  variant: StudyVariantId;
  game: { roomId: string; mode?: string };
  players: { red?: string; black?: string };
  fallbackName: string;
}): {
  studyExport?: {
    variant: StudyVariantId;
    name: string;
    fromGame: { gameId: string };
  };
} {
  if (options.game.mode === 'imported') return {};
  const { red, black } = options.players;
  return {
    studyExport: {
      variant: options.variant,
      name: red && black ? `${red} vs ${black}` : options.fallbackName,
      fromGame: { gameId: options.game.roomId },
    },
  };
}

async function postStudy(url: string, body: unknown): Promise<StudyExportResult> {
  return post(url, body, (answer) => {
    const id = answer.study?.id;
    return id ? { ok: true, id } : null;
  });
}

async function postChapter(
  studyId: string,
  url: string,
  body: unknown,
): Promise<StudyExportResult> {
  return post(url, body, (answer) => {
    const chapterId = answer.chapter?.id;
    return chapterId ? { ok: true, id: studyId, chapterId } : null;
  });
}

async function post(
  url: string,
  body: unknown,
  read: (answer: {
    study?: { id?: string };
    chapter?: { id?: string };
  }) => StudyExportResult | null,
): Promise<StudyExportResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, reason: 'failed' };
  }
  if (response.status === 401) return { ok: false, reason: 'unauthenticated' };
  if (!response.ok) return { ok: false, reason: 'failed' };
  try {
    return read(await response.json()) ?? { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export function studyExportMessage(reason: 'unauthenticated' | 'failed'): string {
  return reason === 'unauthenticated' ? t('review.addToStudySignIn') : t('review.addToStudyFailed');
}
