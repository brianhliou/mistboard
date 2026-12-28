// The game embed's analysis marks, end to end below the DOM: which variants carry them,
// that the embed only ever READS the analysis cache, and what the real jieqi game's
// ply-27 reveal blunder becomes on the sheet and the board.
import { GAME_SPECS } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import jieqiAnalysis from '../review/fixtures/jieqi-23d2a761.analysis.json' with { type: 'json' };
import jieqiDecisions from '../review/fixtures/jieqi-23d2a761.decisions.json' with { type: 'json' };
import {
  EMBED_ANALYSIS_VARIANTS,
  embedAnalysisVariant,
  loadEmbedAnalysis,
} from './embed-analysis.js';

const ROOM = 'jq_23d2a761-b37d-4bf0-a786-3ce7edf7e0fd';

type Call = { url: string; method: string };

function stubApi(routes: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    const key = Object.keys(routes).find((suffix) => url.endsWith(suffix));
    const body = key ? routes[key] : undefined;
    return {
      ok: body !== undefined,
      status: body === undefined ? 204 : 200,
      json: async () => body,
    };
  });
  return calls;
}

const noMoves = { playedMoves: async () => [], events: async () => [] };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('EMBED_ANALYSIS_VARIANTS', () => {
  it('names every game spec, with marks exactly where the server stores analysis', () => {
    const ids = GAME_SPECS.map((spec) => spec.id).sort();
    expect(Object.keys(EMBED_ANALYSIS_VARIANTS).sort()).toEqual(ids);
    const withMarks = ids.filter((id) => EMBED_ANALYSIS_VARIANTS[id] !== null);
    expect(withMarks).toEqual([
      'atomic-xiangqi',
      'banqi',
      'chinese-checkers',
      'dark-chess',
      'ffq-banqi',
      'fortress-xiangqi',
      'go',
      'jieqi',
      'jungle',
      'jungle-flip',
      'three-kingdoms-banqi',
      'xiangqi',
    ]);
  });

  it('fails closed on an id it does not know', () => {
    expect(embedAnalysisVariant('kriegspiel')).toBeNull();
    expect(embedAnalysisVariant('toString')).toBeNull();
    expect(embedAnalysisVariant('dark-xiangqi')).toBeNull();
  });

  it('keeps fog chess to words and badges: no eval best move quoted, no board arrows', () => {
    expect(EMBED_ANALYSIS_VARIANTS['dark-chess']).toMatchObject({
      quoteEvalBestMove: false,
      arrows: false,
    });
  });
});

