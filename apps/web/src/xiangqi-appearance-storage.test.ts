import { describe, expect, it } from 'vitest';
import {
  inferredChineseScript,
  inferredXiangqiNotation,
  inferredXiangqiPieceSet,
  inferredXiangqiRiverText,
  normalizeXiangqiBoardLayout,
  normalizeXiangqiBoardTheme,
  normalizeXiangqiPieceSet,
  readStoredBanqiTile3d,
  readStoredPieceEdgeThick,
  readStoredXiangqiBoardColor,
  readStoredXiangqiBoardLayout,
  readStoredXiangqiBoardTheme,
  readStoredXiangqiNotation,
  readStoredXiangqiPieceSet,
  readStoredXiangqiPieceShadow,
  readStoredXiangqiRiverText,
  readStoredXiangqiStartMarkers,
  writeStoredBanqiTile3d,
  writeStoredPieceEdgeThick,
  writeStoredXiangqiBoardColor,
  writeStoredXiangqiBoardLayout,
  writeStoredXiangqiNotation,
  writeStoredXiangqiPieceSet,
  writeStoredXiangqiPieceShadow,
  writeStoredXiangqiRiverText,
  writeStoredXiangqiStartMarkers,
} from './xiangqi-appearance-storage.js';
import { currentXiangqiNotationStyle } from './xiangqi-notation.js';

function installLocalStorage(): Storage {
  const values = new Map<string, string>();
  const storage: Storage = {
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    get length() {
      return values.size;
    },
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: storage,
  });
  return storage;
}

