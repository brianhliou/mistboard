import { afterEach, describe, expect, it, vi } from 'vitest';
import { openChallengeSentDialog, type SentChallenge } from './challenge-sent.js';

// The sent confirmation: what a sender sees in place of the /challenge page
// after a challenge goes out from a profile.

const SENT: SentChallenge = {
  id: 'seek_abc',
  gameSpecId: 'xiangqi',
  daysPerMove: 3,
  preferredColor: 'second',
  rated: false,
  targetHandle: 'bob',
  targetName: 'Bob',
};

function stubFetch(
  read: Record<string, unknown> | null = null,
  withdraw: { status: number } = { status: 200 },
) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response('{}', { status: withdraw.status });
    if (!read) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(read), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function open(): HTMLDialogElement {
  openChallengeSentDialog(SENT, 'en');
  const dialog = document.querySelector<HTMLDialogElement>('dialog[data-challenge-sent]');
  if (!dialog) throw new Error('no dialog');
  return dialog;
}

function button(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === text,
  );
}

describe('challenge sent confirmation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const dialog of document.querySelectorAll('dialog')) dialog.remove();
    Reflect.deleteProperty(navigator, 'share');
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('names the player and the terms, in the shared setup dialog frame, with no link field showing', () => {
    stubFetch();
    const dialog = open();
    expect(dialog.classList.contains('correspondence-dialog--setup')).toBe(true);
    expect(dialog.querySelector('h2.landing-setup-title')?.textContent).toBe(
      'Challenge sent to @bob',
    );
    const terms = dialog.querySelector('.challenge-subhead')?.textContent ?? '';
    expect(terms).toContain('Xiangqi');
    expect(terms).toContain('3 days');
    expect(terms).toContain('Casual');
    expect(dialog.querySelector('.challenge-sent-board')).not.toBeNull();
    const field = dialog.querySelector<HTMLInputElement>('.challenge-share-link');
    expect(field?.hidden).toBe(true);
    // One accent button: Copy link. Done and Withdraw are quiet.
    expect([...dialog.querySelectorAll('.landing-setup-start')].map((b) => b.textContent)).toEqual([
      'Copy link',
    ]);
    expect(button(dialog, 'Done')).toBeDefined();
    expect(button(dialog, 'Withdraw challenge')).toBeDefined();
  });

  it('offers Share only where the browser has a share sheet', () => {
    stubFetch();
    expect(button(open(), 'Share')).toBeUndefined();
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn() });
    expect(button(open(), 'Share')).toBeDefined();
  });

  it('copies the tagged challenge link and says so', async () => {
    stubFetch();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const dialog = open();
    const copy = button(dialog, 'Copy link');
    copy?.click();
    await vi.waitFor(() => expect(copy?.textContent).toBe('Copied'));
    const link = String((writeText.mock.calls[0] as unknown[] | undefined)?.[0]);
    expect(link).toContain('/challenge/seek_abc');
    expect(link).toContain('utm_campaign');
  });

  it('shows the link to copy by hand when the browser refuses the clipboard', async () => {
    stubFetch();
    const writeText = vi.fn(async () => {
      throw new DOMException('denied', 'NotAllowedError');
    });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const dialog = open();
    button(dialog, 'Copy link')?.click();
    const field = dialog.querySelector<HTMLInputElement>('.challenge-share-link');
    await vi.waitFor(() => expect(field?.hidden).toBe(false));
    expect(field?.value).toContain('/challenge/seek_abc');
  });

  it('says whether the player was emailed, from the creator read of the challenge', async () => {
    stubFetch({ ...SENT, isMine: true, visibility: 'private', targetEmailed: true });
    const dialog = open();
    await vi.waitFor(() =>
      expect(dialog.querySelector('.challenge-target-status')?.textContent).toBe('We emailed @bob'),
    );
  });

  it('withdraws in place and leaves only Done', async () => {
    const fetchMock = stubFetch();
    const dialog = open();
    button(dialog, 'Withdraw challenge')?.click();
    await vi.waitFor(() =>
      expect(dialog.querySelector('h2')?.textContent).toBe('Challenge withdrawn'),
    );
    expect(fetchMock).toHaveBeenCalledWith('/api/correspondence/seeks/seek_abc', {
      method: 'DELETE',
    });
    expect(dialog.textContent).toContain('@bob can no longer accept it.');
    expect(button(dialog, 'Copy link')).toBeUndefined();
    expect(button(dialog, 'Withdraw challenge')).toBeUndefined();
    expect(button(dialog, 'Done')).toBeDefined();
  });

  it('keeps the challenge and says so when the withdraw fails', async () => {
    stubFetch(null, { status: 500 });
    const dialog = open();
    const withdraw = button(dialog, 'Withdraw challenge');
    withdraw?.click();
    await vi.waitFor(() =>
      expect(dialog.querySelector('.correspondence-form-status')?.textContent).toBe(
        'Could not cancel. Try again.',
      ),
    );
    expect(withdraw?.disabled).toBe(false);
    expect(dialog.querySelector('h2')?.textContent).toBe('Challenge sent to @bob');
  });

  it('closes on Done', () => {
    stubFetch();
    const dialog = open();
    button(dialog, 'Done')?.click();
    expect(document.querySelector('dialog[data-challenge-sent]')).toBeNull();
  });
});
