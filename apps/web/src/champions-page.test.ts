import { CANONICAL_VARIANT_ORDER, isPublicGameSpec } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import GOMOKU_MATCH from './articles/content/gomoku-title-match.json' with { type: 'json' };
import { rapfiVsKatagomoArticle } from './articles/content/rapfi-vs-katagomo.js';
import { articleIsLive } from './articles/publish-time.js';
import {
  AB_JCHESS_2026_WRITE_UP,
  buildChampions,
  CHAMPIONS,
  GOMOKU_TITLE_WRITE_UP,
  OPEN_TITLES,
  TITLE_HISTORY,
  TITLES,
} from './champions-page.js';
import { mountContribute } from './contribute-page.js';
import { mountCreators } from './creators-page.js';
import { ensureLocaleCatalog, type I18nKey, t } from './i18n/catalog.js';
import { EN_CONTENT } from './i18n/catalogs/content.js';
import type { Locale } from './i18n/locale.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';

const LOCALES: readonly Locale[] = ['en', 'zh-Hans', 'zh-Hant'];
const CHAMPION_KEYS = Object.keys(EN_CONTENT).filter((key) =>
  key.startsWith('champions.'),
) as I18nKey[];

function hrefs(root: HTMLElement): string[] {
  return [...root.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
}

// A Misty card with no public repo link, each with its reason. The test fails
// once a listed card gets one, so the list cannot go stale.
const MISTY_WITHOUT_PUBLIC_REPO: Readonly<Record<string, string>> = {
  // github.com/brianhliou/misty is the Fog Chess engine only: "The variant
  // siblings and the research lab stay private" (articles/content/misty.ts).
  // No public repo carries the Fog Xiangqi engine.
  'dark-xiangqi': 'Fog Xiangqi engine not public',
};
const MISTY_REPO = /^https:\/\/github\.com\/brianhliou\/misty(-[a-z]+)*$/;

// "Play the champion" opens computer setup with the holder already picked: the
// deep link landing-play.ts maybeOpenPlayDeepLink reads, whose engineId must be
// one of the bots that variant's setup offers or setup ignores it.
function expectPlaysTheHolder(href: string | null, gameSpecId: string, engineId: string): void {
  const url = new URL(href ?? '', 'https://mistboard.com');
  expect(url.pathname).toBe('/');
  expect(Object.fromEntries(url.searchParams)).toEqual({ play: 'computer', gameSpecId, engineId });
  const offered = webVariantTenantForSpecId(gameSpecId)?.landing?.engineOptions ?? [];
  expect(
    offered.map((engine) => engine.id),
    `${gameSpecId} setup offers ${engineId}`,
  ).toContain(engineId);
}

describe('/champions', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  // One title per game with a bot on prod (`npm run variants -- --prod` and
  // /api/bots): a title won in a match is a hero card; the rest are open.
  it('shows the won titles as hero cards and every other game with a bot as open', () => {
    const page = buildChampions('en');
    const heroes = [...page.querySelectorAll<HTMLElement>('.champions-hero')];
    expect(heroes.map((card) => card.dataset.game)).toEqual([
      'xiangqi',
      'jieqi',
      'jungle',
      'gomoku',
    ]);
    expect(heroes.map((card) => card.querySelector('h3')?.textContent)).toEqual([
      'Pikafish',
      'AB-JChess',
      'KataGo-AnimalChess',
      'Rapfi',
    ]);
    expect(heroes.map((card) => card.querySelector('.champions-hero-game')?.textContent)).toEqual([
      'Xiangqi',
      'Jieqi',
      'Jungle Chess',
      'Gomoku',
    ]);
    for (const card of heroes) {
      expect(card.querySelector('.champions-crown svg.ui-icon-title-champion')).not.toBeNull();
      expect(card.querySelector('.champions-crown')?.textContent).toBe('Champion');
      expect(card.querySelector('.variant-marker')).not.toBeNull();
    }

    const open = [...page.querySelectorAll<HTMLElement>('.champions-open')];
    expect(open.map((card) => card.dataset.game)).toEqual([
      'banqi',
      'ffq-banqi',
      'three-kingdoms-banqi',
      'duck-xiangqi',
      'crazyhouse-xiangqi',
      'dark-xiangqi',
      'dark-chess',
      'jungle-flip',
      'chinese-checkers',
      'xiangqi-mahjong',
      ...(isPublicGameSpec('go') ? ['go'] : []),
    ]);
    const holder = (game: string) =>
      page.querySelector<HTMLAnchorElement>(
        `.champions-open[data-game="${game}"] .champions-open-holder a`,
      );
    for (const game of [
      'banqi',
      'ffq-banqi',
      'three-kingdoms-banqi',
      'dark-xiangqi',
      'dark-chess',
      'jungle-flip',
      'xiangqi-mahjong',
    ]) {
      expect(holder(game)?.textContent, game).toBe('Misty');
      expect(holder(game)?.getAttribute('href'), game).toBe('/bot/misty');
    }
    for (const game of ['duck-xiangqi', 'crazyhouse-xiangqi']) {
      expect(holder(game)?.textContent, game).toBe('Fairy-Stockfish Level 8');
      expect(holder(game)?.getAttribute('href'), game).toBe('/bot/fairy-stockfish-level-8');
    }
    // Chinese Checkers' top offered level holds its open title (#1232).
    expect(holder('chinese-checkers')?.textContent).toBe('Bot Level 7');
    expect(holder('chinese-checkers')?.getAttribute('href')).toBe('/bot/chinese-checkers-level-7');
    // Go's top level is KataGo (#1231).
    if (isPublicGameSpec('go')) {
      expect(holder('go')?.textContent).toBe('Go Bot Level 8');
      expect(holder('go')?.getAttribute('href')).toBe('/bot/go-bot-level-8');
    }
    for (const card of open) {
      expect(card.querySelector('.champions-open-badge')?.textContent).toBe('Title open');
      expect(card.querySelector('a.champions-btn')).toBeNull();
    }
    const challengeLinks = page.querySelectorAll<HTMLAnchorElement>(
      'a.champions-btn[href="#challenge"]',
    );
    // No button jumps to the rules; the rules stay as their own section.
    expect(challengeLinks).toHaveLength(0);
    expect(page.querySelector('h2#challenge')?.textContent).toBe('Challenge for a title');
    expect(TITLES).toHaveLength(CHAMPIONS.length + OPEN_TITLES.length);
  });

  // Every launched game has a bot on prod, so the shelf is the title list: a
  // newly launched game fails here until it gets a card (Fanfanqi and Three
  // Kingdoms Banqi went live without one). Casual-only games such as Fanfanqi
  // have no rating pool, so VARIANTS would miss them.
  it('has one title per launched game, in the canonical variant order', () => {
    expect(TITLES.map((title) => title.gameId)).toEqual(
      CANONICAL_VARIANT_ORDER.map((id) => variantMiniIdForGameSpec(id)),
    );
  });

  it('gives each champion its match score, how it took the title, and its buttons', () => {
    const page = buildChampions('en');
    const card = (game: string) => page.querySelector(`.champions-hero[data-game="${game}"]`)!;
    const stats = (game: string) =>
      [...card(game).querySelectorAll('.champions-stat')].map(
        (stat) =>
          `${stat.querySelector('dd')?.textContent} ${stat.querySelector('dt')?.textContent}`,
      );
    // AB-JChess-20261031 won 306, lost 227, drew 67 against jqe (a 0.566 score).
    expect(stats('jieqi')).toEqual(['306 wins', '67 draws', '227 losses']);
    expect(stats('jungle')).toEqual(['82 wins', '118 draws', '0 losses']);
    // Rapfi against KataGomo at 3 s a move each, from the committed match record.
    expect(stats('gomoku')).toEqual(['113 wins', '62 draws', '25 losses']);
    expect(stats('xiangqi')).toEqual(['17 wins', '18 draws', '3 losses']);
    expect(card('jieqi').querySelector('.champions-bar')?.getAttribute('aria-label')).toBe(
      '306 wins, 67 draws, 227 losses',
    );
    // A zero count draws no segment.
    expect(card('jungle').querySelectorAll('.champions-bar > span')).toHaveLength(2);
    expect(card('jieqi').querySelector('.champions-took')?.textContent).toBe(
      'Took the title back from jqe on 2026-10-31, over 600 games, scoring 57%.',
    );
    expect(card('jungle').querySelector('.champions-took')?.textContent).toContain(
      'from MistyJungle on 2026-09-22, over 200 games at 1,000 visits a move',
    );
    expect(card('gomoku').querySelector('.champions-took')?.textContent).toBe(
      'Won the first Gomoku title match, against KataGomo, on 2026-11-11: 200 games at 3 s a move for both engines, scoring 72%.',
    );
    expect(card('gomoku').querySelector('.champions-about')?.textContent).toBe(
      'By dhbloo and the Rapfi contributors, with its own neural networks. It plays here at 80,000 positions a move, a smaller search than the one that won the title.',
    );
    const buttons = (game: string) =>
      [...card(game).querySelectorAll<HTMLAnchorElement>('.champions-actions a')].map(
        (a) => `${a.textContent} ${a.getAttribute('href')}`,
      );
    // The AB-JChess-20261031 match has no study; its write-up shows from its own
    // date (the dated test below pins both sides of it).
    expect(buttons('jieqi')).toEqual([
      ...(articleIsLive(AB_JCHESS_2026_WRITE_UP) ? ['Read the match /blog/ab-jchess-vs-jqe'] : []),
      'Play the champion /?play=computer&gameSpecId=jieqi&engineId=ab-jchess-jieqi',
    ]);
    expect(buttons('jungle')).toEqual([
      'Read the match /blog/katago-jungle',
      'See the games /study/0t8xpyv6',
      'Play the champion /?play=computer&gameSpecId=jungle&engineId=katago-jungle',
    ]);
    // No study of the Gomoku match yet, so no games button.
    expect(buttons('gomoku')).toEqual([
      ...(articleIsLive(GOMOKU_TITLE_WRITE_UP) ? ['Read the match /blog/rapfi-vs-katagomo'] : []),
      'Play the champion /?play=computer&gameSpecId=gomoku&engineId=rapfi-level-8',
    ]);
    const play = (game: string) =>
      card(game).querySelector('.champions-actions a:last-child')?.getAttribute('href') ?? null;
    expectPlaysTheHolder(play('jieqi'), 'jieqi', 'ab-jchess-jieqi');
    expectPlaysTheHolder(play('jungle'), 'jungle', 'katago-jungle');
    expectPlaysTheHolder(play('gomoku'), 'gomoku', 'rapfi-level-8');
    // Each champion links its engine's source, and no card plugs another bot.
    expect(hrefs(card('jieqi') as HTMLElement)).toContain('https://github.com/lxsgx23/AB-JChess');
    expect(hrefs(card('jungle') as HTMLElement)).toContain(
      'https://github.com/hzyhhzy/KataGomo/tree/AnimalChess2025',
    );
    expect(card('jungle').querySelector('.champions-about')?.textContent).not.toContain('Misty');
  });

  // The holder's name is its profile link (its bot page), and each engine
  // credits its code and, where it runs one, its network, from the sources the
  // repo already cites (bots.ts botCredits, engine-credits.ts, the fetch scripts).
  it('links each holder to its bot page and credits the code and the network', async () => {
    const credits = (card: Element) =>
      [...card.querySelectorAll('.champions-credit')].map(
        (row) =>
          `${row.querySelector('dt')?.textContent}: ${[...row.querySelectorAll('dd a')]
            .map((a) => `${a.textContent} ${a.getAttribute('href')}`)
            .join(', ')}`,
      );
    const page = buildChampions('en');
    const hero = (game: string) => page.querySelector(`.champions-hero[data-game="${game}"]`)!;
    const open = (game: string) => page.querySelector(`.champions-open[data-game="${game}"]`)!;

    expect(
      [...page.querySelectorAll('.champions-hero h3 a.champions-hero-name-link')].map(
        (a) => `${a.textContent} ${a.getAttribute('href')}`,
      ),
    ).toEqual([
      'Pikafish /bot/pikafish',
      'AB-JChess /bot/ab-jchess',
      'KataGo-AnimalChess /bot/katago',
      'Rapfi /bot/rapfi-level-8',
    ]);

    expect(credits(hero('jieqi'))).toEqual([
      'Code: AB-JChess https://github.com/lxsgx23/AB-JChess',
      'Network: abjchess-20261030.nnue https://github.com/lxsgx23/AB-JChess/releases/tag/AB-JChess-20261031',
    ]);
    expect(credits(hero('jungle'))).toEqual([
      'Code: KataGomo https://github.com/hzyhhzy/KataGomo/tree/AnimalChess2025, KataGo https://github.com/lightvector/KataGo',
      'Network: Dandelion 4 https://github.com/lxsgx23/Dandelion-Chess',
    ]);
    // The challenger has no slot on the card: Rapfi's code and its browser build only.
    expect(credits(hero('gomoku'))).toEqual([
      'Code: Rapfi https://github.com/dotb1ue/rapfi, Rapfi WASM https://github.com/brianhliou/rapfi-wasm',
    ]);
    expect(credits(hero('xiangqi'))).toEqual([
      'Code: Pikafish https://github.com/official-pikafish/Pikafish',
      'Network: Fairy-Stockfish xiangqi NNUE (CC0) https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE',
    ]);
    // Fairy-Stockfish plays duck and crazyhouse xiangqi with NNUE off: code only.
    for (const game of ['duck-xiangqi', 'crazyhouse-xiangqi']) {
      expect(credits(open(game)), game).toEqual([
        'Code: Fairy-Stockfish https://github.com/fairy-stockfish/Fairy-Stockfish',
      ]);
    }
    // Misty is ours: each card with a public repo credits it as the code, from
    // the articles that already cite it (banqi-engine, misty,
    // flip-jungle-skill-ceiling). No network row: Misty loads no separate net.
    expect(credits(open('banqi'))).toEqual([
      'Code: misty-banqi https://github.com/brianhliou/misty-banqi',
    ]);
    expect(credits(open('ffq-banqi'))).toEqual([
      'Code: misty-ffq-banqi https://github.com/brianhliou/misty-ffq-banqi',
    ]);
    expect(credits(open('three-kingdoms-banqi'))).toEqual([
      'Code: misty-three-kingdoms-banqi https://github.com/brianhliou/misty-three-kingdoms-banqi',
    ]);
    expect(credits(open('dark-chess'))).toEqual([
      'Code: misty https://github.com/brianhliou/misty',
    ]);
    expect(credits(open('jungle-flip'))).toEqual([
      'Code: misty-flip-jungle https://github.com/brianhliou/misty-flip-jungle',
    ]);
    expect(credits(open('xiangqi-mahjong'))).toEqual([
      'Code: misty-xiangqi-mahjong https://github.com/brianhliou/misty-xiangqi-mahjong',
    ]);
    // Chinese Checkers' bot is our own search, in this repo.
    expect(credits(open('chinese-checkers'))).toEqual([
      'Code: mistboard https://github.com/brianhliou/mistboard/blob/main/packages/game/src/chinese-checkers-bot.ts',
    ]);
    expect(open('dark-xiangqi').querySelector('.champions-credits')).toBeNull();
    // Every credit opens off-site; the profile links stay on Mistboard.
    for (const a of page.querySelectorAll<HTMLAnchorElement>('.champions-credits a')) {
      expect(a.getAttribute('href')).toMatch(/^https:\/\//);
    }

    for (const locale of ['zh-Hans', 'zh-Hant'] as const) {
      await ensureLocaleCatalog(locale);
      const zh = buildChampions(locale);
      const xiangqi = credits(zh.querySelector('.champions-hero[data-game="xiangqi"]')!);
      expect(xiangqi[1], locale).toBe(
        locale === 'zh-Hans'
          ? '神经网络: Fairy-Stockfish 象棋 NNUE（CC0） https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE'
          : '神經網路: Fairy-Stockfish 象棋 NNUE（CC0） https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE',
      );
    }
  });

  it('credits our public repo on every Misty card, except the named ones', () => {
    const page = buildChampions('en');
    const mistyGames = TITLES.filter((title) => title.holder === 'Misty').map(
      (title) => title.gameId as string,
    );
    // Every exception is a Misty card that exists.
    for (const game of Object.keys(MISTY_WITHOUT_PUBLIC_REPO)) {
      expect(mistyGames, game).toContain(game);
    }
    for (const game of mistyGames) {
      const card = page.querySelector(`[data-game="${game}"]`)!;
      const codeLinks = [...card.querySelectorAll('.champions-credit')]
        .filter((row) => row.querySelector('dt')?.textContent === 'Code')
        .flatMap((row) => [...row.querySelectorAll('dd a')].map((a) => a.getAttribute('href')));
      const hasRepo = codeLinks.some((href) => MISTY_REPO.test(href ?? ''));
      if (game in MISTY_WITHOUT_PUBLIC_REPO) {
        expect(hasRepo, `${game} links a public repo now: drop it from the exceptions`).toBe(false);
      } else {
        expect(hasRepo, `${game}: a Misty card with no public repo link`).toBe(true);
      }
    }
  });

  // AB-JChess-20261031 took the title back from jqe (2026-10-31), so the card is
  // AB-JChess's whether or not this build offers jqe, and jqe is a history line.
  it('keeps the jieqi title with AB-JChess with jqe on, jqe in the history', async () => {
    vi.stubEnv('VITE_JQE_ENABLED', 'true');
    vi.resetModules();
    try {
      const { buildChampions: build } = await import('./champions-page.js');
      const page = build('en');
      const jieqi = page.querySelector<HTMLElement>('[data-game="jieqi"]')!;
      expect(jieqi.querySelector('h3')?.textContent).toBe('AB-JChess');
      expect(jieqi.querySelector('h3 a')?.getAttribute('href')).toBe('/bot/ab-jchess');
      expect(
        [...jieqi.querySelectorAll('.champions-stats dd')].map((dd) => dd.textContent),
      ).toEqual(['306', '67', '227']);
      const lines = [...page.querySelectorAll('.champions-list li')]
        .map((li) => li.textContent ?? '')
        .filter((line) => line.includes(', Jieqi: '));
      expect(lines[0]).toMatch(/^2026-10-31, Jieqi: AB-JChess-20261031/);
      expect(lines[1]).toMatch(/^2026-10-21, Jieqi: jqe/);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('links the jqe write-up on its history line once the article is live', async () => {
    const { jqeArticle } = await import('./articles/content/jqe.js');
    const { JQE_WRITE_UP } = await import('./champions-page.js');
    expect(JQE_WRITE_UP.publishedAt).toBe(jqeArticle.publishedAt);
    const jqeLine = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      vi.resetModules();
      try {
        const { buildChampions: build } = await import('./champions-page.js');
        const li = [...build('en').querySelectorAll('.champions-list li')].find((item) =>
          item.textContent?.startsWith('2026-10-21, Jieqi: jqe'),
        );
        return [...(li?.querySelectorAll('a') ?? [])].map(
          (a) => `${a.textContent} ${a.getAttribute('href')}`,
        );
      } finally {
        vi.useRealTimers();
        vi.resetModules();
      }
    };
    expect(await jqeLine('2026-10-26T12:00:00Z')).toEqual(['games /study/3RQbr51i']);
    expect(await jqeLine('2026-10-27T17:00:00Z')).toEqual([
      'write-up /blog/jqe',
      'games /study/3RQbr51i',
    ]);
  });

  it('links the AB-JChess-20261031 write-up on its card and history line once live', async () => {
    const { abJchessVsJqeArticle } = await import('./articles/content/ab-jchess-vs-jqe.js');
    expect(AB_JCHESS_2026_WRITE_UP.publishedAt).toBe(abJchessVsJqeArticle.publishedAt);
    // A draft must never be linked: the mirror follows the article's status too.
    expect(AB_JCHESS_2026_WRITE_UP.status).toBe(abJchessVsJqeArticle.status);
    const jieqiLinks = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      vi.resetModules();
      try {
        const { buildChampions: build } = await import('./champions-page.js');
        const page = build('en');
        const text = (as: Iterable<HTMLAnchorElement>) =>
          [...as].map((a) => `${a.textContent} ${a.getAttribute('href')}`);
        const li = [...page.querySelectorAll('.champions-list li')].find((item) =>
          item.textContent?.startsWith('2026-10-31, Jieqi: AB-JChess-20261031'),
        );
        return {
          card: text(
            page.querySelectorAll<HTMLAnchorElement>('[data-game="jieqi"] .champions-actions a'),
          ),
          history: text(li?.querySelectorAll<HTMLAnchorElement>('a') ?? []),
        };
      } finally {
        vi.useRealTimers();
        vi.resetModules();
      }
    };
    const play = 'Play the champion /?play=computer&gameSpecId=jieqi&engineId=ab-jchess-jieqi';
    const liveAt = `${abJchessVsJqeArticle.publishedAt}T17:00:00Z`;
    const dayBefore = new Date(Date.parse(liveAt) - 86_400_000).toISOString();
    expect(await jieqiLinks(dayBefore)).toEqual({ card: [play], history: [] });
    expect(await jieqiLinks(liveAt)).toEqual(
      abJchessVsJqeArticle.status === 'published'
        ? {
            card: ['Read the match /blog/ab-jchess-vs-jqe', play],
            history: ['write-up /blog/ab-jchess-vs-jqe'],
          }
        : { card: [play], history: [] },
    );
  });

  it('lists the title history newest first, then the challenge rules', () => {
    const page = buildChampions('en');
    const headings = [...page.querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toEqual(['Open titles', 'Title history', 'Challenge for a title']);
    const history = page.querySelector('.champions-list')!;
    const lines = [...history.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(lines).toHaveLength(TITLE_HISTORY.length);
    // What follows the score depends on the date (the write-up link goes live 2026-11-02 09:00);
    // the dated test pins it.
    const gomoku =
      '2026-11-11, Gomoku: Rapfi, by dhbloo and the Rapfi contributors, won the first title match, against KataGomo, 113-25-62 over 200 games at 3 s a move, scoring 72%';
    expect(lines[0].slice(0, gomoku.length)).toBe(gomoku);
    const first =
      "2026-10-31, Jieqi: AB-JChess-20261031, by Huorongrong and Laoxu (Kouza) and built on jqe's code, took the title from jqe, 306-227-67 over 600 games, scoring 57%";
    expect(lines[1].slice(0, first.length)).toBe(first);
    expect(lines[2]).toMatch(/^2026-10-21, Jieqi: jqe, by Devin O'Keefe/);
    expect(lines[3]).toMatch(/^2026-09-30, Jieqi: AB-JChess/);
    expect(lines[4]).toMatch(/^2026-09-22, Jungle Chess: KataGo-AnimalChess/);
    const links = hrefs(page);
    for (const href of ['/blog/ab-jchess', '/blog/katago-jungle', '/data', '/study/0t8xpyv6']) {
      expect(links, href).toContain(href);
    }
    const body = page.textContent ?? '';
    expect(body).toContain('A match may be extended past 200 games.');
    expect(body).toContain('Scoring 55% or better (about +35 Elo) takes the title.');
    expect(body).toContain('within two weeks of a submission and post the result either way');
    // The "What has been tried" section is gone (Brian, 2026-10-07).
    expect(body).not.toMatch(/What has been tried|ten nets|CLAP_CDC/);
  });

  it('renders in Chinese with locale-prefixed content links', async () => {
    for (const locale of ['zh-Hans', 'zh-Hant'] as const) {
      await ensureLocaleCatalog(locale);
      const page = buildChampions(locale);
      const prefix = locale === 'zh-Hans' ? '/zh-hans' : '/zh-hant';
      expect(page.querySelector('h1')?.textContent).toBe(
        locale === 'zh-Hans' ? '引擎冠军' : '引擎冠軍',
      );
      const links = hrefs(page);
      expect(links).toContain(`${prefix}/blog/ab-jchess`);
      expect(links).toContain('/bot/ab-jchess');
      // Play keeps the reader's language: the home page is a content path.
      expect(
        page
          .querySelector('[data-game="jungle"] .champions-actions a:last-child')
          ?.getAttribute('href'),
      ).toBe(`${prefix}/?play=computer&gameSpecId=jungle&engineId=katago-jungle`);
      const zhName = (game: string) =>
        page.querySelector(`[data-game="${game}"] h3`)?.textContent ?? '';
      expect(zhName('xiangqi')).toBe(locale === 'zh-Hans' ? '皮卡鱼' : '皮卡魚');
      expect(page.querySelector('[data-game="xiangqi"] .champions-hero-game')?.textContent).toBe(
        '象棋',
      );
      expect(page.querySelector('[data-game="jieqi"] .champions-hero-game')?.textContent).toBe(
        '揭棋',
      );
    }
  });

  // Public copy: no em dashes, nothing translated left blank, and none of the
  // asks the brianhliou.com page carried (mahjong reader, later variants).
  // Fairy-Stockfish is named now: it holds three open titles.
  it('keeps every string translated, em-dash free, and free of asks', async () => {
    for (const locale of LOCALES) {
      if (locale !== 'en') await ensureLocaleCatalog(locale);
      for (const key of CHAMPION_KEYS) {
        const text = t(key, {}, locale);
        expect(text, `${locale}:${key}`).not.toMatch(/—/);
        if (locale !== 'en' && !/(Separator|paren)/.test(key)) {
          expect(text, `${locale}:${key} is untranslated`).not.toBe(t(key, {}, 'en'));
        }
      }
      const body = buildChampions(locale).textContent ?? '';
      expect(body).not.toMatch(/luzhanqi|陆战棋|陸戰棋|ten nets/i);
    }
  });

  it('is linked from /creators and /contribute', () => {
    for (const mount of [mountCreators, mountContribute]) {
      const root = document.createElement('div');
      document.body.append(root);
      mount(root);
      expect(root.querySelector('.static-prose a[href="/champions"]'), mount.name).not.toBeNull();
      expect(root.querySelector('a[href="/challenges"]'), mount.name).toBeNull();
      root.remove();
    }
  });
});

describe('Gomoku title', () => {
  afterEach(() => {
    vi.doUnmock('@mistboard/game');
    vi.resetModules();
  });

  // The card, its history line and the write-up read one record
  // (articles/content/gomoku-title-match.json); the numbers cannot drift apart.
  it('takes the reign from the equal-time match record', async () => {
    const { GOMOKU_TITLE, GOMOKU_TITLE_PARAMS } = await import('./champions-page.js');
    const T = GOMOKU_MATCH.equal.total;
    expect(GOMOKU_TITLE.reign).toMatchObject({ wins: T.wins, draws: T.draws, losses: T.losses });
    expect(T.wins + T.draws + T.losses).toBe(T.games);
    expect(GOMOKU_TITLE_PARAMS).toEqual({
      games: 200,
      wins: 113,
      draws: 62,
      losses: 25,
      score: 72,
      seconds: 3,
      nodes: '80,000',
    });
    // 55% takes a title (champions.ruleScore); the whole 95% range clears it.
    expect(T.pairedScoreLow).toBeGreaterThan(0.55);
  });

  it('links the write-up on its card and history line once live', async () => {
    const links = async (now: string) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(now));
      vi.resetModules();
      try {
        const { buildChampions: build } = await import('./champions-page.js');
        const page = build('en');
        const text = (as: Iterable<HTMLAnchorElement>) =>
          [...as].map((a) => `${a.textContent} ${a.getAttribute('href')}`);
        const li = [...page.querySelectorAll('.champions-list li')].find((item) =>
          item.textContent?.startsWith('2026-11-11, Gomoku: Rapfi'),
        );
        return {
          card: text(
            page.querySelectorAll<HTMLAnchorElement>('[data-game="gomoku"] .champions-actions a'),
          ),
          history: text(li?.querySelectorAll<HTMLAnchorElement>('a') ?? []),
        };
      } finally {
        vi.useRealTimers();
        vi.resetModules();
      }
    };
    const play = 'Play the champion /?play=computer&gameSpecId=gomoku&engineId=rapfi-level-8';
    // The card links the write-up only once the article itself is live.
    expect(GOMOKU_TITLE_WRITE_UP).toEqual({
      status: rapfiVsKatagomoArticle.status,
      publishedAt: rapfiVsKatagomoArticle.publishedAt,
    });
    expect(await links('2026-11-26T17:00:00Z')).toEqual({ card: [play], history: [] });
    expect(await links('2026-11-27T17:00:00Z')).toEqual({
      card: ['Read the match /blog/rapfi-vs-katagomo', play],
      history: ['write-up /blog/rapfi-vs-katagomo'],
    });
  });

  it('shows no Gomoku card or history line while Gomoku is not public', async () => {
    vi.resetModules();
    vi.doMock('@mistboard/game', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@mistboard/game')>();
      return {
        ...actual,
        isPublicGameSpec: (id: string) => id !== 'gomoku' && actual.isPublicGameSpec(id),
      };
    });
    const hidden = await import('./champions-page.js');
    expect(hidden.TITLES.some((title) => title.gameId === 'gomoku')).toBe(false);
    expect(hidden.TITLE_HISTORY.some((line) => line.textKey === 'champions.historyGomoku')).toBe(
      false,
    );
    expect(hidden.buildChampions('en').querySelector('[data-game="gomoku"]')).toBeNull();
  });
});