describe('xiangqi appearance storage normalization', () => {
  it('defaults unknown board layouts to classic intersections', () => {
    expect(normalizeXiangqiBoardLayout(null)).toBe('intersection');
    expect(normalizeXiangqiBoardLayout('unknown')).toBe('intersection');
    expect(normalizeXiangqiBoardLayout('cell')).toBe('cell');
  });

  it('persists the opt-in square-grid layout', () => {
    installLocalStorage();
    writeStoredXiangqiBoardLayout('cell');
    expect(readStoredXiangqiBoardLayout()).toBe('cell');
  });

  it('uses International as the default board style and legacy migration target', () => {
    expect(normalizeXiangqiBoardTheme(null)).toBe('international');
    expect(normalizeXiangqiBoardTheme('unknown')).toBe('international');
    expect(normalizeXiangqiBoardTheme('paper-garden')).toBe('international');
    expect(normalizeXiangqiBoardTheme('tournament')).toBe('international');
    expect(normalizeXiangqiBoardTheme('blue')).toBe('international');
    expect(normalizeXiangqiBoardTheme('mono')).toBe('international');
    // Traditional is a colour plus a river text now (migrated on read below).
    expect(normalizeXiangqiBoardTheme('traditional')).toBe('international');
    expect(normalizeXiangqiBoardTheme('jungle')).toBe('jungle');
  });

  it('migrates stored legacy board themes to International', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'tournament');
    storage.setItem('mistboard.xiangqiBoardThemeVersion', '3');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
    expect(storage.getItem('mistboard.xiangqiBoardTheme')).toBe('international');
    expect(storage.getItem('mistboard.xiangqiBoardThemeVersion')).toBe('4');
  });

  it('derives the Jungle theme from the Jungle colour on the square grid', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardColor', 'jungle');
    storage.setItem('mistboard.xiangqiBoardLayout', 'cell');
    storage.setItem('mistboard.xiangqiBoardLayoutVersion', '1');
    expect(readStoredXiangqiBoardTheme()).toBe('jungle');
    // Jungle needs cells: on the lined board it is the standard board.
    storage.setItem('mistboard.xiangqiBoardLayout', 'intersection');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
  });

  it('migrates old animal piece-set values to Dobutsu', () => {
    expect(normalizeXiangqiPieceSet('animal')).toBe('animal-dobutsu');
    expect(normalizeXiangqiPieceSet('animal-seal')).toBe('animal-dobutsu');
    expect(normalizeXiangqiPieceSet('animal-origami')).toBe('animal-dobutsu');
  });

  it('infers hanzi pieces for zh interfaces and Chinese-reading regions', () => {
    expect(inferredXiangqiPieceSet('en', null)).toBe('international');
    expect(inferredXiangqiPieceSet('en', 'US')).toBe('international');
    expect(inferredXiangqiPieceSet('zh-Hans', null)).toBe('traditional');
    expect(inferredXiangqiPieceSet('zh-Hant', null)).toBe('traditional');
    for (const country of ['CN', 'TW', 'HK', 'MO', 'SG', 'MY', 'VN']) {
      expect(inferredXiangqiPieceSet('en', country)).toBe('traditional');
    }
  });

  it('infers hanzi pieces when Chinese appears anywhere in the language list', () => {
    expect(inferredXiangqiPieceSet('en', null, ['en-US', 'zh-CN'])).toBe('traditional');
    expect(inferredXiangqiPieceSet('en', 'US', ['en-US', 'zh-CN'])).toBe('traditional');
    expect(inferredXiangqiPieceSet('en', 'US', ['en-US', 'fr', 'zh-Hant-TW'])).toBe('traditional');
    expect(inferredXiangqiPieceSet('en', 'US', ['en-US', 'zh'])).toBe('traditional');
    expect(inferredXiangqiRiverText('en', 'US', ['en-US', 'zh-CN'])).toBe('classic');
    expect(inferredXiangqiPieceSet('en', 'US', ['en-US', 'fr'])).toBe('international');
    expect(inferredXiangqiRiverText('en', 'US', ['en-US', 'fr'])).toBe('off');
  });

  it('a Vietnamese browser language gets hanzi pieces and river text, not Chinese move text', () => {
    for (const languages of [['vi-VN', 'en-US'], ['en-US', 'vi'], ['VI']]) {
      expect(inferredXiangqiPieceSet('en', 'US', languages)).toBe('traditional');
      expect(inferredXiangqiRiverText('en', 'US', languages)).toBe('classic');
      expect(inferredXiangqiNotation('en', 'US', languages)).toBe('algebraic');
    }
    // Inside Vietnam the country already gave both, and still does.
    expect(inferredXiangqiNotation('en', 'VN', ['vi-VN'])).toBe('chinese');
    // A tag that only starts with the same letters is not Vietnamese.
    expect(inferredXiangqiPieceSet('en', 'US', ['vie-x', 'vic'])).toBe('international');
  });

  it('falls back to locale and country when the language list is empty or missing', () => {
    for (const languages of [[], null, undefined]) {
      expect(inferredXiangqiPieceSet('en', 'US', languages)).toBe('international');
      expect(inferredXiangqiPieceSet('en', 'TW', languages)).toBe('traditional');
      expect(inferredXiangqiPieceSet('zh-Hans', null, languages)).toBe('traditional');
    }
  });

  it('reads the browser language list but keeps a stored pick winning', () => {
    Object.defineProperty(navigator, 'languages', {
      configurable: true,
      get: () => ['en-US', 'zh-CN'],
    });
    try {
      const storage = installLocalStorage();
      expect(readStoredXiangqiPieceSet()).toBe('traditional');
      expect(storage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
      writeStoredXiangqiPieceSet('international');
      expect(readStoredXiangqiPieceSet()).toBe('international');
    } finally {
      delete (navigator as unknown as Record<string, unknown>).languages;
    }
    expect(navigator.languages).not.toContain('zh-CN');
  });

  it('follows the inference when nothing is stored', () => {
    const storage = installLocalStorage();
    expect(readStoredXiangqiPieceSet()).toBe('international');
    expect(storage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
    expect(storage.getItem('mistboard.xiangqiPieceSetVersion')).toBe('4');
    document.cookie = 'mb_cc=CN';
    expect(readStoredXiangqiPieceSet()).toBe('traditional');
    expect(storage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
    document.cookie = 'mb_cc=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('clears the v3 rollout write so those browsers follow the inference', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiPieceSet', 'international');
    storage.setItem('mistboard.xiangqiPieceSetVersion', '3');
    document.cookie = 'mb_cc=TW';
    expect(readStoredXiangqiPieceSet()).toBe('traditional');
    expect(storage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
    expect(storage.getItem('mistboard.xiangqiPieceSetVersion')).toBe('4');
    document.cookie = 'mb_cc=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('keeps a non-default pick across the v4 rollout', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiPieceSet', 'wood');
    storage.setItem('mistboard.xiangqiPieceSetVersion', '3');
    expect(readStoredXiangqiPieceSet()).toBe('wood');
    expect(storage.getItem('mistboard.xiangqiPieceSetVersion')).toBe('4');
  });

  it('clears a retired set so the browser follows the inference again', () => {
    // Chess-style and Animal (no disc) retired 2026-10-14 with the new international look.
    for (const retired of ['western', 'symbols', 'international-flat', 'animal-flat']) {
      const storage = installLocalStorage();
      storage.setItem('mistboard.xiangqiPieceSet', retired);
      storage.setItem('mistboard.xiangqiPieceSetVersion', '4');
      document.cookie = 'mb_cc=TW';
      expect(readStoredXiangqiPieceSet()).toBe('traditional');
      expect(storage.getItem('mistboard.xiangqiPieceSet')).toBeNull();
      expect(storage.getItem('mistboard.xiangqiPieceSetVersion')).toBe('4');
      document.cookie = 'mb_cc=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      expect(readStoredXiangqiPieceSet()).toBe('international');
    }
  });

  it('keeps an explicit International pick over the inference once v4 is written', () => {
    installLocalStorage();
    document.cookie = 'mb_cc=CN';
    writeStoredXiangqiPieceSet('international');
    expect(readStoredXiangqiPieceSet()).toBe('international');
    document.cookie = 'mb_cc=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('keeps user changes after the rollout version is written', () => {
    installLocalStorage();
    writeStoredXiangqiPieceSet('traditional');
    expect(readStoredXiangqiPieceSet()).toBe('traditional');
  });

  it('no longer accepts the retired Chess-style or Animal (no disc) sets', () => {
    expect(normalizeXiangqiPieceSet('international-flat')).toBe('international');
    expect(normalizeXiangqiPieceSet('animal-flat')).toBe('international');
  });

  it('previews a URL-pinned piece set without replacing the saved preference', () => {
    const storage = installLocalStorage();
    writeStoredXiangqiPieceSet('traditional');
    window.history.replaceState({}, '', '/?xqPieces=animal-dobutsu');
    expect(readStoredXiangqiPieceSet()).toBe('animal-dobutsu');
    expect(storage.getItem('mistboard.xiangqiPieceSet')).toBe('traditional');
    window.history.replaceState({}, '', '/');
  });
});

