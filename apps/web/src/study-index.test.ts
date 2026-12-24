import { readFileSync } from 'node:fs';
import { createGomokuRoomState, gomokuFen, parseGomokuFen } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountStudyIndex } from './study-index.js';

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  window.history.replaceState({}, '', '/');
});

describe('study index Classical collections tab', () => {
  const card = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    name,
    description: '',
    visibility: 'public',
    chapterCount: 90,
    chapterPreview: [{ name: 'Chapter 1' }],
    updatedAt: '2026-11-17T12:00:00.000Z',
    createdAt: '2026-11-17T12:00:00.000Z',
    owner: { handle: 'mistboard', displayName: 'mistboard' },
    likeCount: 0,
    ...extra,
  });
  const seven = card('uXnuObfx', 'Seven Stars', {
    i18n: { 'zh-Hant': { name: '七星聚會' } },
    owner: { handle: 'teacher', displayName: 'Teacher' },
  });
  const elegant = card('elegant1', 'Elegant Pastime Manual, Vol. 1: 90 classical compositions');

  it('lists five tabs in the rail, Classical collections after Recommended', async () => {
    window.history.replaceState({}, '', '/study');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ studies: [] })),
    );
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelector('.study-index__rail')).not.toBeNull());
    expect(
      [...root.querySelectorAll<HTMLAnchorElement>('.study-index__rail-tab')].map((tab) => [
        tab.getAttribute('aria-label') ?? tab.textContent,
        tab.getAttribute('href'),
      ]),
    ).toEqual([
      ['All studies', '/study'],
      ['My studies', '/study?tab=mine'],
      ['Favorites', '/study?tab=favorites'],
      ['Recommended', '/study?tab=recommended'],
      ['Classical collections', '/study?tab=classical'],
    ]);
    // A phone shows the short label (CSS picks one); both are in the tab.
    const classical = root.querySelector('a.study-index__rail-tab[href="/study?tab=classical"]');
    expect(classical?.querySelector('.study-index__rail-label')?.textContent).toBe(
      'Classical collections',
    );
    expect(classical?.querySelector('.study-index__rail-label-short')?.textContent).toBe(
      'Classical',
    );
  });

  it('fetches the classical list and renders it as the same study cards, paged', async () => {
    window.history.replaceState({}, '', '/study?tab=classical');
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      calls.push(url);
      return url.includes('offset=2')
        ? jsonResponse({ studies: [card('9IIMlPp1', 'Secret in the Tangerine')], hasMore: false })
        : jsonResponse({ studies: [seven, elegant], hasMore: true });
    });
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelectorAll('.study-index__grid > li .study-index__card')).toHaveLength(2),
    );
    expect(calls[0]).toBe('/api/studies/classical?limit=30');
    expect(
      root.querySelector('.study-index__rail [aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('Classical collections');
    expect(
      [...root.querySelectorAll<HTMLAnchorElement>('.study-index__card')].map((a) =>
        a.getAttribute('href'),
      ),
    ).toEqual(['/study/uXnuObfx', '/study/elegant1']);
    expect(root.querySelector('.study-index__name')?.textContent).toBe('Seven Stars');
    expect(root.querySelector('.study-index__thumbnail')).not.toBeNull();
    expect(root.querySelector('.study-index__staff-intro')).toBeNull();
    expect(root.querySelector('.study-index__search input')?.getAttribute('placeholder')).toContain(
      'Classical collections',
    );

    root.querySelector<HTMLButtonElement>('.study-index__more-button')!.click();
    await vi.waitFor(() => expect(root.querySelectorAll('.study-index__card')).toHaveLength(3));
    expect(calls[1]).toBe('/api/studies/classical?limit=30&offset=2');
    expect(root.querySelector('.study-index__more-button')).toBeNull();
  });

  it('localizes the tab, card names and links', async () => {
    window.history.replaceState({}, '', '/zh-hant/study?tab=classical');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ studies: [seven] })),
    );
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__name')?.textContent).toBe('七星聚會'),
    );
    expect(
      root.querySelector('.study-index__rail [aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('古典棋譜集');
    expect(root.querySelector('.study-index__card')?.getAttribute('href')).toBe(
      '/zh-hant/study/uXnuObfx',
    );
  });

  it('searches within the tab', async () => {
    window.history.replaceState({}, '', '/study?tab=classical&q=tangerine');
    const fetcher = vi.fn(async (_input: RequestInfo | URL) => jsonResponse({ studies: [] }));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelector('.study-index__empty')).not.toBeNull());
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('/api/studies/classical?limit=30&q=tangerine');
  });

  it('All studies opens directly on its list, with no classical shelf', async () => {
    window.history.replaceState({}, '', '/study');
    const fetcher = vi.fn(async (_input: RequestInfo | URL) =>
      // A server from before the tab still sends the shelf; the page ignores it.
      jsonResponse({ studies: [card('engine0', 'AB-JChess vs jqe')], classicalStudies: [seven] }),
    );
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelector('.study-index__grid')).not.toBeNull());
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('/api/studies/public?limit=30');
    expect(root.querySelector('.study-index__classical')).toBeNull();
    expect(root.querySelector('.study-index__content h2')).toBeNull();
    expect(
      [...root.querySelector('.study-index__content')!.children].map((child) => child.className),
    ).toEqual(['study-index__toolbar', 'study-index__grid']);
    expect([...root.querySelectorAll('.study-index__name')].map((n) => n.textContent)).toEqual([
      'AB-JChess vs jqe',
    ]);
  });
});

