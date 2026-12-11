import { readFileSync } from 'node:fs';
import {
  canonicalVariantOrderIndex,
  gameSpecForId,
  hasStartFen,
  normalizeStartFen,
  STUDY_ELIGIBLE_SPEC_IDS,
} from '@mistboard/game';
import { describe, expect, it, vi } from 'vitest';
import {
  buildStudyVariantSelect,
  DEFAULT_STUDY_VARIANT,
  isStudyVariantId,
  STUDY_VARIANTS,
  studyVariantSupportsComposition,
  studyVariantSupportsGamebook,
} from './study-catalog.js';

describe('study catalog', () => {
  // The client union and the shared list feed different layers (board dispatch vs
  // the server's route allowlist). If they drift, the API accepts a chapter the
  // client cannot render (or refuses one it could).
  it('mirrors STUDY_ELIGIBLE_SPEC_IDS exactly', () => {
    expect(STUDY_VARIANTS.map((variant) => variant.id)).toEqual([...STUDY_ELIGIBLE_SPEC_IDS]);
  });

  it('every entry is a real game spec with a site label', () => {
    for (const variant of STUDY_VARIANTS) {
      expect(variant.label).toBe(gameSpecForId(variant.id).publicName);
      expect(variant.label.length).toBeGreaterThan(0);
    }
  });

  it('picker order follows CANONICAL_VARIANT_ORDER', () => {
    const indexes = STUDY_VARIANTS.map((variant) => canonicalVariantOrderIndex(variant.id));
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
  });

  it('narrows variants fail-closed', () => {
    expect(isStudyVariantId('xiangqi')).toBe(true);
    expect(isStudyVariantId('dark-chess')).toBe(true);
    // The hidden-deal variants are in: their canonical FEN pins the deal, and a
    // chapter already persists a hand-set start inside SerializedTree.rootFen.
    expect(isStudyVariantId('banqi')).toBe(true);
    expect(isStudyVariantId('ffq-banqi')).toBe(true);
    expect(STUDY_ELIGIBLE_SPEC_IDS).toContain('ffq-banqi');
    expect(studyVariantSupportsComposition('ffq-banqi')).toBe(false);
    expect(isStudyVariantId('jieqi')).toBe(true);
    expect(isStudyVariantId('jungle-flip')).toBe(true);
    // Study-only chess (2026-09-20) is a catalog member; mahjong never was.
    expect(isStudyVariantId('chess')).toBe(true);
    expect(isStudyVariantId('gomoku')).toBe(true);
    expect(isStudyVariantId('go')).toBe(true);
    expect(isStudyVariantId('mahjong')).toBe(false);
    expect(isStudyVariantId('')).toBe(false);
  });

  it('offers compositions exactly where a FEN parser exists', () => {
    // The catalog must not offer the start-position box where normalizeStartFen
    // would refuse the FEN: the author would type a legal position and be told
    // it is wrong. Reading the game package rather than restating the list is
    // the point — one source, no drift.
    for (const variant of STUDY_VARIANTS) {
      expect(studyVariantSupportsComposition(variant.id)).toBe(hasStartFen(variant.id));
      expect(normalizeStartFen(variant.id, 'not a fen at all').ok).toBe(false);
    }
    expect(studyVariantSupportsComposition(DEFAULT_STUDY_VARIANT)).toBe(true);
  });

  it('keeps gamebooks on the one variant with an interactive lesson player', () => {
    for (const variant of STUDY_VARIANTS) {
      expect(studyVariantSupportsGamebook(variant.id)).toBe(variant.id === 'xiangqi');
    }
  });
});

