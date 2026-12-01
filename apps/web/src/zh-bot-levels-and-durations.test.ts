// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardSeatName } from './current-games-model.js';
import {
  displayLiveName,
  displayParticipantName,
  type FeaturedGame,
  liveMatchupNames,
  seatNameForGame,
} from './game-display.js';
import { gameMetaForGame } from './game-meta.js';
import { ensureLocaleCatalog, hasAppTranslation } from './i18n/catalog.js';
import * as localeModule from './i18n/locale.js';
import { type Locale, SUPPORTED_LOCALES } from './i18n/locale.js';
import { formatWaitAge, openLandingSetupDialog } from './landing-play.js';
import { buildBotSummaryCard } from './profile-summary-card.js';
import { buildProfileGameRow } from './profile-ui.js';
import { stormTimeDeltaText } from './puzzles/storm.js';
import { formatThinkingBudget, formatThinkingRemaining } from './replay-clocks.js';
import { reviewMetaPlayers } from './review/game-review-meta.js';
import { createMoveTimesChart, formatDuration } from './review/move-times-chart.js';
import { brandSeatDisplayNames } from './variant-tenant/live-client.js';
import { watchGamePlayers } from './watch-route.js';

const ENGLISH_LEVEL = /\b[Ll]evel\s+\d+\b/;
const BARE_ENGLISH_UNIT = /\d\s*[hms]\b/;
const ZH_LOCALES: readonly Exclude<Locale, 'en'>[] = ['zh-Hans', 'zh-Hant'];

