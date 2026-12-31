import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isArticleTranslationPublished, translateArticle } from './article-i18n.js';
import { hasSiteByline } from './articles/site-author.js';
import { buildArticlePage } from './articles.js';
import { articles } from './articles-data.js';
import { mountCreators } from './creators-page.js';
import { ABJCHESS_BROWSER_BUILD_URL, KATAGO_BROWSER_BUILD_URL } from './engine-credits.js';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import {
  ARTICLE_ROUTE_CLASS,
  articlesIndexPrerenderHead,
  mountAbout,
  mountArticle,
  mountArticlesIndex,
  mountContact,
  mountFaq,
  mountNews,
  mountNotFound,
  mountPatron,
  mountPrivacy,
  mountRulesIndex,
  mountSource,
  mountTerms,
  PIECE_SET_SOURCE_URLS,
  renderArticlePageShellForPrerender,
  renderArticlesIndexShellForPrerender,
  renderRulesIndexShellForPrerender,
  rulesArticleRoute,
  rulesIndexPrerenderHead,
  scrollToLocationHash,
} from './pages-static.js';

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('static pages', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/about');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('states the promise right after the mission line', () => {
    const root = document.createElement('main');
    document.body.append(root);
    mountAbout(root);

    const mission = root.querySelector('.about-mission');
    const promise = mission?.nextElementSibling;
    expect(promise?.classList.contains('about-promise')).toBe(true);
    expect(promise?.textContent).toBe(
      'Our promise: playing here stays free, and the code stays open.',
    );
  });

  it('renders the about page without fetching game totals', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal('fetch', fetchMock);

    const root = document.createElement('main');
    document.body.append(root);
    mountAbout(root);

    expect(root.querySelector('.static-page-rail')).not.toBeNull();
    expect(
      root.querySelector<HTMLAnchorElement>('.static-page-rail-link.active')?.textContent,
    ).toBe('About Mistboard');
    expect(
      root
        .querySelector<HTMLAnchorElement>('.static-page-rail-link.active')
        ?.getAttribute('aria-current'),
    ).toBe('page');
    expect(
      Array.from(root.querySelectorAll<HTMLAnchorElement>('.static-page-rail-link')).map(
        (link) => link.textContent,
      ),
    ).toEqual([
      'About Mistboard',
      'Statistics',
      'Mistboard updates',
      'Changelog',
      'FAQ',
      'Contact',
      'Is Mistboard lagging?',
      'Title verification',
      'Mistboard Patron↗',
      'Terms of Use',
      'Privacy',
      'Source code',
      'Contribute',
      'Work with us',
      'Engine champions',
      'Developers',
      'Game data↗',
      'API',
      'Thank you',
    ]);
    expect(
      [...root.querySelectorAll('.static-page-rail-group')].map((group) =>
        [...group.querySelectorAll('a')].map((link) => link.getAttribute('href')),
      ),
    ).toEqual([
      [
        '/about',
        '/stats',
        '/feed',
        '/changelog',
        '/faq',
        '/contact',
        '/lag',
        '/verify-title',
        '/patron',
        '/terms',
        '/privacy',
      ],
      [
        '/source',
        '/contribute',
        '/creators',
        '/champions',
        '/developers',
        '/data',
        '/api-docs',
        '/thanks',
      ],
    ]);
    // Game totals live only on /stats (linked from the rail above); About
    // neither fetches nor shows them.
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/stats/public', expect.anything());
    expect(root.querySelector('.platform-activity')).toBeNull();
    expect(root.textContent).not.toContain('Player game activity');
  });

  it('says who builds Mistboard and how articles are made, with an anchor the byline links to', () => {
    const root = document.createElement('main');
    document.body.append(root);
    mountAbout(root);

    const who = root.querySelector('#who');
    expect(who?.tagName).toBe('H2');
    expect(who?.textContent).toBe('Who builds Mistboard');
    expect(who?.nextElementSibling?.textContent).toContain(
      'Brian H. Liou designs, builds and runs Mistboard',
    );
    const site = who?.nextElementSibling?.querySelector<HTMLAnchorElement>(
      'a[href="https://brianhliou.com"]',
    );
    expect(site?.textContent).toBe('brianhliou.com');
    expect(site?.getAttribute('rel')).toContain('noopener');
    const articlesHeading = root.querySelector('#articles');
    expect(articlesHeading?.textContent).toBe('How articles are made');
    expect(articlesHeading?.nextElementSibling?.textContent).toContain('drafted with Claude');
  });

  it('localizes the who and articles sections on a zh page', () => {
    window.history.replaceState(null, '', '/zh-hans/about');
    const root = document.createElement('main');
    document.body.append(root);
    mountAbout(root);

    const who = root.querySelector('#who');
    expect(who?.textContent).toBe('谁在打造 Mistboard');
    expect(who?.hasAttribute('lang')).toBe(false);
    expect(root.querySelector('#articles')?.nextElementSibling?.textContent).toContain('机器翻译');
  });

  it('localizes Traditional Chinese about copy', () => {
    window.history.replaceState(null, '', '/zh-hant/about');

    const root = document.createElement('main');
    document.body.append(root);
    mountAbout(root);

    expect(root.querySelector('h1')?.textContent).toBe('關於 Mistboard');
    expect(root.textContent).toContain('公平對弈，規則公開');
    expect(root.textContent).not.toContain('玩家對局活動');
  });

  it('localizes Traditional Chinese source page chrome', () => {
    window.history.replaceState(null, '', '/zh-hant/source');

    const root = document.createElement('main');
    document.body.append(root);
    mountSource(root);

    expect(root.querySelector('h1')?.textContent).toBe('原始碼');
    expect(root.querySelector('.static-page-rail-link.active')?.textContent).toBe('原始碼');
    expect(root.textContent).toContain('專案原始碼');
    expect(root.textContent).toContain('GitHub 儲存庫');
    expect(root.textContent).toContain('第三方元件');
    expect(root.textContent).toContain('專案身份');
  });

  it.each([
    ['/source', ['Developers', 'API', 'Game data', 'Contribute', 'Thank you']],
    ['/zh-hans/source', ['开发者', 'API 文档', '对局数据', '参与贡献', '致谢']],
    ['/zh-hant/source', ['開發者', 'API 文件', '對局資料', '參與貢獻', '致謝']],
  ] as const)('preserves resource links in the source page content at %s', (path, labels) => {
    window.history.replaceState(null, '', path);
    const root = document.createElement('main');
    mountSource(root);

    // /contribute has zh pages; the rest are English only.
    const zh = /^\/zh-han[st]/.exec(path)?.[0] ?? '';
    const destinations = ['/developers', '/api-docs', '/data', `${zh}/contribute`, '/thanks'];
    for (const [index, href] of destinations.entries()) {
      expect(root.querySelector(`.source-section a[href="${href}"]`)?.textContent).toBe(
        labels[index],
      );
    }
  });

  it.each([
    ['/creators', 'title verification'],
    ['/zh-hans/creators', '称号认证'],
    ['/zh-hant/creators', '稱號認證'],
  ])('keeps title verification in the creators page content at %s', (path, label) => {
    window.history.replaceState(null, '', path);
    const root = document.createElement('main');
    mountCreators(root);

    expect(root.querySelector('.creators-section a[href="/verify-title"]')?.textContent).toBe(
      label,
    );
  });

  it('credits Pikafish on the source page with its site, repository and the CC0 net it runs on', () => {
    const cases = [
      [
        '/source',
        'Pikafish by the Pikafish developers',
        'https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE',
      ],
      [
        '/zh-hans/source',
        '皮卡鱼（Pikafish）',
        'https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE',
      ],
      [
        '/zh-hant/source',
        '皮卡魚（Pikafish）',
        'https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE',
      ],
    ] as const;
    for (const [path, credit, licenseUrl] of cases) {
      window.history.replaceState(null, '', path);
      const root = document.createElement('main');
      document.body.append(root);
      mountSource(root);

      const line = root.querySelector('.source-credit-pikafish');
      expect(line, path).not.toBeNull();
      expect(line?.textContent).toContain(credit);
      const hrefs = [...(line?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'));
      expect(hrefs).toEqual([
        'https://github.com/official-pikafish/Pikafish',
        'https://pikafish.com/',
        licenseUrl,
      ]);
      expect(line?.textContent).not.toContain('\u2014');
      root.remove();
    }
  });

  it('links the source offer of every patched GPL engine the browser runs, and the pinned Stockfish', () => {
    window.history.replaceState(null, '', '/source');
    const root = document.createElement('main');
    mountSource(root);
    for (const [href, text] of [
      ['/engine/fairy-stockfish/README.md', 'Fairy-Stockfish browser build'],
      ['/engine/pikafish/README.md', 'Pikafish browser build'],
      [
        'https://github.com/official-stockfish/Stockfish/tree/cb3d4ee9b47d0c5aae855b12379378ea1439675c',
        'Stockfish',
      ],
    ] as const) {
      const link = root.querySelector(`a[href="${href}"]`);
      expect(link, href).not.toBeNull();
      expect(link?.textContent).toContain(text);
      expect(link?.textContent).toContain('GPL-3.0');
      expect(link?.textContent).not.toContain('—');
    }
    expect(root.textContent).not.toContain('GPL family');
    // The link names the commit the server builds; a pin bump moves both.
    // import.meta.url is not a file: URL under the vite transform, so resolve
    // from the working directory (the workspace root or the repo root).
    const refPath = ['../../stockfish.ref', 'stockfish.ref']
      .map((candidate) => resolve(process.cwd(), candidate))
      .find((candidate) => existsSync(candidate));
    const pin = readFileSync(refPath as string, 'utf8').split('\n')[0];
    expect(
      root.querySelector(`a[href="https://github.com/official-stockfish/Stockfish/tree/${pin}"]`),
    ).not.toBeNull();
  });

  it.each([
    ['/zh-hans/source', 'zh-Hans', '浏览器构建'],
    ['/zh-hant/source', 'zh-Hant', '瀏覽器建置'],
  ] as const)(
    'links both patched browser builds in translation on %s',
    async (path, locale, build) => {
      await ensureLocaleCatalog(locale);
      window.history.replaceState(null, '', path);
      const root = document.createElement('main');
      mountSource(root);
      for (const href of ['/engine/fairy-stockfish/README.md', '/engine/pikafish/README.md']) {
        const text = root.querySelector(`a[href="${href}"]`)?.textContent ?? '';
        expect(text, href).toContain(build);
        expect(text, href).toContain('GPL-3.0');
        expect(text, href).not.toContain('browser build');
      }
    },
  );

  it.each([
    ['/source', 'en', 'tagged copy'],
    ['/zh-hans/source', 'zh-Hans', '标签'],
    ['/zh-hant/source', 'zh-Hant', '標籤'],
  ] as const)(
    'gives our tagged copy as the exact source of each forked engine, beside its upstream, on %s',
    async (path, locale, tagged) => {
      await ensureLocaleCatalog(locale);
      vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
      window.history.replaceState(null, '', path);
      const root = document.createElement('main');
      mountSource(root);
      for (const [copy, upstream, name] of [
        [
          'https://github.com/brianhliou/Fairy-Stockfish/tree/mistboard-1b5bdd40499b',
          'https://github.com/fairy-stockfish/Fairy-Stockfish',
          'Fairy-Stockfish',
        ],
        [
          'https://github.com/brianhliou/pikafish-jieqi-wasm/tree/mistboard-6a59ee2f7b10',
          'https://github.com/official-pikafish/Pikafish',
          locale === 'en' ? 'Pikafish' : locale === 'zh-Hans' ? '皮卡鱼' : '皮卡魚',
        ],
        [
          'https://github.com/brianhliou/rapfi/tree/mistboard-1387d1131219',
          'https://github.com/dotb1ue/rapfi',
          'Rapfi',
        ],
      ] as const) {
        const link = root.querySelector(`a[href="${copy}"]`);
        expect(link, copy).not.toBeNull();
        expect(link?.textContent).toContain(name);
        expect(link?.textContent).toContain(tagged);
        expect(link?.textContent).toContain('GPL-3.0');
        expect(link?.textContent).not.toContain('—');
        // The upstream project keeps its own credit link.
        expect(root.querySelector(`a[href="${upstream}"]`), upstream).not.toBeNull();
      }
    },
  );

  it.each([
    ['/source', 'en', 'Gomoku', 'neural networks', 'browser build', 'eight'],
    ['/zh-hans/source', 'zh-Hans', '五子棋', '神经网络', '浏览器构建', '八个'],
    ['/zh-hant/source', 'zh-Hant', '五子棋', '神經網路', '瀏覽器建置', '八個'],
  ] as const)(
    'credits Rapfi code, networks and build on %s when enabled',
    async (path, locale, game, networks, build, levels) => {
      await ensureLocaleCatalog(locale);
      vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
      window.history.replaceState(null, '', path);
      const root = document.createElement('main');
      mountSource(root);
      const engine = root.querySelector('a[href="https://github.com/dotb1ue/rapfi"]');
      expect(engine?.textContent).toContain('dhbloo');
      expect(engine?.textContent).toContain(game);
      expect(engine?.textContent).toContain(levels);
      expect(engine?.textContent).toContain('GPL-3.0');
      const weights = root.querySelector('a[href="/engine/rapfi/NETWORKS-CC0.txt"]');
      expect(weights?.textContent).toContain(networks);
      expect(weights?.textContent).toContain('CC0 1.0');
      const wasm = root.querySelector('a[href="https://github.com/brianhliou/rapfi-wasm"]');
      expect(wasm?.textContent).toContain(build);
      expect(wasm?.textContent).toContain('Brian H. Liou');
      for (const link of [engine, weights, wasm]) {
        expect(link).not.toBeNull();
        expect(link?.getAttribute('rel')).toContain('noopener');
        expect(link?.textContent).not.toContain('—');
      }
    },
  );

  it.each([false, true])('omits every Rapfi source credit with the flag off (DEV=%s)', (dev) => {
    vi.stubEnv('DEV', dev);
    for (const flag of [undefined, 'false']) {
      vi.stubEnv('VITE_GOMOKU_ENABLED', flag);
      for (const path of ['/source', '/zh-hans/source', '/zh-hant/source']) {
        window.history.replaceState(null, '', path);
        const root = document.createElement('main');
        mountSource(root);
        expect(root.outerHTML).not.toMatch(/rapfi|gomoku|五子棋/i);
        expect(root.querySelector('.source-credit-pikafish')).not.toBeNull();
      }
    }
  });

  it('credits the AB-JChess browser build and its source with the flag on or off (#800)', () => {
    // `?engine=abjchess` runs the GPL build in any bundle, so its source offer
    // cannot depend on the build flag.
    for (const flag of [undefined, 'false', 'true']) {
      vi.stubEnv('VITE_ABJCHESS_CEVAL_ENABLED', flag);
      window.history.replaceState(null, '', '/source');
      const root = document.createElement('main');
      mountSource(root);
      const link = root.querySelector(`a[href="${ABJCHESS_BROWSER_BUILD_URL}"]`);
      expect(link?.textContent, String(flag)).toContain(
        'AB-JChess by Huorongrong and Laoxu (Kouza)',
      );
      expect(link?.textContent).toContain('corresponding source');
      expect(link?.textContent).toContain('GPL-3.0');
      expect(link?.textContent).not.toContain('—');
      expect(root.querySelector('a[href="https://github.com/lxsgx23/AB-JChess"]')).not.toBeNull();
    }
    expect(ABJCHESS_BROWSER_BUILD_URL).toMatch(/^\/engine\/ab-jchess\/README\.md\?v=/);
  });

  it('credits the KataGo browser build behind the Go analysis board with Go on', () => {
    for (const flag of ['false', 'true']) {
      vi.stubEnv('VITE_GO_ENABLED', flag);
      window.history.replaceState(null, '', '/source');
      const root = document.createElement('main');
      mountSource(root);
      const link = root.querySelector(`a[href="${KATAGO_BROWSER_BUILD_URL}"]`);
      if (flag === 'false') {
        expect(link).toBeNull();
        continue;
      }
      expect(link?.textContent).toContain('KataGo by lightvector, browser build');
      expect(link?.textContent).toContain('Go analysis board');
      expect(link?.textContent).toContain('MIT');
      expect(link?.textContent).not.toContain('—');
    }
    expect(KATAGO_BROWSER_BUILD_URL).toMatch(/^\/engine\/katago\/README\.md\?v=/);
  });

  it('names the bot each jieqi engine plays, with its source link, and ranks none of them', () => {
    vi.stubEnv('VITE_JQE_ENABLED', 'true');
    window.history.replaceState(null, '', '/source');
    const root = document.createElement('main');
    mountSource(root);
    const line = (href: string) => root.querySelector(`a[href="${href}"]`)?.textContent ?? '';

    const jqe = line('https://github.com/devinokeefe/jieqi');
    expect(jqe).toContain("jqe by Devin O'Keefe");
    expect(jqe).toContain('MIT');
    expect(jqe).toContain('the jqe bot');
    const abj = line('https://github.com/lxsgx23/AB-JChess');
    expect(abj).toContain('GPL-3.0');
    expect(abj).toContain('the AB-JChess bot');
    expect(abj).toContain('grade jieqi reviews');
    const pikaJieqi = [...root.querySelectorAll('a')].find((a) =>
      a.textContent?.startsWith("Pikafish's jieqi NNUE branch"),
    );
    expect(pikaJieqi?.textContent).toContain('Levels 1 to 8');
    expect(pikaJieqi?.textContent).toContain('MIT licensed');
    for (const text of [jqe, abj, pikaJieqi?.textContent ?? '']) {
      expect(text).not.toMatch(/\btop\b|strongest|\bbest\b/i);
      expect(text).not.toContain('—');
    }
  });

  it('credits the five third-party xiangqi piece sets, with the CC BY licence on Wood', () => {
    const cases = [
      ['/source', 'by Kadagaden, CC BY 4.0'],
      ['/zh-hans/source', 'Kadagaden 的“gmchess style wood piece set”，CC BY 4.0'],
      ['/zh-hant/source', 'Kadagaden 的「gmchess style wood piece set」，CC BY 4.0'],
    ] as const;
    for (const [path, woodCredit] of cases) {
      window.history.replaceState(null, '', path);
      const root = document.createElement('main');
      document.body.append(root);
      mountSource(root);

      const hrefs = [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      for (const url of Object.values(PIECE_SET_SOURCE_URLS)) {
        expect(hrefs, `${path} ${url}`).toContain(url);
      }
      const wood = root.querySelector('.source-credit-wood');
      expect(wood?.textContent).toContain(woodCredit);
      expect([...(wood?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))).toEqual([
        PIECE_SET_SOURCE_URLS.wood,
        'https://creativecommons.org/licenses/by/4.0/',
      ]);
      expect(root.textContent).toContain('gbtami');
      expect(root.textContent).toContain('Andrew West');
      expect(root.textContent).not.toContain('\u2014');
      root.remove();
    }
  });

  it('renders feed and contact inside the static rail', async () => {
    window.history.replaceState(null, '', '/feed');

    const newsRoot = document.createElement('main');
    document.body.append(newsRoot);
    await mountNews(newsRoot);

    expect(newsRoot.querySelector('h1')?.textContent).toBe('Mistboard updates');
    expect(newsRoot.querySelector('.news-page-list')).not.toBeNull();
    expect(newsRoot.querySelector('.static-page-rail-link.active')?.textContent).toBe(
      'Mistboard updates',
    );
    expect(
      newsRoot
        .querySelector<HTMLAnchorElement>('.static-page-rail-link.active')
        ?.getAttribute('href'),
    ).toBe('/feed');

    const fetchMock = vi.fn(async () => ({ ok: false }));
    vi.stubGlobal('fetch', fetchMock);
    window.history.replaceState(null, '', '/contact');

    const contactRoot = document.createElement('main');
    document.body.append(contactRoot);
    mountContact(contactRoot);
    await flushPromises();

    expect(contactRoot.querySelector('h1')?.textContent).toBe('Contact');
    expect(contactRoot.querySelector('form.contact-form')).not.toBeNull();
    expect(contactRoot.querySelector('.static-page-rail-link.active')?.textContent).toBe('Contact');
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', {
      credentials: 'same-origin',
      headers: { 'x-mistboard-page-locale': 'en' },
    });
  });

  it('localizes Traditional Chinese FAQ page chrome', () => {
    window.history.replaceState(null, '', '/zh-hant/faq');

    const root = document.createElement('main');
    document.body.append(root);
    mountFaq(root);

    expect(root.querySelector('h1')?.textContent).toBe('常見問題');
    expect(root.textContent).toContain('Mistboard 上可以玩什麼？');
    expect(root.textContent).toContain('規則參考列出了目前遊戲。');
    expect(root.textContent).toContain('我需要帳號嗎？');
    expect(root.textContent).toContain('如何回報錯誤或聯絡我們？');
    expect(root.textContent).toContain('Mistboard 引擎會看到完整棋盤嗎？');
    expect(root.textContent).toContain('計分對局如何運作？');
  });

  // A payment processor and a prospective patron both need the recurring-charge,
  // cancellation, and refund rules to exist on a durable page and to be reachable
  // from /patron. Losing either half is a silent compliance regression, so both
  // the section and the link out of it are asserted here.
  it('states the billing and refund policy on the terms page', () => {
    window.history.replaceState(null, '', '/terms');

    const root = document.createElement('main');
    document.body.append(root);
    mountTerms(root);

    const text = root.textContent ?? '';
    expect(text).toContain('Patron support and billing');
    expect(text).toContain('charged every month until you cancel');
    expect(text).toContain('not tax-deductible');
    expect(text).toContain('Cancelling and refunds');
    expect(text).toContain('within 30 days of the charge and we will refund it');

    const hrefs = [...root.querySelectorAll<HTMLAnchorElement>('a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toContain('/patron');
    expect(hrefs).toContain('/contact');
  });

  it('localizes Traditional Chinese terms page chrome', () => {
    window.history.replaceState(null, '', '/zh-hant/terms');

    const root = document.createElement('main');
    document.body.append(root);
    mountTerms(root);

    expect(root.querySelector('h1')?.textContent).toBe('使用條款');
    expect(root.textContent).toContain('網站按現狀提供');
    expect(root.textContent).toContain('計分對局需要帳號');
    expect(root.textContent).toContain('公平性資料');
    expect(root.textContent).toContain('我們收集什麼見隱私。');
    expect(root.textContent).toContain('已結束對局預設公開');
    expect(root.textContent).toContain('授權與鳴謝見原始碼。');
  });

  it('localizes Traditional Chinese privacy page chrome', () => {
    window.history.replaceState(null, '', '/zh-hant/privacy');

    const root = document.createElement('main');
    document.body.append(root);
    mountPrivacy(root);

    expect(root.querySelector('h1')?.textContent).toBe('隱私');
    expect(root.textContent).toContain('我們收集什麼');
    expect(root.textContent).toContain('我們不會做什麼');
    expect(root.textContent).toContain('你的對局是公開的');
    expect(root.textContent).toContain(
      '已結束的對局是公開的，並按月發布在對局資料頁面供下載，採用 CC BY 4.0 授權。',
    );
    expect(root.textContent).toContain('我們承諾什麼，以及不承諾什麼');
  });

  it.each(['en', 'zh-hans', 'zh-hant'])(
    'links 404 quick Play directly to the lobby in %s',
    (locale) => {
      window.history.replaceState(null, '', locale === 'en' ? '/missing' : `/${locale}/missing`);
      const root = document.createElement('main');
      mountNotFound(root);

      expect(root.querySelector('.not-found-links a')?.getAttribute('href')).toBe('/');
      expect(root.querySelector('.not-found-links a[href="/play"]')).toBeNull();
    },
  );

  it('localizes Traditional Chinese not-found page chrome', () => {
    window.history.replaceState(null, '', '/zh-hant/missing');

    const root = document.createElement('main');
    document.body.append(root);
    mountNotFound(root);

    expect(root.querySelector('h1')?.textContent).toBe('找不到頁面');
    expect(root.textContent).toContain('這個頁面不存在，或已經移動。');
    expect(root.textContent).toContain('返回首頁');
    expect(root.textContent).toContain('還是找不到？聯絡。');
  });
});

// The zh blog indexes were served as a client-rendered shell with no canonical
// or hreflang until 2026-10-02; the prerender now bakes one per locale. The
// baked DOM must be the localized list, and every member of the group must
// name the same alternates with its own canonical.
describe('prerendered blog index', () => {
  it('bakes the Chinese post titles into the zh indexes', async () => {
    const zhOnly = articles.filter(
      (a) =>
        a.kind === 'article' &&
        a.status === 'published' &&
        isArticleTranslationPublished(a.slug) &&
        translateArticle(a, 'zh-Hans').title !== a.title,
    );
    expect(zhOnly.length).toBeGreaterThan(0);
    const sample = zhOnly[0];
    if (!sample) throw new Error('no translated article');

    const hans = await renderArticlesIndexShellForPrerender('zh-Hans');
    const hant = await renderArticlesIndexShellForPrerender('zh-Hant');
    const en = await renderArticlesIndexShellForPrerender();
    expect(hans).toContain(translateArticle(sample, 'zh-Hans').title);
    expect(hant).toContain(translateArticle(sample, 'zh-Hant').title);
    expect(en).toContain(sample.title);
    expect(hans).not.toBe(en);
  });

  it('gives each index a self canonical and the same alternate set', () => {
    const host = 'https://mistboard.com';
    const heads = [undefined, 'zh-Hans', 'zh-Hant'].map((lang) =>
      articlesIndexPrerenderHead(host, lang as 'zh-Hans' | 'zh-Hant' | undefined),
    );
    expect(heads.map((h) => h.url)).toEqual([
      `${host}/blog`,
      `${host}/zh-hans/blog`,
      `${host}/zh-hant/blog`,
    ]);
    const alternatesOf = (links: string) =>
      (links.match(/<link rel="alternate" hreflang=[^>]*>/g) ?? []).join('');
    for (const head of heads) {
      expect(head.headLinks).toContain(`<link rel="canonical" href="${head.url}" />`);
      expect(alternatesOf(head.headLinks)).toBe(alternatesOf(heads[0]?.headLinks ?? ''));
    }
    const alternates = alternatesOf(heads[0]?.headLinks ?? '');
    for (const [lang, href] of [
      ['en', `${host}/blog`],
      ['zh-Hans', `${host}/zh-hans/blog`],
      ['zh-Hant', `${host}/zh-hant/blog`],
      ['x-default', `${host}/blog`],
    ]) {
      expect(alternates).toContain(`hreflang="${lang}" href="${href}"`);
    }
    expect(heads[1]?.title).toBe('象棋与变体文章 | Mistboard');
  });
});

// Issue #557: a baked article (/rules/<slug>, /blog/<slug>) painted a bare
// <main> in a classless root, then mountArticle put the nav above it and the
// route classes on the root, shifting the whole page down (rules p75 layout
// shift 0.40). The baked frame must be the frame the client mounts.
describe('prerendered article page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  const frameOf = (root: HTMLElement) => ({
    rootClass: [...root.classList].sort(),
    children: [...root.children].map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  });

  const published = articles.filter((a) => a.status === 'published');
  const cases = [
    published.find((a) => a.kind === 'rules'),
    published.find((a) => a.kind === 'article'),
  ];

  it.each(cases.map((a) => [a?.kind, a?.slug ?? '']))(
    'bakes the frame mountArticle builds (%s %s)',
    async (_kind, slug) => {
      expect(slug).not.toBe('');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: false, json: async () => ({}) })),
      );
      const base = cases.find((a) => a?.slug === slug)?.kind === 'rules' ? 'rules' : 'blog';
      window.history.replaceState(null, '', `/${base}/${slug}`);
      const root = document.createElement('div');
      root.id = 'app';
      document.body.append(root);
      root.className = ARTICLE_ROUTE_CLASS;
      root.innerHTML = await renderArticlePageShellForPrerender(slug);
      const baked = frameOf(root);

      await mountArticle(root, slug);
      const mounted = frameOf(root);

      expect(mounted.children[0]).toMatch(/^nav\./);
      expect(baked).toEqual(mounted);
    },
  );

  it('bakes the byline and the drafted note into the prerendered HTML, English and zh', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    const slug = articles.find(
      (a) => a.status === 'published' && hasSiteByline(a) && isArticleTranslationPublished(a.slug),
    )?.slug as string;
    const en = await renderArticlePageShellForPrerender(slug);
    expect(en).toContain('href="/about#who"');
    expect(en).toContain('Brian H. Liou');
    expect(en).toContain('Drafted with Claude');
    const hans = await renderArticlePageShellForPrerender(slug, 'zh-Hans');
    expect(hans).toContain('与 Claude 合写 · 由英文机器翻译');
  });

  // The prerender ships a Vietnamese page as <html lang="vi">; locale init then
  // resets <html lang> to the UI locale ("en"), and until 2026-10-21 the mount
  // left it there, so the rendered page said it was English.
  it('keeps <html lang="vi"> on a Vietnamese article and gives the next article the UI locale back', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    const root = document.createElement('div');
    root.id = 'app';
    document.body.append(root);
    document.documentElement.lang = 'en';
    window.history.replaceState(null, '', '/blog/lai-ly-huynh-co-tuong');
    await mountArticle(root, 'lai-ly-huynh-co-tuong');
    expect(document.documentElement.lang).toBe('vi');

    window.history.replaceState(null, '', '/blog/lai-ly-huynh');
    await mountArticle(root, 'lai-ly-huynh');
    expect(document.documentElement.lang).toBe('en');
  });
});