describe('study index Recommended', () => {
  it('loads the public curated collection without repeating badges on its cards', async () => {
    window.history.replaceState({}, '', '/study?tab=recommended');
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(input.toString()).toBe('/api/studies/staff?limit=30');
      return jsonResponse({
        studies: [
          {
            id: 'Dfi3NpRE',
            name: 'Secret in the Tangerine',
            description: 'Archive transcription',
            visibility: 'public',
            chapterCount: 20,
            chapterNames: ['The first game', 'The second game'],
            updatedAt: '2026-07-23T12:00:00.000Z',
            featuredAt: '2026-07-24T12:00:00.000Z',
            owner: { handle: 'mistboard', displayName: 'mistboard' },
            likeCount: 4,
          },
        ],
      });
    });
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__name')?.textContent).toBe('Secret in the Tangerine'),
    );
    expect(
      root.querySelector('.study-index__rail [aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('Recommended');
    expect(root.querySelector('.study-index__staff-intro')?.textContent).toContain(
      'Curated by Mistboard',
    );
    expect(root.querySelector('.study-index__staff-badge')).toBeNull();
    expect(
      root.querySelector<HTMLImageElement>('.study-index__thumbnail img')?.getAttribute('src'),
    ).toBe('/study-thumbnails/tangerine-vol-1.webp');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('opens Recommended from an old ?tab=staff link, public when the collection is empty', async () => {
    window.history.replaceState({}, '', '/study?tab=staff');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ studies: [] })),
    );
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__empty')?.textContent).toBe(
        'No recommended studies yet.',
      ),
    );
    expect(root.querySelector('.dxq-postgame__error')).toBeNull();
    expect(
      root.querySelector('.study-index__rail [aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('Recommended');
    expect(root.querySelector('.study-index__staff-intro')).not.toBeNull();
  });
});