function botGame(overrides: Partial<FeaturedGame> = {}): FeaturedGame {
  return {
    roomId: 'xq-test-1240',
    variant: 'xiangqi',
    mode: 'pve',
    result: '1-0',
    termination: 'checkmate',
    plyCount: 30,
    whiteName: null,
    blackName: null,
    corpusId: null,
    startedAt: '2026-11-30T00:00:00.000Z',
    endedAt: '2026-11-30T00:05:00.000Z',
    playerColor: 'red',
    participants: [
      {
        color: 'red',
        subjectType: 'user',
        subjectId: 'u1',
        displayName: 'alice',
        handle: 'alice',
        visibility: 'public',
      },
      {
        color: 'black',
        subjectType: 'bot',
        subjectId: 'fairy-stockfish-level-8',
        displayName: 'Fairy-Stockfish Level 8',
        visibility: 'public',
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Chinese bot level localization across surfaces (#1240)', () => {
  it.each(ZH_LOCALES)(
    '%s localizes bot levels on game-display, cards, watch, game-meta, review, profile, hover card, room and setup',
    async (locale) => {
      await ensureLocaleCatalog(locale);
      vi.spyOn(localeModule, 'currentLocale').mockReturnValue(locale);
      const levelText = (n: number) => (locale === 'zh-Hans' ? `第 ${n} 级` : `第 ${n} 級`);

      // 1. Core display helpers (feeds embeds, landing, TV, showcase-sheet, correspondence)
      const game = botGame();
      expect(displayParticipantName(game, 'black')).toBe(`Fairy-Stockfish ${levelText(8)}`);
      expect(displayParticipantName(game, 'black')).not.toMatch(ENGLISH_LEVEL);

      const livePair = liveMatchupNames(
        [
          { color: 'red', name: 'alice', isEngine: false },
          { color: 'black', name: 'Pikafish Level 3', isEngine: true, botId: 'pikafish-level-3' },
        ],
        '访客',
        'jieqi',
      );
      expect(livePair?.second).toBe(`Pikafish ${levelText(3)}`);
      expect(livePair?.second).not.toMatch(ENGLISH_LEVEL);

      // Human accounts with "Level N" in their handle are never rewritten.
      expect(seatNameForGame('Misty Level 4', 'banqi', { isEngine: false })).toBe('Misty Level 4');
      expect(displayLiveName('Player Level 9', 'Guest', { gameSpecId: 'xiangqi' })).toBe(
        'Player Level 9',
      );

      // 2. Shortened card names keep FSF / Misty shortening after localization
      expect(cardSeatName(`Fairy-Stockfish ${levelText(8)}`)).toBe(`FSF ${levelText(8)}`);
      const tkBanqi = locale === 'zh-Hans' ? '三国暗棋' : '三國暗棋';
      expect(cardSeatName(`Misty ${tkBanqi} ${levelText(2)}`, tkBanqi)).toBe(
        `Misty ${levelText(2)}`,
      );

      // 3. Watch & game-meta (feeds /watch, /embed/game, /embed/tv, landing showcase)
      const meta = gameMetaForGame(game);
      expect(meta.blackName).toBe(`Fairy-Stockfish ${levelText(8)}`);
      expect(meta.blackName).not.toMatch(ENGLISH_LEVEL);

      const watchPlayers = watchGamePlayers(game);
      expect(watchPlayers[1]?.name).toBe(`FSF ${levelText(8)}`);
      expect(watchPlayers[1]?.fullName).toBe(`Fairy-Stockfish ${levelText(8)}`);
      expect(watchPlayers[1]?.name).not.toMatch(ENGLISH_LEVEL);

      // 4. Review page meta card
      const reviewRows = reviewMetaPlayers(
        [
          { color: 'red', name: 'alice', kind: 'account' },
          { color: 'black', name: 'Pikafish Level 3', kind: 'engine', botId: 'pikafish-level-3' },
        ],
        undefined,
        '1-0',
        'jieqi',
      );
      expect(reviewRows[1]?.name).toBe(`Pikafish ${levelText(3)}`);
      expect(reviewRows[1]?.name).not.toMatch(ENGLISH_LEVEL);

      // Review meta card without gameSpecId still localizes engine levels
      const reviewNoSpec = reviewMetaPlayers([
        { color: 'black', name: 'Rapfi Level 5', kind: 'engine' },
      ]);
      expect(reviewNoSpec[0]?.name).toBe(`Rapfi ${levelText(5)}`);

      // 5. Profile game row
      const profileRow = buildProfileGameRow(game, { locale });
      expect(profileRow.textContent).toContain(`Fairy-Stockfish ${levelText(8)}`);
      expect(profileRow.textContent).not.toMatch(ENGLISH_LEVEL);

      // 6. Bot hover summary card
      const botCard = buildBotSummaryCard({
        id: 'pikafish-level-3',
        displayName: 'Pikafish Level 3',
        bio: '',
        ownerType: 'system',
        activeEngineId: 'pikafish-jieqi-level-3',
        defaultGameSpecId: 'jieqi',
        supportedGameSpecIds: ['jieqi'],
        rating: null,
        gamesTotal: 10,
        record: { games: 10, wins: 5, losses: 5, draws: 0 },
      });
      expect(botCard.textContent).toContain(`Pikafish ${levelText(3)}`);
      expect(botCard.textContent).not.toMatch(ENGLISH_LEVEL);

      // 7. Tenant live room seat display names
      const roomNames = brandSeatDisplayNames({ red: 'alice', black: 'Misty Level 4' }, 'banqi', {
        red: { handle: 'alice' },
        black: { botId: 'misty' },
      });
      expect(roomNames.black).toContain(levelText(4));
      expect(roomNames.black).not.toMatch(ENGLISH_LEVEL);

      // 8. Play a game setup dialog engine picker (registry / policy names)
      openLandingSetupDialog({
        mode: 'pve',
        initialGameSpecId: 'jieqi',
        locale,
      });
      const optionTexts = Array.from(
        document.querySelectorAll<HTMLOptionElement>('.landing-engine-select option'),
      ).map((opt) => opt.textContent ?? '');
      expect(optionTexts.some((text) => text.includes(`Pikafish ${levelText(4)}`))).toBe(true);
      for (const text of optionTexts) {
        expect(text).not.toMatch(ENGLISH_LEVEL);
      }
    },
  );
});

describe('Chinese duration units across surfaces (#1240)', () => {
  it('has translations for duration catalog keys in every non-English locale', async () => {
    for (const locale of SUPPORTED_LOCALES) {
      if (locale === 'en') continue;
      await ensureLocaleCatalog(locale);
      expect(hasAppTranslation(locale, 'play.durationSeconds')).toBe(true);
      expect(hasAppTranslation(locale, 'play.durationMinutes')).toBe(true);
    }
  });

  it.each(ZH_LOCALES)(
    '%s renders wait age, replay clocks, move-times chart and storm deltas without bare English h/m/s',
    async (locale) => {
      await ensureLocaleCatalog(locale);
      vi.spyOn(localeModule, 'currentLocale').mockReturnValue(locale);
      const minUnit = locale === 'zh-Hans' ? '分钟' : '分鐘';

      // 1. landing-play formatWaitAge
      expect(formatWaitAge(15_000, locale)).toBe('15秒');
      expect(formatWaitAge(125_000, locale)).toBe(`2${minUnit}`);
      expect(formatWaitAge(15_000, locale)).not.toMatch(BARE_ENGLISH_UNIT);
      expect(formatWaitAge(125_000, locale)).not.toMatch(BARE_ENGLISH_UNIT);

      // 2. replay-clocks thinking budget & remaining
      expect(formatThinkingBudget(3_000, locale)).toBe('3秒');
      expect(formatThinkingBudget(2_500, locale)).toBe('2.5秒');
      expect(formatThinkingRemaining(1_400, locale)).toBe('1.4秒');
      expect(formatThinkingRemaining(50, locale)).toBe('0.0秒');
      expect(formatThinkingRemaining(12_000, locale)).toBe('12秒');
      for (const text of [
        formatThinkingBudget(3_000, locale),
        formatThinkingRemaining(1_400, locale),
      ]) {
        expect(text).not.toMatch(BARE_ENGLISH_UNIT);
      }

      // 3. review/move-times-chart
      expect(formatDuration(12_000, locale)).toBe('12秒');
      expect(formatDuration(12_000, locale)).not.toMatch(BARE_ENGLISH_UNIT);
      const chart = createMoveTimesChart([4_000, 9_000]);
      expect(chart.el.textContent).toContain('4秒');
      expect(chart.el.textContent).toContain('9秒');
      expect(chart.el.textContent).not.toMatch(BARE_ENGLISH_UNIT);

      // 4. puzzles/storm delta
      expect(stormTimeDeltaText(5_000, locale)).toBe('+5秒');
      expect(stormTimeDeltaText(-10_000, locale)).toBe('−10秒');
      expect(stormTimeDeltaText(5_000, locale)).not.toMatch(BARE_ENGLISH_UNIT);
      expect(stormTimeDeltaText(-10_000, locale)).not.toMatch(BARE_ENGLISH_UNIT);
    },
  );
});
