import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPlayHostSlot } from './play-host-button.js';
import { forgetHostOffer } from './play-host-offer.js';
import { openPlayHost } from './play-host-open.js';

vi.mock('./after-first-paint.js', () => ({ afterFirstPaint: (run: () => void) => run() }));
vi.mock('./play-host-open.js', () => ({ openPlayHost: vi.fn(async () => {}) }));

const OFFER = {
  enabled: true,
  host: { handle: 'host-account', displayName: 'Lin Chen' },
  daysPerMove: 3,
  gameSpecIds: ['xiangqi'],
  limits: { total: 30 },
  signedIn: false,
};
function answer(body: unknown, status = 200): void {
  forgetHostOffer();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body, { status })),
  );
}
async function mount(): Promise<HTMLElement> {
  const slot = buildPlayHostSlot({ locale: 'en' });
  document.body.append(slot);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  return slot;
}

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.mocked(openPlayHost).mockClear();
});

describe('the Play Brian button', () => {
  it('names the host the server names and opens his window', async () => {
    answer(OFFER);
    const slot = await mount();
    expect(slot.hidden).toBe(false);
    expect(slot.querySelector('.play-host-button-title')?.textContent).toBe('Play Lin Chen');
    slot.querySelector('button')!.click();
    expect(openPlayHost).toHaveBeenCalledWith(expect.objectContaining({ from: 'home-button' }));
  });

  it('is greyed out for the host, and drawn that way at once on the next visit', async () => {
    answer({ ...OFFER, isHost: true });
    const slot = await mount();
    expect(slot.hidden).toBe(false);
    const button = slot.querySelector('button')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Play Lin ChenGreyed out only for you.');
    button.click();
    expect(openPlayHost).not.toHaveBeenCalled();
    slot.remove();
    const again = buildPlayHostSlot({ locale: 'en' });
    expect(again.querySelector('button')?.disabled).toBe(true);
  });

  it('comes on when the host signs out', async () => {
    answer({ ...OFFER, isHost: true });
    (await mount()).remove();
    answer(OFFER);
    const slot = await mount();
    expect(slot.querySelector('button')?.disabled).toBe(false);
  });

  it('is not there when the offer is off', async () => {
    answer({ error: 'host_disabled' }, 404);
    const slot = await mount();
    expect(slot.hidden).toBe(true);
    expect(slot.querySelector('button')).toBeNull();
  });

  it('is drawn at once on the next visit, and leaves when the offer has gone', async () => {
    answer(OFFER);
    (await mount()).remove();
    answer({ error: 'host_disabled' }, 404);
    const slot = buildPlayHostSlot({ locale: 'en' });
    document.body.append(slot);
    expect(slot.querySelector('button')).not.toBeNull();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(slot.hidden).toBe(true);
  });

  it('is outlined and still, so Play a game stays the main button', () => {
    const css = readFileSync('src/play-host-button.css', 'utf8');
    expect(css).not.toMatch(/animation|@keyframes/);
    expect(css).toMatch(/box-shadow: inset 0 0 0/);
  });
});
