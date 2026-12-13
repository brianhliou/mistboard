import { CORRESPONDENCE_ELIGIBLE_SPEC_IDS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openChallengeDialog } from './challenge-dialog.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedAdmin } from './signed-in-state.js';

// The challenge dialog is the shared setup dialog (setup-dialog.ts): the
// variant tiles (and the phone's native select under one row), then the days,
// the side and Casual or Rated as option groups, and one Send button.
const dialogEl = (): HTMLDialogElement | null =>
  document.querySelector<HTMLDialogElement>('dialog[data-challenge-dialog]');
const variantSelect = (dialog: Element): HTMLSelectElement =>
  dialog.querySelector<HTMLSelectElement>('select.correspondence-seek-variant-select')!;
const ratingRow = (dialog: Element): HTMLElement =>
  dialog.querySelector<HTMLElement>('[data-setup-section="gameType"]')!;
const ratingOption = (dialog: Element, value: 'casual' | 'rated'): HTMLButtonElement =>
  ratingRow(dialog).querySelector<HTMLButtonElement>(`button[data-value="${value}"]`)!;
const pickedRating = (dialog: Element): string | undefined =>
  ratingRow(dialog).querySelector<HTMLButtonElement>('button[aria-checked="true"]')?.dataset.value;
const send = (dialog: Element): HTMLButtonElement =>
  dialog.querySelector<HTMLButtonElement>('.landing-setup-start')!;

describe('openChallengeDialog', () => {
  // Casual/Rated is remembered in browser storage; start each test from no pick.
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  });
  afterEach(() => {
    for (const d of document.querySelectorAll('dialog[data-challenge-dialog]')) d.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setRatedModeEnabled(false);
    setResolvedAdmin(undefined);
    vi.unstubAllEnvs();
  });

  it('renders the shared setup dialog with the variant tiles, the rows and the target name', () => {
    openChallengeDialog({ handle: 'alice' });
    const dialog = dialogEl();
    expect(dialog).not.toBeNull();
    // The same frame and panel as Post a seek and Play the host.
    expect(dialog?.classList.contains('correspondence-dialog--setup')).toBe(true);
    expect(
      dialog?.querySelector('.landing-setup-dialog--open h2.landing-setup-title')?.textContent,
    ).toContain('alice');
    const rows = [...dialog!.querySelectorAll<HTMLElement>('[data-setup-section]')].map(
      (row) => row.dataset.setupSection,
    );
    expect(rows).toEqual(['variant', 'time', 'side', 'gameType']);
    // The variant grid's tiles and the phone select list the same variants.
    const select = variantSelect(dialog!);
    expect([...select.options].map((option) => option.value).sort()).toEqual(
      [...CORRESPONDENCE_ELIGIBLE_SPEC_IDS].sort(),
    );
    expect(
      dialog!.querySelectorAll(
        '.landing-variant-grid [role="radio"], .landing-variant-grid button',
      ),
    ).not.toHaveLength(0);
    expect(select.value).toBe('xiangqi');
    // One accent button and a quiet Cancel, which closes the dialog.
    expect(send(dialog!).textContent).toBe('Send challenge');
    const cancel = dialog!.querySelector<HTMLButtonElement>('.setup-dialog-cancel')!;
    expect(cancel.hidden).toBe(false);
    cancel.click();
    expect(dialogEl()).toBeNull();
  });

  // Rated in its own pool since 2026-12-12, correspondence included.
  it('offers Fanfanqi to non-admin live players and sends it rated when picked', () => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    setResolvedAdmin(false);
    setRatedModeEnabled(true, true);
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    openChallengeDialog({ handle: 'alice' });
    const dialog = dialogEl()!;
    const variant = variantSelect(dialog);
    expect([...variant.options].map((option) => option.value)).toContain('ffq-banqi');
    variant.value = 'ffq-banqi';
    variant.dispatchEvent(new Event('change'));
    expect(variant.value).toBe('ffq-banqi');
    expect(ratingOption(dialog, 'rated').disabled).toBe(false);
    ratingOption(dialog, 'rated').click();
    send(dialog).click();
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ targetHandle: 'alice', gameSpecId: 'ffq-banqi', rated: true });
  });

  it('posts a directed challenge addressed by target handle on send', () => {
    // Never resolves: the request body is set synchronously at the fetch call.
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    openChallengeDialog({ handle: 'bob' });
    const dialog = dialogEl()!;
    // A tap on a tile and an option group picks what is sent.
    dialog
      .querySelector<HTMLButtonElement>('[data-setup-section="side"] button[data-value="first"]')
      ?.click();
    dialog
      .querySelector<HTMLButtonElement>('[data-setup-section="time"] button[data-value="7"]')
      ?.click();
    send(dialog).click();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/correspondence/seeks');
    const body = JSON.parse(init.body as string) as {
      targetHandle: string;
      gameSpecId: string;
      daysPerMove: number;
      preferredColor: string;
    };
    expect(body.targetHandle).toBe('bob');
    // The canonical first correspondence variant is the default.
    expect(body.gameSpecId).toBe('xiangqi');
    expect(body.daysPerMove).toBe(7);
    expect(body.preferredColor).toBe('first');
    // Casual by default: no rated field at all.
    expect('rated' in body).toBe(false);
  });

  it.each(['', '   ', ' @ '])('never posts an untargeted seek for handle %j', (handle) => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    openChallengeDialog({ handle });
    const dialog = dialogEl()!;
    send(dialog).click();

    expect(fetchMock).not.toHaveBeenCalled();
    const status = dialog.querySelector<HTMLElement>('.correspondence-form-status')!;
    expect(status.hidden).toBe(false);
    expect(status.classList.contains('is-error')).toBe(true);
    expect(send(dialog).disabled).toBe(false);
  });

  it('sends rated only when Rated is picked for a variant that can be rated', () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const open = () => {
      for (const d of document.querySelectorAll('dialog[data-challenge-dialog]')) d.remove();
      openChallengeDialog({ handle: 'kim' });
      return dialogEl()!;
    };

    // Rated correspondence held (the default): the row is absent and the body casual.
    const off = open();
    expect(ratingRow(off).hidden).toBe(true);
    expect(ratingOption(off, 'rated').disabled).toBe(true);
    // Live rated on alone does not bring it back.
    setRatedModeEnabled(true);
    expect(ratingRow(open()).hidden).toBe(true);

    setRatedModeEnabled(true, true);
    const on = open();
    expect(ratingRow(on).hidden).toBe(false);
    expect(ratingOption(on, 'rated').disabled).toBe(false);
    // Casual until the player picks Rated (decided 2026-11-12).
    expect(pickedRating(on)).toBe('casual');
    ratingOption(on, 'rated').click();
    send(on).click();
    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as { rated?: boolean };
    expect(body.rated).toBe(true);
  });

  it('opens on the last Casual/Rated pick, shared with the Start a game form', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    setRatedModeEnabled(true, true);
    const open = () => {
      for (const d of document.querySelectorAll('dialog[data-challenge-dialog]')) d.remove();
      openChallengeDialog({ handle: 'kim' });
      return dialogEl()!;
    };
    const first = open();
    expect(pickedRating(first)).toBe('casual');
    ratingOption(first, 'rated').click();
    expect(pickedRating(open())).toBe('rated');
    ratingOption(dialogEl()!, 'casual').click();
    expect(pickedRating(open())).toBe('casual');
  });
});

// The test DOM has no browser storage; give each test an empty one.
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}