// /rules, /zh-hans/rules and /zh-hant/rules sat in the sitemap answering with
// the 4.9KB client shell (no canonical, no hreflang, no text) until 2026-10-02.
// The prerender bakes one per locale: the baked DOM must carry that locale's
// own copy, and every member names the same alternates with its own canonical.
describe('prerendered rules index', () => {
  it('bakes each locale its own heading, intro and rules tiles', async () => {
    // The prerender points the DOM at each page's own URL while it bakes, so a
    // widget that reads currentLocale() itself gets the right language.
    window.history.replaceState(null, '', '/rules');
    const en = await renderRulesIndexShellForPrerender();
    window.history.replaceState(null, '', '/zh-hans/rules');
    const hans = await renderRulesIndexShellForPrerender('zh-Hans');
    window.history.replaceState(null, '', '/zh-hant/rules');
    const hant = await renderRulesIndexShellForPrerender('zh-Hant');
    window.history.replaceState(null, '', '/');
    for (const [html, locale] of [
      [en, 'en'],
      [hans, 'zh-Hans'],
      [hant, 'zh-Hant'],
    ] as const) {
      expect(html).toContain(t('rules.heading', {}, locale));
      expect(html).toContain(t('rules.intro', {}, locale));
      expect(html).toContain(t('rules.body1', {}, locale));
      expect(html).toContain('rules-landing-tile');
    }
    expect(t('rules.intro', {}, 'zh-Hans')).not.toBe(t('rules.intro', {}, 'en'));
    expect(hans).toContain('href="/zh-hans/rules/');
    expect(hant).toContain('href="/zh-hant/rules/');
    expect(en).not.toContain('href="/zh-hans/rules/');
  });

  it('gives each index a self canonical and the same alternate set', () => {
    const host = 'https://mistboard.com';
    const heads = [undefined, 'zh-Hans', 'zh-Hant'].map((lang) =>
      rulesIndexPrerenderHead(host, lang as 'zh-Hans' | 'zh-Hant' | undefined),
    );
    expect(heads.map((h) => h.url)).toEqual([
      `${host}/rules`,
      `${host}/zh-hans/rules`,
      `${host}/zh-hant/rules`,
    ]);
    const alternatesOf = (links: string) =>
      (links.match(/<link rel="alternate" hreflang=[^>]*>/g) ?? []).join('');
    for (const head of heads) {
      expect(head.headLinks).toContain(`<link rel="canonical" href="${head.url}" />`);
      expect(alternatesOf(head.headLinks)).toBe(alternatesOf(heads[0]?.headLinks ?? ''));
    }
    const alternates = alternatesOf(heads[0]?.headLinks ?? '');
    for (const [lang, href] of [
      ['en', `${host}/rules`],
      ['zh-Hans', `${host}/zh-hans/rules`],
      ['zh-Hant', `${host}/zh-hant/rules`],
      ['x-default', `${host}/rules`],
    ]) {
      expect(alternates).toContain(`hreflang="${lang}" href="${href}"`);
    }
    expect(heads.map((h) => h.title)).toEqual([
      'Xiangqi and Variant Rules | Mistboard',
      '象棋与变体规则 | Mistboard',
      '象棋與變體規則 | Mistboard',
    ]);
  });
});