describe('study board dispatch', () => {
  // review/study-review.ts dispatches by string case, and its default branch is
  // compile-time exhaustive over the union — but a case that dynamic-imports the
  // WRONG module still typechecks. Reading the source keeps the mapping honest
  // (same pattern as variant-registry-sync.test.ts reading server source).
  // Path is relative to the vitest root (apps/web), same as articles.test.ts —
  // import.meta.url is not a file: URL under the jsdom environment.
  const source = readFileSync('src/review/study-review.ts', 'utf8');

  it('has a case for every catalog variant', () => {
    for (const variant of STUDY_VARIANTS) {
      expect(source, `${variant.id} has no case in review/study-review.ts`).toContain(
        `case '${variant.id}':`,
      );
    }
  });

  // A branch that ignores rootFen still typechecks and still renders — it just
  // opens every composition chapter at the standard start, which reads as data
  // loss rather than a bug. The catalog offers the box for all five, so all five
  // have to honour it.
  it('resolves the chapter rootFen in every branch', () => {
    for (const variant of STUDY_VARIANTS.filter((variant) => variant.id !== 'ffq-banqi')) {
      const branch = source.slice(source.indexOf(`case '${variant.id}':`));
      const nextCase = branch.indexOf("\n    case '");
      const body = nextCase === -1 ? branch : branch.slice(0, nextCase);
      expect(body, `${variant.id} ignores rootFen in review/study-review.ts`).toContain('rootFen');
      expect(body, `${variant.id} does not seed a root truth`).toContain('truth:');
    }
  });

  it('imports each variant its own review module', () => {
    const expected: Record<string, string> = {
      xiangqi: './xiangqi-review.js',
      jungle: './jungle-review.js',
      'fortress-xiangqi': './fortress-xiangqi-review.js',
      'dark-xiangqi': './dark-xiangqi-review.js',
      'dark-chess': './dark-chess-review.js',
      banqi: './banqi-review.js',
      jieqi: './jieqi-review.js',
      'jungle-flip': './jungle-flip-review.js',
      'duck-xiangqi': './duck-xiangqi-review.js',
      'atomic-xiangqi': './atomic-xiangqi-review.js',
      'crazyhouse-xiangqi': './crazyhouse-xiangqi-review.js',
      'three-kingdoms-banqi': './three-kingdoms-banqi-review.js',
      'ffq-banqi': './ffq-banqi-review.js',
      chess: './chess-review.js',
      gomoku: './gomoku-review.js',
      go: './go-review.js',
      'chinese-checkers': './chinese-checkers-review.js',
    };
    for (const variant of STUDY_VARIANTS) {
      const module = expected[variant.id];
      expect(module, `${variant.id} is missing from this test's expectations`).toBeDefined();
      const branch = source.slice(source.indexOf(`case '${variant.id}':`));
      const nextCase = branch.indexOf("\n    case '");
      expect(nextCase === -1 ? branch : branch.slice(0, nextCase)).toContain(module!);
    }
  });
});

// Eligibility is a capability; the picker is a public surface. An unlaunched
// variant stays eligible (so an existing study of it still opens) and stays OUT
// of the create dialog until its public surface is switched on.
describe('create-study variant picker', () => {
  it('offers every launched variant', () => {
    const select = buildStudyVariantSelect('variant', DEFAULT_STUDY_VARIANT);
    const offered = [...select.options].map((option) => option.value);
    expect(offered).toContain('xiangqi');
    expect(offered).toContain('gomoku');
    expect(offered).toContain('duck-xiangqi');
    expect(STUDY_ELIGIBLE_SPEC_IDS).toContain('duck-xiangqi');
  });

  // Launched TK studies are offered to players and admins alike.
  it('offers launched Three Kingdoms Banqi studies to everyone', () => {
    const offered = (isAdmin: boolean) =>
      [...buildStudyVariantSelect('variant', DEFAULT_STUDY_VARIANT, () => isAdmin).options].map(
        (option) => option.value,
      );
    expect(offered(false)).toContain('three-kingdoms-banqi');
    expect(offered(true)).toContain('three-kingdoms-banqi');
    // Retired variants stay out for an admin too: admin-only is a list, not a
    // blanket "admins see everything".
    expect(offered(true)).not.toContain('fortress-xiangqi');
  });

  // Launched (#1231): offered to everyone, whatever the build flag says.
  it('offers Go studies only to an admin while Go is hidden', () => {
    const offered = (isAdmin: boolean) =>
      [...buildStudyVariantSelect('variant', DEFAULT_STUDY_VARIANT, () => isAdmin).options].map(
        (option) => option.value,
      );
    expect(offered(false)).not.toContain('go');
    expect(offered(true)).toContain('go');
  });

  // Launched (#1232): Chinese checkers studies are public, like the casual
  // game, so the picker offers them to everyone whatever the build flag says
  // (the server no longer flag-gates a study create: FLAG_GATED_STUDY_SPEC_IDS
  // is empty).
  it('offers launched Chinese checkers studies to everyone', () => {
    const offered = (isAdmin: boolean) =>
      [...buildStudyVariantSelect('variant', DEFAULT_STUDY_VARIANT, () => isAdmin).options].map(
        (option) => option.value,
      );
    try {
      for (const flag of ['false', 'true']) {
        vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', flag);
        expect(offered(false), `flag ${flag}`).toContain('chinese-checkers');
        expect(offered(true), `flag ${flag}`).toContain('chinese-checkers');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the current selection listed, whichever variant it is', () => {
    for (const { id } of STUDY_VARIANTS) {
      const select = buildStudyVariantSelect('variant', id, () => false);
      expect([...select.options].map((option) => option.value)).toContain(id);
      expect(select.value).toBe(id);
    }
  });
});
