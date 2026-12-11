import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_SPECS, type GameSpecId, isRetiredGameSpec } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { articles } from './articles-data.js';
import {
  CHINESE_CHECKERS_RULES_HREF,
  chineseCheckersRulesArticleForRoute,
} from './chinese-checkers-rules-route.js';
import { GO_RULES_HREF, goRulesArticleForRoute } from './go-rules-route.js';
import { createGameMetaCard } from './review/game-meta-card.js';
import {
  GATED_RULES_PAGES,
  localizedRulesHref,
  rulesHrefForGameSpec,
  rulesSlugForGameSpec,
} from './variant-public-surfaces.js';

const here = dirname(fileURLToPath(import.meta.url));

// Variants exempt from the link, each with its reason. Every other live
// variant must have a rules page and link its name to it on the info card.
const NO_RULES_PAGE: Partial<Record<GameSpecId, string>> = {
  chess: 'study-only, never a room; /rules/chess is the chess primer, not this spec',
};

/** Every build flag that puts an unlaunched variant on the site, on. */
function stubAllVariantFlags(): void {
  for (const flag of [
    'VITE_CHINESE_CHECKERS_ENABLED',
    'VITE_GOMOKU_ENABLED',
    'VITE_THREE_KINGDOMS_BANQI_ENABLED',
    'VITE_FFQ_BANQI_ENABLED',
    'VITE_GO_ENABLED',
  ]) {
    vi.stubEnv(flag, 'true');
  }
}

const OPEN_GATE = { offered: () => true, admitted: () => true };

/** The gated rules page a flag-gated route serves at a path, with its gate open. */
async function gatedRulesArticle(slug: string, pathname: string): Promise<unknown> {
  return (
    (await chineseCheckersRulesArticleForRoute(slug, null, pathname, OPEN_GATE)) ??
    (await goRulesArticleForRoute(slug, null, pathname, OPEN_GATE))
  );
}

/** Whether a variant has a rules page anywhere: in the article registry, or
 *  served by a flag-gated rules route with its gate open. */
async function hasRulesPage(id: GameSpecId): Promise<boolean> {
  const slug = rulesSlugForGameSpec(id);
  if (articles.some((article) => article.kind === 'rules' && article.slug === slug)) return true;
  return (await gatedRulesArticle(slug, `/rules/${slug}`)) !== null;
}

/** The info card's variant name for a spec, rendered as a room renders it. */
function cardTitle(id: GameSpecId, hrefFor: (id: GameSpecId) => string | null): Element {
  const card = createGameMetaCard({
    variantName: id,
    variantHref: hrefFor(id),
    variantHrefNewTab: true,
    players: [],
    headline: ['Casual'],
  });
  const title = [...card.el.querySelectorAll('a, span')].find((el) => el.textContent === id);
  if (!title) throw new Error(`${id}: no variant name on the card`);
  return title;
}

/** The live variants whose rules page exists but whose card title is not a
 *  link to it, and the ones with no rules page and no named exemption. */
async function missingRulesLinks(hrefFor: (id: GameSpecId) => string | null): Promise<string[]> {
  const problems: string[] = [];
  for (const spec of GAME_SPECS) {
    if (isRetiredGameSpec(spec.id) || NO_RULES_PAGE[spec.id]) continue;
    if (!(await hasRulesPage(spec.id))) {
      problems.push(`${spec.id}: no rules page and no exemption`);
      continue;
    }
    const title = cardTitle(spec.id, hrefFor);
    const slug = rulesSlugForGameSpec(spec.id);
    if (
      !(title instanceof HTMLAnchorElement) ||
      !title.getAttribute('href')?.endsWith(`/rules/${slug}`)
    ) {
      problems.push(`${spec.id}: title is not a link to /rules/${slug}`);
    }
  }
  return problems;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the info card links every variant name to its rules page', () => {
  it('for launched and flag-gated variants alike', async () => {
    stubAllVariantFlags();
    expect(await missingRulesLinks(localizedRulesHref)).toEqual([]);
    // The gated pages link by path in English; the locale case is its own test.
    expect(localizedRulesHref('chinese-checkers')).toBe(CHINESE_CHECKERS_RULES_HREF);
    expect(localizedRulesHref('go')).toBe(GO_RULES_HREF);
  });

  it('planted: the public-only link (how the card was before) misses the gated variants', async () => {
    stubAllVariantFlags();
    expect(await missingRulesLinks(rulesHrefForGameSpec)).toEqual([
      'go: title is not a link to /rules/go',
      'chinese-checkers: title is not a link to /rules/chinese-checkers',
    ]);
    expect(
      await missingRulesLinks((id) => (id === 'xiangqi' ? null : localizedRulesHref(id))),
    ).toEqual(['xiangqi: title is not a link to /rules/xiangqi']);
  });

  it('a gated variant is plain text while its flag is off, as its rules page is not served', () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    expect(localizedRulesHref('chinese-checkers')).toBeNull();
    expect(cardTitle('chinese-checkers', localizedRulesHref)).not.toBeInstanceOf(HTMLAnchorElement);
    // Go's page is admin only: flag off and no admin hint, no link.
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    expect(localizedRulesHref('go')).toBeNull();
  });

  it('every gated rules page is the path its route serves', async () => {
    for (const [id, page] of Object.entries(GATED_RULES_PAGES)) {
      const slug = rulesSlugForGameSpec(id as GameSpecId);
      expect(page.href, id).toBe(`/rules/${slug}`);
      expect(await gatedRulesArticle(slug, page.href), id).not.toBeNull();
    }
    expect(GATED_RULES_PAGES['chinese-checkers']?.href).toBe(CHINESE_CHECKERS_RULES_HREF);
    expect(GATED_RULES_PAGES.go?.href).toBe(GO_RULES_HREF);
  });

  it('links Go to the rules page of the reader’s language', () => {
    vi.stubEnv('VITE_GO_ENABLED', 'true');
    expect(localizedRulesHref('go')).toBe('/rules/go');
    vi.stubGlobal('location', { pathname: '/zh-hant/rules', search: '' });
    expect(localizedRulesHref('go')).toBe('/zh-hant/rules/go');
    vi.unstubAllGlobals();
  });

  it('the room, replay and review cards all take their link from localizedRulesHref', () => {
    for (const file of ['variant-tenant/room-chrome.ts', 'live-render.ts', 'watch-route.ts']) {
      const source = readFileSync(join(here, file), 'utf8');
      expect(source, file).toMatch(/variantHref: localizedRulesHref\(/);
    }
    const review = readFileSync(join(here, 'review/game-review-meta.ts'), 'utf8');
    expect(review).toMatch(/variantHref: localizedRulesHrefForRoom\(/);
  });
});
