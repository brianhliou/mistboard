import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAME_SPECS, type GameSpecId, isRetiredGameSpec } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { articles } from './articles-data.js';
import { createGameMetaCard } from './review/game-meta-card.js';
import { localizedRulesHref, rulesSlugForGameSpec } from './variant-public-surfaces.js';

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

/** Whether a variant has a rules page in the article registry. */
function hasRulesPage(id: GameSpecId): boolean {
  const slug = rulesSlugForGameSpec(id);
  return articles.some((article) => article.kind === 'rules' && article.slug === slug);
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
function missingRulesLinks(hrefFor: (id: GameSpecId) => string | null): string[] {
  const problems: string[] = [];
  for (const spec of GAME_SPECS) {
    if (isRetiredGameSpec(spec.id) || NO_RULES_PAGE[spec.id]) continue;
    if (!hasRulesPage(spec.id)) {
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
  it('for every live variant', () => {
    stubAllVariantFlags();
    expect(missingRulesLinks(localizedRulesHref)).toEqual([]);
  });

  it('planted: a card that loses its link is reported', () => {
    stubAllVariantFlags();
    expect(missingRulesLinks((id) => (id === 'xiangqi' ? null : localizedRulesHref(id)))).toEqual([
      'xiangqi: title is not a link to /rules/xiangqi',
    ]);
  });

  it('links launched Chinese Checkers to its registry rules page, flag or no flag (#1232)', () => {
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    expect(localizedRulesHref('chinese-checkers')).toBe('/rules/chinese-checkers');
    expect(cardTitle('chinese-checkers', localizedRulesHref)).toBeInstanceOf(HTMLAnchorElement);
    expect(articles.some((a) => a.kind === 'rules' && a.slug === 'chinese-checkers')).toBe(true);
  });

  it('links Go to the rules page of the reader’s language', () => {
    // The launched spec is the switch, so the link stays with the play flag off.
    vi.stubEnv('VITE_GO_ENABLED', 'false');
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