describe('xiangqi move notation preference', () => {
  it('infers Chinese wherever the pieces start as hanzi', () => {
    expect(inferredXiangqiNotation('en', null, [])).toBe('algebraic');
    expect(inferredXiangqiNotation('en', 'US', ['en-US', 'fr'])).toBe('algebraic');
    expect(inferredXiangqiNotation('zh-Hans', null, [])).toBe('chinese');
    expect(inferredXiangqiNotation('zh-Hant', null, [])).toBe('chinese');
    expect(inferredXiangqiNotation('en', 'US', ['en-US', 'zh-TW'])).toBe('chinese');
    expect(inferredXiangqiNotation('en', 'TW', ['en-US'])).toBe('chinese');
  });

  it('defaults from the first locale and writes nothing until the reader chooses', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.firstLocale', 'en');
    expect(readStoredXiangqiNotation()).toBe('algebraic');
    storage.setItem('mistboard.firstLocale', 'zh-Hant');
    expect(readStoredXiangqiNotation()).toBe('chinese');
    expect(storage.getItem('mistboard.xiangqiNotation')).toBeNull();
  });

  // Brian, 2026-10-29: an English reader who switches the site to Chinese keeps
  // algebraic moves; the board defaults belong to the first visit.
  it('does not follow a later switch of the interface language', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.locale', 'en');
    expect(readStoredXiangqiNotation()).toBe('algebraic');
    expect(readStoredXiangqiPieceSet()).toBe('international');
    expect(readStoredXiangqiRiverText()).toBe('off');
    storage.setItem('mistboard.locale', 'zh-Hans');
    expect(readStoredXiangqiNotation()).toBe('algebraic');
    expect(readStoredXiangqiPieceSet()).toBe('international');
    expect(readStoredXiangqiRiverText()).toBe('off');
    expect(storage.getItem('mistboard.firstLocale')).toBe('en');
    // The move list itself, which used to read the interface locale.
    expect(currentXiangqiNotationStyle()).toBe('algebraic');
  });

  it('writes a chosen Chinese notation in the interface script', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.firstLocale', 'zh-Hans');
    storage.setItem('mistboard.locale', 'zh-Hant');
    expect(currentXiangqiNotationStyle()).toBe('chinese-traditional');
  });

  it('keeps an explicit choice', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.firstLocale', 'zh-Hans');
    writeStoredXiangqiNotation('wxf');
    expect(readStoredXiangqiNotation()).toBe('wxf');
  });

  it('picks the Chinese script for an English interface from the same guess', () => {
    expect(inferredChineseScript('zh-Hant', null, [])).toBe('zh-Hant');
    expect(inferredChineseScript('en', null, ['en-US', 'zh-HK'])).toBe('zh-Hant');
    expect(inferredChineseScript('en', 'TW', ['en-US'])).toBe('zh-Hant');
    expect(inferredChineseScript('en', 'CN', ['en-US'])).toBe('zh-Hans');
    expect(inferredChineseScript('en', null, [])).toBe('zh-Hans');
  });

  it('drops the version-1 site-written coordinate default but keeps a real choice', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.firstLocale', 'en');
    storage.setItem('mistboard.xiangqiNotationVersion', '1');
    storage.setItem('mistboard.xiangqiNotation', 'coordinate');
    expect(readStoredXiangqiNotation()).toBe('algebraic');
    expect(storage.getItem('mistboard.xiangqiNotation')).toBeNull();
    expect(storage.getItem('mistboard.xiangqiNotationVersion')).toBe('2');

    // ICCS left the gear the same day; a stored choice of it reads as unset.
    storage.setItem('mistboard.xiangqiNotationVersion', '1');
    storage.setItem('mistboard.xiangqiNotation', 'iccs');
    expect(readStoredXiangqiNotation()).toBe('algebraic');
    expect(storage.getItem('mistboard.xiangqiNotation')).toBeNull();

    storage.setItem('mistboard.xiangqiNotationVersion', '1');
    storage.setItem('mistboard.xiangqiNotation', 'chinese');
    expect(readStoredXiangqiNotation()).toBe('chinese');
    expect(storage.getItem('mistboard.xiangqiNotationVersion')).toBe('2');
  });
});

