// Unit coverage for the Misty (banqi) client-engine backend's pure logic: JSON→update
// parsing, variant dispatch, and the support/name helpers. The worker+wasm path is
// exercised by the in-browser review board, not here (happy-dom has no real Worker+wasm).

import { FFQ_BANQI_WIN_PCT_K } from '@mistboard/game';
import { describe, expect, it } from 'vitest';
import { cevalEngineName, cevalSupported, cevalSupportsInfinite, depthForEffort } from './ceval.js';
import {
  isMistyCevalVariant,
  MistyCeval,
  mistyEngineName,
  mistyStepDone,
  parseMistyUpdate,
  usesMistyScoreScale,
} from './misty-ceval.js';

describe('parseMistyUpdate', () => {
  it('maps ranked lines to MultiPV, best-first, with side-to-move cp', () => {
    const json = '{"lines":[{"uci":"a0b0","cp":-220,"depth":1},{"uci":"d3d3","cp":-50,"depth":1}]}';
    const update = parseMistyUpdate(json, 360_000);
    expect(update.lines).toHaveLength(2);
    expect(update.lines[0]).toMatchObject({
      multipv: 1,
      scoreCp: -220,
      mate: null,
      pvUci: ['a0b0'],
    });
    expect(update.lines[1]).toMatchObject({ multipv: 2, scoreCp: -50, pvUci: ['d3d3'] });
    expect(update.depth).toBe(1);
    expect(update.nodes).toBe(360_000);
  });

  it('prefers the engine-reported cumulative node count for incremental search', () => {
    const update = parseMistyUpdate(
      '{"nodes":6000000,"lines":[{"uci":"a0a0","cp":-194,"depth":3}]}',
      2_000_000,
    );
    expect(update.nodes).toBe(6_000_000);
    expect(update.depth).toBe(3);
  });

  it('returns an empty update for an engine error or malformed JSON', () => {
    expect(parseMistyUpdate('{"error":"bad_fen"}', 1000).lines).toEqual([]);
    expect(parseMistyUpdate('not json', 1000).lines).toEqual([]);
    expect(parseMistyUpdate('{"lines":[]}', 1000).lines).toEqual([]);
  });
});

describe('variant dispatch', () => {
  it('routes the Misty variants (banqi, jungleflip, jungle) to the Misty backend', () => {
    expect(isMistyCevalVariant('banqi')).toBe(true);
    expect(isMistyCevalVariant('jungleflip')).toBe(true);
    expect(isMistyCevalVariant('jungle')).toBe(true);
    expect(isMistyCevalVariant('xiangqi')).toBe(false);
    expect(isMistyCevalVariant('fortressxiangqi')).toBe(false);
  });

  it('names the engine per backend', () => {
    expect(mistyEngineName('banqi')).toBe('MistyBanqi');
    expect(mistyEngineName('jungleflip')).toBe('MistyJungleFlip');
    expect(mistyEngineName('jungle')).toBe('MistyJungle');
    expect(mistyEngineName('xiangqi')).toBeNull();
    expect(cevalEngineName('banqi')).toBe('MistyBanqi');
    expect(cevalEngineName('jungleflip')).toBe('MistyJungleFlip');
    expect(cevalEngineName('jungle')).toBe('MistyJungle');
    expect(cevalEngineName('xiangqi')).toBe('Pikafish');
    expect(cevalEngineName('fortressxiangqi')).toBe('Fairy-Stockfish');
  });

  it('reports the Misty variants as supported without cross-origin isolation', () => {
    // happy-dom is not cross-origin isolated: FSF variants are unsupported here, but the
    // single-threaded Misty wasm needs no SharedArrayBuffer, so the Misty variants are supported.
    expect(cevalSupported('banqi')).toBe(true);
    expect(cevalSupported('jungleflip')).toBe(true);
    expect(cevalSupported('jungle')).toBe(true);
    expect(cevalSupported('xiangqi')).toBe(false);
  });

  it('maps product effort without pretending Misty has a requested depth', () => {
    expect(depthForEffort('quick')).toBe(14);
    expect(depthForEffort('standard')).toBe(18);
    expect(depthForEffort('deep')).toBe(22);
    expect(depthForEffort('max')).toBe(26);
    expect(cevalSupportsInfinite('jungleflip')).toBe(true);
    expect(cevalSupportsInfinite('banqi')).toBe(true);
    expect(cevalSupportsInfinite('jungle')).toBe(true);
  });
});

describe('MistyFFQ (ffq-banqi)', () => {
  it('dispatches Fanfanqi to the Misty backend as MistyFFQ, supported without isolation', () => {
    expect(isMistyCevalVariant('ffq-banqi')).toBe(true);
    expect(mistyEngineName('ffq-banqi')).toBe('MistyFFQ');
    expect(cevalEngineName('ffq-banqi')).toBe('MistyFFQ');
    expect(cevalSupported('ffq-banqi')).toBe(true);
    expect(cevalSupportsInfinite('ffq-banqi')).toBe(true);
  });

  it('scores in centipawns on the Fanfanqi win curve, one line only', () => {
    // The server's FFQ analysis stores centipawns (a won game is 10000), not Misty's
    // banqi score scale, and the root search ranks only its best move.
    expect(usesMistyScoreScale('ffq-banqi')).toBe(false);
    // Jungle reads on its report's scale: +3.0 in both places, never +0.30 here.
    expect(usesMistyScoreScale('jungle')).toBe(false);
    expect(usesMistyScoreScale('banqi')).toBe(true);
    const engine = new MistyCeval('ffq-banqi');
    expect(engine.winK).toBe(FFQ_BANQI_WIN_PCT_K);
    expect(engine.maxMultiPv).toBe(1);
    expect(new MistyCeval('banqi').maxMultiPv).toBeUndefined();
  });

  it('reads the continuous step done flag, false on anything else', () => {
    expect(mistyStepDone('{"done":true,"lines":[]}')).toBe(true);
    expect(mistyStepDone('{"done":false,"lines":[]}')).toBe(false);
    expect(mistyStepDone('{"lines":[]}')).toBe(false);
    expect(mistyStepDone('{"error":"bad_fen"}')).toBe(false);
    expect(mistyStepDone('not json')).toBe(false);
  });
});

describe('MistyThreeKingdomsBanqi (three-kingdoms-banqi)', () => {
  it('dispatches Three Kingdoms Banqi to the Misty backend, supported without isolation', () => {
    expect(isMistyCevalVariant('three-kingdoms-banqi')).toBe(true);
    expect(mistyEngineName('three-kingdoms-banqi')).toBe('MistyThreeKingdomsBanqi');
    expect(cevalEngineName('three-kingdoms-banqi')).toBe('MistyThreeKingdomsBanqi');
    expect(cevalSupported('three-kingdoms-banqi')).toBe(true);
    expect(cevalSupportsInfinite('three-kingdoms-banqi')).toBe(true);
  });

  it("scores on Misty's value * 1000 scale, one line, the classical search with no net", () => {
    // The server's level 7 and its analysis store value * 1000 from the seat to move.
    expect(usesMistyScoreScale('three-kingdoms-banqi')).toBe(true);
    const engine = new MistyCeval('three-kingdoms-banqi');
    expect(engine.maxMultiPv).toBe(1);
    expect(engine.winK).toBeUndefined();
    expect(engine.engineLabel).toEqual({ kind: 'search' });
  });
});
