import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_SPECS, isPublicGameSpec } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { chineseCheckersEnabled } from './feature-flags.js';
import { FLAIR_KEYS } from './flair.js';
import { variantDisplayLabel } from './game-display.js';
import {
  FINAL_VARIANT_MARKERS,
  isVariantMarkerId,
  renderVariantMarker,
  SMALL_VARIANT_MARKER_MAX_SIZE,
  variantMarkerPath,
} from './variant-markers.js';
import { VARIANT_MINIS, type VariantMiniId } from './variant-mini-boards.js';
import {
  enabledVariants,
  leaderboardVariants,
  profileActivityVariants,
  profileRatingVariants,
  VARIANT_MINI_BY_GAME_SPEC,
  VARIANTS,
  variantMiniIdForGameSpec,
} from './variants.js';
import { WATCH_CHANNEL_MINI_IDS } from './watch-channel-markers.js';

// Variant markers fail closed: no fallback picture exists, so a variant with no
// marker art has to fail here (or at the `satisfies Record<VariantMiniId, …>`
// in variant-markers.ts), never ship as a blank mask or a stand-in board.

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Every shipped mask is this square; a different size is a different pipeline.
const MARKER_PX = 1254;
// The copy a marker drawn at 64px or less reads, 2x that size.
const SMALL_MARKER_PX = 128;

// Game specs that are deliberately not variants anywhere a marker is shown.
// Adding to this list is a product decision, not a way to get a test green.
// HK mahjong is an allowlisted playtest with no public surface to mark.
const SPECS_WITHOUT_MARKER = ['chess', 'mahjong'];

