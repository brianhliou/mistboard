import {
  attemptStandardXiangqiPuzzleLine,
  getStandardXiangqiLegalMoves,
  XIANGQI_PUZZLES,
  type XiangqiMove,
  type XiangqiPuzzle,
} from '@mistboard/game';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { track } from '../analytics.js';
import { displayPreferenceStorageKey } from '../display-preferences.js';
import { mountPuzzles } from '../puzzles.js';
import { puzzlesStylesheetParts } from './test-stylesheet.js';

vi.mock('../live-sound.js', () => ({ initLiveSound: vi.fn(), playSound: vi.fn() }));
vi.mock('../analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../analytics.js')>()),
  track: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  loadCachedCurrentUser: vi.fn<() => Promise<{ id: string } | null>>(),
}));
vi.mock('../account-nav.js', () => auth);

const puzzles = XIANGQI_PUZZLES.filter((p) => p.solution.length === 3).slice(0, 4);
const storageKey = 'mistboard:puzzles:storm-run';
function detail(p: XiangqiPuzzle) {
  return {
    id: p.id,
    variant: p.variant,
    initial: p.initial,
    title: p.title,
    goal: p.goal,
    sideToMove: p.initial.status.type === 'playing' ? p.initial.status.turn : 'red',
    themes: p.themes,
    motifs: [],
    rating: 1000,
    ratingProvisional: true,
    solutionPlyCount: p.solution.length,
  };
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

// The HTTP double grades real corpus moves. The UI cannot infer a verdict,
// bonus, deadline or next puzzle from the move it just sent.
function server(
  options: {
    combo?: number;
    remaining?: number;
    partial?: boolean;
    guest?: boolean;
    unstarted?: boolean;
  } = {},
) {
  let index = 0;
  let score = 0;
  let combo = options.combo ?? 0;
  let version = 4;
  let moves: XiangqiMove[] = options.partial ? [puzzles[0]!.solution[0]!] : [];
  let startedAt: number | null = options.unstarted ? null : Date.now() - 1000;
  let deadline = Date.now() + (options.remaining ?? 180_000);
  let loseMoveResponse = false;
  let failStart = false;
  let failResume: number | 'network' | 'timeout' | null = null;
  let delayMove = 0;
  const results: { id: string; outcome: 'solved' | 'failed' }[] = [];
  const snapshot = () => ({
    runId: 'run',
    version,
    score,
    combo,
    best: options.guest ? null : 8,
    dailyBest: options.guest ? null : 3,
    remainingMs: startedAt === null ? 180_000 : Math.max(0, deadline - Date.now()),
    deadlineAt: startedAt === null ? null : deadline,
    startedAt,
    day: '2026-10-31',
    finished: (startedAt !== null && Date.now() >= deadline) || index >= puzzles.length,
    results,
    puzzle: index < puzzles.length ? detail(puzzles[index]!) : null,
    upcoming: puzzles.slice(index + 1, index + 3).map(detail),
    progress: moves.length ? attemptStandardXiangqiPuzzleLine(puzzles[index]!, moves) : null,
  });
  const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/quality')) return json({});
    if (url !== '/api/puzzles/storm') {
      const p = puzzles.find((p) => url === `/api/puzzles/${p.id}`);
      if (p) return json({ puzzle: detail(p) });
      const review = puzzles.find((p) => url === `/api/puzzles/${p.id}/attempt`);
      if (review) {
        expect(JSON.parse(String(init?.body)).rated).toBe(false);
        return json({
          attempt: attemptStandardXiangqiPuzzleLine(review, JSON.parse(String(init?.body)).moves),
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
    const body = JSON.parse(String(init?.body));
    if (body.action === 'start' && failStart) return json({}, 503);
    if (body.action === 'resume' && failResume) {
      if (failResume === 'network') throw new TypeError('Offline');
      if (failResume === 'timeout') throw new DOMException('Request timed out', 'TimeoutError');
      return json({}, failResume);
    }
    let attempt: ReturnType<typeof attemptStandardXiangqiPuzzleLine> | undefined;
    if (body.action === 'move') {
      if (startedAt === null) {
        startedAt = Date.now();
        deadline = startedAt + 180_000;
      }
      expect(body).toMatchObject({ runId: 'run', version, puzzleId: puzzles[index]!.id });
      expect(Date.now()).toBeLessThan(deadline);
      moves.push(body.move);
      attempt = attemptStandardXiangqiPuzzleLine(puzzles[index]!, moves);
      version++;
      if (attempt.ok) {
        combo++;
        if (combo === 5) deadline += 3000;
        if (combo === 12) deadline += 5000;
        if (combo === 20) deadline += 7000;
        if (combo >= 30 && combo % 10 === 0) deadline += 10_000;
      } else {
        combo = 0;
        deadline -= 10_000;
      }
      if (!attempt.ok || attempt.complete) {
        const outcome = attempt.ok ? 'solved' : 'failed';
        results.push({ id: puzzles[index]!.id, outcome });
        if (attempt.ok) score++;
        moves = [];
        index++;
      }
      if (loseMoveResponse) {
        loseMoveResponse = false;
        throw new TypeError('Connection lost after commit');
      }
    }
    const response = json({ ...snapshot(), ...(attempt ? { attempt } : {}) });
    if (body.action === 'move' && delayMove) {
      await new Promise((resolve) => window.setTimeout(resolve, delayMove));
      delayMove = 0;
    }
    return response;
  });
  vi.stubGlobal('fetch', fetchSpy);
  return {
    fetchSpy,
    loseNextMove: () => {
      loseMoveResponse = true;
    },
    failStart: (value: boolean) => {
      failStart = value;
    },
    failResume: (value: boolean, status: number | 'network' | 'timeout' = 503) => {
      failResume = value ? status : null;
    },
    delayNextMove: (ms: number) => {
      delayMove = ms;
    },
  };
}
const boardId = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('.puzzle-board')?.dataset.puzzleId;
async function open() {
  const root = document.createElement('div');
  document.body.append(root);
  await mountPuzzles(root);
  return root;
}
async function move(root: HTMLElement, m: XiangqiMove) {
  for (const square of [m.from, m.to]) {
    const target = root.querySelector(`[data-square="${square}"]`);
    expect(target).toBeTruthy();
    target!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  await vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull());
}
function click(root: HTMLElement, label: string) {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent === label);
  expect(button, label).toBeTruthy();
  button!.click();
}
beforeEach(() => {
  auth.loadCachedCurrentUser.mockReset().mockResolvedValue(null);
  vi.mocked(track).mockClear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-31T12:00:00Z'));
  const values = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  window.localStorage.setItem(
    displayPreferenceStorageKey,
    JSON.stringify({ pieceAnimation: 'none' }),
  );
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/puzzles?mode=storm');
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  document.body.replaceChildren();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('starts Storm, counts down, and moves straight to the next public board after a solve', async () => {
  const { fetchSpy } = server();
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('3:00');
  expect(root.querySelector('[data-storm-score]')?.textContent).toBe('0');
  expect(root.querySelector('[data-puzzle-hint]')).toBeNull();
  expect(root.querySelector('.engine-panel')).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('2:58');
  await move(root, puzzles[0]!.solution[0]!);
  expect(root.querySelector<HTMLElement>('.puzzle-board')?.dataset.puzzleLive).toBe('true');
  await move(root, puzzles[0]!.solution[2]!);
  expect(boardId(root)).toBe(puzzles[1]!.id);
  expect(root.querySelector('[data-storm-score]')?.textContent).toBe('1');
  expect(root.querySelector('[data-storm-combo]')?.textContent).toBe('2');
  expect(
    fetchSpy.mock.calls.every(
      ([url]) => String(url) === '/api/puzzles/storm' || String(url).endsWith('/quality'),
    ),
  ).toBe(true);
});

it('invites a guest to register or sign in with buttons, before and after the run', async () => {
  server({ guest: true, remaining: 1000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  const before = root.querySelector('.puzzle-signin-cta');
  expect(before?.querySelector('.puzzle-signin-cta-register')?.getAttribute('href')).toContain(
    'tab=register',
  );
  expect(before?.querySelector('.puzzle-signin-cta-login')?.getAttribute('href')).toContain(
    'tab=login',
  );
  await vi.advanceTimersByTimeAsync(2000);
  await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
  const after = root.querySelector('[data-storm-results] .puzzle-signin-cta');
  expect(after?.querySelector('.puzzle-signin-cta-register')?.textContent).toBe('Register');
  expect(after?.querySelector('.puzzle-signin-cta-login')?.textContent).toBe('Sign in');
});

it.each([
  [4, '+3s'],
  [11, '+5s'],
  [19, '+7s'],
  [29, '+10s'],
  [39, '+10s'],
])('shows the server bonus at combo %i', async (combo, bonus) => {
  server({ combo });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  await move(root, puzzles[0]!.solution[0]!);
  expect(root.querySelector('[data-storm-change]')?.textContent).toBe(bonus);
  expect(root.querySelector('[data-storm-combo]')?.textContent).toBe(String(combo + 1));
});

it('penalizes a miss and resets combo while transitioning immediately', async () => {
  server({ combo: 4 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  const wrong = getStandardXiangqiLegalMoves(puzzles[0]!.initial).find((m) => {
    const attempt = attemptStandardXiangqiPuzzleLine(puzzles[0]!, [m]);
    return !attempt.ok && attempt.code === 'incorrect-move';
  })!;
  await move(root, wrong);
  expect(boardId(root)).toBe(puzzles[1]!.id);
  expect(root.querySelector('[data-storm-change]')?.textContent).toBe('−10s');
  expect(root.querySelector('[data-storm-combo]')?.textContent).toBe('0');
  expect(root.querySelector('[data-storm-score]')?.textContent).toBe('0');
});

it('resumes accepted partial progress and never resubmits its first move', async () => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  const { fetchSpy } = server({ partial: true, combo: 1, remaining: 70_000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('1:10');
  await move(root, puzzles[0]!.solution[2]!);
  expect(boardId(root)).toBe(puzzles[1]!.id);
  const actions = fetchSpy.mock.calls
    .filter(([url]) => url === '/api/puzzles/storm')
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(actions.map((a) => a.action)).toEqual(['resume', 'move']);
  expect(actions[1].move).toEqual(puzzles[0]!.solution[2]);
});

it.each(['non-OK', 'network'])(
  'resumes a saved signed-in run without a %s account lookup',
  async (failure) => {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ runId: 'run', owner: 'account-a', finished: false }),
    );
    if (failure === 'network') {
      auth.loadCachedCurrentUser.mockRejectedValue(new TypeError('Offline'));
    }
    const { fetchSpy } = server();
    const root = await open();
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
    expect(auth.loadCachedCurrentUser).not.toHaveBeenCalled();
    expect(
      fetchSpy.mock.calls
        .filter(([url]) => url === '/api/puzzles/storm')
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([{ action: 'resume', runId: 'run' }]);
    expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toEqual({
      runId: 'run',
      finished: false,
    });
  },
);

it('resumes a legacy record containing only the run id', async () => {
  window.sessionStorage.setItem(storageKey, JSON.stringify({ runId: 'run' }));
  const { fetchSpy } = server({ partial: true });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body))).toEqual({
    action: 'resume',
    runId: 'run',
  });
  expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toEqual({
    runId: 'run',
    finished: false,
  });
  await move(root, puzzles[0]!.solution[2]!);
  expect(boardId(root)).toBe(puzzles[1]!.id);
});

it('recovers an ambiguous move response by resuming the accepted position', async () => {
  const api = server();
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  api.loseNextMove();
  await move(root, puzzles[0]!.solution[0]!);
  expect(root.querySelector('[role="alert"]')).not.toBeNull();
  click(root, 'Resume Storm');
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeNull());
  await move(root, puzzles[0]!.solution[2]!);
  expect(boardId(root)).toBe(puzzles[1]!.id);
  expect(root.querySelector('[data-storm-combo]')?.textContent).toBe('2');
});

it('expires without another move, keeps results, and opens an unrated review', async () => {
  const { fetchSpy } = server({ remaining: 10_000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  await move(root, puzzles[0]!.solution[0]!);
  await move(root, puzzles[0]!.solution[2]!);
  await vi.advanceTimersByTimeAsync(11_000);
  await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('0:00');
  expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toEqual({
    runId: 'run',
    finished: true,
  });
  const chip = root.querySelector<HTMLAnchorElement>('.puzzle-streak-chip--solved')!;
  expect(chip.href).toContain('mode=storm&review=');
  chip.click();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.textContent).toContain('Unrated review');
  await move(root, puzzles[0]!.solution[0]!);
  expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/attempt'))).toBe(true);
  click(root, 'Back to results');
  expect(root.querySelector('[data-storm-results]')).not.toBeNull();
});

it.each([null, 'account-a'])(
  'restores the same results and review chips with cached user %s until New Storm is pressed',
  async (userId) => {
    auth.loadCachedCurrentUser.mockResolvedValue(userId ? { id: userId } : null);
    const { fetchSpy } = server({ remaining: 10_000 });
    const root = await open();
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
    await move(root, puzzles[0]!.solution[0]!);
    await move(root, puzzles[0]!.solution[2]!);
    await vi.advanceTimersByTimeAsync(11_000);
    await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
    const results = root.querySelector('[data-storm-results]')!.textContent;
    const chipHref = root.querySelector<HTMLAnchorElement>('.puzzle-streak-chip--solved')!.href;

    window.dispatchEvent(new Event('pagehide'));
    root.remove();
    const reloaded = await open();
    await vi.waitFor(() => expect(reloaded.querySelector('[data-storm-results]')).not.toBeNull());
    expect(reloaded.querySelector('[data-storm-results]')!.textContent).toBe(results);
    expect(reloaded.querySelector<HTMLAnchorElement>('.puzzle-streak-chip--solved')!.href).toBe(
      chipHref,
    );
    const actions = () =>
      fetchSpy.mock.calls
        .filter(([url]) => url === '/api/puzzles/storm')
        .map(([, init]) => JSON.parse(String(init?.body)).action);
    expect(actions()).toEqual(['start', 'move', 'move', 'resume', 'resume']);
    click(reloaded, 'New Storm');
    await vi.waitFor(() => expect(actions().at(-1)).toBe('start'));
  },
);

it.each([false, true])('lets the server forget a missing run (finished: %s)', async (finished) => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: 'account-a', finished }),
  );
  auth.loadCachedCurrentUser.mockResolvedValue({ id: 'account-b' });
  const api = server();
  api.failResume(true, 404);
  const root = await open();
  await vi.waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull());
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(root.querySelector('[data-storm-results]')).toBeNull();
  expect(api.fetchSpy).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(api.fetchSpy.mock.calls[0]![1]?.body))).toEqual({
    action: 'resume',
    runId: 'run',
  });
  click(root, 'New Storm');
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
});