describe('xiangqi board colour, river text and start marker storage', () => {
  it('defaults to the International colour and round-trips a preset', () => {
    const storage = installLocalStorage();
    expect(readStoredXiangqiBoardColor()).toBe('international');
    expect(storage.getItem('mistboard.xiangqiBoardColor')).toBeNull();
    writeStoredXiangqiBoardColor('slate');
    expect(readStoredXiangqiBoardColor()).toBe('slate');
    writeStoredXiangqiBoardColor('international');
    expect(storage.getItem('mistboard.xiangqiBoardColor')).toBe('international');
    // Retired values (the custom picker's hexes, the strong presets) fall back.
    for (const retired of ['#2a3b4c', 'walnut', 'theme', 'not-a-colour']) {
      storage.setItem('mistboard.xiangqiBoardColor', retired);
      expect(readStoredXiangqiBoardColor(), retired).toBe('international');
    }
  });

  it('previews a colour or a river text from the URL without saving it', () => {
    const storage = installLocalStorage();
    window.history.replaceState({}, '', '/?xqBoardColor=birch&xqRiver=brand');
    expect(readStoredXiangqiBoardColor()).toBe('birch');
    expect(readStoredXiangqiRiverText()).toBe('brand');
    expect(storage.getItem('mistboard.xiangqiBoardColor')).toBeNull();
    expect(storage.getItem('mistboard.xiangqiRiverText')).toBeNull();
    window.history.replaceState({}, '', '/');
  });

  it('has no river text by default and remembers each choice', () => {
    const storage = installLocalStorage();
    expect(readStoredXiangqiRiverText()).toBe('off');
    for (const text of ['classic', 'brand', 'off'] as const) {
      writeStoredXiangqiRiverText(text);
      expect(readStoredXiangqiRiverText()).toBe(text);
    }
    storage.setItem('mistboard.xiangqiRiverText', 'wordart');
    expect(readStoredXiangqiRiverText()).toBe('off');
  });

  it('starts Chinese readers on the classic inscription without storing it', () => {
    expect(inferredXiangqiRiverText('en', null)).toBe('off');
    expect(inferredXiangqiRiverText('en', 'US')).toBe('off');
    expect(inferredXiangqiRiverText('zh-Hans', null)).toBe('classic');
    expect(inferredXiangqiRiverText('zh-Hant', null)).toBe('classic');
    for (const country of ['CN', 'TW', 'HK', 'MO', 'SG', 'MY', 'VN']) {
      expect(inferredXiangqiRiverText('en', country)).toBe('classic');
    }
    const storage = installLocalStorage();
    document.cookie = 'mb_cc=TW';
    expect(readStoredXiangqiRiverText()).toBe('classic');
    expect(storage.getItem('mistboard.xiangqiRiverText')).toBeNull();
    writeStoredXiangqiRiverText('off');
    expect(readStoredXiangqiRiverText()).toBe('off');
    document.cookie = 'mb_cc=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('shows start markers by default and remembers turning them off', () => {
    installLocalStorage();
    expect(readStoredXiangqiStartMarkers()).toBe(true);
    writeStoredXiangqiStartMarkers(false);
    expect(readStoredXiangqiStartMarkers()).toBe(false);
    writeStoredXiangqiStartMarkers(true);
    expect(readStoredXiangqiStartMarkers()).toBe(true);
  });

  it('draws no piece shadow by default without storing it, and remembers the switch', () => {
    const storage = installLocalStorage();
    // Off by default since 2026-10-14 (the new piece look has none).
    expect(readStoredXiangqiPieceShadow()).toBe(false);
    // Reading the default writes nothing: a later change of default reaches
    // every browser that never chose.
    expect(storage.getItem('mistboard.xiangqiPieceShadow')).toBeNull();
    writeStoredXiangqiPieceShadow(false);
    expect(storage.getItem('mistboard.xiangqiPieceShadow')).toBe('off');
    expect(readStoredXiangqiPieceShadow()).toBe(false);
    writeStoredXiangqiPieceShadow(true);
    expect(storage.getItem('mistboard.xiangqiPieceShadow')).toBe('on');
    expect(readStoredXiangqiPieceShadow()).toBe(true);
    storage.setItem('mistboard.xiangqiPieceShadow', 'sometimes');
    expect(readStoredXiangqiPieceShadow()).toBe(false);
  });

  it('draws flat banqi tiles by default without storing it, and remembers the switch', () => {
    const storage = installLocalStorage();
    window.history.replaceState({}, '', '/');
    expect(readStoredBanqiTile3d()).toBe(false);
    expect(storage.getItem('mistboard.xiangqiBanqiTile3d')).toBeNull();
    writeStoredBanqiTile3d(false);
    expect(storage.getItem('mistboard.xiangqiBanqiTile3d')).toBe('off');
    expect(readStoredBanqiTile3d()).toBe(false);
    writeStoredBanqiTile3d(true);
    expect(readStoredBanqiTile3d()).toBe(true);
    // ?tile= previews either way over a stored pick.
    window.history.replaceState({}, '', '/?tile=flat');
    expect(readStoredBanqiTile3d()).toBe(false);
    storage.setItem('mistboard.xiangqiBanqiTile3d', 'off');
    window.history.replaceState({}, '', '/?tile=3d');
    expect(readStoredBanqiTile3d()).toBe(true);
    window.history.replaceState({}, '', '/');
  });

  it('keeps the standard 3D edge by default, remembers Thicker, and previews ?edge=', () => {
    const storage = installLocalStorage();
    window.history.replaceState({}, '', '/');
    expect(readStoredPieceEdgeThick()).toBe(false);
    expect(storage.getItem('mistboard.xiangqiPieceEdge')).toBeNull();
    writeStoredPieceEdgeThick(true);
    expect(storage.getItem('mistboard.xiangqiPieceEdge')).toBe('thick');
    expect(readStoredPieceEdgeThick()).toBe(true);
    window.history.replaceState({}, '', '/?edge=standard');
    expect(readStoredPieceEdgeThick()).toBe(false);
    writeStoredPieceEdgeThick(false);
    window.history.replaceState({}, '', '/?edge=thick');
    expect(readStoredPieceEdgeThick()).toBe(true);
    window.history.replaceState({}, '', '/');
    expect(readStoredPieceEdgeThick()).toBe(false);
  });

  it('previews the piece shadow from ?xqShadow= without saving it', () => {
    const storage = installLocalStorage();
    window.history.replaceState({}, '', '/?xqShadow=off');
    expect(readStoredXiangqiPieceShadow()).toBe(false);
    writeStoredXiangqiPieceShadow(true);
    // The preview still wins over a stored pick until a click ends it.
    expect(readStoredXiangqiPieceShadow()).toBe(false);
    window.history.replaceState({}, '', '/?xqShadow=on');
    storage.setItem('mistboard.xiangqiPieceShadow', 'off');
    expect(readStoredXiangqiPieceShadow()).toBe(true);
    window.history.replaceState({}, '', '/');
    expect(readStoredXiangqiPieceShadow()).toBe(false);
  });
});

