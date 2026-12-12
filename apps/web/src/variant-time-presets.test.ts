// Every variant whose engine needs no minimum increment offers every clock
// preset. A variant built on its own branch while a preset was added elsewhere
// (Go missed 30+20, and with it the Custom sliders, which need every preset)
// fails here instead of on the landing page.
import { engineMinIncrementMs, TIME_CONTROLS } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { variantTakesCustomPace } from './landing-pace-sliders.js';
import { webVariantTenants } from './variant-tenant/registry.js';

// Variants that offer only some presets on purpose, each with its reason.
const PARTIAL_PRESETS: Readonly<Record<string, string>> = {
  // The four-seat table offers 5+5 and 10+5 only.
  mahjong: 'four-seat table, 5+5 and 10+5 only',
};

function missingPresets(gameSpecId: string, offered: readonly string[]): string[] {
  if (engineMinIncrementMs(gameSpecId) !== 0 || gameSpecId in PARTIAL_PRESETS) return [];
  return TIME_CONTROLS.map((preset) => preset.id).filter((id) => !offered.includes(id));
}

describe('clock presets on the landing page', () => {
  const tenants = webVariantTenants().filter((t) => t.landing?.capabilities.supportsTimeControl);

  it('offers every preset, and so the Custom sliders, on every variant without an engine floor', () => {
    const gaps = tenants
      .map((t) => ({
        id: t.gameSpecId,
        missing: missingPresets(t.gameSpecId, t.landing!.timePresetIds),
      }))
      .filter((gap) => gap.missing.length > 0);
    expect(gaps).toEqual([]);
  });

  it('catches a variant that drops a preset', () => {
    const go = tenants.find((t) => t.gameSpecId === 'go');
    expect(go).toBeDefined();
    const planted = go!.landing!.timePresetIds.filter((id) => id !== '30m20');
    expect(missingPresets('go', planted)).toEqual(['30m20']);
    expect(variantTakesCustomPace('go', new Set(planted))).toBe(false);
    expect(variantTakesCustomPace('go', new Set(go!.landing!.timePresetIds))).toBe(true);
  });

  it('names a real variant for every partial-preset exception', () => {
    const ids = new Set<string>(tenants.map((t) => t.gameSpecId));
    for (const id of Object.keys(PARTIAL_PRESETS)) expect(ids.has(id), id).toBe(true);
  });
});