it('emits one completion on the live transition and none on review or results reload', async () => {
  server({ remaining: 1000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  await vi.advanceTimersByTimeAsync(1100);
  await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
  const completions = () =>
    vi
      .mocked(track)
      .mock.calls.filter(
        ([event, props]) => event === 'puzzle_mode_finished' && props?.reason === 'completed',
      );
  expect(completions()).toHaveLength(1);

  window.dispatchEvent(new Event('pagehide'));
  root.remove();
  window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[0]!.id}`);
  const reloaded = await open();
  await vi.waitFor(() => expect(boardId(reloaded)).toBe(puzzles[0]!.id));
  expect(reloaded.textContent).toContain('Unrated review');
  click(reloaded, 'Back to results');
  expect(reloaded.querySelector('[data-storm-results]')).not.toBeNull();
  expect(completions()).toHaveLength(1);
});

it.each([false, true])(
  'opens a pending unrated review on an initial 404 (saved finished: %s)',
  async (finished) => {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ runId: 'run', owner: null, finished }),
    );
    window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
    const api = server();
    api.failResume(true, 404);
    const root = await open();
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
    expect(root.textContent).toContain('Unrated review');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    await move(root, puzzles[2]!.solution[0]!);
    expect(api.fetchSpy.mock.calls.some(([url]) => String(url).endsWith('/attempt'))).toBe(true);
    expect(api.fetchSpy.mock.calls.filter(([url]) => url === '/api/puzzles/storm')).toHaveLength(1);
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
  },
);

it.each(['saved', 'loaded'].flatMap((state) => [false, true].map((review) => ({ state, review }))))(
  'forgets a play-disabled $state run without retry controls (review: $review)',
  async ({ state, review }) => {
    auth.loadCachedCurrentUser.mockResolvedValue({ id: 'account-a' });
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ runId: 'run', owner: 'account-a', finished: false }),
    );
    if (review) {
      window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
    }
    const api = server({ remaining: 1000 });
    if (state === 'saved') api.failResume(true, 403);
    const root = await open();
    if (state === 'loaded') {
      await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
      api.failResume(true, 403);
      await vi.advanceTimersByTimeAsync(1100);
    }
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Puzzle play is disabled for this account.',
    );
    expect(window.sessionStorage.getItem(storageKey)).toBeNull();
    expect([...root.querySelectorAll('button')].map((button) => button.textContent)).not.toContain(
      'Resume Storm',
    );
    expect([...root.querySelectorAll('button')].map((button) => button.textContent)).not.toContain(
      'New Storm',
    );
    if (state === 'saved' && review) {
      await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
      expect(root.textContent).toContain('Unrated review');
    } else {
      expect(boardId(root)).toBeUndefined();
      expect(root.textContent).not.toContain('Unrated review');
    }
    await vi.advanceTimersByTimeAsync(1100);
    expect(
      api.fetchSpy.mock.calls
        .filter(([url]) => url === '/api/puzzles/storm')
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual(Array(state === 'saved' ? 1 : 2).fill({ action: 'resume', runId: 'run' }));
    expect(track).not.toHaveBeenCalledWith('puzzle_mode_finished', expect.anything());
  },
);

it.each(
  [false, true].flatMap((finished) =>
    ([503, 'network', 'timeout'] as const).map((status) => ({ finished, status })),
  ),
)(
  'keeps a review pending through an initial $status failure (saved finished: $finished)',
  async ({ finished, status }) => {
    const saved = JSON.stringify({ runId: 'run', owner: null, finished });
    window.sessionStorage.setItem(storageKey, saved);
    window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
    const api = server({ remaining: finished ? 0 : 1000 });
    api.failResume(true, status);
    const root = await open();
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
    expect(boardId(root)).toBeUndefined();
    expect(root.textContent).not.toContain('Unrated review');
    expect(api.fetchSpy.mock.calls.some(([url]) => url === `/api/puzzles/${puzzles[2]!.id}`)).toBe(
      false,
    );
    expect(window.sessionStorage.getItem(storageKey)).toBe(saved);
    api.failResume(false);
    click(root, 'Resume Storm');
    if (!finished) {
      await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
      expect(root.querySelector('[role="alert"]')).toBeNull();
      expect(root.textContent).not.toContain('Unrated review');
      await vi.advanceTimersByTimeAsync(1100);
    }
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
    expect(root.textContent).toContain('Unrated review');
    expect(
      api.fetchSpy.mock.calls
        .filter(([url]) => url === '/api/puzzles/storm')
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual(Array(finished ? 2 : 3).fill({ action: 'resume', runId: 'run' }));
    expect(
      vi
        .mocked(track)
        .mock.calls.filter(
          ([event, props]) => event === 'puzzle_mode_finished' && props?.reason === 'completed',
        ),
    ).toHaveLength(finished ? 0 : 1);
  },
);

it('opens the pending review if an initial retry returns 404', async () => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
  const api = server();
  api.failResume(true);
  const root = await open();
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  api.failResume(true, 404);
  click(root, 'Resume Storm');
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(window.sessionStorage.getItem(storageKey)).toBeNull();
  expect(api.fetchSpy.mock.calls.filter(([url]) => url === '/api/puzzles/storm')).toHaveLength(2);
});

it.each(
  [false, true].flatMap((review) =>
    ([503, 'network', 'timeout'] as const).map((status) => ({ review, status })),
  ),
)(
  'retains the live run and completion through a $status expiry failure (review: $review)',
  async ({ review, status }) => {
    window.sessionStorage.setItem(
      storageKey,
      JSON.stringify({ runId: 'run', owner: null, finished: false }),
    );
    if (review) {
      window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
    }
    const api = server({ remaining: 1000, partial: true, combo: 1 });
    const root = await open();
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
    await move(root, puzzles[0]!.solution[2]!);
    expect(boardId(root)).toBe(puzzles[1]!.id);
    const saved = window.sessionStorage.getItem(storageKey);
    api.failResume(true, status);
    await vi.advanceTimersByTimeAsync(1100);
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
    expect(boardId(root)).toBe(puzzles[1]!.id);
    expect(root.textContent).not.toContain('Unrated review');
    expect(window.sessionStorage.getItem(storageKey)).toBe(saved);
    expect(track).not.toHaveBeenCalledWith('puzzle_mode_finished', expect.anything());
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.fetchSpy.mock.calls.filter(([url]) => url === '/api/puzzles/storm')).toHaveLength(3);
    api.failResume(false);
    click(root, 'Resume Storm');
    if (review) {
      await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
      expect(root.textContent).toContain('Unrated review');
      click(root, 'Back to results');
    }
    await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
    expect(JSON.parse(window.sessionStorage.getItem(storageKey)!)).toEqual({
      runId: 'run',
      finished: true,
    });
    expect(
      vi.mocked(track).mock.calls.filter(([event]) => event === 'puzzle_mode_finished'),
    ).toEqual([
      [
        'puzzle_mode_finished',
        { mode: 'storm', variant: 'xiangqi', run_length: 1, reason: 'completed' },
      ],
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    window.dispatchEvent(new Event('pagehide'));
    root.remove();
    const reloaded = await open();
    if (review) {
      await vi.waitFor(() => expect(boardId(reloaded)).toBe(puzzles[2]!.id));
      click(reloaded, 'Back to results');
    }
    await vi.waitFor(() => expect(reloaded.querySelector('[data-storm-results]')).not.toBeNull());
    expect(
      vi.mocked(track).mock.calls.filter(([event]) => event === 'puzzle_mode_finished'),
    ).toHaveLength(1);
  },
);

it('resumes a live run before opening a review link and opens it after the run ends', async () => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
  const { fetchSpy } = server({ partial: true, combo: 1, remaining: 1000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('0:01');
  expect(root.textContent).not.toContain('Unrated review');
  expect(fetchSpy.mock.calls.some(([url]) => url === `/api/puzzles/${puzzles[2]!.id}`)).toBe(false);
  await move(root, puzzles[0]!.solution[2]!);
  await vi.advanceTimersByTimeAsync(1100);
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[2]!.id));
  expect(root.textContent).toContain('Unrated review');
  expect(
    fetchSpy.mock.calls
      .filter(([url]) => url === '/api/puzzles/storm')
      .map(([, init]) => JSON.parse(String(init?.body)).action),
  ).toEqual(['resume', 'move', 'resume']);
  click(root, 'Back to results');
  expect(root.querySelector('[data-storm-score]')?.textContent).toBe('1');
});

it.each([
  { state: 'saved', review: false },
  { state: 'loaded', review: false },
  { state: 'loaded', review: true },
])('offers New Storm silently on a $state 404 (review: $review)', async ({ state, review }) => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  const api = server();
  if (review) {
    window.history.replaceState(null, '', `/puzzles?mode=storm&review=${puzzles[2]!.id}`);
  }
  if (state === 'saved') api.failResume(true, 404);
  const root = await open();
  if (state === 'loaded') {
    await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
    api.loseNextMove();
    await move(root, puzzles[0]!.solution[0]!);
    api.failResume(true, 404);
    click(root, 'Resume Storm');
  }
  await vi.waitFor(() =>
    expect([...root.querySelectorAll('button')].some((b) => b.textContent === 'New Storm')).toBe(
      true,
    ),
  );
  expect(root.querySelector('[role="alert"]')).toBeNull();
  expect(boardId(root)).toBeUndefined();
  expect(root.textContent).not.toContain('Unrated review');
  expect(window.sessionStorage.getItem(storageKey)).toBeNull();
  expect(root.textContent).not.toContain('Resume Storm');
  const actions = () =>
    api.fetchSpy.mock.calls
      .filter(([url]) => url === '/api/puzzles/storm')
      .map(([, init]) => JSON.parse(String(init?.body)).action);
  expect(actions()).not.toContain('start');
  api.failResume(false);
  click(root, 'New Storm');
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).toBeNull());
  expect(actions().at(-1)).toBe('start');
  expect(boardId(root)).toBe(puzzles[0]!.id);
});

it('offers a retry when starting fails', async () => {
  const api = server();
  api.failStart(true);
  const root = await open();
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  api.failStart(false);
  click(root, 'New Storm');
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
});

it('keeps a saved run through a network failure on resume', async () => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  const api = server({ partial: true });
  api.failResume(true);
  const root = await open();
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')).not.toBeNull());
  expect(window.sessionStorage.getItem(storageKey)).toContain('run');
  api.failResume(false);
  click(root, 'Resume Storm');
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(
    api.fetchSpy.mock.calls
      .filter(([url]) => url === '/api/puzzles/storm')
      .map(([, init]) => JSON.parse(String(init?.body)).action),
  ).toEqual(['resume', 'resume']);
});

it('shows an expired saved run without silently starting another', async () => {
  window.sessionStorage.setItem(
    storageKey,
    JSON.stringify({ runId: 'run', owner: null, finished: false }),
  );
  const { fetchSpy } = server({ remaining: 0 });
  const root = await open();
  await vi.waitFor(() => expect(root.querySelector('[data-storm-results]')).not.toBeNull());
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body)).action).toBe('resume');
  expect(track).not.toHaveBeenCalledWith(
    'puzzle_mode_finished',
    expect.objectContaining({ reason: 'completed' }),
  );
});

it('allows an in-flight bonus to settle when the local clock reaches zero', async () => {
  const api = server({ combo: 4, remaining: 1000 });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  api.delayNextMove(1500);
  for (const square of [puzzles[0]!.solution[0]!.from, puzzles[0]!.solution[0]!.to]) {
    root
      .querySelector(`[data-square="${square}"]`)!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
  await vi.advanceTimersByTimeAsync(1100);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('0:00');
  expect(root.querySelector('[data-storm-results]')).toBeNull();
  await vi.advanceTimersByTimeAsync(500);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('0:03');
  expect(root.querySelector('[data-storm-combo]')?.textContent).toBe('5');
  expect(root.querySelector<HTMLElement>('.puzzle-board')?.dataset.puzzleLive).toBe('true');
});

it('keeps its countdown independent of a device wall-clock change', async () => {
  server();
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
  await vi.advanceTimersByTimeAsync(2000);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('2:58');
});

it('ignores a delayed start response after leaving the page', async () => {
  const api = server();
  const respond = api.fetchSpy.getMockImplementation()!;
  api.fetchSpy.mockImplementation(async (url, init) => {
    const response = await respond(url, init);
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    return response;
  });
  const root = await open();
  window.dispatchEvent(new Event('pagehide'));
  await vi.advanceTimersByTimeAsync(1100);
  expect(boardId(root)).toBeUndefined();
  expect(window.sessionStorage.getItem(storageKey)).toBeNull();
});

it('holds an unstarted clock at 3:00 through idle and reload, then counts down after a move', async () => {
  const { fetchSpy } = server({ unstarted: true });
  let root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.querySelector('.puzzle-storm-status')?.textContent).toContain('Move to start');
  expect(root.querySelector('.puzzle-storm-status')?.textContent).toContain('Mate in');
  expect(root.querySelector('.puzzle-left-card')).toBeNull();
  await vi.advanceTimersByTimeAsync(240_000);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('3:00');
  expect(fetchSpy.mock.calls.filter(([url]) => url === '/api/puzzles/storm')).toHaveLength(1);
  window.dispatchEvent(new Event('pagehide'));
  root.remove();
  root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  expect(root.querySelector('.puzzle-storm-status')?.textContent).toContain('Move to start');
  expect(root.querySelector('.puzzle-storm-status')?.textContent).toContain('Mate in');
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('3:00');
  await move(root, puzzles[0]!.solution[0]!);
  expect(root.querySelector('.puzzle-storm-status')?.textContent).toContain('to move');
  expect(root.querySelector('[data-storm-change]')?.textContent).toBe('');
  await vi.advanceTimersByTimeAsync(2000);
  expect(root.querySelector('[data-storm-clock]')?.textContent).toBe('2:58');
});

it.each([false, true])('shows best tiles only for signed-in runs (guest: %s)', async (guest) => {
  server({ guest, unstarted: true });
  const root = await open();
  await vi.waitFor(() => expect(boardId(root)).toBe(puzzles[0]!.id));
  const bests = root.querySelector('.puzzle-storm-bests');
  if (guest) {
    expect(bests).toBeNull();
    expect(root.querySelectorAll('.puzzle-storm-feedback .puzzle-signin-cta')).toHaveLength(1);
  } else {
    expect(bests?.textContent).toBe('Best runs8All-time3Today');
    expect(root.querySelector('.puzzle-signin-cta')).toBeNull();
  }
});

it('centres the storm board on the page with a mirrored empty track on desktop', () => {
  // Whitespace collapsed: Biome wraps long values over several lines.
  const css = puzzlesStylesheetParts('storm-layout', 'storm-panel', 'storm-phone').replace(
    /\s+/g,
    ' ',
  );
  // The Storm phone block opens with the shell rule that undoes Streak's clip.
  const at = css.lastIndexOf(
    '@media (max-width: 980px)',
    css.indexOf('.puzzles-page > .puzzles-shell.puzzle-storm-shell:has(.puzzle-board)'),
  );
  const desktop = css.slice(0, at);
  const phone = css.slice(at);
  const layout = desktop.match(
    /\.puzzles-shell\.puzzle-storm-shell \.puzzles-layout \{([^}]*)\}/,
  )?.[1];
  // Two flexible side tracks of equal weight put the board track on the
  // centre line; the old board-plus-panel pair centred the group instead.
  expect(layout).toMatch(
    /grid-template-columns: minmax\(0, 1fr\) minmax\(320px, var\(--puzzle-board-track\)\) minmax\(360px, 1fr\);/,
  );
  expect(desktop).toMatch(/\.puzzles-shell\.puzzle-storm-shell \.puzzle-board \{ grid-column: 2;/);
  expect(desktop).toMatch(
    /\.puzzles-shell\.puzzle-storm-shell \.puzzle-side-panel \{ grid-column: 3;/,
  );
  // The phone stack is one column; both rows return to it.
  expect(at).toBeGreaterThan(0);
  expect(phone).toMatch(/\.puzzles-shell\.puzzle-storm-shell \.puzzle-board \{ grid-column: 1;/);
  expect(phone).toMatch(
    /\.puzzles-shell\.puzzle-storm-shell \.puzzle-side-panel \{ grid-column: 1; grid-row: 2;/,
  );
});
