import { describe, expect, it } from 'vitest';
import { ensureLocaleCatalog } from './i18n/catalog.js';
import { localizeResultLabel, resultChipKind } from './watch-tenant-replay.js';

// Chinese checkers (#1232) stores a Blue win as `blue-wins`; the tenant watch
// chip and label only knew red-wins and black-wins, so a Blue win read "Draw".
describe('tenant watch result chip and label', () => {
  it('reads blue-wins as the second seat winning', () => {
    expect(resultChipKind('blue-wins')).toBe('black');
    expect(resultChipKind('red-wins')).toBe('white');
    expect(resultChipKind('draw')).toBe('draw');
  });

  it('labels blue-wins "Blue wins", in every locale', async () => {
    expect(localizeResultLabel(undefined, 'blue-wins', 'en')).toBe('Blue wins');
    expect(localizeResultLabel('Blue wins', 'blue-wins', 'en')).toBe('Blue wins');
    await ensureLocaleCatalog('zh-Hans');
    expect(localizeResultLabel(undefined, 'blue-wins', 'zh-Hans')).toContain('蓝方');
  });
});
