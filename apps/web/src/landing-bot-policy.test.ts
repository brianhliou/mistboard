import { DARK_CHESS_SPEC_ID, DARK_XIANGQI_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import {
  fairyStockfishLevel,
  JIEQI_FIRST_GAME_LEVEL,
  jieqiPrimaryLevel,
  LANDING_BOT_GAME_SPEC_IDS,
  LANDING_HERO_BOT_GAME_SPEC_IDS,
  landingBotLadder,
  landingBotLadderIndex,
  landingBotLineup,
  landingBotOffer,
  landingBotRotationBucket,
  landingLobbyBotOffer,
  landingXiangqiBotOffers,
  pikafishJieqiLevel,
  playableBotIdsBySpec,
  pveEngineIdForRememberedPick,
  xiangqiPrimaryLevel,
} from './landing-bot-policy.js';
import { webVariantTenantForSpecId } from './variant-tenant/registry.js';

describe('landing bot policy', () => {
  it('uses shared six-hour UTC buckets', () => {
    const before = landingBotRotationBucket(new Date('2026-07-23T05:59:59.999Z'));
    const after = landingBotRotationBucket(new Date('2026-07-23T06:00:00.000Z'));

    expect(landingBotRotationBucket(new Date('2026-07-23T00:00:00.000Z'))).toBe(before);
    expect(after).toBe(before + 1);
  });

  it('shows six distinct variants, xiangqi and jieqi every time, and the hero shelf in any two buckets', () => {
    const heroShelf = LANDING_HERO_BOT_GAME_SPEC_IDS;
    // Visit every ring offset, including the wrap into the next cycle.
    for (let bucket = -1; bucket <= heroShelf.length - 2; bucket++) {
      const current = landingBotLineup(bucket);

      expect(current).toHaveLength(6);
      expect(new Set(current).size).toBe(6);
      expect(current).toContain(XIANGQI_SPEC_ID);
      expect(current).toContain('jieqi');
      expect(new Set([...current, ...landingBotLineup(bucket + 1)])).toEqual(new Set(heroShelf));
    }
  });

  it('never puts either fog variant in the hero lineup across a full ring cycle', () => {
    for (let bucket = 0; bucket < LANDING_BOT_GAME_SPEC_IDS.length; bucket++) {
      expect(landingBotLineup(bucket)).not.toContain(DARK_CHESS_SPEC_ID);
      expect(landingBotLineup(bucket)).not.toContain(DARK_XIANGQI_SPEC_ID);
    }
  });

  it('pins one stable FSF opponent per variant, at the bot default pace', () => {
    // Every bot game defaults to 10+5, not the 3+2 house pace, because guests
    // flagged a third of their xiangqi and jieqi bot games at 3+2. The offer has
    // to advertise that, since the click starts the picker on the same default.
    // A device with no remembered xiangqi engine is a first-time visitor and
    // gets the bottom rung (#365); see the memory cases below.
    expect(landingBotOffer('xiangqi')).toMatchObject({
      botId: 'fairy-stockfish-level-2',
      botName: 'Fairy-Stockfish Level 2',
      timeControlId: '10m5',
    });
    // Duck xiangqi keeps 3+2 for human games, but its bot game is 10+5.
    expect(landingBotOffer('duck-xiangqi')).toMatchObject({
      botId: 'fairy-stockfish-level-4',
      timeControlId: '10m5',
    });
  });

  it('offers the xiangqi ladder ascending, with the primary as one of its rungs', () => {
    const offers = landingXiangqiBotOffers();
    expect(offers.map((offer) => offer.botId)).toEqual([
      'fairy-stockfish-level-2',
      'fairy-stockfish-level-5',
      'fairy-stockfish-level-8',
    ]);

    // Ascending strength is the point of the block: the Rating column is read
    // top-to-bottom as one gradient, so a rung out of order is the bug.
    const levels = offers.map((offer) =>
      Number(offer.botId.slice('fairy-stockfish-level-'.length)),
    );
    expect([...levels].sort((a, b) => a - b)).toEqual(levels);
    // Quick Pairing starts the canonical offer, so it has to be a rung the
    // Lobby shows or the two surfaces disagree about who "the computer" is.
    expect(offers.map((offer) => offer.botId)).toContain(landingBotOffer('xiangqi')?.botId);
    // Pikafish is the separate elite challenge, never a rung on this ladder.
    expect(offers.every((offer) => offer.botId.startsWith('fairy-stockfish-level-'))).toBe(true);
  });

  it('starts a first-time device at the bottom rung and a returning one at its last level', () => {
    expect(xiangqiPrimaryLevel(undefined)).toBe(2);
    expect(xiangqiPrimaryLevel(null)).toBe(2);
    expect(xiangqiPrimaryLevel('')).toBe(2);
    // A remembered Fairy-Stockfish level is kept exactly, rung or not: the
    // player climbs by choosing, and the chip never silently moves them.
    expect(xiangqiPrimaryLevel('fairy-stockfish-level-8')).toBe(8);
    expect(xiangqiPrimaryLevel('fairy-stockfish-level-3')).toBe(3);
    // A remembered non-ladder engine is a returning player, not a newcomer.
    expect(xiangqiPrimaryLevel('pikafish')).toBe(5);
    // Garbage in the store never produces an impossible level.
    expect(xiangqiPrimaryLevel('fairy-stockfish-level-42')).toBe(5);
    expect(fairyStockfishLevel('fairy-stockfish-level-0')).toBeNull();

    expect(
      landingBotOffer('xiangqi', { rememberedXiangqiBotId: 'fairy-stockfish-level-8' }),
    ).toMatchObject({ botId: 'fairy-stockfish-level-8', timeControlId: '10m5' });
    // Only xiangqi reads the memory; the other variants keep their fixed bot.
    expect(
      landingBotOffer('duck-xiangqi', { rememberedXiangqiBotId: 'fairy-stockfish-level-8' }),
    ).toMatchObject({ botId: 'fairy-stockfish-level-4' });
  });

  it('starts a first-time jieqi device on Level 2 and keeps a remembered Pikafish level', () => {
    // Newcomer: no remembered jieqi bot, same rule as xiangqi.
    expect(JIEQI_FIRST_GAME_LEVEL).toBe(2);
    expect(jieqiPrimaryLevel(undefined)).toBe(2);
    expect(jieqiPrimaryLevel(null)).toBe(2);
    expect(jieqiPrimaryLevel('')).toBe(2);
    expect(landingBotOffer('jieqi')).toMatchObject({
      botId: 'pikafish-level-2',
      botName: 'Pikafish Level 2',
      timeControlId: '10m5',
    });
    // Remembered: a one-click start stores the bot id, a setup-dialog pick the
    // engine id; both name the same rung and are kept exactly.
    expect(jieqiPrimaryLevel('pikafish-level-6')).toBe(6);
    expect(jieqiPrimaryLevel('pikafish-jieqi-level-3')).toBe(3);
    expect(jieqiPrimaryLevel('pikafish-level-1')).toBe(1);
    expect(
      landingBotOffer('jieqi', { rememberedJieqiBotId: 'pikafish-jieqi-level-5' }),
    ).toMatchObject({ botId: 'pikafish-level-5', botName: 'Pikafish Level 5' });
    // Anything else is a returning player, not a newcomer: Level 4.
    for (const other of [
      'pikafish',
      'pikafish-jieqi-strongest',
      'ab-jchess',
      'ab-jchess-jieqi',
      'pikafish-level-8',
      'pikafish-level-0',
      'fairy-stockfish-level-2',
    ]) {
      expect(jieqiPrimaryLevel(other)).toBe(4);
    }
    expect(pikafishJieqiLevel('pikafish-jieqi-level-42')).toBeNull();
    // The xiangqi memory never moves the jieqi offer, and vice versa.
    expect(
      landingBotOffer('jieqi', { rememberedXiangqiBotId: 'fairy-stockfish-level-8' }),
    ).toMatchObject({ botId: 'pikafish-level-2' });
    expect(landingBotOffer('xiangqi', { rememberedJieqiBotId: 'pikafish-level-6' })).toMatchObject({
      botId: 'fairy-stockfish-level-2',
    });
  });

  it('opens the setup dialog on the homepage first-game level when nothing is remembered', () => {
    expect(webVariantTenantForSpecId('jieqi')?.landing?.defaultEngineId).toBe(
      `pikafish-jieqi-level-${JIEQI_FIRST_GAME_LEVEL}`,
    );
    expect(webVariantTenantForSpecId('xiangqi')?.landing?.defaultEngineId).toBe(
      `fairy-stockfish-xiangqi-level-${xiangqiPrimaryLevel(null)}`,
    );
  });

  describe('lobby rows rotate rung and clock by bucket', () => {
    const ALL_PACES = ['1m1', '3m2', '5m5', '10m5'] as const;
    const buckets = Array.from({ length: 12 }, (_, index) => 82_620 + index);
    const rowsFor = (
      gameSpecId: string,
      allowedPaces: readonly (typeof ALL_PACES)[number][] = ALL_PACES,
    ) => buckets.map((bucket) => landingLobbyBotOffer(gameSpecId, { bucket, allowedPaces })!);

    it('keeps a Fairy-Stockfish rung within one step of its tier and visits all three', () => {
      for (const gameSpecId of ['duck-xiangqi', 'crazyhouse-xiangqi']) {
        const levels = rowsFor(gameSpecId).map((offer) => fairyStockfishLevel(offer.botId));
        expect(new Set(levels)).toEqual(new Set([3, 4, 5]));
        // Three consecutive buckets show three different rungs: a returning
        // player sees the band, never the same rung twice in a row.
        expect(new Set(levels.slice(0, 3)).size).toBe(3);
      }
    });

    it('never moves an opponent that has no ladder', () => {
      for (const gameSpecId of ['banqi', 'jungle', 'jungle-flip', 'dark-chess', 'dark-xiangqi']) {
        expect(new Set(rowsFor(gameSpecId).map((offer) => offer.botId))).toEqual(
          new Set(['misty']),
        );
      }
      // Jieqi's ladder rows stay on the newcomer level until the ladder is rated.
      expect(new Set(rowsFor('jieqi').map((offer) => offer.botId))).toEqual(
        new Set(['pikafish-level-2']),
      );
    });

    it('never rotates the clock off the bot default', () => {
      // Rows rotate only to paces at or slower than the variant's bot default.
      // 10+5 is the slowest, so nearly every row shows it and none drops back to
      // the 3+2 that flagged a third of guest games (the fog floor holds);
      // xiangqi mahjong's 5+5 default may rotate up to 10+5.
      for (const gameSpecId of LANDING_BOT_GAME_SPEC_IDS) {
        const paces = gameSpecId === 'xiangqi-mahjong' ? ['5m5', '10m5'] : ['10m5'];
        for (const offer of rowsFor(gameSpecId)) {
          expect(paces, `${gameSpecId} row at ${offer.timeControlId}`).toContain(
            offer.timeControlId,
          );
        }
      }
    });

    it('never advertises a pace the picker would not start', () => {
      // An empty set falls back to the bot default rather than a dead row.
      expect(new Set(rowsFor('banqi', []).map((offer) => offer.timeControlId))).toEqual(
        new Set(['10m5']),
      );
    });

    it('leaves the Quick Pairing offer untouched', () => {
      // The chip shows no name, so it cannot rotate (#365); only the row does.
      for (const bucket of buckets) {
        expect(landingBotOffer('duck-xiangqi')).toMatchObject({
          botId: 'fairy-stockfish-level-4',
          timeControlId: '10m5',
        });
        expect(
          landingLobbyBotOffer('duck-xiangqi', { bucket, allowedPaces: ALL_PACES }),
        ).not.toBeNull();
      }
    });
  });

  it('uses the established house bot for every other supported variant', () => {
    expect(landingBotOffer('jieqi')?.botId).toBe('pikafish-level-2');
    // Every Misty variant, fog included, advertises the 10+5 bot default. For
    // the fog engines it also clears the 5s increment floor (#283) the picker
    // and the create routes enforce (isAllowedEngineTimeControl).
    for (const gameSpecId of ['banqi', 'jungle', 'jungle-flip', 'dark-chess', 'dark-xiangqi']) {
      expect(landingBotOffer(gameSpecId)).toMatchObject({
        botId: 'misty',
        timeControlId: '10m5',
      });
    }
    // Xiangqi Mahjong advertises its own bot pace, 5+5: a turn is one discard.
    expect(landingBotOffer('xiangqi-mahjong')).toMatchObject({
      botId: 'misty',
      timeControlId: '5m5',
    });
  });

  it('maps a remembered jieqi bot to the engine the setup menu lists', () => {
    const menu = webVariantTenantForSpecId('jieqi')?.landing?.engineOptions?.map((e) => e.id) ?? [];
    for (const botId of ['pikafish', 'pikafish-level-1', 'pikafish-level-4', 'pikafish-level-7']) {
      expect(menu).toContain(pveEngineIdForRememberedPick('jieqi', botId));
    }
    expect(pveEngineIdForRememberedPick('jieqi', 'pikafish')).toBe('pikafish-jieqi-strongest');
    expect(pveEngineIdForRememberedPick('jieqi', 'pikafish-jieqi-level-3')).toBe(
      'pikafish-jieqi-level-3',
    );
    expect(pveEngineIdForRememberedPick('xiangqi', 'pikafish')).toBe('pikafish-xiangqi-level-8');
  });

  it('maps a remembered xiangqi bot to the engine the setup menu lists', () => {
    const menu =
      webVariantTenantForSpecId('xiangqi')?.landing?.engineOptions?.map((e) => e.id) ?? [];
    for (const botId of ['pikafish', 'fairy-stockfish-level-1', 'fairy-stockfish-level-8']) {
      expect(menu).toContain(pveEngineIdForRememberedPick('xiangqi', botId));
    }
    expect(pveEngineIdForRememberedPick('xiangqi', 'fairy-stockfish-level-5')).toBe(
      'fairy-stockfish-xiangqi-level-5',
    );
    expect(pveEngineIdForRememberedPick('xiangqi', 'fairy-stockfish-xiangqi-level-3')).toBe(
      'fairy-stockfish-xiangqi-level-3',
    );
    // The dialog's engine id reads back as the same rung on the homepage.
    expect(xiangqiPrimaryLevel('fairy-stockfish-xiangqi-level-7')).toBe(7);
    expect(xiangqiPrimaryLevel('fairy-stockfish-xiangqi-level-9')).toBe(5);
    // Other variants keep their ids untouched.
    expect(pveEngineIdForRememberedPick('duck-xiangqi', 'fairy-stockfish-level-5')).toBe(
      'fairy-stockfish-level-5',
    );
  });

  it('maps a remembered KataGo bot to the jungle engine the setup menu lists', () => {
    const menu =
      webVariantTenantForSpecId('jungle')?.landing?.engineOptions?.map((e) => e.id) ?? [];
    expect(menu).toContain(pveEngineIdForRememberedPick('jungle', 'katago'));
    expect(pveEngineIdForRememberedPick('jungle', 'katago')).toBe('katago-jungle');
    expect(pveEngineIdForRememberedPick('jungle', 'misty-jungle-level-2')).toBe(
      'misty-jungle-level-2',
    );
  });
});

describe('landing bot ladder (homepage play panel)', () => {
  const ids = (spec: string) => landingBotLadder(spec).map((rung) => rung.botId);

  // These ids must exist in apps/server/src/first-party-bots.ts for the variant,
  // or the one-click create fails. Pinned here because the web cannot import it.
  it('walks xiangqi from General Blunder through Fairy-Stockfish 1-8 to full-strength Pikafish', () => {
    expect(ids('xiangqi')).toEqual([
      'general-blunder',
      ...Array.from({ length: 8 }, (_, i) => `fairy-stockfish-level-${i + 1}`),
      'pikafish',
    ]);
  });

  it('names General Blunder, and finds it from the setup dialog engine id', () => {
    const ladder = landingBotLadder('xiangqi');
    expect(ladder[0]).toMatchObject({
      botId: 'general-blunder',
      level: null,
      name: 'General Blunder',
    });
    expect(landingBotLadderIndex(ladder, 'fairy-stockfish-xiangqi-worst')).toBe(0);
    expect(landingBotLadderIndex(ladder, 'general-blunder')).toBe(0);
  });

  it('walks jieqi Pikafish Levels 1-8 (Level 8 is the pikafish bot), then AB-JChess', () => {
    expect(ids('jieqi')).toEqual([
      ...Array.from({ length: 7 }, (_, i) => `pikafish-level-${i + 1}`),
      'pikafish',
      'ab-jchess',
    ]);
    expect(landingBotLadder('jieqi').map((rung) => rung.level)).toEqual([
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      null,
    ]);
  });

  it('puts jqe one rung under AB-JChess only where /api/bots reports it playable', () => {
    const jieqi = (playable: string[]) =>
      landingBotLadder('jieqi', new Set(playable)).map((rung) => rung.botId);
    // Flag off (the server never lists jqe): the ladder is unchanged.
    expect(jieqi([])).toEqual(ids('jieqi'));
    expect(jieqi(['ab-jchess'])).toEqual(ids('jieqi'));
    // AB-JChess-20261031 took the top back from jqe (2026-10-31): jqe sits just under it.
    expect(jieqi(['jqe'])).toEqual([...ids('jieqi').slice(0, -1), 'jqe', 'ab-jchess']);
    const ladder = landingBotLadder('jieqi', new Set(['jqe']));
    expect(ladder.at(-1)?.botId).toBe('ab-jchess');
    expect(ladder.at(-2)).toMatchObject({ name: 'jqe', engine: 'jqe', net: 'nnue', level: null });
    expect(ladder[landingBotLadderIndex(ladder, 'jqe-jieqi')]?.botId).toBe('jqe');
    expect(pveEngineIdForRememberedPick('jieqi', 'jqe')).toBe('jqe-jieqi');
    // A remembered jqe is a returning player, like AB-JChess.
    expect(jieqiPrimaryLevel('jqe')).toBe(4);
    expect(jieqiPrimaryLevel('jqe-jieqi')).toBe(4);
  });

  it('gives the other Fairy-Stockfish variants eight levels and no named top', () => {
    for (const spec of ['duck-xiangqi', 'crazyhouse-xiangqi']) {
      expect(ids(spec)).toEqual(
        Array.from({ length: 8 }, (_, i) => `fairy-stockfish-level-${i + 1}`),
      );
    }
  });

  it('offers only Gomoku Levels 1-8 and restores both retired Rapfi picks to Level 8', () => {
    expect(landingBotLadder('gomoku')).toHaveLength(8);
    const ladder = landingBotLadder('gomoku', new Set(['rapfi']));
    expect(ladder.map((rung) => rung.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ladder.map((rung) => rung.botId)).toEqual([
      ...Array.from({ length: 8 }, (_, i) => `rapfi-level-${i + 1}`),
    ]);
    expect(landingBotOffer('gomoku')?.botId).toBe('rapfi-level-1');
    expect(landingBotLadderIndex(ladder, 'rapfi-level-5')).toBe(4);
    for (const remembered of ['rapfi', 'rapfi-strongest', 'rapfi-level-8']) {
      expect(landingBotLadderIndex(ladder, remembered)).toBe(7);
      expect(pveEngineIdForRememberedPick('gomoku', remembered)).toBe('rapfi-level-8');
    }
    expect(landingBotLadderIndex(landingBotLadder('xiangqi'), 'rapfi')).toBe(-1);
    expect(pveEngineIdForRememberedPick('xiangqi', 'rapfi')).toBe('rapfi');
  });

  // Misty does not play Chinese Checkers: a Misty offer there starts a room
  // the server refuses (#1232).
  it('offers Chinese Checkers its own Misty Levels 1-7 and never the Misty profile', () => {
    const ladder = landingBotLadder('chinese-checkers');
    expect(ladder.map((rung) => rung.level)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(ladder.map((rung) => rung.botId)).toEqual(
      Array.from({ length: 7 }, (_, i) => `chinese-checkers-level-${i + 1}`),
    );
    expect(ladder.map((rung) => rung.name)).toContain('Misty Level 7');
    expect(landingBotOffer('chinese-checkers')).toMatchObject({
      botId: 'chinese-checkers-level-1',
      botName: 'Misty Level 1',
    });
    expect(
      landingLobbyBotOffer('chinese-checkers', { bucket: 4, allowedPaces: ['10m5'] })?.botId,
    ).toBe('chinese-checkers-level-1');
    expect(pveEngineIdForRememberedPick('chinese-checkers', 'chinese-checkers-level-5')).toBe(
      'chinese-checkers-level-5',
    );
  });

  it('offers TK engine-only Misty Levels 1-8 exactly as the runtime roster permits', () => {
    const spec = 'three-kingdoms-banqi';
    const engines = Array.from({ length: 8 }, (_, i) => `misty-${spec}-level-${i + 1}`);
    expect(LANDING_BOT_GAME_SPEC_IDS.indexOf(spec)).toBe(
      LANDING_BOT_GAME_SPEC_IDS.indexOf('ffq-banqi') + 1,
    );
    expect(landingBotLadder(spec)).toEqual([]);
    expect(landingBotLadder(spec, new Set(['misty']))).toEqual([]);
    expect(landingBotLadder(spec, new Set(), new Set(['misty-banqi-level-8']))).toEqual([]);
    const ladder = landingBotLadder(spec, new Set(), new Set(engines));
    expect(ladder.map((rung) => rung.engineId)).toEqual(engines);
    expect(ladder.map((rung) => rung.name)).toEqual(engines.map((_, i) => `Misty Level ${i + 1}`));
    expect(ladder.every((rung) => rung.botId === undefined && rung.engine === 'Misty')).toBe(true);
    expect(ladder.map((rung) => rung.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ladder.map((rung) => rung.net)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      'nnue',
    ]);
    for (const [i, engine] of engines.entries()) {
      expect(landingBotLadderIndex(ladder, engine)).toBe(i);
    }
    expect(landingBotLadder(spec, new Set(), new Set(engines.slice(0, 7)))).toEqual(
      ladder.slice(0, 7),
    );
    expect(landingBotLadder(spec, new Set(), new Set([engines[0]!]))).toEqual(ladder.slice(0, 1));
  });

  it('offers no ladder, row or chip for a retired variant', () => {
    for (const spec of ['fortress-xiangqi', 'atomic-xiangqi']) {
      expect(ids(spec)).toEqual([]);
      expect(landingBotOffer(spec)).toBeNull();
      expect(landingLobbyBotOffer(spec, { bucket: 0, allowedPaces: ['10m5'] })).toBeNull();
      expect(LANDING_BOT_GAME_SPEC_IDS).not.toContain(spec);
      for (const bucket of [0, 1]) expect(landingBotLineup(bucket)).not.toContain(spec);
    }
  });

  it('marks only the rungs that play on a trained net as NNUE', () => {
    const nnue = (spec: string) =>
      landingBotLadder(spec)
        .filter((rung) => rung.net === 'nnue')
        .map((rung) => rung.botId);
    expect(nnue('xiangqi')).toEqual(['fairy-stockfish-level-8', 'pikafish']);
    expect(nnue('jieqi')).toEqual(['ab-jchess']);
    expect(nnue('duck-xiangqi')).toEqual([]);
    expect(nnue('banqi')).toEqual([]);
  });

  it('adds Misty Level 8 above the eight Duck Xiangqi levels only where the server has it', () => {
    const misty = 'misty-duck-xiangqi-level-8';
    const without = landingBotLadder('duck-xiangqi', new Set(['misty']), new Set());
    expect(without.map((rung) => rung.name)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((level) => `Fairy-Stockfish Level ${level}`),
    );
    const ladder = landingBotLadder('duck-xiangqi', undefined, new Set([misty]));
    expect(ladder.slice(0, 8)).toEqual(without);
    expect(ladder.slice(8)).toEqual([
      expect.objectContaining({
        botId: 'misty',
        engineId: misty,
        name: 'Misty Level 8',
        engine: 'Misty',
        level: 8,
        net: 'nnue',
      }),
    ]);
    // A remembered Misty means her one level here, never Fairy-Stockfish's seventh.
    expect(landingBotLadderIndex(ladder, 'misty')).toBe(8);
    expect(landingBotLadderIndex(ladder, misty)).toBe(8);
    expect(landingBotLadderIndex(without, 'misty')).toBe(-1);
    expect(landingBotLadderIndex(ladder, 'fairy-stockfish-level-8')).toBe(7);
  });

  it.each(['banqi', 'jungle-flip'])(
    'walks %s Misty tiers weakest first and gates NNUE L8',
    (spec) => {
      const base = `misty-${spec}`;
      const engines = Array.from({ length: 8 }, (_, i) =>
        i === 6 ? base : `${base}-level-${i + 1}`,
      );
      const ladder = landingBotLadder(spec, new Set(['misty']), new Set(engines));
      expect(ladder.map((rung) => rung.engineId)).toEqual(engines);
      expect(ladder.map((rung) => rung.botId)).toEqual(Array(8).fill('misty'));
      expect(ladder.map((rung) => rung.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(ladder.map((rung) => rung.engine)).toEqual(Array(8).fill('Misty'));
      expect(ladder.map((rung) => rung.net)).toEqual([
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        'nnue',
      ]);
      expect(ladder[7]?.gated).toBe(true);
      expect(landingBotLadder(spec, new Set(['misty'])).map((rung) => rung.engineId)).toEqual(
        engines.slice(0, 7),
      );
      expect(landingBotLadder(spec, new Set(), new Set(['misty-other-level-8']))).toHaveLength(7);
      expect(landingBotLadderIndex(ladder, 'misty')).toBe(6);
      for (const [i, engine] of engines.entries())
        expect(landingBotLadderIndex(ladder, engine)).toBe(i);
      expect(landingBotLadderIndex(landingBotLadder(spec), engines[7])).toBe(-1);
      expect(landingBotLadderIndex(ladder, 'misty-other-level-5')).toBe(-1);
      expect(
        ladder[
          landingBotLadderIndex(ladder, webVariantTenantForSpecId(spec)?.landing?.defaultEngineId)
        ]?.level,
      ).toBe(4);
    },
  );

  it('keeps the remaining house-built variants on a single Misty', () => {
    for (const spec of ['dark-chess', 'dark-xiangqi', 'jungle', 'xiangqi-mahjong']) {
      expect(ids(spec)).toEqual(['misty']);
    }
    expect(ids('not-a-variant')).toEqual([]);
  });

  it('adds only server-confirmed classical Jungle levels and preserves a remembered full-strength pick', () => {
    const ids = Array.from({ length: 6 }, (_, i) => `misty-jungle-classical-level-${i + 1}`);
    const ladder = landingBotLadder('jungle', new Set(['katago']), new Set(ids));
    expect(ladder.map((r) => r.level)).toEqual([1, 2, 3, 4, 5, 6, 7, null]);
    expect(ladder[6]?.engineId).toBe('misty-jungle-level-2');
    expect(landingBotLadderIndex(ladder, 'misty-jungle-level-2')).toBe(6);
    expect(landingBotLadderIndex(ladder, 'misty')).toBe(6);
    expect(landingBotLadderIndex(ladder, 'misty-jungle-level-1')).toBe(-1);
  });

  it('puts KataGo above Misty in jungle only where the server can seat it', () => {
    const jungle = (playable: string[]) =>
      landingBotLadder('jungle', new Set(playable)).map((rung) => rung.botId);
    expect(jungle([])).toEqual(['misty']);
    expect(jungle(['misty'])).toEqual(['misty']);
    expect(jungle(['misty', 'katago'])).toEqual(['misty', 'katago']);
    // Flip Jungle has no KataGo seat, whatever the roster says.
    expect(
      landingBotLadder('jungle-flip', new Set(['misty', 'katago'])).map((r) => r.botId),
    ).toEqual(Array(7).fill('misty'));
    const top = landingBotLadder('jungle', new Set(['katago']))[1];
    expect(top).toMatchObject({ name: 'KataGo', engine: 'KataGo', level: null, net: 'neural' });
  });

  it('keeps Misty as the jungle starter when KataGo is offered', () => {
    const ladder = landingBotLadder('jungle', new Set(['katago']));
    expect(ladder[landingBotLadderIndex(ladder, landingBotOffer('jungle')?.botId)]?.botId).toBe(
      'misty',
    );
    // A pick remembered as the bot id or the setup dialog's engine id lands on KataGo.
    expect(ladder[landingBotLadderIndex(ladder, 'katago')]?.botId).toBe('katago');
    expect(ladder[landingBotLadderIndex(ladder, 'katago-jungle')]?.botId).toBe('katago');
    // Not offered: the remembered pick misses and the caller falls back to Misty.
    expect(landingBotLadderIndex(landingBotLadder('jungle'), 'katago-jungle')).toBe(-1);
  });

  it('reads the playable bots per variant from the /api/bots roster', () => {
    const bySpec = playableBotIdsBySpec([
      {
        id: 'misty',
        playOptions: [
          { gameSpecId: 'jungle', playable: true },
          { gameSpecId: 'jungle-flip', playable: true },
        ],
      },
      { id: 'katago', playOptions: [{ gameSpecId: 'jungle', playable: false }] },
      { id: 'ab-jchess' },
    ]);
    expect([...(bySpec.get('jungle') ?? [])]).toEqual(['misty']);
    expect([...(bySpec.get('jungle-flip') ?? [])]).toEqual(['misty']);
    expect(bySpec.has('jieqi')).toBe(false);
    expect(
      playableBotIdsBySpec([
        { id: 'katago', playOptions: [{ gameSpecId: 'jungle', playable: true }] },
      ]).get('jungle'),
    ).toEqual(new Set(['katago']));
  });

  it('starts every ladder variant on a rung its canonical offer names', () => {
    for (const spec of LANDING_BOT_GAME_SPEC_IDS) {
      // Engine-only TK waits for its runtime roster and uses the setup's
      // default tier; its generic Misty offer is not a public bot profile.
      if (spec === 'three-kingdoms-banqi' || spec === 'ffq-banqi') continue;
      const offer = landingBotOffer(spec);
      expect(landingBotLadderIndex(landingBotLadder(spec), offer?.botId)).toBeGreaterThanOrEqual(0);
    }
  });

  it('maps the setup dialog’s remembered jieqi engines back onto the ladder', () => {
    const ladder = landingBotLadder('jieqi');
    expect(ladder[landingBotLadderIndex(ladder, 'pikafish-jieqi-level-5')]?.botId).toBe(
      'pikafish-level-5',
    );
    expect(ladder[landingBotLadderIndex(ladder, 'pikafish-jieqi-strongest')]?.botId).toBe(
      'pikafish',
    );
    expect(ladder[landingBotLadderIndex(ladder, 'ab-jchess-jieqi')]?.botId).toBe('ab-jchess');
    expect(landingBotLadderIndex(ladder, 'something-else')).toBe(-1);
    expect(landingBotLadderIndex(ladder, null)).toBe(-1);
  });
});
