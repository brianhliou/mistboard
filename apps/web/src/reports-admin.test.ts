import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountReportsAdmin } from './reports-admin.js';

type Handler = (init?: RequestInit) => Response | Promise<Response>;

const cheatReport = {
  id: 'report_1',
  reporterHandle: 'alice',
  reason: 'cheat',
  details: 'Perfect moves. <img src=x onerror=alert(1)> https://elsewhere.example/x',
  games: [{ id: 'game-1', variant: 'xiangqi' }],
  status: 'open',
  closedByHandle: null,
  closedAt: null,
  createdAt: '2026-12-10T10:00:00.000Z',
};

const abuseReport = {
  ...cheatReport,
  id: 'report_2',
  reporterHandle: null,
  reason: 'abuse',
  details: 'Insults in chat.',
  games: [],
};

const bob = { playerId: 'user_bob', handle: 'bob', markedAt: null, reports: [cheatReport] };
const carol = {
  playerId: 'user_carol',
  handle: 'carol',
  markedAt: '2026-12-01T00:00:00.000Z',
  reports: [abuseReport],
};

const closedReport = {
  ...abuseReport,
  id: 'report_0',
  reporterHandle: 'alice',
  reportedHandle: 'dave',
  status: 'handled',
  closedByHandle: 'admin',
  closedAt: '2026-12-09T08:30:00.000Z',
};

const totals = (matches: number, samples: number, cp: number | null) => ({
  topMoveMatch: { matches, samples, rate: samples > 0 ? matches / samples : null },
  averageLoss: { totalCp: (cp ?? 0) * samples, samples, cp },
});

const summary = {
  analyzedGames: 3,
  gamesConsidered: 12,
  groups: [
    {
      variant: 'xiangqi',
      timeClass: 'blitz',
      games: 12,
      analyzedGames: 3,
      account: totals(45, 60, 12),
      opponents: totals(0, 0, null),
    },
  ],
};

