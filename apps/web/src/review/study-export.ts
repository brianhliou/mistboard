// "Save this line as a study" for the tree review surfaces.
//
// The tree controller already hands back exactly the blob POST /api/studies wants
// for its first chapter (TreeReviewHandle.serialize() -> SerializedTree), so this
// is a thin call: create, then navigate to the new study.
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
}

export type StudyExportResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'unauthenticated' | 'failed' };

/** Create a private study from a serialized tree. Does NOT navigate — the caller
 *  decides, so this stays testable without stubbing window.location. */
export async function createStudyFromTree(request: StudyExportRequest): Promise<StudyExportResult> {
  return postStudy('/api/studies', {
    name: request.name,
    // Private by default: this is a one-click write to the user's account,
    // so it must not publish anything. The study page can widen it.
    visibility: 'private',
    chapter: { name: 'Chapter 1', variant: request.variant, root: request.tree },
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

/** The review menu's "New study from this game" for a finished hidden-deal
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
    label: string;
    fromGame: { gameId: string };
  };
} {
  if (options.game.mode === 'imported') return {};
  const { red, black } = options.players;
  return {
    studyExport: {
      variant: options.variant,
      name: red && black ? `${red} vs ${black}` : options.fallbackName,
      label: t('review.newStudyFromGame'),
      fromGame: { gameId: options.game.roomId },
    },
  };
}

async function postStudy(url: string, body: unknown): Promise<StudyExportResult> {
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
    const body = (await response.json()) as { study?: { id?: string } };
    const id = body.study?.id;
    return id ? { ok: true, id } : { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}

export function studyExportMessage(reason: 'unauthenticated' | 'failed'): string {
  return reason === 'unauthenticated'
    ? 'Sign in to save this as a study.'
    : 'Could not create the study. Try again.';
}
