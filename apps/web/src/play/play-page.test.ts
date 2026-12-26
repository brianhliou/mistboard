import { GAME_SPECS, type GameSpecId, isPublicGameSpec } from '@mistboard/game';
import { PLAY_PAGES, playPageForGameSpec } from '@mistboard/game/play-pages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { articles } from '../articles-data.js';
import {
  LANDING_BOT_GAME_SPEC_IDS,
  landingBotLadder,
  pveEngineIdForRememberedPick,
} from '../landing-bot-policy.js';
import { setResolvedSignedIn, setResolvedViewerHandle } from '../signed-in-state.js';
import { rulesSlugForGameSpec } from '../variant-public-surfaces.js';
import { webVariantTenantForSpecId } from '../variant-tenant/registry.js';
import { loadPlayOpening } from './play-assets.js';
import { firstLadder, rungTarget, startingRung } from './play-bots.js';
import { mountPlayPage } from './play-page.js';
import { boardIsDrawn, renderPlayPageForPrerender } from './play-prerender.js';

/** Every level the site has for a game: a server that can seat all of them. */
const EVERY = { has: () => true } as unknown as ReadonlySet<string>;
const wholeLadder = (spec: GameSpecId) => landingBotLadder(spec, EVERY, EVERY);

// Production builds with every game on; so do these tests.
const SWITCHES = [
  'THREE_KINGDOMS_BANQI',
  'FFQ_BANQI',
  'GO',
  'GOMOKU',
  'CHINESE_CHECKERS',
  'XIANGQI_MAHJONG',
  'JQE',
];

beforeEach(() => {
  for (const name of SWITCHES) vi.stubEnv(`VITE_${name}_ENABLED`, 'true');
  // The server is silent: the page has to stand on what it brought with it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 503 })),
  );
  window.localStorage?.clear();
});