describe('reports admin page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('tells a non-admin that admin access is required and shows no reports', async () => {
    const { root } = await mount({
      'GET /api/admin/reports?status=open': () => json({ error: 'admin_required' }, 403),
    });
    expect(root.textContent).toContain('Admin access required');
    expect(root.querySelector('.reports-admin-group')).toBeNull();
  });

  it('groups open reports by player with reporter, reason, text and game links', async () => {
    const { root } = await mount({});
    expect(root.textContent).toContain('Open (2)');
    const [first, second] = groups(root);
    expect(first?.querySelector('h3 a')?.getAttribute('href')).toBe('/@/bob');
    expect(first?.textContent).toContain('Cheating · from @alice');
    expect(first?.querySelector('.reports-admin-games a')?.getAttribute('href')).toContain(
      'game-1',
    );
    expect(second?.textContent).toContain('from a deleted account');
    expect(second?.textContent).toContain('already marked for cheating 2026-12-01');
  });

  it('shows what a reporter wrote as plain text', async () => {
    const { root } = await mount({});
    const details = root.querySelector('.reports-admin-details');
    expect(details?.textContent).toBe(cheatReport.details);
    expect(details?.childElementCount).toBe(0);
  });

  it('puts engine figures with sample sizes beside a cheating report only', async () => {
    const { root, fetchMock } = await mount({});
    const [first, second] = groups(root);
    const engine = first?.querySelector('.reports-admin-engine');
    expect(engine?.textContent).toContain('3 of 12 games read have a stored analysis');
    const rows = [...(engine?.querySelectorAll('tbody tr') ?? [])].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ['Player', '75% (45 of 60 moves)', '0.12 pawns (60 moves)'],
      ['Opponents', 'no moves counted', 'no moves counted'],
    ]);
    expect(second?.querySelector('.reports-admin-engine')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/fair-play/'))).toHaveLength(1);
  });

  it('keeps the reports readable while the engine figures are slow or failing', async () => {
    let fail: (response: Response) => void = () => {};
    const { root } = await mount({
      'GET /api/admin/fair-play/accounts/user_bob/summary': () =>
        new Promise((resolve) => {
          fail = resolve;
        }),
    });
    expect(root.textContent).toContain('Loading engine figures');
    expect(root.querySelector('.reports-admin-details')?.textContent).toBe(cheatReport.details);
    fail(json({ error: 'boom' }, 500));
    await settle();
    expect(root.textContent).toContain('The engine figures could not be loaded.');
    expect(root.querySelector('.reports-admin-details')?.textContent).toBe(cheatReport.details);
  });

  it.each([
    ['Dismiss', 'dismissed'],
    ['Handled', 'handled'],
  ])('%s closes the reports on screen and reloads', async (label, outcome) => {
    const { root, sent, fetchMock } = await mount({
      'POST /api/admin/reports/user_bob/close': () => json({ closed: 1 }),
    });
    await press(groups(root)[0], label);
    expect(sent).toEqual([
      ['/api/admin/reports/user_bob/close', { outcome, reportIds: ['report_1'] }],
    ]);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('status=open'))).toHaveLength(2);
    expect(root.textContent).toContain('1 report about @bob closed.');
  });

  it('says when another admin closed the reports first', async () => {
    const { root } = await mount({
      'POST /api/admin/reports/user_bob/close': () => json({ error: 'reports_not_open' }, 409),
    });
    await press(groups(root)[0], 'Dismiss');
    expect(groups(root)[0]?.textContent).toContain('These reports were already closed.');
  });

  it('marks only on a second press that states the refunds', async () => {
    const { root, sent } = await mount({
      'GET /api/admin/reports/user_bob/mark': () => json({ alreadyMarked: false, refunds: 7 }),
      'POST /api/admin/reports/user_bob/mark': () =>
        json({ closed: 1, refunds: 7, alreadyMarked: false }),
    });
    await press(groups(root)[0], 'Mark for cheating');
    expect(sent).toEqual([]);
    expect(groups(root)[0]?.textContent).toContain('makes 7 rating refunds to opponents');

    await press(groups(root)[0], 'Confirm mark');
    expect(sent).toEqual([
      ['/api/admin/reports/user_bob/mark', { reportIds: ['report_1'], expectedRefunds: 7 }],
    ]);
    expect(root.textContent).toContain('closed as marked for cheating, 7 rating refunds made.');
  });

  it('goes back from the confirmation without marking', async () => {
    const { root, sent } = await mount({
      'GET /api/admin/reports/user_bob/mark': () => json({ alreadyMarked: false, refunds: 1 }),
    });
    await press(groups(root)[0], 'Mark for cheating');
    await press(groups(root)[0], 'Back');
    expect(sent).toEqual([]);
    expect(buttons(groups(root)[0])).toEqual(['Dismiss', 'Handled', 'Mark for cheating']);
  });

  it('asks again when the number of refunds changed before the second press', async () => {
    let answers = 0;
    const { root, sent } = await mount({
      'GET /api/admin/reports/user_bob/mark': () => json({ alreadyMarked: false, refunds: 7 }),
      'POST /api/admin/reports/user_bob/mark': () =>
        answers++ === 0
          ? json({ error: 'refunds_changed', refunds: 8 }, 409)
          : json({ closed: 1, refunds: 8, alreadyMarked: false }),
    });
    await press(groups(root)[0], 'Mark for cheating');
    await press(groups(root)[0], 'Confirm mark');
    expect(groups(root)[0]?.textContent).toContain('The number of refunds changed.');
    expect(groups(root)[0]?.textContent).toContain('makes 8 rating refunds');
    await press(groups(root)[0], 'Confirm mark');
    expect(sent.at(-1)?.[1]).toEqual({ reportIds: ['report_1'], expectedRefunds: 8 });
    expect(root.textContent).toContain('8 rating refunds made.');
  });

  it('says a mark changes nothing more for a player already marked', async () => {
    const { root } = await mount({
      'GET /api/admin/reports/user_carol/mark': () => json({ alreadyMarked: true, refunds: 0 }),
    });
    await press(groups(root)[1], 'Mark for cheating');
    expect(groups(root)[1]?.textContent).toContain('@carol is already marked.');
    expect(buttons(groups(root)[1])).toEqual(['Close as marked', 'Back']);
  });

  it('lists closed reports with outcome, reviewer and time', async () => {
    const { root } = await mount({});
    expect(root.textContent).toContain('Closed (1)');
    expect(root.querySelector('.reports-admin-history summary')?.textContent).toBe(
      'Handled · @dave · Insults or harassment · 2026-12-09 08:30 UTC by @admin',
    );
  });
});

async function mount(overrides: Record<string, Handler>) {
  const handlers: Record<string, Handler> = {
    'GET /api/admin/reports?status=open': () => json({ total: 2, players: [bob, carol] }),
    'GET /api/admin/reports?status=closed': () => json({ total: 1, reports: [closedReport] }),
    'GET /api/admin/fair-play/accounts/user_bob/summary': () => json(summary),
    ...overrides,
  };
  const sent: [string, unknown][] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.body) sent.push([url, JSON.parse(String(init.body))]);
    const handler = handlers[`${init?.method ?? 'GET'} ${url}`];
    return handler ? handler(init) : json({}, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const root = document.createElement('div');
  document.body.append(root);
  await mountReportsAdmin(root);
  await settle();
  return { root, sent, fetchMock };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function groups(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('.reports-admin-group')];
}

function buttons(group: HTMLElement | undefined): (string | null)[] {
  return [...(group?.querySelectorAll('button') ?? [])].map((button) => button.textContent);
}

async function press(group: HTMLElement | undefined, label: string): Promise<void> {
  const button = [...(group?.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent === label,
  );
  if (!button) throw new Error(`missing button ${label}`);
  button.click();
  await settle();
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}