// The Traditional board theme folded into a colour and a river text on
// 2026-10-08. A browser that picked it must see the same board afterwards.
describe('migrating the Traditional board theme', () => {
  it('turns a stored Traditional into its colour plus 楚河 漢界, whichever reader runs first', () => {
    for (const first of ['theme', 'color', 'river'] as const) {
      const storage = installLocalStorage();
      storage.setItem('mistboard.xiangqiBoardTheme', 'traditional');
      storage.setItem('mistboard.xiangqiBoardThemeVersion', '4');
      if (first === 'color') readStoredXiangqiBoardColor();
      if (first === 'river') readStoredXiangqiRiverText();
      expect(readStoredXiangqiBoardTheme(), first).toBe('international');
      expect(readStoredXiangqiBoardColor(), first).toBe('traditional');
      expect(readStoredXiangqiRiverText(), first).toBe('classic');
      expect(storage.getItem('mistboard.xiangqiBoardTheme')).toBe('international');
      // The version is untouched, so no other pick is reset.
      expect(storage.getItem('mistboard.xiangqiBoardThemeVersion')).toBe('4');
    }
  });

  it('keeps the square-grid layout of a Traditional square grid', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'traditional');
    storage.setItem('mistboard.xiangqiBoardThemeVersion', '4');
    storage.setItem('mistboard.xiangqiBoardLayout', 'cell');
    storage.setItem('mistboard.xiangqiBoardLayoutVersion', '1');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
    expect(readStoredXiangqiBoardLayout()).toBe('cell');
    expect(readStoredXiangqiBoardColor()).toBe('traditional');
  });

  it('never overwrites a colour or river text the reader already picked', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'traditional');
    storage.setItem('mistboard.xiangqiBoardColor', 'slate');
    storage.setItem('mistboard.xiangqiRiverText', 'brand');
    expect(readStoredXiangqiBoardColor()).toBe('slate');
    expect(readStoredXiangqiRiverText()).toBe('brand');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
  });

  it('leaves an International browser following the defaults', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'international');
    storage.setItem('mistboard.xiangqiBoardThemeVersion', '4');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
    expect(readStoredXiangqiBoardColor()).toBe('international');
    expect(readStoredXiangqiRiverText()).toBe('off');
    expect(storage.getItem('mistboard.xiangqiBoardColor')).toBeNull();
    expect(storage.getItem('mistboard.xiangqiRiverText')).toBeNull();
  });
});