afterEach(() => {
  setResolvedViewerHandle(undefined);
  setResolvedSignedIn(undefined);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

const mounted = async (slug: string, search = ''): Promise<HTMLElement> => {
  window.history.replaceState(null, '', `/play/${slug}${search}`);
  const root = document.createElement('div');
  document.body.append(root);
  await mountPlayPage(root, PLAY_PAGES.find((page) => page.slug === slug)!);
  return root;
};

describe('the list of play pages', () => {
  // A new game gets its page with its launch: add it to PLAY_PAGE_SLUGS, write
  // copy/<slug>.ts, and record openings/<spec>.json.
  it('has a page for every public game with a bot', () => {
    const missing = LANDING_BOT_GAME_SPEC_IDS.filter(
      (id) => isPublicGameSpec(id) && !playPageForGameSpec(id),
    );
    expect(missing).toEqual([]);
  });

  it('has no page for a game that is not public', () => {
    const known = new Set<string>(GAME_SPECS.map(({ id }) => id));
    for (const { slug, gameSpecId } of PLAY_PAGES) {
      expect(known.has(gameSpecId), slug).toBe(true);
      expect(isPublicGameSpec(gameSpecId), slug).toBe(true);
    }
  });

  it("shares each game's rules page and its address", () => {
    for (const { slug, gameSpecId, rulesSlug } of PLAY_PAGES) {
      expect(rulesSlugForGameSpec(gameSpecId), slug).toBe(rulesSlug);
    }
  });

  // A loader that wraps the client and drops the page's argument would open
  // the room in the URL instead, which a play page does not have.
  it('hands each live client the page it is on', async () => {
    for (const { slug, gameSpecId, start } of PLAY_PAGES) {
      if (start === 'button') continue;
      const load = webVariantTenantForSpecId(gameSpecId)?.loadLiveRoomClient;
      expect((await load?.())?.length, slug).toBe(1);
      expect(
        (await loadPlayOpening(PLAY_PAGES.find((p) => p.slug === slug)!)).state.id,
        slug,
      ).toBeTruthy();
    }
  });

  // Several levels share one bot account, which alone seats its strongest.
  it('asks the server for a different opponent at every level', () => {
    for (const { slug, gameSpecId } of PLAY_PAGES) {
      const targets = firstLadder(gameSpecId).map((rung) => JSON.stringify(rungTarget(rung)));
      expect(targets.length, slug).toBeGreaterThan(0);
      expect(new Set(targets).size, slug).toBe(targets.length);
    }
  });

  it('opens on the level its link named, else the usual one', () => {
    const ladder = firstLadder('xiangqi');
    const level = (asked: string | null) => ladder[startingRung('xiangqi', ladder, asked)]!.name;
    expect(level('fairy-stockfish-xiangqi-level-6')).toBe('Fairy-Stockfish Level 6');
    expect(level('no-such-engine')).toBe(level(null));
    expect(level(null)).toBe('Fairy-Stockfish Level 2');
  });

  // The buttons in articles name levels by the setup dialog's engine ids.
  it('finds every level the articles link to', () => {
    const linked = new Set(
      JSON.stringify(articles).match(/gameSpecId=[a-z0-9-]+&engineId=[a-z0-9-]+/g),
    );
    expect(linked.size).toBeGreaterThan(5);
    for (const link of linked) {
      const params = new URLSearchParams(link);
      const spec = params.get('gameSpecId') as GameSpecId;
      const engineId = params.get('engineId')!;
      if (!playPageForGameSpec(spec)) continue;
      const ladder = wholeLadder(spec);
      const rung = ladder[startingRung(spec, ladder, engineId)]!;
      expect(
        rung.engineId === engineId || pveEngineIdForRememberedPick(spec, rung.botId!) === engineId,
        `${link} opened ${rung.name}`,
      ).toBe(true);
    }
  });
});

describe('a play page', () => {
  it.each(PLAY_PAGES.map(({ slug }) => slug))(
    '%s shows its board before any game',
    async (slug) => {
      const root = await mounted(slug);
      expect(boardIsDrawn(root.innerHTML)).toBe(true);
      expect(root.querySelectorAll('h1')).toHaveLength(1);
      expect(root.querySelector('.play-about')?.textContent?.length).toBeGreaterThan(400);
      // Looking makes no game.
      const posts = vi
        .mocked(fetch)
        .mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
      expect(posts).toEqual([]);
    },
  );

  it('seats the level its link named', async () => {
    const root = await mounted('xiangqi', '?engineId=fairy-stockfish-xiangqi-level-6');
    const select = root.querySelector<HTMLSelectElement>('.play-panel__level select')!;
    expect(select.selectedOptions[0]?.textContent).toBe('Fairy-Stockfish Level 6');
    expect(root.querySelector('.round-table__player--top')?.textContent).toContain('Level 6');
  });

  // Hosted CI and a plain local build set no switch, and bake every page.
  it.each(PLAY_PAGES.map((page) => [page.slug] as const))(
    '%s bakes in a build with no games switched on',
    async (slug) => {
      vi.unstubAllEnvs();
      vi.stubEnv('DEV', false);
      const html = await renderPlayPageForPrerender('en', slug);
      expect(boardIsDrawn(html)).toBe(!html.includes('switched off'));
      expect(html).toContain('play-about');
    },
  );

  it('seats an account under its own name before the first move', async () => {
    const root = await mounted('xiangqi');
    expect(root.textContent).toContain('You');
    expect(root.querySelector('.play-panel__head p')!.textContent).toMatch(/no sign-up/);
    setResolvedViewerHandle('ada', 'Ada L');
    setResolvedSignedIn(true);
    expect(root.textContent).toContain('Ada L');
    expect(root.querySelector('.play-panel__head p')!.textContent).toBe(
      'Chinese chess against the computer.',
    );
  });

  it('keeps its words and says so when the game is switched off', async () => {
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    const root = await mounted('fanfanqi');
    expect(root.querySelector('.play-panel__note')?.textContent).toContain('switched off');
    expect(root.querySelector('[data-board]')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toContain('Fanfanqi');
    expect(root.querySelector('.play-about')).not.toBeNull();
  });
});

describe('the baked pages', () => {
  it('carry the board, with the styles a script would add', async () => {
    window.history.replaceState(null, '', '/play/banqi');
    const html = await renderPlayPageForPrerender('en', 'banqi');
    expect(boardIsDrawn(html)).toBe(true);
    expect(html).toMatch(/^<style>\.banqi-board \{/);
  });

  it('are told apart from a page whose board is empty', () => {
    // Planted failures: what a live client that draws nothing leaves behind.
    expect(boardIsDrawn('<div class="board" data-board="" aria-label="Board"></div>')).toBe(false);
    expect(boardIsDrawn('<div data-board="">\n  </div><div><svg></svg></div>')).toBe(false);
    expect(boardIsDrawn('<div data-board="">\n  <svg></svg></div>')).toBe(true);
  });
});
