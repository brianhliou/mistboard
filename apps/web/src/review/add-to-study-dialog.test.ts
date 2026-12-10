import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openAddToStudyDialog } from './add-to-study-dialog.js';
import type { OwnStudy, StudyExportResult } from './study-export.js';

const study = (id: string, variant: string, chapterCount = 1, name = id): OwnStudy => ({
  id,
  name,
  variant,
  chapterCount,
});

function stubMine(status: number, studies: OwnStudy[] = []): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ studies }, { status })),
  );
}

async function open(save: (id: string | null) => Promise<StudyExportResult>) {
  const opened = vi.fn();
  const dialog = openAddToStudyDialog({ variant: 'banqi', save, open: opened });
  await flush();
  return { dialog, opened };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const rows = (dialog: HTMLElement) => [
  ...dialog.querySelectorAll<HTMLButtonElement>('.add-to-study__row'),
];
const names = (dialog: HTMLElement) =>
  rows(dialog)
    .filter((row) => !row.hidden)
    .map((row) => row.querySelector('.add-to-study__name')!.textContent);

describe('openAddToStudyDialog', () => {
  beforeEach(() => {
    document.body.replaceChildren();
    const proto = window.HTMLDialogElement.prototype;
    if (typeof proto.showModal !== 'function')
      proto.showModal = function showModal(this: HTMLDialogElement) {
        this.open = true;
      };
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists a new study, then only the studies that hold this variant', async () => {
    stubMine(200, [
      study('Traps', 'banqi', 3),
      study('Openings', 'xiangqi'),
      study('One', 'banqi'),
    ]);
    const { dialog } = await open(async () => ({ ok: false, reason: 'failed' }));
    expect(names(dialog)).toEqual(['New study', 'Traps', 'One']);
    expect(dialog.textContent).toContain('3 Chapters');
    expect(dialog.textContent).toContain('only your studies of this one');
  });

  it('says nothing about other variants when none were left out', async () => {
    stubMine(200, [study('Traps', 'banqi')]);
    const { dialog } = await open(async () => ({ ok: false, reason: 'failed' }));
    expect(dialog.textContent).not.toContain('only your studies of this one');
  });

  it('saves into the picked study and opens the chapter', async () => {
    stubMine(200, [study('s1', 'banqi')]);
    const save = vi.fn(async () => ({ ok: true, id: 's1', chapterId: 'c2' }) as const);
    const { dialog, opened } = await open(save);
    rows(dialog)[1]!.click();
    rows(dialog)[1]!.click();
    await flush();
    expect(save.mock.calls).toEqual([['s1']]);
    expect(opened).toHaveBeenCalledWith({ ok: true, id: 's1', chapterId: 'c2' });
  });

  it('keeps the rows usable after a failed save', async () => {
    stubMine(200, [study('s1', 'banqi')]);
    const { dialog, opened } = await open(async () => ({ ok: false, reason: 'failed' }));
    rows(dialog)[0]!.click();
    expect(rows(dialog).every((row) => row.disabled)).toBe(true);
    await flush();
    expect(dialog.querySelector('.add-to-study__message')!.textContent).toContain('Could not save');
    expect(rows(dialog).some((row) => row.disabled)).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });

  it('sends a signed-out reader to sign in, with nothing to press that would fail', async () => {
    stubMine(401);
    const { dialog } = await open(async () => ({ ok: false, reason: 'unauthenticated' }));
    expect(rows(dialog)).toHaveLength(0);
    expect(dialog.querySelector('.add-to-study__sign-in')!.getAttribute('href')).toContain(
      'tab=login',
    );
  });

  it('still offers a new study when the list does not load', async () => {
    stubMine(500);
    const { dialog } = await open(async () => ({ ok: false, reason: 'failed' }));
    expect(names(dialog)).toEqual(['New study']);
    expect(dialog.textContent).toContain('Could not load your studies');
  });

  it('filters a long list by name', async () => {
    stubMine(
      200,
      Array.from({ length: 9 }, (_, i) => study(`s${i}`, 'banqi', 1, `Study ${i}`)),
    );
    const { dialog } = await open(async () => ({ ok: false, reason: 'failed' }));
    const filter = dialog.querySelector<HTMLInputElement>('.add-to-study__filter')!;
    filter.value = 'study 7';
    filter.dispatchEvent(new Event('input'));
    expect(names(dialog)).toEqual(['New study', 'Study 7']);
  });

  it('says so when no study matches the filter, and takes it back', async () => {
    stubMine(
      200,
      Array.from({ length: 9 }, (_, i) => study(`s${i}`, 'banqi', 1, `Study ${i}`)),
    );
    const { dialog } = await open(async () => ({ ok: false, reason: 'failed' }));
    const filter = dialog.querySelector<HTMLInputElement>('.add-to-study__filter')!;
    const list = dialog.querySelector<HTMLElement>('.add-to-study__list')!;
    const search = (value: string) => {
      filter.value = value;
      filter.dispatchEvent(new Event('input'));
    };
    search('zzz');
    expect(list.hidden).toBe(true);
    expect(dialog.textContent).toContain('No studies match \u201czzz\u201d.');
    search('study 7');
    expect(list.hidden).toBe(false);
    expect(dialog.textContent).not.toContain('No studies match');
  });
});
