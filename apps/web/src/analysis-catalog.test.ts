import {
  canonicalVariantOrderIndex,
  gameSpecForId,
  isPublicGameSpec,
  isRetiredGameSpec,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_ONLY_ANALYSIS_SLUGS,
  ANALYSIS_BOARD_SLUGS,
  isClientRoute,
  isReviewShellRoute,
  LOCALIZED_ANALYSIS_SLUGS,
} from '../../server/src/server-policy.js';
import {
  ADMIN_ONLY_ANALYSIS_VARIANT_IDS,
  ANALYSIS_VARIANTS,
  analysisVariantFromPath,
  LOCALIZED_ANALYSIS_VARIANT_IDS,
} from './analysis-catalog.js';
import { LOCALIZED_ANALYSIS_PATH_SLUGS, localizedHref } from './i18n/locale.js';
import { variantMiniIdForGameSpec } from './variants.js';

describe('analysis catalog', () => {
  it('every entry is a real game spec with a site label and a variant marker', () => {
    for (const variant of ANALYSIS_VARIANTS) {
      const spec = gameSpecForId(variant.id);
      expect(variant.label).toBe(
        variant.id === 'fortress-xiangqi' ? 'Fortress Xiangqi' : spec.publicName,
      );
      expect(variant.label.length).toBeGreaterThan(0);
      // The dropdown + meta card render the finalized variant marker; a catalog
      // entry without one would fall back to a blank icon box.
      expect(variantMiniIdForGameSpec(variant.id)).not.toBeNull();
    }
  });

  it('disambiguates Fortress in the analysis dropdown', () => {
    expect(ANALYSIS_VARIANTS.find((variant) => variant.id === 'fortress-xiangqi')?.label).toBe(
      'Fortress Xiangqi',
    );
  });

  it('dropdown order follows CANONICAL_VARIANT_ORDER', () => {
    const indexes = ANALYSIS_VARIANTS.map((variant) => canonicalVariantOrderIndex(variant.id));
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
  });

  it('gives every launched board a zh URL and no retired or hidden one', () => {
    expect(LOCALIZED_ANALYSIS_VARIANT_IDS).toEqual([
      'xiangqi',
      'jieqi',
      'banqi',
      'ffq-banqi',
      'three-kingdoms-banqi',
      'duck-xiangqi',
      'crazyhouse-xiangqi',
      'dark-xiangqi',
      'dark-chess',
      'jungle',
      'jungle-flip',
      'chinese-checkers',
      'go',
      'gomoku',
    ]);
    for (const id of LOCALIZED_ANALYSIS_VARIANT_IDS) {
      expect(isPublicGameSpec(id) && !isRetiredGameSpec(id)).toBe(true);
    }
  });

  // #1300: a launched game whose board is admin-only keeps one English URL,
  // served by the client shell, and no zh URL. The web and server lists agree.
  it('keeps the admin-only Xiangqi Mahjong board on its English URL alone', () => {
    expect(ADMIN_ONLY_ANALYSIS_VARIANT_IDS).toEqual(['xiangqi-mahjong']);
    expect(ADMIN_ONLY_ANALYSIS_SLUGS).toEqual(ADMIN_ONLY_ANALYSIS_VARIANT_IDS);
    expect(isPublicGameSpec('xiangqi-mahjong')).toBe(true);
    expect(LOCALIZED_ANALYSIS_SLUGS).not.toContain('xiangqi-mahjong');
    expect(analysisVariantFromPath('/analysis/xiangqi-mahjong')).toBe('xiangqi-mahjong');
    expect(analysisVariantFromPath('/zh-hans/analysis/xiangqi-mahjong')).toBeNull();
    expect(analysisVariantFromPath('/zh-hant/analysis/xiangqi-mahjong')).toBeNull();
    expect(isClientRoute('/analysis/xiangqi-mahjong')).toBe(true);
    expect(isClientRoute('/zh-hans/analysis/xiangqi-mahjong')).toBe(false);
  });

  it('parses /analysis paths fail-closed', () => {
    expect(analysisVariantFromPath('/analysis')).toBe('xiangqi');
    expect(analysisVariantFromPath('/analysis/xiangqi')).toBe('xiangqi');
    expect(analysisVariantFromPath('/zh-hans/analysis/xiangqi')).toBe('xiangqi');
    expect(analysisVariantFromPath('/zh-hant/analysis/xiangqi')).toBe('xiangqi');
    expect(analysisVariantFromPath('/zh-hans/analysis/banqi')).toBe('banqi');
    expect(analysisVariantFromPath('/zh-hant/analysis/gomoku')).toBe('gomoku');
    expect(analysisVariantFromPath('/zh-hans/analysis')).toBeNull();
    // Retired boards keep their English URL only; unknown slugs stay unknown.
    expect(analysisVariantFromPath('/zh-hans/analysis/fortress-xiangqi')).toBeNull();
    expect(analysisVariantFromPath('/zh-hant/analysis/atomic-xiangqi')).toBeNull();
    expect(analysisVariantFromPath('/zh-hans/analysis/chess960')).toBeNull();
    expect(analysisVariantFromPath('/zh-hans/analysis/Banqi')).toBeNull();
    expect(analysisVariantFromPath('/analysis/banqi')).toBe('banqi');
    expect(analysisVariantFromPath('/analysis/three-kingdoms-banqi')).toBe('three-kingdoms-banqi');
    expect(analysisVariantFromPath('/zh-hans/analysis/three-kingdoms-banqi')).toBe(
      'three-kingdoms-banqi',
    );
    expect(analysisVariantFromPath('/zh-hant/analysis/three-kingdoms-banqi')).toBe(
      'three-kingdoms-banqi',
    );
    expect(analysisVariantFromPath('/analysis/gomoku')).toBe('gomoku');
    expect(analysisVariantFromPath('/analysis/jungle-flip')).toBe('jungle-flip');
    // Unknown or malformed slugs must return null (404), never another variant.
    expect(analysisVariantFromPath('/analysis/chess960')).toBeNull();
    expect(analysisVariantFromPath('/analysis/banqi/extra')).toBeNull();
    expect(analysisVariantFromPath('/analysis/Banqi')).toBeNull();
    expect(analysisVariantFromPath('/analysisx')).toBeNull();
  });

  it('every catalog route has an isolated server shell, including gated Gomoku', () => {
    for (const { id } of ANALYSIS_VARIANTS) {
      const path = `/analysis/${id}`;
      expect(analysisVariantFromPath(path)).toBe(id);
      expect(isClientRoute(path), path).toBe(true);
      expect(isReviewShellRoute(path), path).toBe(true);
    }
    for (const path of ['/analysis/unknown-variant', '/analysis/gomoku/extra']) {
      expect(analysisVariantFromPath(path)).toBeNull();
      expect(isClientRoute(path), path).toBe(false);
    }
  });

  it('the server mirrors both lists', () => {
    expect(ANALYSIS_BOARD_SLUGS).toEqual(ANALYSIS_VARIANTS.map(({ id }) => id));
    expect(LOCALIZED_ANALYSIS_SLUGS).toEqual(LOCALIZED_ANALYSIS_VARIANT_IDS);
  });

  it('the locale module mirrors the localized list without importing the catalog', () => {
    expect(LOCALIZED_ANALYSIS_PATH_SLUGS).toEqual(LOCALIZED_ANALYSIS_VARIANT_IDS);
  });

  it('the server serves a zh board for exactly the launched catalog members', () => {
    for (const { id } of ANALYSIS_VARIANTS) {
      const localized = LOCALIZED_ANALYSIS_VARIANT_IDS.includes(id);
      for (const prefix of ['/zh-hans', '/zh-hant']) {
        const path = `${prefix}/analysis/${id}`;
        expect(analysisVariantFromPath(path), path).toBe(localized ? id : null);
        expect(isClientRoute(path), path).toBe(localized);
        expect(isReviewShellRoute(path), path).toBe(localized);
      }
    }
  });

  describe('Chinese Checkers zh boards, launched (#1232)', () => {
    const ZH_PATHS = ['/zh-hans/analysis/chinese-checkers', '/zh-hant/analysis/chinese-checkers'];
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('both zh boards answer and every list names them, whatever the web flag', () => {
      for (const flag of ['false', 'true']) {
        vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', flag);
        for (const path of ZH_PATHS) {
          expect(analysisVariantFromPath(path), path).toBe('chinese-checkers');
          expect(isClientRoute(path), path).toBe(true);
          expect(isReviewShellRoute(path), path).toBe(true);
        }
        expect(localizedHref('/analysis/chinese-checkers', 'zh-Hant')).toBe(
          '/zh-hant/analysis/chinese-checkers',
        );
      }
      // Prerender, sitemap and crawler read these lists.
      expect(LOCALIZED_ANALYSIS_VARIANT_IDS).toContain('chinese-checkers');
      expect(LOCALIZED_ANALYSIS_SLUGS).toContain('chinese-checkers');
      expect(LOCALIZED_ANALYSIS_PATH_SLUGS).toContain('chinese-checkers');
    });
  });
});
