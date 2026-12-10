import { isPublicGameSpec, isRetiredGameSpec } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  EDITOR_BOARD_SLUGS,
  isClientRoute,
  isReviewShellRoute,
  LOCALIZED_EDITOR_SLUGS,
} from '../../../server/src/server-policy.js';
import { ANALYSIS_VARIANTS, analysisVariantFromPath } from '../analysis-catalog.js';
import { LOCALIZED_EDITOR_PATH_SLUGS, localizedHref } from '../i18n/locale.js';
import {
  EDITOR_VARIANT_IDS,
  EDITOR_VARIANTS,
  editorVariantFromPath,
  isEditorVariant,
  LOCALIZED_EDITOR_VARIANT_IDS,
} from './editor-catalog.js';

describe('editorVariantFromPath', () => {
  it('opens the flagship on the bare path', () => {
    expect(editorVariantFromPath('/editor')).toBe('xiangqi');
  });

  it('opens every launched editor, and no retired one, under a zh prefix', () => {
    expect(editorVariantFromPath('/zh-hans/editor/xiangqi')).toBe('xiangqi');
    expect(editorVariantFromPath('/zh-hant/editor/xiangqi')).toBe('xiangqi');
    expect(editorVariantFromPath('/zh-hans/editor/jieqi')).toBe('jieqi');
    expect(editorVariantFromPath('/zh-hant/editor/jungle-flip')).toBe('jungle-flip');
    expect(editorVariantFromPath('/zh-hans/editor/fortress-xiangqi')).toBeNull();
    expect(editorVariantFromPath('/zh-hant/editor/atomic-xiangqi')).toBeNull();
    expect(editorVariantFromPath('/zh-hans/editor/gomoku')).toBe('gomoku');
    expect(editorVariantFromPath('/zh-hant/editor/ffq-banqi')).toBe('ffq-banqi');
    // No editor yet: Chinese checkers follows, Xiangqi Mahjong is hands, not a board.
    expect(editorVariantFromPath('/zh-hans/editor/chinese-checkers')).toBeNull();
    expect(editorVariantFromPath('/zh-hans/editor/xiangqi-mahjong')).toBeNull();
    expect(editorVariantFromPath('/zh-hant/editor')).toBeNull();
  });

  it('opens every editor variant by slug', () => {
    for (const id of EDITOR_VARIANT_IDS) {
      expect(editorVariantFromPath(`/editor/${id}`)).toBe(id);
    }
  });

  it('is null for unknown slugs and near misses (the caller 404s)', () => {
    for (const path of [
      '/editor/',
      '/editor/chess',
      '/editor/xiangqi/extra',
      '/editor/Xiangqi',
      '/editors',
      '/analysis/xiangqi',
      '/',
    ]) {
      expect(editorVariantFromPath(path), path).toBeNull();
    }
  });

  // Duck Xiangqi was the reason this list exists apart from the analysis
  // catalog: its duck is not a piece, so it had an analysis board and NO editor
  // route until the editor model grew a field that could hold a duck
  // (editor-model.ts). It now opens like every other variant, and the duck
  // survives the round trip on the seventh FEN field (editor-specs.test.ts).
  it('opens duck xiangqi, the variant that used to have no editor', () => {
    expect(analysisVariantFromPath('/analysis/duck-xiangqi')).toBe('duck-xiangqi');
    expect(editorVariantFromPath('/editor/duck-xiangqi')).toBe('duck-xiangqi');
  });

  it('is a subset of the analysis catalog, and the dropdown rows match it', () => {
    const analysisIds = ANALYSIS_VARIANTS.map((variant) => variant.id);
    for (const id of EDITOR_VARIANT_IDS) {
      // Every editor variant has an analysis board to hand its position to.
      expect(analysisIds, id).toContain(id);
      expect(analysisVariantFromPath(`/analysis/${id}`)).toBe(id);
    }
    expect(EDITOR_VARIANTS.map((variant) => variant.id)).toEqual([...EDITOR_VARIANT_IDS]);
    // Subset, not equality, and NOT a count. Every analysis variant happens to
    // have an editor today, so a strict `<` (which this asserted while duck
    // xiangqi was the exception) now says something false; and a strict `===`
    // would forbid the very case the split exists for. What must hold is the
    // relation: the editor may never serve a route the analysis catalog does
    // not, and a variant left off this list gets no route at all.
    expect(EDITOR_VARIANTS.length).toBeLessThanOrEqual(ANALYSIS_VARIANTS.length);
    for (const id of analysisIds) {
      expect(editorVariantFromPath(`/editor/${id}`), id).toBe(isEditorVariant(id) ? id : null);
    }
  });

  // #1314: every launched board's editor has /zh-hans and /zh-hant URLs. The
  // list is held three times (the catalog, the server and a literal in
  // i18n/locale.ts that keeps @mistboard/game out of it); a launched editor
  // missing from any of them would serve English or 404 under a zh prefix.
  it('gives every launched editor a zh URL on the web, the server and in links', () => {
    const launched = EDITOR_VARIANT_IDS.filter(
      (id) => isPublicGameSpec(id) && !isRetiredGameSpec(id),
    );
    expect(launched).toContain('jieqi');
    expect([...LOCALIZED_EDITOR_VARIANT_IDS]).toEqual(launched);
    expect([...LOCALIZED_EDITOR_PATH_SLUGS]).toEqual(launched);
    expect([...EDITOR_BOARD_SLUGS]).toEqual([...EDITOR_VARIANT_IDS]);
    expect([...LOCALIZED_EDITOR_SLUGS]).toEqual(launched);
    for (const id of EDITOR_VARIANT_IDS) {
      const localized = launched.includes(id);
      expect(localizedHref(`/editor/${id}?fen=x`, 'zh-Hans'), id).toBe(
        localized ? `/zh-hans/editor/${id}?fen=x` : `/editor/${id}?fen=x`,
      );
      for (const prefix of ['/zh-hans', '/zh-hant']) {
        const path = `${prefix}/editor/${id}`;
        expect(editorVariantFromPath(path), path).toBe(localized ? id : null);
        expect(isClientRoute(path), path).toBe(localized);
        // The editor runs no engine: never a cross-origin-isolated shell.
        expect(isReviewShellRoute(path), path).toBe(false);
      }
    }
  });
});
