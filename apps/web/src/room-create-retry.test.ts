import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  postThroughRestart,
  postWithBrowserIdentity,
  RESTART_WAIT_LIMIT_MS,
} from './room-create-retry.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function stubFetch(steps: Array<Response | Error>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => {
    const step = steps.shift();
    if (!step) throw new Error('no more steps');
    if (step instanceof Error) throw step;
    return step;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const noSleep = async () => {};

describe('postThroughRestart', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the guest browser identity on a room POST, unchanged through a restart', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'mistboard.device' ? 'guest-browser-776' : null),
      setItem: vi.fn(),
    });
    const received: Array<string | null> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        received.push(new Headers(init.headers).get('x-mistboard-device-id'));
        return received.length === 1
          ? json(503, { error: 'server_draining' })
          : json(201, { deviceId: received.at(-1) });
      }),
    );

    const response = await postThroughRestart(
      '/api/rooms',
      { method: 'POST', body: JSON.stringify({ mode: 'pvp' }) },
      { sleep: noSleep },
    );
    expect(await response.json()).toEqual({ deviceId: 'guest-browser-776' });
    expect(received).toEqual(['guest-browser-776', 'guest-browser-776']);
  });

  it('adds the same browser id to lobby POSTs and preserves caller headers and options', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => 'guest-browser-776',
      setItem: vi.fn(),
    });
    const fetchMock = stubFetch([json(202, { ticketId: 'waiting' })]);
    const init = {
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json', 'x-request-id': 'keep-me' }),
      body: JSON.stringify({ gameSpecId: 'jieqi' }),
      signal: new AbortController().signal,
      keepalive: true,
    };
    await postWithBrowserIdentity('/api/lobby', init);
    expect(fetchMock).toHaveBeenCalledWith('/api/lobby', {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'keep-me',
        'x-mistboard-device-id': 'guest-browser-776',
      },
    });
    expect(init.headers.has('x-mistboard-device-id')).toBe(false);
  });

  it('keeps room creation working when browser storage is unavailable', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage unavailable');
      },
      setItem: () => {
        throw new Error('storage unavailable');
      },
    });
    const fetchMock = stubFetch([json(201, { url: '/room/no-storage' })]);
    const init = { method: 'POST', headers: { 'content-type': 'application/json' } };
    await postThroughRestart('/api/rooms', init);
    expect(fetchMock).toHaveBeenCalledWith('/api/rooms', init);
  });

  it('waits out a drain and the restart gap, then returns the created room', async () => {
    const fetchMock = stubFetch([
      json(503, { error: 'server_draining' }),
      json(503, { error: 'server_draining' }),
      new TypeError('fetch failed'),
      json(502, {}),
      json(201, { url: '/room/abc' }),
    ]);
    const onRestarting = vi.fn();
    const res = await postThroughRestart(
      '/api/rooms',
      { method: 'POST' },
      { onRestarting, sleep: noSleep },
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ url: '/room/abc' });
    expect(onRestarting).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('returns an ordinary failure untouched, body still readable', async () => {
    stubFetch([json(503, { error: 'engine_busy' })]);
    const res = await postThroughRestart('/api/rooms', { method: 'POST' }, { sleep: noSleep });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'engine_busy' });
  });

  it('does not swallow a network error when no restart is under way', async () => {
    stubFetch([new TypeError('fetch failed')]);
    await expect(
      postThroughRestart('/api/rooms', { method: 'POST' }, { sleep: noSleep }),
    ).rejects.toThrow('fetch failed');
  });

  it('gives up at the wait limit with the last refusal', async () => {
    stubFetch(Array.from({ length: 5 }, () => json(503, { error: 'server_draining' })));
    let t = 0;
    const res = await postThroughRestart(
      '/api/rooms',
      { method: 'POST' },
      {
        sleep: async () => {
          t += RESTART_WAIT_LIMIT_MS / 2;
        },
        now: () => t,
      },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'server_draining' });
  });

  it('stops waiting when the caller is gone', async () => {
    const fetchMock = stubFetch([
      json(503, { error: 'server_draining' }),
      json(201, { url: '/x' }),
    ]);
    const res = await postThroughRestart(
      '/api/rooms',
      { method: 'POST' },
      { sleep: noSleep, isActive: () => false },
    );
    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// #1415: a lobby join POST that never answered left its row on "Joining" for
// good. With a timeout the request ends in the caller's error path.
describe('postWithBrowserIdentity timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const hangingFetch = () => {
    let seen: AbortSignal | undefined;
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seen = init?.signal ?? undefined;
          seen?.addEventListener('abort', () => reject(seen?.reason));
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, signal: () => seen };
  };

  it('rejects with a TimeoutError and aborts the request once the time is up', async () => {
    vi.useFakeTimers();
    const { signal } = hangingFetch();
    const outcome = postWithBrowserIdentity('/api/lobby', { method: 'POST' }, { timeoutMs: 10_000 })
      .then(() => 'resolved')
      .catch((err: unknown) => (err instanceof DOMException ? err.name : 'other'));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBe('TimeoutError');
    expect(signal()?.aborted).toBe(true);
  });

  it('frees the caller even when the fetch ignores its signal', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const outcome = postWithBrowserIdentity('/api/lobby', { method: 'POST' }, { timeoutMs: 5_000 })
      .then(() => 'resolved')
      .catch((err: unknown) => (err as Error).name);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await outcome).toBe('TimeoutError');
  });

  it('passes an answer through and still honours the caller signal', async () => {
    vi.useFakeTimers();
    stubFetch([json(201, { ok: true })]);
    const res = await postWithBrowserIdentity(
      '/api/lobby',
      { method: 'POST' },
      { timeoutMs: 10_000 },
    );
    expect(res.status).toBe(201);
    await vi.advanceTimersByTimeAsync(20_000); // the cleared timer never fires

    const { signal } = hangingFetch();
    const caller = new AbortController();
    const outcome = postWithBrowserIdentity(
      '/api/lobby',
      { method: 'POST', signal: caller.signal },
      { timeoutMs: 10_000 },
    ).catch((err: unknown) => err);
    caller.abort(new Error('left'));
    expect(signal()?.aborted).toBe(true);
    expect(((await outcome) as Error).message).toBe('left');
  });

  it('sends no signal of its own without a timeout', async () => {
    const fetchMock = stubFetch([json(200, {})]);
    const init = { method: 'GET' };
    await postWithBrowserIdentity('/api/lobby', init);
    // A device id from an earlier test may add a header; the point is no signal.
    const sent = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(sent?.method).toBe('GET');
    expect(sent?.signal).toBeUndefined();
  });
});