// Chapter names flow inline in the card, so "+N more" costs a few words, not
// a row: a card names every chapter the server previews (four) and appends the
// count of the rest.
describe('study index card chapter previews', () => {
  const study = (id: string, chapterCount: number) => ({
    id,
    name: `Study ${id}`,
    description: '',
    visibility: 'public',
    chapterCount,
    chapterPreview: Array.from({ length: Math.min(chapterCount, 6) }, (_, i) => ({
      name: `Puzzle ${i + 1}`,
    })),
    updatedAt: '2026-11-17T12:00:00.000Z',
    owner: { handle: 'mistboard', displayName: 'mistboard' },
    likeCount: 0,
  });

  it('names up to six chapters, then "+N more" for the rest', async () => {
    window.history.replaceState({}, '', '/study');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          studies: [study('one', 1), study('six', 6), study('seven', 7), study('ten', 10)],
        }),
      ),
    );
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelectorAll('.study-index__card')).toHaveLength(4));
    const rows = [...root.querySelectorAll('.study-index__chapters')].map((list) =>
      [...list.children].map((row) => row.textContent),
    );
    expect(rows).toEqual([
      ['Puzzle 1'],
      ['Puzzle 1', 'Puzzle 2', 'Puzzle 3', 'Puzzle 4', 'Puzzle 5', 'Puzzle 6'],
      ['Puzzle 1', 'Puzzle 2', 'Puzzle 3', 'Puzzle 4', 'Puzzle 5', 'Puzzle 6', '+1 more'],
      ['Puzzle 1', 'Puzzle 2', 'Puzzle 3', 'Puzzle 4', 'Puzzle 5', 'Puzzle 6', '+4 more'],
    ]);
  });

  it('names at most three long chapters, so a card of long names stays short', async () => {
    window.history.replaceState({}, '', '/study');
    const long = (id: string, names: string[], chapterCount: number) => ({
      ...study(id, chapterCount),
      chapterPreview: names.map((name) => ({ name })),
    });
    const games = [1, 2, 3, 4, 5, 6].map((n) => `Game ${n}: Pikafish vs Fairy-Stockfish, 1-0`);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          studies: [
            long('long', games, 38),
            long('mixed', ['Intro', games[0], 'Notes', games[1], games[2], games[3]], 6),
            long('cjk', ['一九五六年全国象棋个人赛', '二', '三', '四', '五', '六'], 6),
          ],
        }),
      ),
    );
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelectorAll('.study-index__card')).toHaveLength(3));
    const rows = [...root.querySelectorAll('.study-index__chapters')].map((list) =>
      [...list.children].map((row) => row.textContent),
    );
    expect(rows).toEqual([
      [games[0], games[1], games[2], '+35 more'],
      ['Intro', games[0], 'Notes', games[1], games[2], '+1 more'],
      ['一九五六年全国象棋个人赛', '二', '三', '四', '五', '六'],
    ]);
  });

  // The 2026-11-28 cards reserved two title lines, two meta lines and four
  // chapter rows in every card, which left a one-chapter study on a phone with a
  // blank block. Height now comes from the content, equalised only across a
  // grid row (subgrid); this pins the stylesheet against the reservations
  // coming back.
  it('reserves no title, meta or chapter rows in the stylesheet', () => {
    // Relative to the web workspace, where vitest runs (as css-descender-clip.test.ts).
    const css = readFileSync('src/study-index.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const block = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`));
      expect(match, selector).not.toBeNull();
      return match![1];
    };
    for (const selector of ['.study-index__card', '.study-index__name', '.study-index__meta']) {
      expect(block(selector), selector).not.toMatch(/(?:^|[\s;])(?:min-)?height\s*:/);
    }
    // A long title shows whole, here and on the rules pages.
    expect(block('.study-index__name')).not.toMatch(/line-clamp|ellipsis/);
    const chapters = block('.study-index__chapters');
    expect(chapters).not.toMatch(/grid-template-rows/);
    expect(chapters).toMatch(/flex-wrap:\s*wrap/);
    expect(block('.study-index__card')).toMatch(/grid-template-rows:\s*subgrid/);
  });
});

describe('study index owner names (#1238)', () => {
  const study = (id: string, owner: Record<string, unknown>) => ({
    id,
    name: `Study ${id}`,
    description: '',
    visibility: 'public',
    chapterCount: 1,
    chapterNames: ['One'],
    updatedAt: '2026-07-23T12:00:00.000Z',
    createdAt: '2026-07-23T12:00:00.000Z',
    owner,
    likeCount: 2,
  });

  async function mountCards(): Promise<HTMLElement[]> {
    window.history.replaceState({}, '', '/study?tab=recommended');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          studies: [
            study('titled', {
              handle: 'master',
              displayName: 'Master',
              title: 'xgm',
              flair: 'zodiac-tiger',
            }),
            study('plain', { handle: 'plain', displayName: 'Plain', title: null, flair: null }),
          ],
        }),
      ),
    );
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(root.querySelectorAll('.study-index__meta')).toHaveLength(2));
    return [...root.querySelectorAll<HTMLElement>('.study-index__meta')];
  }

  it('badges a titled owner before the name and flairs it after; a bare owner keeps its text', async () => {
    const [titled, plain] = await mountCards();
    const owner = titled?.querySelector('.study-index__owner');
    expect(owner?.firstElementChild?.classList.contains('title-badge')).toBe(true);
    expect(owner?.querySelector('.player-name-text')?.textContent).toBe('Master');
    expect(owner?.lastElementChild?.classList.contains('flair')).toBe(true);
    // Never a link inside the card's own link.
    expect(owner?.closest('a')?.querySelector('a')).toBeNull();
    expect(titled?.textContent).toMatch(/^♥ 2 · XGMMaster · /);
    // No title, no flair: the plain text line it always was.
    expect(plain?.childNodes).toHaveLength(1);
    expect(plain?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(plain?.textContent).toMatch(/^♥ 2 · Plain · /);
  });

  it('keeps the title and drops the flair when the viewer turns player flair off', async () => {
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        get length() {
          return values.size;
        },
        clear: () => values.clear(),
        getItem: (key: string) => values.get(key) ?? null,
        key: (index: number) => Array.from(values.keys())[index] ?? null,
        removeItem: (key: string) => values.delete(key),
        setItem: (key: string, value: string) => values.set(key, value),
      } satisfies Storage,
    });
    try {
      const { writeDisplayPreference } = await import('./display-preferences.js');
      writeDisplayPreference('playerFlairs', false);
      const [titled] = await mountCards();
      expect(titled?.querySelector('.title-badge')?.textContent).toBe('XGM');
      expect(titled?.querySelector('.flair')).toBeNull();
    } finally {
      Reflect.deleteProperty(window, 'localStorage');
    }
  });
});