// A rules-rail click was a full document load: the baked page painted before
// its article CSS arrived, then the client rebuilt everything, rail included.
// Between rules pages of one locale the rail now stays mounted and only the
// content columns swap.
describe('rules rail navigation', () => {
  const bakedHead = (path: string) =>
    `<!doctype html><html><head><link rel="canonical" href="https://mistboard.com${path}" />` +
    `<meta name="description" content="baked ${path}" /></head><body></body></html>`;

  async function mountRules(path: string): Promise<HTMLElement> {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.startsWith('/') && url.includes('/rules/')) {
          return { ok: true, text: async () => bakedHead(url), json: async () => ({}) };
        }
        return { ok: false, text: async () => '', json: async () => ({}) };
      }),
    );
    window.history.replaceState(null, '', path);
    const root = document.createElement('div');
    root.id = 'app';
    document.body.append(root);
    const route = rulesArticleRoute(path.split('#')[0]!);
    await mountArticle(root, route!.slug, route!.lang);
    return root;
  }

  const railLinks = (root: HTMLElement) => [
    ...root.querySelectorAll<HTMLAnchorElement>('.article-variant-sidebar a.article-variant-link'),
  ];

  const click = (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    el.dispatchEvent(event);
    return event;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.head
      .querySelectorAll('link[rel="canonical"], meta[name="description"]')
      .forEach((el) => {
        el.remove();
      });
    window.history.replaceState(null, '', '/');
  });

  it('scrolls to the #fragment once the client has built the page', async () => {
    const scrolled: string[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.id);
    });
    // The page is built after the load event, so the browser never finds the
    // heading itself (rules/xiangqi-mahjong-32#adding-it-up opened at the top).
    const probe = document.createElement('div');
    document.body.append(probe);
    await mountArticle(probe, 'banqi');
    const id = probe.querySelector('main.article-page h2[id], main.article-page h3[id]')?.id;
    probe.remove();
    expect(id).toBeTruthy();
    scrolled.length = 0;
    const root = await mountRules(`/rules/banqi#${id}`);
    expect(scrolled).toEqual([id]);
    expect(root.querySelector(`#${id}`)).not.toBeNull();
    // No fragment, or one naming nothing: no scroll.
    scrolled.length = 0;
    window.history.replaceState(null, '', '/rules/banqi#no-such-heading');
    expect(scrollToLocationHash()).toBe(false);
    window.history.replaceState(null, '', '/rules/banqi');
    expect(scrollToLocationHash()).toBe(false);
    expect(scrolled).toEqual([]);
    vi.restoreAllMocks();
  });

  it('parses rules article paths with their locale', () => {
    expect(rulesArticleRoute('/rules/banqi')).toEqual({ prefix: '', slug: 'banqi', lang: null });
    expect(rulesArticleRoute('/zh-hant/rules/jieqi')).toEqual({
      prefix: '/zh-hant',
      slug: 'jieqi',
      lang: 'zh-Hant',
    });
    expect(rulesArticleRoute('/rules')).toBeNull();
    expect(rulesArticleRoute('/blog/banqi')).toBeNull();
  });

  it('keeps the rail and swaps the content in place, then back on popstate', async () => {
    const root = await mountRules('/rules/banqi');
    const nav = root.querySelector('.site-nav');
    const main = root.querySelector('main.article-page');
    const rail = root.querySelector('.article-variant-sidebar');
    expect(rail).not.toBeNull();
    const target = railLinks(root).find((a) => !a.classList.contains('active'))!;
    const targetPath = new URL(target.href).pathname;
    const targetSlug = rulesArticleRoute(targetPath)!.slug;
    const before = root.querySelector('h1')!.textContent;

    const event = click(target);

    expect(event.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe(targetPath);
    expect(root.querySelector('.site-nav')).toBe(nav);
    expect(root.querySelector('main.article-page')).toBe(main);
    expect(root.querySelector('.article-variant-sidebar')).toBe(rail);
    expect(root.querySelectorAll('.article-variant-sidebar')).toHaveLength(1);
    expect((main as HTMLElement).dataset.articleSlug).toBe(targetSlug);
    expect(root.querySelector('h1')!.textContent).not.toBe(before);
    const active = railLinks(root).filter((a) => a.classList.contains('active'));
    expect(active).toEqual([target]);
    expect(target.getAttribute('aria-current')).toBe('page');
    const article = articles.find((a) => a.slug === targetSlug)!;
    expect(document.title).toBe(`${article.seoTitle ?? article.title} | Mistboard`);
    await vi.waitFor(() =>
      expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
        `https://mistboard.com${targetPath}`,
      ),
    );

    window.history.replaceState(null, '', '/rules/banqi');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect((main as HTMLElement).dataset.articleSlug).toBe('banqi');
    expect(root.querySelector('.article-variant-sidebar')).toBe(rail);
    expect(root.querySelector('h1')!.textContent).toBe(before);
  });

  it('leaves modified clicks to the browser', async () => {
    const root = await mountRules('/rules/banqi');
    const target = railLinks(root).find((a) => !a.classList.contains('active'))!;
    let prevented: boolean | null = null;
    const record = (event: Event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener('click', record);
    click(target, { metaKey: true });
    document.removeEventListener('click', record);
    expect(prevented).toBe(false);
    expect(window.location.pathname).toBe('/rules/banqi');
  });

  it('swaps in place between zh rules pages of one locale', async () => {
    const translated = articles.filter(
      (a) =>
        a.kind === 'rules' && a.status === 'published' && isArticleTranslationPublished(a.slug),
    );
    expect(translated.length).toBeGreaterThan(1);
    const root = await mountRules(`/zh-hans/rules/${translated[0]!.slug}`);
    const rail = root.querySelector('.article-variant-sidebar');
    const target = railLinks(root).find(
      (a) => !a.classList.contains('active') && new URL(a.href).pathname.startsWith('/zh-hans/'),
    )!;
    const targetPath = new URL(target.href).pathname;
    expect(click(target).defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe(targetPath);
    expect(root.querySelector('.article-variant-sidebar')).toBe(rail);
    expect(root.querySelector('main.article-page')?.getAttribute('data-article-lang')).toBe(
      'zh-Hans',
    );
  });
});

