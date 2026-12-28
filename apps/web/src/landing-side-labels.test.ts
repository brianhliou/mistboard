// The setup window names each game's two sides with words from its tenant
// block ("Red", "Blue"). A word its translator did not know was shown in
// English, as Jungle's and Chinese checkers' "Blue" was.
import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppI18nDomains } from './i18n/catalog.js';
import { localizeSetupLabel } from './landing-play.js';
import { webVariantTenants } from './variant-tenant/registry.js';

const labels = [
  ...new Set(
    webVariantTenants().flatMap((tenant) => {
      const sides = tenant.landing?.capabilities;
      return sides
        ? [sides.firstLabel, sides.secondLabel, ...(sides.pickerLabel ? [sides.pickerLabel] : [])]
        : [];
    }),
  ),
];

describe('side names in the setup window', () => {
  beforeAll(async () => {
    await loadAppI18nDomains();
  });

  it('covers the games whose second side is Blue', () => {
    expect(labels).toContain('Blue');
  });

  it.each(labels)('%s has a Chinese name', (label) => {
    expect(localizeSetupLabel(label, 'en')).toBe(label);
    for (const locale of ['zh-Hans', 'zh-Hant'] as const)
      expect(localizeSetupLabel(label, locale)).toMatch(/^\p{Script=Han}+$/u);
  });
});