// The rail used to be plain links, so every tab was a full page load that put up
// the "Loading studies" notice until the list arrived: on a slow connection a
// flash per click. It now stays on the page.
describe('study index tab switching', () => {
  const card = (id: string) => ({
    id,
    name: id,
    description: '',
    visibility: 'public',
    chapterCount: 1,
    chapterPreview: [{ name: 'One' }],
    updatedAt: '2026-11-17T12:00:00.000Z',
    owner: { handle: 'mistboard', displayName: 'mistboard' },
    likeCount: 0,
  });

  type Pending = { url: string; resolve: (body: unknown) => void };

  // Each fetch waits until the test answers it, in whatever order it likes.
  function deferredFetch() {
    const pending: Pending[] = [];
    const fetcher = vi.fn(
      (input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          pending.push({ url: input.toString(), resolve: (body) => resolve(jsonResponse(body)) });
        }),
    );
    return { pending, fetcher };
  }

  function answer(pending: Pending[], url: string, body: unknown): void {
    const index = pending.findIndex((entry) => entry.url === url);
    if (index < 0) throw new Error(`no pending fetch for ${url}`);
    const [entry] = pending.splice(index, 1);
    entry!.resolve(body);
  }

  function railTab(root: HTMLElement, tab: string): HTMLAnchorElement {
    return root.querySelector<HTMLAnchorElement>(`.study-index__rail-tab[data-tab="${tab}"]`)!;
  }

  const names = (root: HTMLElement) =>
    [...root.querySelectorAll('.study-index__name')].map((n) => n.textContent);

  it('keeps the cards up while the next tab loads, and a slow earlier answer cannot overwrite a later click', async () => {
    window.history.replaceState({}, '', '/study');
    const { pending, fetcher } = deferredFetch();
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);

    // First load with nothing on screen: the full notice.
    expect(root.textContent).toContain('Loading studies');
    answer(pending, '/api/studies/public?limit=30', { studies: [card('public-a')] });
    await vi.waitFor(() => expect(names(root)).toEqual(['public-a']));

    railTab(root, 'classical').click();
    expect(window.location.search).toBe('?tab=classical');
    // The old cards stay, dimmed; the pressed tab lights at once.
    expect(root.textContent).not.toContain('Loading studies');
    expect(names(root)).toEqual(['public-a']);
    expect(root.querySelector('main.study-index')?.classList.contains('is-pending')).toBe(true);
    expect(railTab(root, 'classical').getAttribute('aria-current')).toBe('page');

    railTab(root, 'recommended').click();
    expect(window.location.search).toBe('?tab=recommended');

    // The later click answers first, then the slow earlier one lands.
    answer(pending, '/api/studies/staff?limit=30', { studies: [card('pick-a')] });
    await vi.waitFor(() => expect(names(root)).toEqual(['pick-a']));
    answer(pending, '/api/studies/classical?limit=30', { studies: [card('classical-a')] });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(names(root)).toEqual(['pick-a']);
    expect(root.querySelector('main.study-index')?.classList.contains('is-pending')).toBe(false);
    expect(
      root.querySelector('.study-index__rail [aria-current="page"]')?.getAttribute('aria-label'),
    ).toBe('Recommended');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('renders a tab already seen from memory at once, then refreshes it behind', async () => {
    window.history.replaceState({}, '', '/study');
    const { pending, fetcher } = deferredFetch();
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    answer(pending, '/api/studies/public?limit=30', { studies: [card('public-a')] });
    await vi.waitFor(() => expect(names(root)).toEqual(['public-a']));

    railTab(root, 'classical').click();
    answer(pending, '/api/studies/classical?limit=30', { studies: [card('classical-a')] });
    await vi.waitFor(() => expect(names(root)).toEqual(['classical-a']));

    // Back to All studies: drawn from memory in the same tick, nothing pending.
    railTab(root, 'all').click();
    expect(window.location.search).toBe('');
    expect(names(root)).toEqual(['public-a']);
    expect(root.querySelector('main.study-index')?.classList.contains('is-pending')).toBe(false);
    // The refresh is in flight behind it, and its answer replaces the list.
    expect(pending.map((entry) => entry.url)).toEqual(['/api/studies/public?limit=30']);
    answer(pending, '/api/studies/public?limit=30', {
      studies: [card('public-b'), card('public-a')],
    });
    await vi.waitFor(() => expect(names(root)).toEqual(['public-b', 'public-a']));
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('follows the browser back button through the same memory', async () => {
    window.history.replaceState({}, '', '/study');
    const fetcher = vi.fn(async (input: RequestInfo | URL) =>
      jsonResponse({
        studies: [card(input.toString().includes('classical') ? 'classical-a' : 'public-a')],
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    mountStudyIndex(root);
    await vi.waitFor(() => expect(names(root)).toEqual(['public-a']));
    railTab(root, 'classical').click();
    await vi.waitFor(() => expect(names(root)).toEqual(['classical-a']));

    window.history.replaceState({}, '', '/study');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(names(root)).toEqual(['public-a']);
    expect(root.querySelector('.study-index__rail [aria-current="page"]')?.textContent).toBe(
      'All studies',
    );
  });
});

// Chapter names on a card are authored text with a per-locale overlay, exactly
// like the study title. The list endpoint used to send bare names, so a Chinese
// reader got the English chapter list under a translated title.
describe('study index chapter previews', () => {
  it('localizes chapter names from the preview overlay, per chapter', async () => {
    window.history.replaceState({}, '', '/zh-hant/study?tab=recommended');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          studies: [
            {
              id: 'Dfi3NpRE',
              name: 'Secret in the Tangerine',
              description: 'Archive transcription',
              i18n: { 'zh-Hant': { name: '橘中秘' } },
              visibility: 'public',
              chapterCount: 3,
              chapterPreview: [
                {
                  name: 'Rank chariot vs file chariot',
                  i18n: { 'zh-Hant': { name: '順砲橫車破直車棄馬局' } },
                },
                { name: 'An untranslated chapter', i18n: {} },
              ],
              chapterNames: ['Rank chariot vs file chariot', 'An untranslated chapter'],
              updatedAt: '2026-07-23T12:00:00.000Z',
              owner: { handle: 'mistboard', displayName: 'mistboard' },
              likeCount: 4,
            },
          ],
        }),
      ),
    );
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__name')?.textContent).toBe('橘中秘'),
    );
    const chapters = [...root.querySelectorAll('.study-index__chapter')].map(
      (row) => row.textContent,
    );
    // The translated chapter reads in the viewer's locale; the untranslated one
    // falls back to its base name rather than blanking.
    expect(chapters[0]).toBe('順砲橫車破直車棄馬局');
    expect(chapters[1]).toBe('An untranslated chapter');
  });

  it('still renders names from a server that predates the preview overlay', async () => {
    window.history.replaceState({}, '', '/study?tab=recommended');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          studies: [
            {
              id: 'Dfi3NpRE',
              name: 'Secret in the Tangerine',
              description: 'Archive transcription',
              visibility: 'public',
              chapterCount: 3,
              chapterNames: ['The first game', 'The second game'],
              updatedAt: '2026-07-23T12:00:00.000Z',
              owner: { handle: 'mistboard', displayName: 'mistboard' },
              likeCount: 4,
            },
          ],
        }),
      ),
    );
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__chapter')?.textContent).toBe('The first game'),
    );
    expect(root.querySelector('.study-index__chapter--more')?.textContent).toBe('+1 more');
  });
});

