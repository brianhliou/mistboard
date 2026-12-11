import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountReportPlayer } from './report-player.js';

type Answer = { status?: number; body: unknown };

describe('report player page', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/report?username=bob');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
  });

  it('asks a signed-out visitor to sign in and shows no form', async () => {
    const { root } = await mount({ target: { status: 401, body: { error: 'not_signed_in' } } });
    expect(root.textContent).toContain('Sign in to report a player');
    expect(root.querySelector('form.report-player-form')).toBeNull();
  });

  it.each([
    ['username_required', 400, 'No player was chosen.'],
    ['self_report', 400, 'You cannot report yourself.'],
    ['player_not_found', 404, 'There is no player account with this name.'],
    ['something_new', 500, 'This page could not be loaded.'],
  ])('explains %s instead of showing the form', async (error, status, text) => {
    const { root } = await mount({ target: { status, body: { error } } });
    expect(root.textContent).toContain(text);
    expect(root.querySelector('form.report-player-form')).toBeNull();
  });

  it('asks about nobody when the address has no username', async () => {
    window.history.replaceState(null, '', '/report');
    const { fetchMock } = await mount({
      target: { status: 400, body: { error: 'username_required' } },
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/reports/target?username=');
  });

  it('shows the player, the six reasons, Cancel and Send', async () => {
    const { root } = await mount({});
    expect(root.querySelector('.report-player-field a')?.textContent).toBe('@bob');
    const reason = control<HTMLSelectElement>(root, 'reason');
    expect([...reason.options].map((option) => option.value)).toEqual([
      '',
      'cheat',
      'stall',
      'boost',
      'abuse',
      'username',
      'other',
    ]);
    expect(control<HTMLTextAreaElement>(root, 'details').maxLength).toBe(3000);
    const actions = [...root.querySelectorAll('.report-player-actions > *')];
    expect(actions.map((action) => action.textContent)).toEqual(['Cancel', 'Send']);
    expect(actions[0]?.getAttribute('href')).toBe('/@/bob');
  });

  it('gives every reason its own help line', async () => {
    const { root } = await mount({});
    const reason = control<HTMLSelectElement>(root, 'reason');
    const lines = [...reason.options].map((option) => {
      reason.value = option.value;
      reason.dispatchEvent(new Event('change'));
      return root.querySelector('.report-player-help')?.textContent ?? '';
    });
    expect(new Set(lines).size).toBe(7);
    // The three reasons the server wants a game link for say so up front.
    for (const index of [1, 2, 3]) expect(lines[index]).toContain('at least one finished game');
  });

  it('sends nothing until a reason is chosen and the text is long enough', async () => {
    const { root, fetchMock } = await mount({});
    submit(root, '', 'They used an engine.');
    expect(statusText(root)).toBe('Choose a reason.');
    submit(root, 'abuse', ' hey ');
    expect(statusText(root)).toBe('Write at least 5 characters.');
    expect(posts(fetchMock)).toEqual([]);
  });

  it.each([
    ['game_link_required', 400, 'Add a link to at least one finished Mistboard game'],
    ['game_link_not_found', 400, 'did not play in the linked games'],
    ['already_reported', 409, 'You already sent a report about this player for this reason.'],
    ['daily_limit', 429, 'You can send 10 reports in 24 hours.'],
    ['something_new', 500, 'The report could not be sent.'],
  ])('says why the server refused: %s', async (error, status, text) => {
    const { root } = await mount({ report: { status, body: { error } } });
    submit(root, 'cheat', 'They used an engine.');
    await settle();
    expect(statusText(root)).toContain(text);
    // The text is still there to correct and send again.
    expect(control<HTMLTextAreaElement>(root, 'details').value).toBe('They used an engine.');
    expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  });

  it('sends the report, thanks the reporter and offers Block', async () => {
    const { root, fetchMock } = await mount({});
    submit(root, 'abuse', '  Insults in chat.  ');
    await settle();
    expect(posts(fetchMock)).toEqual([
      ['/api/reports', { username: 'bob', reason: 'abuse', details: 'Insults in chat.' }],
    ]);
    expect(root.querySelector('form.report-player-form')).toBeNull();
    expect(root.textContent).toContain('Thank you for your report');
    expect(root.textContent).toContain('We will review your report about @bob.');

    blockButton(root)?.click();
    await settle();
    expect(posts(fetchMock).at(-1)?.[0]).toBe('/api/users/bob/block');
    expect(root.textContent).toContain('You blocked @bob.');
    expect(blockButton(root)).toBeUndefined();
  });

  it('keeps Block on offer when blocking fails', async () => {
    const { root } = await mount({ block: { status: 500, body: {} } });
    submit(root, 'abuse', 'Insults in chat.');
    await settle();
    blockButton(root)?.click();
    await settle();
    expect(root.textContent).toContain('The player could not be blocked.');
    expect(blockButton(root)?.disabled).toBe(false);
  });

  it('offers no Block button when the player is already blocked', async () => {
    const { root } = await mount({
      target: { body: { player: { handle: 'bob' }, blocked: true } },
    });
    submit(root, 'abuse', 'Insults in chat.');
    await settle();
    expect(root.textContent).toContain('Thank you for your report');
    expect(blockButton(root)).toBeUndefined();
  });
});

async function mount(answers: { target?: Answer; report?: Answer; block?: Answer }) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith('/api/reports/target')) {
      return json(answers.target ?? { body: { player: { handle: 'bob' }, blocked: false } });
    }
    if (url === '/api/reports') return json(answers.report ?? { body: { ok: true } });
    if (url === '/api/users/bob/block') return json(answers.block ?? { body: {} });
    return json({ status: 404, body: {} });
  });
  vi.stubGlobal('fetch', fetchMock);
  const root = document.createElement('div');
  document.body.append(root);
  await mountReportPlayer(root);
  return { root, fetchMock };
}

function json({ status = 200, body }: Answer): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function posts(fetchMock: { mock: { calls: [string, RequestInit?][] } }): [string, unknown][] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([url, init]) => [url, init?.body ? JSON.parse(String(init.body)) : null]);
}

function control<T extends HTMLElement>(root: HTMLElement, name: string): T {
  const element = root.querySelector<T>(`[name="${name}"]`);
  if (!element) throw new Error(`missing ${name}`);
  return element;
}

function submit(root: HTMLElement, reason: string, details: string): void {
  control<HTMLSelectElement>(root, 'reason').value = reason;
  control<HTMLTextAreaElement>(root, 'details').value = details;
  root
    .querySelector('form.report-player-form')
    ?.dispatchEvent(new Event('submit', { cancelable: true }));
}

function statusText(root: HTMLElement): string | null | undefined {
  return root.querySelector('.report-player-status')?.textContent;
}

function blockButton(root: HTMLElement): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('main button')].find(
    (button) => button.textContent === 'Block',
  );
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}