// The Jungle board theme became the Jungle colour on 2026-10-08. A browser that
// stored it must see the same Jungle board afterwards.
describe('migrating the Jungle board theme', () => {
  it('turns a stored Jungle theme into the Jungle colour, whichever reader runs first', () => {
    for (const first of ['theme', 'color', 'layout'] as const) {
      const storage = installLocalStorage();
      storage.setItem('mistboard.xiangqiBoardTheme', 'jungle');
      storage.setItem('mistboard.xiangqiBoardThemeVersion', '4');
      storage.setItem('mistboard.xiangqiBoardLayout', 'cell');
      storage.setItem('mistboard.xiangqiBoardLayoutVersion', '1');
      // A colour picked before Jungle was hidden under it, so Jungle wins.
      storage.setItem('mistboard.xiangqiBoardColor', 'slate');
      if (first === 'color') readStoredXiangqiBoardColor();
      if (first === 'layout') readStoredXiangqiBoardLayout();
      expect(readStoredXiangqiBoardTheme(), first).toBe('jungle');
      expect(readStoredXiangqiBoardColor(), first).toBe('jungle');
      expect(readStoredXiangqiBoardLayout(), first).toBe('cell');
      expect(storage.getItem('mistboard.xiangqiBoardTheme')).toBe('international');
      expect(storage.getItem('mistboard.xiangqiRiverText')).toBeNull();
    }
  });

  it('puts a Jungle browser on the square grid even if its layout key was lined', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'jungle');
    storage.setItem('mistboard.xiangqiBoardLayout', 'intersection');
    storage.setItem('mistboard.xiangqiBoardLayoutVersion', '1');
    expect(readStoredXiangqiBoardLayout()).toBe('cell');
    expect(readStoredXiangqiBoardTheme()).toBe('jungle');
  });

  it('migrates once: a later colour pick is not overwritten', () => {
    const storage = installLocalStorage();
    storage.setItem('mistboard.xiangqiBoardTheme', 'jungle');
    expect(readStoredXiangqiBoardColor()).toBe('jungle');
    storage.setItem('mistboard.xiangqiBoardColor', 'oak');
    expect(readStoredXiangqiBoardColor()).toBe('oak');
    expect(readStoredXiangqiBoardTheme()).toBe('international');
  });
});