describe('loadEmbedAnalysis', () => {
  it('reads only the cache for FFQ analysis and gracefully handles a miss', async () => {
    const calls = stubApi({});
    expect(await loadEmbedAnalysis('ffq-banqi', ROOM, noMoves)).toBeNull();
    expect(calls).toEqual([
      { url: `/api/ffq-banqi/games/${ROOM}/analysis`, method: 'GET' },
      { url: `/api/ffq-banqi/games/${ROOM}/decisions`, method: 'GET' },
    ]);
  });

  it('reads the cache with GETs only, and is null when the game was never analysed', async () => {
    const calls = stubApi({});
    expect(await loadEmbedAnalysis('jieqi', ROOM, noMoves)).toBeNull();
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
    expect(calls.map((c) => c.url).sort()).toEqual([
      `/api/jieqi/games/${ROOM}/analysis`,
      `/api/jieqi/games/${ROOM}/decisions`,
    ]);
  });

  it('marks the real ply-27 reveal blunder: alternatives on ply 26, the badge on ply 27', async () => {
    const calls = stubApi({
      [`/api/jieqi/games/${ROOM}/analysis`]: jieqiAnalysis,
      [`/api/jieqi/games/${ROOM}/decisions`]: jieqiDecisions,
    });
    const loaded = await loadEmbedAnalysis('jieqi', ROOM, {
      // The reveal b3-d3 (board squares, as the tenant timeline records it).
      playedMoves: async () => [{ ply: 27, from: 'b3', to: 'd3' }],
      events: async () => [],
    });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    // The sheet keeps the verdict on the move itself.
    expect(loaded?.annotations.get(27)).toEqual({
      suffix: '??',
      suffixClass: 'blunder',
      note: 'Blunder. e2-d1 was best.',
    });
    // Ply 26, the position the reveal was played from: the played blunder first
    // (underneath), then the runner-ups grey, and the best move last on top; no badge.
    const before = loaded?.overlayAtPly(26);
    expect(before?.arrows.map((a) => `${a.from}-${a.to}`)).toEqual([
      'b3-d3',
      'e2-d3',
      'e2-f3',
      'e2-d1',
    ]);
    expect(before?.arrows[0]?.className).toBe('xq-arrow--played-blunder');
    expect(before?.arrows.at(-1)?.className).toBe('xq-arrow--best');
    expect(before?.glyphs).toEqual([]);
    // Ply 27, the blunder's own position: the ?? badge where the piece landed, and no
    // alternative arrows.
    expect(loaded?.overlayAtPly(27)).toEqual({
      arrows: [],
      glyphs: [{ square: 'd3', kind: 'glyph', text: '??', className: 'xq-marker--blunder' }],
    });
    // A position whose next move was fine stays clean.
    expect(loaded?.overlayAtPly(24)).toEqual({ arrows: [], glyphs: [] });
    expect(loaded?.annotations.has(25)).toBe(false);
  });

  it('still marks quiet moves when the decision layer is not cached', async () => {
    stubApi({ [`/api/jieqi/games/${ROOM}/analysis`]: jieqiAnalysis });
    const loaded = await loadEmbedAnalysis('jieqi', ROOM, noMoves);
    expect(loaded).not.toBeNull();
    // Reveals stay ungraded without the decision layer, as on the review page.
    expect(loaded?.annotations.get(27)).toBeUndefined();
  });

  it('ungrades a move that WAS the engine best move, as the review does', async () => {
    // Red played b3-e3, the engine's own pick, and two searches disagree about it.
    const analysis = {
      engineId: 'test',
      depth: 12,
      plies: [
        { ply: 0, cp: 250, mate: null, best: 'b3e3' },
        { ply: 1, cp: -300, mate: null, best: 'h8e8' },
      ],
    };
    stubApi({ '/api/xiangqi/games/xq_1/analysis': analysis });
    const played = await loadEmbedAnalysis('xiangqi', 'xq_1', {
      playedMoves: async () => [{ ply: 1, from: 'b3', to: 'e3' }],
      events: async () => [],
    });
    expect(played?.annotations.get(1)).toBeUndefined();
    expect(played?.overlayAtPly(0)).toEqual({ arrows: [], glyphs: [] });
    expect(played?.overlayAtPly(1)).toEqual({ arrows: [], glyphs: [] });

    const other = await loadEmbedAnalysis('xiangqi', 'xq_1', {
      playedMoves: async () => [{ ply: 1, from: 'h3', to: 'e3' }],
      events: async () => [],
    });
    expect(other?.annotations.get(1)).toEqual({
      suffix: '??',
      suffixClass: 'blunder',
      note: 'Blunder. b3-e3 was best.',
    });
    // The played blunder underneath the best move on the position it could have
    // been played from; the badge on the blunder's landing square.
    expect(other?.overlayAtPly(0).arrows).toEqual([
      expect.objectContaining({ from: 'h3', to: 'e3', className: 'xq-arrow--played-blunder' }),
      expect.objectContaining({ from: 'b3', to: 'e3', className: 'xq-arrow--best' }),
    ]);
    expect(other?.overlayAtPly(1)).toEqual({
      arrows: [],
      glyphs: [{ square: 'e3', kind: 'glyph', text: '??', className: 'xq-marker--blunder' }],
    });
  });

  it('marks a Go game from its stored KataGo analysis, graded on points as the review grades', async () => {
    const analysis = {
      engineId: 'katago-go-analysis@1+net+v100+threads2',
      depth: 0,
      plies: [
        { ply: 0, cp: 600, mate: null, best: 'E5', scoreLead: 5 },
        { ply: 1, cp: -600, mate: null, best: 'C3', scoreLead: -10 },
        { ply: 2, cp: -600, mate: null, best: 'pass', scoreLead: -10 },
      ],
    };
    const calls = stubApi({ '/api/go/games/go_1/analysis': analysis });
    const loaded = await loadEmbedAnalysis('go', 'go_1', {
      // Black gave up 15 points with D4; White then played KataGo's own C3.
      playedMoves: async () => [
        { ply: 1, to: 'D4' },
        { ply: 2, to: 'C3' },
      ],
      events: async () => [],
    });
    expect(calls).toEqual([{ url: '/api/go/games/go_1/analysis', method: 'GET' }]);
    expect(loaded?.annotations.get(1)).toEqual({
      suffix: '??',
      suffixClass: 'blunder',
      note: 'Blunder. E5 was best.',
    });
    expect(loaded?.annotations.has(2)).toBe(false);
    expect(loaded?.bestMoves.get(1)).toBe('E5');
    // The review rings the better point instead of drawing an arrow, over the one played.
    expect(loaded?.overlayAtPly(0)).toEqual({
      arrows: [],
      glyphs: [],
      rings: [
        { square: 'D4', kind: 'played', judgment: 'blunder' },
        { square: 'E5', kind: 'best' },
      ],
    });
    expect(loaded?.overlayAtPly(1).rings).toBeUndefined();
    expect(loaded?.overlayAtPly(1).glyphs).toEqual([
      { square: 'D4', kind: 'glyph', text: '??', className: 'xq-marker--blunder' },
    ]);
  });

  it('rings only the better point when the judged Go move was a pass', async () => {
    stubApi({
      '/api/go/games/go_2/analysis': {
        engineId: 'katago-go-analysis@1+net+v100+threads2',
        depth: 0,
        plies: [
          { ply: 0, cp: 600, mate: null, best: 'E5', scoreLead: 5 },
          { ply: 1, cp: -600, mate: null, best: 'pass', scoreLead: -10 },
        ],
      },
    });
    const loaded = await loadEmbedAnalysis('go', 'go_2', {
      playedMoves: async () => [{ ply: 1 }],
      events: async () => [],
    });
    expect(loaded?.overlayAtPly(0).rings).toEqual([{ square: 'E5', kind: 'best' }]);
  });

  it('marks a Chinese checkers game from its stored analysis, both holes matched', async () => {
    const analysis = {
      engineId: 'cc-analysis@3',
      depth: 0,
      plies: [
        { ply: 0, cp: 400, mate: null, best: 'e4-e6' },
        { ply: 1, cp: -400, mate: null, best: 'm14-m12' },
        { ply: 2, cp: -400, mate: null, best: null },
      ],
    };
    const calls = stubApi({ '/api/chinese-checkers/games/cc_1/analysis': analysis });
    const loaded = await loadEmbedAnalysis('chinese-checkers', 'cc_1', {
      playedMoves: async () => [
        { ply: 1, from: 'd4', to: 'e5' },
        { ply: 2, from: 'm14', to: 'm12' },
      ],
      events: async () => [],
    });
    expect(calls).toEqual([{ url: '/api/chinese-checkers/games/cc_1/analysis', method: 'GET' }]);
    expect(loaded?.annotations.get(1)).toMatchObject({
      note: expect.stringMatching(/e4-e6 was best\.$/),
    });
    // Blue played the engine's own move: no mark.
    expect(loaded?.annotations.has(2)).toBe(false);
    expect(loaded?.overlayAtPly(0).arrows).toEqual([
      expect.objectContaining({ from: 'd4', to: 'e5', className: 'xq-arrow--played-blunder' }),
      expect.objectContaining({ from: 'e4', to: 'e6', className: 'xq-arrow--best' }),
    ]);
  });

  it('never fetches for a variant without stored analysis', async () => {
    const calls = stubApi({});
    expect(await loadEmbedAnalysis('dark-xiangqi', 'dx_1', noMoves)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('keeps fog advice playable from cached decisions without quoting hindsight or drawing arrows', async () => {
    const calls = stubApi({
      '/api/dark-chess/games/fog/analysis': {
        engineId: 'cached',
        depth: 12,
        plies: [
          { ply: 0, cp: 250, mate: null, best: 'g1f3' },
          { ply: 1, cp: -300, mate: null, best: 'g8f6' },
        ],
      },
      '/api/dark-chess/games/fog/decisions': {
        engineId: 'cached',
        depth: 12,
        decisions: [
          {
            ply: 1,
            mover: 'white',
            bestWin: 90,
            playedWin: 40,
            playedRank: 10,
            candidates: [
              { move: 'd2d4', win: 90 },
              { move: 'e2e4', win: 40, played: true },
            ],
          },
        ],
      },
    });
    const loaded = await loadEmbedAnalysis('dark-chess', 'fog', {
      playedMoves: async () => [{ ply: 1, from: 'e2', to: 'e4' }],
      events: async () => [
        {
          type: 'move-played',
          at: 1,
          roomId: 'fog',
          color: 'white',
          move: { from: 'e2', to: 'e4' },
        },
      ],
    });
    expect(loaded?.bestMoves.get(1)).toBe('d2d4');
    expect(loaded?.overlayAtPly(0).arrows).toEqual([]);
    expect(loaded?.annotations.get(1)?.note).not.toContain('g1');
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });
});

it('loads Three Kingdoms cached decisions with public 1-based candidates and GETs only', async () => {
  const calls = stubApi({
    '/api/three-kingdoms-banqi/games/tk/analysis': {
      engineId: 'misty-three-kingdoms-banqi',
      depth: 1,
      plies: [
        { ply: 0, cp: 0, mate: null, best: 'i5i4' },
        { ply: 1, cp: 100, mate: null, best: 'a1a2' },
      ],
    },
    '/api/three-kingdoms-banqi/games/tk/decisions': {
      decisions: [
        {
          ply: 1,
          mover: 'red',
          bestWin: 70,
          playedWin: 50,
          realizedWin: 62,
          playedRank: 2,
          candidates: [
            { move: 'i5i4', win: 70 },
            { move: 'a1a1', win: 50, played: true },
          ],
        },
      ],
    },
  });
  const loaded = await loadEmbedAnalysis('three-kingdoms-banqi', 'tk', {
    playedMoves: async () => [{ ply: 1, from: 'a1', to: 'a1' }],
    events: async () => [],
  });
  expect(loaded?.annotations.get(1)?.note).toBe('Blunder. i5-i4 was best.');
  expect(loaded?.overlayAtPly(0).arrows).toEqual([
    expect.objectContaining({ from: 'i5', to: 'i4' }),
  ]);
  expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
  expect(embedAnalysisVariant('three-kingdoms-banqi')?.parseMove('a0a0')).toBeNull();
});

it('maps FFQ engine coordinates, public capture grades and pool-mean luck using only cached GETs', async () => {
  const calls = stubApi({
    '/api/ffq-banqi/games/ffq/analysis': {
      engineId: 'misty-ffq',
      depth: 1,
      plies: [
        { ply: 0, cp: 0, mate: null, best: 'b0b0' },
        { ply: 1, cp: 100, mate: null, best: 'a0a0' },
      ],
    },
    '/api/ffq-banqi/games/ffq/decisions': {
      decisions: [
        {
          ply: 1,
          mover: 'red',
          bestWin: 70,
          playedWin: 50,
          realizedWin: 62,
          playedRank: 2,
          candidates: [
            { move: 'b0c0', win: 70 },
            { move: 'c1a1', win: 50, played: true },
          ],
        },
      ],
    },
  });
  const loaded = await loadEmbedAnalysis('ffq-banqi', 'ffq', {
    playedMoves: async () => [{ ply: 1, from: 'b3', to: 'b1' }],
    events: async () => [],
  });
  expect(loaded?.annotations.get(1)).toMatchObject({
    suffix: '??',
    note: 'Blunder. a2-a3 was best.',
    luck: 12,
  });
  expect(loaded?.overlayAtPly(0).arrows).toEqual([
    expect.objectContaining({ from: 'b3', to: 'b1', className: 'xq-arrow--played-blunder' }),
    expect.objectContaining({ from: 'a2', to: 'a3', className: 'xq-arrow--best' }),
  ]);
  expect(loaded?.overlayAtPly(1).glyphs).toEqual([
    expect.objectContaining({ square: 'b1', text: '??' }),
  ]);
  expect(embedAnalysisVariant('ffq-banqi')?.parseMove('d7a0')).toEqual({ from: 'h4', to: 'a1' });
  for (const bad of ['a8b0', 'e0a0', '@a0:G', 'c1a1x:g'])
    expect(embedAnalysisVariant('ffq-banqi')?.parseMove(bad)).toBeNull();
  expect(calls.map((c) => c.method)).toEqual(['GET', 'GET']);
});

it('styles inaccuracy, mistake, and blunder played arrows and suppresses duplicates in embeds', async () => {
  // ply 1: inaccuracy (~7% win drop), ply 2: mistake (~15% win drop), ply 3: blunder (~30% win drop)
  stubApi({
    '/api/xiangqi/games/xq_grades/analysis': {
      engineId: 'test',
      depth: 12,
      plies: [
        { ply: 0, cp: 0, mate: null, best: 'h3e3' },
        { ply: 1, cp: -90, mate: null, best: 'h8e8' },
        { ply: 2, cp: 50, mate: null, best: 'b1c3' },
        { ply: 3, cp: -300, mate: null, best: 'b8c8' },
      ],
    },
  });
  const loaded = await loadEmbedAnalysis('xiangqi', 'xq_grades', {
    playedMoves: async () => [
      { ply: 1, from: 'b3', to: 'e3' },
      { ply: 2, from: 'b8', to: 'e8' },
      { ply: 3, from: 'h1', to: 'g3' },
    ],
    events: async () => [],
  });
  expect(loaded?.overlayAtPly(0).arrows.map((a) => `${a.from}-${a.to}:${a.className}`)).toEqual([
    'b3-e3:xq-arrow--played-inaccuracy',
    'h3-e3:xq-arrow--best',
  ]);
  expect(loaded?.overlayAtPly(1).arrows.map((a) => `${a.from}-${a.to}:${a.className}`)).toEqual([
    'b8-e8:xq-arrow--played-mistake',
    'h8-e8:xq-arrow--best',
  ]);
  expect(loaded?.overlayAtPly(2).arrows.map((a) => `${a.from}-${a.to}:${a.className}`)).toEqual([
    'h1-g3:xq-arrow--played-blunder',
    'b1-c3:xq-arrow--best',
  ]);
});
