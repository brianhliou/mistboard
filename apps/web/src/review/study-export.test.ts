import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addGameToStudy,
  addTreeToStudy,
  createStudyFromGame,
  createStudyFromTree,
  fetchOwnStudies,
  studyExportMessage,
  studyFromGameExport,
} from './study-export.js';
import type { SerializedTree } from './tree-serialize.js';

const TREE = { rootFen: undefined, nodes: [] } as unknown as SerializedTree;

function stubFetch(impl: (url: string, init: RequestInit) => Partial<Response>) {
  const fetchMock = vi.fn((url: string, init: RequestInit) => Promise.resolve(impl(url, init)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createStudyFromTree', () => {
  it('posts the tree as the first chapter and returns the new id', async () => {
    const fetchMock = stubFetch(() => ({
      ok: true,
      status: 201,
      json: () => Promise.resolve({ study: { id: 'abc123' } }),
    }));
    const result = await createStudyFromTree({ variant: 'xiangqi', name: 'My line', tree: TREE });
    expect(result).toEqual({ ok: true, id: 'abc123' });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/studies');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body.name).toBe('My line');
    // A one-click write to the user's account must not publish anything.
    expect(body.visibility).toBe('private');
    expect(body.chapter.name).toBe('My line');
    expect(body.chapter.variant).toBe('xiangqi');
    expect(body.chapter.root).toEqual(TREE);
  });

  it('reports an unauthenticated caller distinctly from a failure', async () => {
    stubFetch(() => ({ ok: false, status: 401 }));
    expect(await createStudyFromTree({ variant: 'xiangqi', name: 'x', tree: TREE })).toEqual({
      ok: false,
      reason: 'unauthenticated',
    });
  });

  it('treats a server error as a failure', async () => {
    stubFetch(() => ({ ok: false, status: 500 }));
    expect(await createStudyFromTree({ variant: 'xiangqi', name: 'x', tree: TREE })).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('does not throw when the network drops', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    expect(await createStudyFromTree({ variant: 'xiangqi', name: 'x', tree: TREE })).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('fails rather than navigating when the response carries no id', async () => {
    stubFetch(() => ({ ok: true, status: 201, json: () => Promise.resolve({}) }));
    expect(await createStudyFromTree({ variant: 'xiangqi', name: 'x', tree: TREE })).toEqual({
      ok: false,
      reason: 'failed',
    });
  });

  it('tells a signed-out user what to do', () => {
    expect(studyExportMessage('unauthenticated')).toContain('Sign in');
    expect(studyExportMessage('failed')).not.toContain('Sign in');
  });
});

describe('createStudyFromGame (#1363)', () => {
  it('sends only the game id and a name: the server reads the deal', async () => {
    const fetchMock = stubFetch(() => ({
      ok: true,
      status: 201,
      json: () => Promise.resolve({ study: { id: 'fromgame1' } }),
    }));
    const result = await createStudyFromGame({ gameId: 'bq_abc', name: 'Alice vs Bob' });
    expect(result).toEqual({ ok: true, id: 'fromgame1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/studies/from-game');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ gameId: 'bq_abc', name: 'Alice vs Bob' });
  });

  it('reports a refusal (a live or unknown game) as a failure', async () => {
    stubFetch(() => ({ ok: false, status: 404 }));
    expect(await createStudyFromGame({ gameId: 'bq_live', name: 'x' })).toEqual({
      ok: false,
      reason: 'failed',
    });
  });
});

describe('adding to a study the reader has', () => {
  const created = () => ({
    ok: true,
    status: 201,
    json: () => Promise.resolve({ chapter: { id: 'chap2' } }),
  });

  it('posts a tree as the next chapter and returns where it landed', async () => {
    const fetchMock = stubFetch(created);
    expect(
      await addTreeToStudy('study1', { variant: 'xiangqi', name: 'My line', tree: TREE }),
    ).toEqual({ ok: true, id: 'study1', chapterId: 'chap2' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/studies/study1/chapters');
    expect(JSON.parse(init.body as string)).toMatchObject({
      name: 'My line',
      variant: 'xiangqi',
      root: { nodes: [] },
    });
  });

  it('sends only ids and a name for a hidden-deal game', async () => {
    const fetchMock = stubFetch(created);
    expect(await addGameToStudy('study1', { gameId: 'bq_abc', name: 'Alice vs Bob' })).toEqual({
      ok: true,
      id: 'study1',
      chapterId: 'chap2',
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/studies/from-game');
    expect(JSON.parse(init.body as string)).toEqual({
      gameId: 'bq_abc',
      name: 'Alice vs Bob',
      studyId: 'study1',
    });
  });

  it('tells a signed-out reader apart from a list that failed to load', async () => {
    stubFetch(() => ({ ok: false, status: 401 }));
    expect(await fetchOwnStudies()).toEqual({ ok: false, reason: 'unauthenticated' });
    stubFetch(() => ({ ok: false, status: 500 }));
    expect(await fetchOwnStudies()).toEqual({ ok: false, reason: 'failed' });
  });
});

describe('studyFromGameExport', () => {
  it('offers the study for a site game, named after its players', () => {
    expect(
      studyFromGameExport({
        variant: 'banqi',
        game: { roomId: 'bq_abc', mode: 'pvp' },
        players: { red: 'Alice', black: 'Bob' },
        fallbackName: 'Banqi game',
      }).studyExport,
    ).toMatchObject({ variant: 'banqi', name: 'Alice vs Bob', fromGame: { gameId: 'bq_abc' } });
    expect(
      studyFromGameExport({
        variant: 'banqi',
        game: { roomId: 'bq_abc', mode: 'pve' },
        players: { red: 'Alice' },
        fallbackName: 'Banqi game',
      }).studyExport?.name,
    ).toBe('Banqi game');
  });

  it('offers nothing for an imported game: its deal was never ours', () => {
    expect(
      studyFromGameExport({
        variant: 'jieqi',
        game: { roomId: 'jq_imported', mode: 'imported' },
        players: { red: 'A', black: 'B' },
        fallbackName: 'Jieqi game',
      }),
    ).toEqual({});
  });
});
