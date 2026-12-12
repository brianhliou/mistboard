import { CORRESPONDENCE_ELIGIBLE_SPEC_IDS } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openChallengeDialog } from './challenge-dialog.js';
import { setRatedModeEnabled } from './rated-flag.js';
import { setResolvedAdmin } from './signed-in-state.js';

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

  it('renders a directed-challenge modal with variant + day + color selects and the target name', () => {
    openChallengeDialog({ handle: 'alice' });
    const dialog = document.querySelector('dialog[data-challenge-dialog]');
    expect(dialog).not.toBeNull();
    // Variant, days, casual/rated, color — the variant select is hidden when only one spec
    // is eligible but is still in the DOM.
    expect(dialog?.querySelectorAll('select')).toHaveLength(4);
    expect(dialog?.textContent).toContain('alice');
    const variant = dialog?.querySelector<HTMLSelectElement>('select[aria-label="Game"]');
    expect([...variant!.options].map((option) => option.value)).toEqual([
      ...CORRESPONDENCE_ELIGIBLE_SPEC_IDS,
    ]);
    expect(variant?.value).toBe('xiangqi');
  });

  // Rated in its own pool since 2026-12-12, correspondence included.
  it('offers Fanfanqi to non-admin live players and sends it rated when picked', () => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
    setResolvedAdmin(false);
    setRatedModeEnabled(true, true);
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    openChallengeDialog({ handle: 'alice' });
    const dialog = document.querySelector('dialog[data-challenge-dialog]')!;
    const variant = dialog.querySelector<HTMLSelectElement>('select[aria-label="Game"]')!;
    expect([...variant.options].map((option) => option.value)).toContain('ffq-banqi');
    variant.value = 'ffq-banqi';
    variant.dispatchEvent(new Event('change'));
    expect(variant.value).toBe('ffq-banqi');
    const rating = dialog.querySelector<HTMLSelectElement>('select[aria-label="Rating"]')!;
    expect(rating.querySelector<HTMLOptionElement>('option[value="rated"]')?.disabled).toBe(false);
    rating.value = 'rated';
    rating.dispatchEvent(new Event('change'));
    dialog.querySelector<HTMLButtonElement>('.confirm-dialog-confirm')?.click();
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ targetHandle: 'alice', gameSpecId: 'ffq-banqi', rated: true });
  });

  it('posts a directed challenge addressed by target handle on send', () => {
    // Never resolves: the request body is set synchronously at the fetch call, so we
    // can assert it without triggering the navigation-on-success branch.
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    openChallengeDialog({ handle: 'bob' });
    const dialog = document.querySelector('dialog[data-challenge-dialog]');
    const send = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent === 'Send challenge',
    );
    send?.click();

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
    expect(typeof body.daysPerMove).toBe('number');
    expect(['random', 'first', 'second']).toContain(body.preferredColor);
    // Casual by default: no rated field at all.
    expect('rated' in body).toBe(false);
  });

  it.each(['', '   ', ' @ '])('never posts an untargeted seek for handle %j', (handle) => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);

    openChallengeDialog({ handle });
    const dialog = document.querySelector('dialog[data-challenge-dialog]');
    dialog?.querySelector<HTMLButtonElement>('.confirm-dialog-confirm')?.click();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(dialog?.querySelector<HTMLElement>('.challenge-dialog-error')?.hidden).toBe(false);
    expect(dialog?.querySelector<HTMLButtonElement>('.confirm-dialog-confirm')?.disabled).toBe(
      false,
    );
  });

  it('sends rated only when Rated is picked for a variant that can be rated', () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const open = () => {
      openChallengeDialog({ handle: 'kim' });
      const dialog = document.querySelector('dialog[data-challenge-dialog]');
      const rated = dialog?.querySelector<HTMLSelectElement>('select[aria-label="Rating"]');
      return { dialog, rated };
    };

    // Rated correspondence held (the default): the control is absent and the body casual.
    const off = open();
    expect(off.rated?.hidden).toBe(true);
    expect(off.rated?.options[1]?.disabled).toBe(true);
    off.dialog?.remove();
    // Live rated on alone does not bring it back.
    setRatedModeEnabled(true);
    const liveOnly = open();
    expect(liveOnly.rated?.hidden).toBe(true);
    liveOnly.dialog?.remove();

    setRatedModeEnabled(true, true);
    const on = open();
    expect(on.rated?.hidden).toBe(false);
    expect(on.rated?.options[1]?.disabled).toBe(false);
    // Casual until the player picks Rated (decided 2026-11-12).
    expect(on.rated?.value).toBe('casual');
    on.rated!.value = 'rated';
    [...(on.dialog?.querySelectorAll('button') ?? [])]
      .find((b) => b.textContent === 'Send challenge')
      ?.click();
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
      return document.querySelector<HTMLSelectElement>(
        'dialog[data-challenge-dialog] select[aria-label="Rating"]',
      )!;
    };
    const first = open();
    expect(first.value).toBe('casual');
    first.value = 'rated';
    first.dispatchEvent(new Event('change'));
    expect(open().value).toBe('rated');
    const back = open();
    back.value = 'casual';
    back.dispatchEvent(new Event('change'));
    expect(open().value).toBe('casual');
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