describe('variant markers', () => {
  // Go 9x9 (#1231) is unlaunched. Its marker art exists so the surfaces an
  // admin sees draw it, but having a marker must not add Go to any list a
  // visitor reads: each list below is built apart from the marker table. It has
  // a rated variant row since #1231, shown nowhere while the spec is hidden.
  it('gives Go its marker; its rated row stays off every public surface', () => {
    const id = 'go';
    expect(VARIANT_MINI_BY_GAME_SPEC).toHaveProperty(id, id);
    expect(isVariantMarkerId(id)).toBe(true);
    expect(renderVariantMarker(id)).toContain("url('/variant-markers/final/128/go.png')");
    expect(renderVariantMarker(id, { size: 100 })).toContain(
      "url('/variant-markers/final/go.png')",
    );
    expect(isPublicGameSpec(id)).toBe(false);
    const row = VARIANTS.find((variant) => variant.gameSpecId === id);
    expect(row).toMatchObject({ enabled: false, onLeaderboard: false, onProfile: false });
    expect(leaderboardVariants.map((variant) => variant.gameSpecId)).not.toContain(id);
    expect(profileRatingVariants.map((variant) => variant.gameSpecId)).not.toContain(id);
    expect(enabledVariants.map((variant) => variant.gameSpecId)).not.toContain(id);
    expect(profileActivityVariants.map((variant) => variant.gameSpecId)).not.toContain(id);
    expect(Object.keys(WATCH_CHANNEL_MINI_IDS)).not.toContain(id);
    expect(Object.values(WATCH_CHANNEL_MINI_IDS)).not.toContain(id);
    expect(FLAIR_KEYS).not.toContain(`variant-${id}`);
  });

  it('gives Chinese checkers its own marker; its rated row follows the launch and its flag', () => {
    const id = 'chinese-checkers';
    expect(VARIANT_MINI_BY_GAME_SPEC).toHaveProperty(id, id);
    expect(variantMiniIdForGameSpec(id)).toBe(id);
    expect(isVariantMarkerId(id)).toBe(true);
    expect(renderVariantMarker(id)).toContain(
      "url('/variant-markers/final/128/chinese-checkers.png')",
    );
    // A rated variant row since #1232. Launched, so the grids list it while
    // VITE_CHINESE_CHECKERS_ENABLED is on; the flag stays the kill switch.
    expect(isPublicGameSpec(id)).toBe(true);
    const row = VARIANTS.find((variant) => variant.gameSpecId === id);
    const open = chineseCheckersEnabled();
    expect(row).toMatchObject({ enabled: false, onLeaderboard: open, onProfile: open });
  });

  it('gives FFQ its own marker without a public variant row', () => {
    const id = 'ffq-banqi';
    expect(VARIANT_MINI_BY_GAME_SPEC).toHaveProperty(id, id);
    expect(variantMiniIdForGameSpec(id)).toBe(id);
    expect(isVariantMarkerId(id)).toBe(true);
    expect(renderVariantMarker(id)).toContain("url('/variant-markers/final/128/ffq-banqi.png')");
    expect(VARIANTS.map((variant) => variant.gameSpecId)).not.toContain(id);
  });

  it('shares the Gomoku marker with TV with its public rating definition', () => {
    const id = 'gomoku';
    expect(variantMiniIdForGameSpec(id)).toBe(id);
    expect(WATCH_CHANNEL_MINI_IDS[id]).toBe(id);
    expect(renderVariantMarker(id as VariantMiniId)).toContain(
      "url('/variant-markers/final/128/gomoku.png')",
    );
    expect(VARIANTS.map((variant) => variant.gameSpecId)).toContain(id);
    expect(isPublicGameSpec(id)).toBe(true);
  });

  it('shares public Three Kingdoms art with TV and its rated variant row', () => {
    const id = 'three-kingdoms-banqi';
    expect(variantMiniIdForGameSpec(id)).toBe(id);
    expect(renderVariantMarker(id as VariantMiniId)).toContain(
      "url('/variant-markers/final/128/three-kingdoms-banqi.png')",
    );
    expect(VARIANTS.map((variant) => variant.gameSpecId)).toContain(id);
    expect(isPublicGameSpec(id)).toBe(true);
    expect(WATCH_CHANNEL_MINI_IDS[id]).toBe(id);
  });

  it('has a marker for every variant id, and nothing else', () => {
    expect(Object.keys(FINAL_VARIANT_MARKERS).sort()).toEqual(
      VARIANT_MINIS.map((def) => def.id).sort(),
    );
  });

  it('points every marker at a 1254px PNG mask that exists on disk', () => {
    for (const [id, marker] of Object.entries(FINAL_VARIANT_MARKERS)) {
      let bytes: Buffer;
      try {
        bytes = readFileSync(join(PUBLIC, marker.path));
      } catch {
        throw new Error(`${id}: ${marker.path} is not in apps/web/public`);
      }
      expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${id} is not a PNG`).toBe(true);
      // IHDR: width and height are the big-endian u32s at bytes 16 and 20.
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], id).toEqual([MARKER_PX, MARKER_PX]);
    }
  });

  it('gives every live game spec a marker, except the named non-variants', () => {
    const live = GAME_SPECS.filter((spec) => spec.runtimeStatus !== 'retired');
    const missing = live
      .filter((spec) => variantMiniIdForGameSpec(spec.id) === null)
      .map((spec) => spec.id)
      .sort();
    const liveIds = new Set<string>(live.map((spec) => spec.id));
    expect(missing).toEqual(SPECS_WITHOUT_MARKER.filter((id) => liveIds.has(id)));
    for (const spec of live) {
      const id = variantMiniIdForGameSpec(spec.id);
      if (id) expect(isVariantMarkerId(id), spec.id).toBe(true);
    }
  });

  it('renders a mask, never a board', () => {
    const html = renderVariantMarker('crazyhouse-xiangqi', { size: 100 });
    expect(html).toMatch(/^<span class="variant-marker"/);
    expect(html).toContain("url('/variant-markers/final/crazyhouse-xiangqi.png')");
    expect(html).not.toContain('<svg');
  });

  // 2026-11-25: the homepage drew a dozen 1254px masks at 24 to 40px, 1.4 MB
  // that downloaded ahead of the board's piece art on a slow connection.
  it('draws a marker of 64px or less from a 128px copy of the same mask', () => {
    expect(renderVariantMarker('crazyhouse-xiangqi', { size: 32 })).toContain(
      "url('/variant-markers/final/128/crazyhouse-xiangqi.png')",
    );
    expect(renderVariantMarker('banqi')).toContain("url('/variant-markers/final/128/banqi.png')");
    expect(renderVariantMarker('banqi', { size: 65 })).toContain(
      "url('/variant-markers/final/banqi.png')",
    );
    for (const [id, marker] of Object.entries(FINAL_VARIANT_MARKERS)) {
      const path = variantMarkerPath(marker.path, SMALL_VARIANT_MARKER_MAX_SIZE);
      let bytes: Buffer;
      try {
        bytes = readFileSync(join(PUBLIC, path));
      } catch {
        throw new Error(`${id}: ${path} is not in apps/web/public`);
      }
      expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${id} copy is not a PNG`).toBe(true);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], id).toEqual([
        SMALL_MARKER_PX,
        SMALL_MARKER_PX,
      ]);
      // Colour type 6: the copy keeps the alpha channel the mask paints with.
      expect(bytes[25], id).toBe(6);
    }
  });

  it('throws on an id with no marker instead of drawing a stand-in', () => {
    expect(() => renderVariantMarker('chess' as VariantMiniId)).toThrow(/No variant marker/);
    expect(isVariantMarkerId('mahjong')).toBe(false);
    expect(isVariantMarkerId('toString')).toBe(false);
  });
});

// A marker's fallback aria-label and title read `${label} marker`, so a mini's
// label is the variant's public name. A bulk rename once gave the jieqi marker
// the label "Banqi" and the banqi marker "Jieqi" (fixed 2026-10-03).
describe('variant mini labels', () => {
  it('name each game spec the way the rest of the site does', () => {
    for (const mini of VARIANT_MINIS) {
      if (!GAME_SPECS.some((spec) => spec.id === mini.id)) continue;
      expect(mini.label, mini.id).toBe(variantDisplayLabel(mini.id));
    }
  });
});
