import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadArticleI18n } from './article-i18n-runtime.js';
import { buildArticlePage } from './articles.js';
import { mountRulesStudies, RULES_STUDIES_HEADING_ID, rulesStudiesUrl } from './rules-studies.js';
import { type StudySummary, studyCard } from './study-card.js';

// A rules page lists up to three Recommended studies of its own game, between
// its last content section and Common questions (#1480). With none, the page
// carries no trace of the section.

function study(id: string, name: string, description: string): StudySummary {
  return {
    id,
    name,
    description,
    visibility: 'public',
    chapterCount: 2,
    chapterPreview: [{ name: 'Opening' }, { name: 'Endgame' }],
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    featuredAt: '2026-12-02T00:00:00.000Z',
    owner: { handle: 'author', displayName: 'An Author' },
  };
}

function respond(studies: StudySummary[]): ReturnType<typeof vi.fn> {
  return vi.fn(async () => new Response(JSON.stringify({ studies }), { status: 200 }));
}

function headingTexts(page: HTMLElement): string[] {
  return [...page.querySelectorAll('.article-body > h2')].map((h) => h.textContent ?? '');
}

function tocTexts(page: HTMLElement): string[] {
  return [...page.querySelectorAll('.article-toc-sidebar .article-toc-nav > ul > li > a')].map(
    (a) => a.textContent ?? '',
  );
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Recommended studies on a rules page', () => {
  it('leaves an empty hidden slot before Common questions, naming the page game', () => {
    const page = buildArticlePage('banqi');
    const slot = page.querySelector<HTMLElement>('.article-rules-studies-slot');
    expect(slot).not.toBeNull();
    expect(slot!.hidden).toBe(true);
    expect(slot!.childElementCount).toBe(0);
    expect(slot!.dataset.gameSpecId).toBe('banqi');
    let next = slot!.nextElementSibling;
    while (next && next.tagName !== 'H2') next = next.nextElementSibling;
    expect(next?.textContent).toBe('Common questions');
    expect(tocTexts(page)).not.toContain('Recommended studies');
  });

  it('draws the cards, heading and contents entry when the game has studies', async () => {
    const page = buildArticlePage('banqi');
    document.body.append(page);
    const studies = [
      study('s-new', 'Banqi openings', 'How to open a banqi game.'),
      study('s-old', 'Banqi endings', ''),
    ];
    const fetchImpl = respond(studies);
    const onRendered = vi.fn();
    mountRulesStudies(page, onRendered, fetchImpl as unknown as typeof fetch);
    await settle();

    expect(fetchImpl).toHaveBeenCalledWith(rulesStudiesUrl('banqi'), expect.anything());
    expect(rulesStudiesUrl('banqi')).toBe('/api/studies/staff?variant=banqi&limit=3');
    expect(onRendered).toHaveBeenCalledTimes(1);
    expect(page.querySelector('.article-rules-studies-slot')).toBeNull();

    const headings = headingTexts(page);
    const at = headings.indexOf('Recommended studies');
    expect(at).toBeGreaterThan(0);
    expect(headings[at + 1]).toBe('Common questions');
    expect(page.querySelector(`#${RULES_STUDIES_HEADING_ID}`)?.tagName).toBe('H2');

    const cards = [
      ...page.querySelectorAll<HTMLAnchorElement>('.article-rules-studies .study-index__card'),
    ];
    expect(cards.map((c) => c.getAttribute('href'))).toEqual(['/study/s-new', '/study/s-old']);
    expect(cards[0]!.textContent).toContain('Banqi openings');
    expect(cards[0]!.textContent).toContain('An Author');
    // The card is /study's own: chapter names under the title, no description.
    for (const [i, summary] of studies.entries()) {
      expect(cards[i]!.parentElement!.outerHTML).toBe(studyCard(summary).outerHTML);
      expect(cards[i]!.querySelector('.study-index__chapters')?.textContent).toContain('Opening');
    }
    expect(cards[0]!.textContent).not.toContain('How to open a banqi game.');

    const toc = tocTexts(page);
    expect(toc[toc.indexOf('Recommended studies') + 1]).toBe('Common questions');
    page.remove();
  });

  it('removes the slot and adds nothing when the game has no study', async () => {
    const page = buildArticlePage('banqi');
    document.body.append(page);
    const before = headingTexts(page);
    const tocBefore = tocTexts(page);
    const onRendered = vi.fn();
    mountRulesStudies(page, onRendered, respond([]) as unknown as typeof fetch);
    await settle();

    expect(page.querySelector('.article-rules-studies-slot')).toBeNull();
    expect(page.querySelector('.article-rules-studies')).toBeNull();
    expect(headingTexts(page)).toEqual(before);
    expect(tocTexts(page)).toEqual(tocBefore);
    expect(onRendered).not.toHaveBeenCalled();
    page.remove();
  });

  it('treats a failed read as no study', async () => {
    const page = buildArticlePage('banqi');
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 503 }));
    mountRulesStudies(page, () => {}, fetchImpl as unknown as typeof fetch);
    await settle();
    expect(page.querySelector('.article-rules-studies-slot')).toBeNull();
    expect(page.querySelector('.article-rules-studies')).toBeNull();
  });

  it('ignores a list that arrives after the page is torn down', async () => {
    const page = buildArticlePage('banqi');
    document.body.append(page);
    const stop = mountRulesStudies(
      page,
      () => {},
      respond([study('s1', 'Late', '')]) as unknown as typeof fetch,
    );
    stop();
    await settle();
    expect(page.querySelector('.article-rules-studies')).toBeNull();
    page.remove();
  });

  it('names the section in the reader language', async () => {
    await loadArticleI18n('zh-Hans');
    await loadArticleI18n('zh-Hant');
    const hans = buildArticlePage('banqi', 'zh-Hans');
    const hant = buildArticlePage('banqi', 'zh-Hant');
    expect(hans.querySelector<HTMLElement>('.article-rules-studies-slot')?.dataset.heading).toBe(
      '推荐研习',
    );
    expect(hant.querySelector<HTMLElement>('.article-rules-studies-slot')?.dataset.heading).toBe(
      '推薦研習',
    );
  });

  it('puts the slot after the last content section on a page with no questions', () => {
    const order = (slug: string): string[] =>
      [
        ...buildArticlePage(slug).querySelectorAll(
          '.article-body > h2, .article-body > .article-rules-studies-slot',
        ),
      ].map((el) => (el.tagName === 'H2' ? (el.textContent ?? '') : '[slot]'));
    // Before the closing play section.
    expect(order('duck-xiangqi').slice(-3)).toEqual([
      'How games end',
      '[slot]',
      'Play on Mistboard',
    ]);
    // Before the closing links section.
    expect(order('atomic-xiangqi').slice(-3)).toEqual([
      'A sample game',
      '[slot]',
      'Further reading',
    ]);
  });
});

// A fixed 300px card made every rules page with studies scroll sideways at 320px.
it('lets a study card shrink below 300px on the smallest phones', () => {
  const css = readFileSync(
    ['src/study-index.css', 'apps/web/src/study-index.css']
      .map((candidate) => resolve(process.cwd(), candidate))
      .find((candidate) => existsSync(candidate)) as string,
    'utf8',
  );
  expect(css).toContain('repeat(auto-fill, minmax(min(100%, 300px), 1fr))');
});
