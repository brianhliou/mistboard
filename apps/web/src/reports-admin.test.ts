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

const totals = (matches: number, samples: number, points: number | null) => ({
  topMoveMatch: { matches, samples, rate: samples > 0 ? matches / samples : null },
  averageLoss: { total: (points ?? 0) * samples, samples, points },
});

const timed = (samples: number, enoughData: boolean, easy = 0) => ({
  samples,
  enoughData,
  averageMs: 6240,
  middleHalfMs: { low: 5800, high: 6600 },
  easy: { samples: easy, medianMs: 6000 },
  other: { samples: samples - easy, medianMs: 6100 },
  enoughEasy: easy >= 20,
});

const noRange = { topMoveMatch: null, averageLoss: null };

const summary = {
  analyzedGames: 7,
  gamesConsidered: 13,
  minimum: { games: 5, checked: 100, gameChecked: 20 },
  groups: [
    {
      variant: 'xiangqi',
      timeClass: 'blitz',
      games: 12,
      analyzedGames: 6,
      account: totals(90, 120, 1.24),
      opponents: totals(40, 98, 6),
      enoughData: { account: true, opponents: false },
      likelyRange: {
        account: {
          topMoveMatch: { low: 0.664, high: 0.82 },
          averageLoss: { low: 0.4, high: 2.1 },
        },
        opponents: noRange,
      },
      moveTimes: { account: timed(130, true, 24), opponents: timed(120, true, 6) },
    },
    {
      variant: 'go',
      timeClass: 'blitz',
      games: 1,
      analyzedGames: 1,
      account: totals(8, 8, 0),
      opponents: totals(2, 8, 5),
      enoughData: { account: false, opponents: false },
      likelyRange: { account: noRange, opponents: noRange },
      moveTimes: { account: timed(8, false), opponents: timed(8, false) },
    },
    {
      variant: 'xiangqi',
      timeClass: 'correspondence',
      games: 1,
      analyzedGames: 1,
      account: totals(8, 8, 0),
      opponents: totals(2, 8, 5),
      enoughData: { account: false, opponents: false },
      likelyRange: { account: noRange, opponents: noRange },
      moveTimes: null,
    },
  ],
  games: [
    {
      roomId: 'xq-long',
      variant: 'xiangqi',
      timeClass: 'blitz',
      endedAt: '2026-12-10T10:00:00.000Z',
      analysisStatus: 'ready',
      account: totals(24, 25, 0.2),
      enoughData: true,
      otherGames: { ...totals(40, 100, 3), enoughData: true },
      moveTimes: timed(25, true),
    },
    {
      roomId: 'go-short',
      variant: 'go',
      timeClass: 'blitz',
      endedAt: '2026-12-09T10:00:00.000Z',
      analysisStatus: 'ready',
      account: totals(8, 8, 0),
      enoughData: false,
      otherGames: { ...totals(0, 0, null), enoughData: false },
      moveTimes: timed(8, false),
    },
    {
      roomId: 'xq-unread',
      variant: 'xiangqi',
      timeClass: 'blitz',
      endedAt: '2026-12-08T10:00:00.000Z',
      analysisStatus: 'missing',
      account: totals(0, 0, null),
      enoughData: false,
      otherGames: { ...totals(64, 125, 2), enoughData: true },
      moveTimes: timed(0, false),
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

  it('names the nightly scan and its signal as the source of a scan report', async () => {
    const scanReport = {
      ...cheatReport,
      id: 'report_scan',
      reporterHandle: null,
      signal: 'fast_moves',
      details: 'Nightly scan: median think time 150 ms over 60 of its own moves in 2 games.',
    };
    const { root } = await mount({
      'GET /api/admin/reports?status=open': () =>
        json({ total: 1, players: [{ ...bob, reports: [scanReport] }] }),
    });
    const [group] = groups(root);
    expect(group?.textContent).toContain('Cheating · from the nightly scan (fast moves)');
    expect(group?.textContent).not.toContain('a deleted account');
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
    expect(engine?.textContent).toContain('7 of 13 games read have a stored analysis');
    const table = engine?.querySelector('.reports-admin-table-scroll');
    const tooFew = 'Not enough data: 8 moves checked. It takes 5 games and 100 moves.';
    const untimed = ['Not enough data (8 timed moves)', 'Not enough data (0 easy moves)'];
    const time = '6.2s on average, half between 5.8s and 6.6s';
    expect(cells(table)).toEqual([
      [
        'Player',
        '75% (90 of 120 moves), likely 66% to 82%',
        '1.2 points, likely 0.4 to 2.1',
        time,
        '6.0s on easy moves, 6.1s on others',
      ],
      [
        'Opponents',
        'Not enough data: 98 moves checked. It takes 5 games and 100 moves.',
        time,
        'Not enough data (6 easy moves)',
      ],
      // A short perfect game: no rate at all, so it never reads as evidence.
      ['Player', tooFew, ...untimed],
      ['Opponents', tooFew, ...untimed],
      ['Player', tooFew, 'Not read in correspondence', 'Not read in correspondence'],
      ['Opponents', tooFew, 'Not read in correspondence', 'Not read in correspondence'],
    ]);
    expect(second?.querySelector('.reports-admin-engine')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/fair-play/'))).toHaveLength(1);
  });

  it('sets each checked game beside the same player’s other games', async () => {
    const { root } = await mount({});
    const games = groups(root)[0]?.querySelector('.reports-admin-engine-games');
    expect(games?.querySelector('summary')?.textContent).toBe('Game by game (2)');
    expect(cells(games)).toEqual([
      [
        '96% (24 of 25 moves)',
        '40% (40 of 100 moves)',
        '0.2 points',
        '3.0 points',
        '6.2s on average, half between 5.8s and 6.6s',
      ],
      [
        'Not enough data (8 of 20 moves)',
        'Not enough data',
        'Not enough data',
        'Not enough data',
        'Not enough data (8 timed moves)',
      ],
    ]);
    expect(games?.querySelector('tbody a')?.getAttribute('href')).toContain('xq-long');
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

const flaggedGame = {
  gameId: 'jq-flagged',
  color: 'red',
  accountId: 'user_bob',
  handle: 'bob',
  displayName: 'Bob',
  opponent: 'Jieqi bot L6',
  mode: 'pve',
  variant: 'jieqi',
  timeClass: 'blitz',
  endedAt: '2026-12-12T09:15:00.000Z',
  signals: {
    fastVsBaseline: { value: null, line: 0.4, over: false },
    flatTimes: { value: 0.12, line: 0.35, over: true },
    fastReplies: { value: 0.83, line: 0.5, over: true },
  },
  signalsOver: 2,
  engineStatus: 'queued',
  scorerVersion: 1,
};

const waits = (jobs: number, median: number | null, p90: number | null, dropped = 0) => ({
  from: '2026-12-12T08:00:00.000Z',
  to: '2026-12-13T08:00:00.000Z',
  jobs,
  dropped,
  medianWaitMs: median,
  p90WaitMs: p90,
});

const scorerSummary = {
  generatedAt: '2026-12-13T09:00:00.000Z',
  switch: {
    mode: 'timing',
    effectiveMode: 'timing',
    hardKilled: false,
    changedAt: '2026-12-13T08:00:00.000Z',
    onSince: null,
  },
  windows: [
    {
      days: 1,
      from: '2026-12-12T09:00:00.000Z',
      variants: [{ variant: 'jieqi', scored: 3, flagged: 1, flagRate: 1 / 3 }],
      totals: { scored: 3, flagged: 1, flagRate: 1 / 3 },
      topAccounts: [
        { accountId: 'user_bob', handle: 'bob', displayName: 'Bob', scored: 2, flagged: 1 },
      ],
      engine: {
        queued: 1,
        done: 0,
        unavailable: 0,
        analysesRun: 0,
        analysesFailed: 0,
        analysisRunMs: 0,
      },
      playerWaits: waits(4, 1500, 12_000, 1),
    },
    {
      days: 7,
      from: '2026-12-06T09:00:00.000Z',
      variants: [],
      totals: { scored: 0, flagged: 0, flagRate: 0 },
      topAccounts: [],
      engine: {
        queued: 0,
        done: 0,
        unavailable: 0,
        analysesRun: 0,
        analysesFailed: 0,
        analysisRunMs: 0,
      },
      playerWaits: waits(0, null, null),
    },
  ],
  playerWaitsBeforeOn: null,
};

describe('reports admin flagged tab', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
  });

  it('lists flagged games by variant with each signal, its line and a game link', async () => {
    window.history.replaceState(null, '', '/reports?tab=flagged');
    const { root, fetchMock } = await mount({
      'GET /api/admin/fair-play/flagged': () =>
        json({ games: [flaggedGame, { ...flaggedGame, gameId: 'xq-2', variant: 'xiangqi' }] }),
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/fair-play/flagged',
      '/api/admin/fair-play/summary',
    ]);
    expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('Flagged');
    const heads = [...root.querySelectorAll('.reports-admin-flagged > h2')].map(
      (h) => h.textContent,
    );
    expect(heads).toHaveLength(2);
    const [first] = groups(root);
    expect(first?.querySelector('h3 a')?.getAttribute('href')).toBe('/@/bob');
    expect(first?.textContent).toContain('blitz · against Jieqi bot L6 · 2026-12-12 09:15 UTC');
    expect(first?.textContent).toContain('engine: waiting for analysis');
    expect(first?.querySelector('a.site-inline-link')?.getAttribute('href')).toContain(
      'jq-flagged',
    );
    expect(cells(first)).toEqual([
      ['Time vs their usual', 'not enough data', '≤ 40%', 'no'],
      ['Spread of think times', '0.12', '≤ 0.35', 'yes'],
      ['Very fast replies', '83%', '≥ 50%', 'yes'],
    ]);
  });

  it('says so when nothing is flagged, and asks a non-admin to sign in', async () => {
    window.history.replaceState(null, '', '/reports?tab=flagged');
    const empty = await mount({ 'GET /api/admin/fair-play/flagged': () => json({ games: [] }) });
    expect(empty.root.textContent).toContain('No flagged games.');
    document.body.replaceChildren();
    const denied = await mount({
      'GET /api/admin/fair-play/flagged': () => json({ error: 'admin_required' }, 403),
    });
    expect(denied.root.textContent).toContain('Admin access required');
  });

  it('shows the switch and the day and week summary, flagged game and account included', async () => {
    window.history.replaceState(null, '', '/reports?tab=flagged');
    const { root } = await mount({
      'GET /api/admin/fair-play/flagged': () => json({ games: [flaggedGame] }),
    });
    const scorer = root.querySelector('.reports-admin-scorer');
    expect(scorer?.textContent).toContain('Switch: Timing only. Changed 2026-12-13 08:00 UTC.');
    expect(scorer?.textContent).not.toContain('kill switch');
    const modes = [...(scorer?.querySelectorAll('[aria-label="Scorer switch"] button') ?? [])];
    expect(modes.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Off', 'false'],
      ['Timing only', 'true'],
      ['Timing and engine', 'false'],
    ]);
    const windows = [...root.querySelectorAll('.reports-admin-scorer-window')];
    expect(windows.map((w) => w.querySelector('h3')?.textContent)).toEqual([
      'Last day',
      'Last 7 days',
    ]);
    expect(cells(windows[0])).toEqual([
      ['Jieqi', '3', '1', '33%'],
      ['All', '3', '1', '33%'],
      ['@bob', '2', '1'],
    ]);
    expect(
      windows[0]?.querySelector('.reports-admin-scorer-accounts a')?.getAttribute('href'),
    ).toBe('/@/bob');
    expect(windows[0]?.textContent).toContain(
      'Player analysis waits: 4 jobs, median 1.5s, 90% within 12.0s, 1 refused.',
    );
    expect(windows[1]?.textContent).toContain('No account flagged.');
    expect(scorer?.textContent).toContain('none yet, the switch has never been on');
  });

  it('posts the chosen mode and shows the new state', async () => {
    window.history.replaceState(null, '', '/reports?tab=flagged');
    let mode = 'timing';
    const { root, sent } = await mount({
      'GET /api/admin/fair-play/flagged': () => json({ games: [] }),
      'GET /api/admin/fair-play/summary': () =>
        json({ summary: { ...scorerSummary, switch: { ...scorerSummary.switch, mode } } }),
      'POST /api/admin/fair-play/switch': () => {
        mode = 'full';
        return json({ switch: { ...scorerSummary.switch, mode } });
      },
    });
    const full = [...root.querySelectorAll<HTMLButtonElement>('.reports-admin-scorer button')].find(
      (b) => b.textContent === 'Timing and engine',
    );
    full?.click();
    await settle();
    expect(sent).toEqual([['/api/admin/fair-play/switch', { mode: 'full' }]]);
    const scorer = root.querySelector('.reports-admin-scorer');
    expect(scorer?.textContent).toContain('Switch: Timing and engine.');
    expect(scorer?.textContent).toContain('Switched to Timing and engine.');
  });

  it('says when the server kill switch overrides the switch', async () => {
    window.history.replaceState(null, '', '/reports?tab=flagged');
    const { root } = await mount({
      'GET /api/admin/fair-play/flagged': () => json({ games: [] }),
      'GET /api/admin/fair-play/summary': () =>
        json({
          summary: {
            ...scorerSummary,
            switch: { ...scorerSummary.switch, effectiveMode: 'off', hardKilled: true },
          },
        }),
    });
    expect(root.querySelector('.reports-admin-scorer-killed')?.textContent).toContain(
      'the scorer does not run whatever this switch says',
    );
  });

  it('the reports tab stays the default and never loads flagged games', async () => {
    const { root, fetchMock } = await mount({});
    expect(root.querySelector('[aria-current="page"]')?.textContent).toBe('Reports');
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/admin/fair-play/flagged');
  });
});

async function mount(overrides: Record<string, Handler>) {
  const handlers: Record<string, Handler> = {
    'GET /api/admin/reports?status=open': () => json({ total: 2, players: [bob, carol] }),
    'GET /api/admin/reports?status=closed': () => json({ total: 1, reports: [closedReport] }),
    'GET /api/admin/fair-play/accounts/user_bob/summary': () => json(summary),
    'GET /api/admin/fair-play/summary': () => json({ summary: scorerSummary }),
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

function cells(scope: Element | null | undefined): (string | null)[][] {
  return [...(scope?.querySelectorAll('tbody tr') ?? [])].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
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
