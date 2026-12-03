// The two URLs a review board hands a position off to. Both carry the position
// as `?fen=`, but they carry DIFFERENT spellings of it on purpose:
//
//   /analysis/<variant>?fen=  takes the variant's CANONICAL start fen. For a
//     hidden-deal variant that is the six-field DEALT fen (dealt-fen.ts), so the
//     analysis board continues the exact reveals of the game it came from, and
//     the URL reloads to the same deal.
//   /editor/<variant>?fen=    takes what the editor reads. From the FREE analysis
//     board that is the dealt fen too (#1308): the deal there is the author's
//     own, and the editor keeps it. A real game's review never builds an editor
//     link for a hidden-deal variant, so no game's hidden identity rides one.
//
// Kept apart from the review controller so the analysis catalog stays the only
// place that knows the route slugs, and so the postgame/analysis callers build
// the same URL shape without restating it.

import type { AnalysisVariantId } from '../analysis-catalog.js';
import type { EditorVariantId } from '../editor/editor-catalog.js';
import { localizedHref } from '../i18n/locale.js';

// localizedHref keeps a Chinese reader on /zh-hans/analysis/<variant> for every
// launched board; a retired board has one English URL and passes through.
export function analysisHref(variant: AnalysisVariantId, fen: string): string {
  return localizedHref(`/analysis/${variant}?fen=${encodeURIComponent(fen)}`);
}

/** EditorVariantId, not AnalysisVariantId: the editor covers a subset of the
 *  catalog, so a review board for a variant with no editor cannot build a
 *  "Board editor" link that would 404 (it omits `boardEditorHref` instead). */
export function editorHref(variant: EditorVariantId, fen: string): string {
  return localizedHref(`/editor/${variant}?fen=${encodeURIComponent(fen)}`);
}