// A link from one article to another was a full document load: only the
// rules rail was swapped in place. Any plain click from an article to another
// article of the same locale now swaps the page under the same document.
describe('article to article navigation', () => {
  const bakedHead = (path: string) =>
    `<!doctype html><html><head><link rel="canonical" href="https://mistboard.com${path}" />` +
    `<meta name="description" content="baked ${path}" /></head><body></body></html>`;

  const click = (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    el.dispatchEvent(event);
    return event;
  };

  // Two blog posts this build shows (a page that renders, not the not-found one).
  function twoBlogPosts(): [string, string] {
    const shown = articles.filter(
      (a) => a.kind !== 'rules' && buildArticlePage(a.slug).dataset.articleSlug === a.slug,
    );
    expect(shown.length).toBeGreaterThan(1);
    return [shown[0]!.slug, shown[1]!.slug];
  }

  async function mountBlog(path: string): Promise<HTMLElement> {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.startsWith('/blog/') || url.startsWith('/rules/')) {
          return { ok: true, text: async () => bakedHead(url), json: async () => ({}) };
        }
        return { ok: false, text: async () => '', json: async () => ({}) };
      }),
    );
    window.history.replaceState(null, '', path);
    const root = document.createElement('div');
    root.id = 'app';
    document.body.append(root);
    await mountArticle(root, decodeURIComponent(path.split('/').pop()!));
    return root;
  }

  // A body link to `href`, as an article's prose carries one.
  function bodyLink(root: HTMLElement, href: string): HTMLAnchorElement {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = 'another article';
    root.querySelector('main.article-page .article-sheet')!.append(link);
    return link;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.head
      .querySelectorAll('link[rel="canonical"], meta[name="description"]')
      .forEach((el) => {
        el.remove();
      });
    window.history.replaceState(null, '', '/');
  });

  it('swaps a blog post for another in place, keeping the nav, then back on popstate', async () => {
    const [from, to] = twoBlogPosts();
    const root = await mountBlog(`/blog/${from}`);
    const nav = root.querySelector('.site-nav');
    const before = root.querySelector('h1')!.textContent;

    const event = click(bodyLink(root, `/blog/${to}`));

    expect(event.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe(`/blog/${to}`);
    expect(root.querySelector('.site-nav')).toBe(nav);
    expect(root.querySelectorAll('main.article-page')).toHaveLength(1);
    expect(root.querySelector<HTMLElement>('main.article-page')!.dataset.articleSlug).toBe(to);
    expect(root.querySelector('h1')!.textContent).not.toBe(before);
    const article = articles.find((a) => a.slug === to)!;
    expect(document.title).toBe(`${article.seoTitle ?? article.title} | Mistboard`);
    await vi.waitFor(() =>
      expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
        `https://mistboard.com/blog/${to}`,
      ),
    );

    window.history.replaceState(null, '', `/blog/${from}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(root.querySelector<HTMLElement>('main.article-page')!.dataset.articleSlug).toBe(from);
    expect(root.querySelector('h1')!.textContent).toBe(before);
    expect(root.querySelector('.site-nav')).toBe(nav);
  });

  it('swaps from a rules page to a blog post in place', async () => {
    const [, to] = twoBlogPosts();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, text: async () => '', json: async () => ({}) })),
    );
    window.history.replaceState(null, '', '/rules/banqi');
    const root = document.createElement('div');
    document.body.append(root);
    await mountArticle(root, 'banqi');
    const nav = root.querySelector('.site-nav');

    expect(click(bodyLink(root, `/blog/${to}`)).defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe(`/blog/${to}`);
    expect(root.querySelector('.site-nav')).toBe(nav);
    expect(root.querySelector('.article-variant-sidebar')).toBeNull();
    expect(root.querySelector<HTMLElement>('main.article-page')!.dataset.articleSlug).toBe(to);
  });

  it('leaves aliases, unknown slugs and the wrong base to the browser', async () => {
    const [from] = twoBlogPosts();
    const root = await mountBlog(`/blog/${from}`);
    const rulesSlug = articles.find((a) => a.kind === 'rules')!.slug;
    for (const href of ['/blog/dark-chess', '/blog/no-such-article', `/blog/${rulesSlug}`]) {
      let prevented: boolean | null = null;
      const record = (event: Event) => {
        prevented = event.defaultPrevented;
        event.preventDefault();
      };
      document.addEventListener('click', record);
      click(bodyLink(root, href));
      document.removeEventListener('click', record);
      expect(prevented, href).toBe(false);
    }
    expect(window.location.pathname).toBe(`/blog/${from}`);
  });
});

// The async mounts used to empty the root and then wait for their page chunk,
// so a prerendered page went blank for the whole download (7 s on /rules at
// Fast 3G). The server render must stay until the client page replaces it.
describe('async mounts keep the server render until the page is built', () => {
  const cases: [string, string, (root: HTMLElement) => Promise<void>][] = [
    ['/rules', 'rules-route', (root) => mountRulesIndex(root)],
    ['/zh-hans/rules', 'rules-route', (root) => mountRulesIndex(root, 'zh-Hans')],
    ['/blog', 'articles-route', (root) => mountArticlesIndex(root)],
    ['/feed', 'news-route', (root) => mountNews(root)],
    ['/patron', 'patron-route', (root) => mountPatron(root)],
  ];
  for (const [path, routeClass, mount] of cases) {
    it(`${path}: the baked page stays until one swap`, async () => {
      window.history.replaceState(null, '', path);
      document.body.innerHTML = '<div id="app"><main id="baked">server render</main></div>';
      const root = document.getElementById('app') as HTMLElement;
      const pending = mount(root);
      expect(root.querySelector('#baked')).not.toBeNull();
      expect(root.classList.contains(routeClass)).toBe(false);
      await pending;
      expect(root.querySelector('#baked')).toBeNull();
      expect(root.classList.contains(routeClass)).toBe(true);
      expect(root.firstElementChild?.tagName).toBe('NAV');
    });
  }
});
