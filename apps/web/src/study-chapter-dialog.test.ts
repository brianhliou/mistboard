import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import type { Locale } from './i18n/locale.js';
import { openChapterDialog } from './study-chapter-dialog.js';

// The New chapter dialog is where a reader on the Chinese site starts writing a
// study. Its tab strip and hints were English literals, so a zh-Hant reader
// saw "Empty / Position / Game / PGN" and English instructions under each.

function useLocale(locale: Locale): void {
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key === 'mistboard.locale' ? locale : null),
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  });
}

function open(): HTMLDialogElement {
  openChapterDialog({
    defaultName: 'Chapter 2',
    composable: true,
    importable: true,
    normalizeFen: (raw) => ({ ok: true, fen: raw }),
    createChapter: async () => null,
  });
  const dialog = document.querySelector<HTMLDialogElement>('dialog[data-add-chapter]');
  if (!dialog) throw new Error('dialog was not mounted');
  return dialog;
}

const tabLabels = (dialog: HTMLElement): string[] =>
  [...dialog.querySelectorAll('.study-chapter-dialog__tab')].map((tab) => tab.textContent ?? '');

describe('openChapterDialog copy', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    // happy-dom implements <dialog> without the top layer; stub only what is missing.
    const proto = window.HTMLDialogElement?.prototype as
      | (HTMLDialogElement & { showModal?: () => void })
      | undefined;
    if (proto && typeof proto.showModal !== 'function') {
      proto.showModal = function showModal(this: HTMLDialogElement) {
        this.open = true;
      };
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('renders the tabs and hints in zh-Hant with no English label left', async () => {
    useLocale('zh-Hant');
    await ensureLocaleCatalog('zh-Hant');
    const dialog = open();
    const labels = tabLabels(dialog);
    expect(labels).toEqual(['空白', '局面', '對局', 'PGN']);
    for (const english of ['Empty', 'Position', 'Game']) expect(labels).not.toContain(english);
    const text = dialog.textContent ?? '';
    expect(text).toContain(t('study.chapterEmptyHint', {}, 'zh-Hant'));
    expect(text).toContain(t('study.chapterFenHint', {}, 'zh-Hant'));
    expect(text).toContain(t('study.chapterGameHint', {}, 'zh-Hant'));
    expect(text).toContain(t('study.chapterPgnHint', {}, 'zh-Hant'));
    expect(text).toContain(t('study.chapterChooseFile', {}, 'zh-Hant'));
    // No English sentence survives anywhere in the dialog's own copy.
    expect(text).not.toMatch(/\b(Starts|Paste|Coordinates|Choose|Import)\b/);
  });

  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)(
    'translates every tab label and hint in %s',
    async (locale: Locale) => {
      useLocale(locale);
      await ensureLocaleCatalog(locale);
      const dialog = open();
      expect(tabLabels(dialog)).toEqual([
        t('study.chapterTabEmpty', {}, locale),
        t('study.chapterTabPosition', {}, locale),
        t('study.chapterTabGame', {}, locale),
        t('study.chapterTabPgn', {}, locale),
      ]);
      const hints = [...dialog.querySelectorAll('.study-chapter-dialog__hint')].map(
        (hint) => hint.textContent,
      );
      expect(hints).toEqual([
        t('study.chapterEmptyHint', {}, locale),
        t('study.chapterFenHint', {}, locale),
        t('study.chapterGameHint', {}, locale),
        t('study.chapterPgnHint', {}, locale),
      ]);
    },
  );
});