// The browse fetched 30 and rendered them with no way to ask for the rest, so
// once the classical-manual library passed 30 studies a third of the shelf was
// unreachable from the index (2026-09-22, 42 public studies).
describe('study index paging', () => {
  const card = (id: string, name: string) => ({
    id,
    name,
    description: '',
    visibility: 'public',
    chapterCount: 1,
    chapterNames: ['One'],
    updatedAt: '2026-09-22T12:00:00.000Z',
    owner: { handle: 'mistboard', displayName: 'mistboard' },
    likeCount: 0,
  });

  it('offers another page only when there is one, and appends it in place', async () => {
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      calls.push(url);
      return url.includes('offset=1')
        ? jsonResponse({ studies: [card('b2', 'Second page')], hasMore: false })
        : jsonResponse({ studies: [card('a1', 'First page')], hasMore: true });
    });
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__name')?.textContent).toBe('First page'),
    );
    expect(calls[0]).toBe('/api/studies/public?limit=30');

    const more = root.querySelector<HTMLButtonElement>('.study-index__more-button');
    expect(more?.textContent).toBe('More studies');
    more?.click();

    await vi.waitFor(() => expect(root.querySelectorAll('.study-index__name')).toHaveLength(2));
    // The second page is appended, not swapped in.
    expect([...root.querySelectorAll('.study-index__name')].map((n) => n.textContent)).toEqual([
      'First page',
      'Second page',
    ]);
    // Offset is the count already on screen, not a page number.
    expect(calls[1]).toBe('/api/studies/public?limit=30&offset=1');
    // hasMore false on the last page retires the control.
    expect(root.querySelector('.study-index__more-button')).toBeNull();
  });

  it('shows no control when the first page is the whole list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ studies: [card('a1', 'Only page')], hasMore: false })),
    );
    const root = document.createElement('div');
    document.body.append(root);

    mountStudyIndex(root);

    await vi.waitFor(() =>
      expect(root.querySelector('.study-index__name')?.textContent).toBe('Only page'),
    );
    expect(root.querySelector('.study-index__more-button')).toBeNull();
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('public Gomoku study creation', () => {
  const dealtFen = gomokuFen(
    createGomokuRoomState('index', {
      stones: [{ square: 'h8', color: 'black' }],
      turn: 'white',
    }),
  );
  for (const fen of ['', dealtFen]) {
    it(`creates a public chapter with ${fen ? 'a pasted dealt position' : 'an empty position'}`, async () => {
      const fetcher = vi.fn(async (_input: RequestInfo | URL, options?: RequestInit) => {
        if (options?.method === 'POST') return jsonResponse({ study: { id: 'created' } });
        return jsonResponse({ studies: [] });
      });
      vi.stubGlobal('fetch', fetcher);
      const root = document.createElement('div');
      document.body.append(root);
      mountStudyIndex(root);
      await vi.waitFor(() => expect(root.querySelector('.study-index__create')).not.toBeNull());
      root.querySelector<HTMLButtonElement>('.study-index__create')!.click();
      const dialog = document.querySelector<HTMLDialogElement>('[data-create-study]')!;
      const selects = dialog.querySelectorAll('select');
      const variant = selects[1]!;
      expect([...variant.options].map((option) => option.value)).toContain('gomoku');
      variant.value = 'gomoku';
      variant.dispatchEvent(new Event('change'));
      selects[0]!.value = 'public';
      const inputs = dialog.querySelectorAll('input');
      inputs[0]!.value = 'Gomoku lesson';
      inputs[1]!.value = fen;
      dialog
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await vi.waitFor(() =>
        expect(fetcher.mock.calls.some((call) => call[1]?.method === 'POST')).toBe(true),
      );
      const post = fetcher.mock.calls.find((call) => call[1]?.method === 'POST')!;
      expect(post[0]).toBe('/api/studies');
      const body = JSON.parse(post[1]!.body as string);
      expect(body.visibility).toBe('public');
      expect(body.chapter.variant).toBe('gomoku');
      expect(body.chapter.root.root.children).toEqual([]);
      if (!fen) {
        expect(body.chapter.root.rootFen).toBeUndefined();
        return;
      }
      const parsed = parseGomokuFen(body.chapter.root.rootFen);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(parsed.state.board.filter(Boolean)).toHaveLength(1);
      expect(parsed.state.status).toEqual({ type: 'playing', turn: 'white' });
      expect(body.chapter.root.rootFen).toBe(fen);
    });
  }
});
