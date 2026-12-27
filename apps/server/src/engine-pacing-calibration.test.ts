import assert from 'node:assert/strict';
import test from 'node:test';
import { TIME_CONTROLS } from '@mistboard/game';
import {
  LOW_CLOCK,
  lowClockEmergencyMs,
  lowClockOverheadMs,
  turnAllowanceMs,
} from './engine-low-clock.js';
import { CALIBRATION_POSITIONS, pacingCalibrationFixtures } from './engine-pacing-fixtures.js';
import { PACING_LEGAL_MEDIANS, replyPace } from './engine-reply-pacing.js';
import { liveBotMoveTime } from './engine-time-budget.js';

test('200 distinct legal positions per variant reproduce the committed medians', () => {
  const fixtures = pacingCalibrationFixtures();
  assert.equal(fixtures.length, 13);
  assert.deepEqual(fixtures.map((f) => f.variant).sort(), Object.keys(PACING_LEGAL_MEDIANS).sort());
  for (const { variant, positions, median } of fixtures) {
    assert.equal(positions.length, CALIBRATION_POSITIONS);
    assert.equal(new Set(positions.map((p) => p.key)).size, CALIBRATION_POSITIONS, variant);
    assert.equal(median, PACING_LEGAL_MEDIANS[variant], variant);
    const targets = positions.map(
      (position) =>
        replyPace({
          ...position,
          variant,
          roomId: 'calibration',
          remainingMs: null,
          incrementMs: 0,
          computeMs: 80,
          cp: null,
          mate: null,
          enabled: true,
        }).targetMs,
    );
    assert.ok(new Set(targets).size > 50, variant);
  }
});

type SimInput = Parameters<typeof liveBotMoveTime>[0] & { engineId: string };

/**
 * The hold a rule chose for one move, given the pace and the clock after the
 * search. `current` is replyPace's own wait; `planted` is the rule before
 * 2026-12-13: no hold under 10 s, else up to the clock less a 5 s (or 10%)
 * reserve, so the hold rode on top of the search instead of inside the turn.
 */
type HoldRule = (input: SimInput, pace: ReturnType<typeof replyPace>, computeMs: number) => number;
const currentHold: HoldRule = (_input, pace) => pace.waitMs;
const plantedOldHold: HoldRule = (input, pace, computeMs) => {
  const leftMs = (input.remainingMs ?? 0) - computeMs;
  if (leftMs < 10_000 || pace.targetMs === 0) return 0;
  const reserveMs = Math.max(5_000, Math.ceil((input.initialMs ?? 0) * 0.1));
  return Math.round(Math.min(Math.max(0, pace.targetMs - computeMs), leftMs - reserveMs));
};

/**
 * Plays every fixture as one side's whole game (200 bot moves, 400 plies; gomoku
 * to a full board, 9x9 Go to the 100 its reserve covers) on
 * each clock and rule, charging search, overhead and hold. Returns the first
 * broken rule, or null:
 * - every move gets a positive search and the clock never runs out;
 * - the hold fits in the turn's allowance with the search and overhead;
 * - outside the emergency band (20 cheapest moves) a move the pace wants held
 *   and the allowance has room for is held, so fast clocks still look like
 *   thinking.
 */
function simulateHolds(hold: HoldRule): string | null {
  const controls = [
    { initialMs: 60_000, incrementMs: 0 },
    { initialMs: 30_000, incrementMs: 5_000 },
    ...TIME_CONTROLS,
  ];
  for (const { variant, positions } of pacingCalibrationFixtures()) {
    const engineId = variant === 'jieqi' ? 'jqe-jieqi' : 'pikafish-xiangqi-level-8';
    for (const tc of controls) {
      for (const rule of ['flat', 'phase', 'native'] as const) {
        for (const side of [0, 1]) {
          let remainingMs = tc.initialMs;
          const botMoves = variant === 'go' ? LOW_CLOCK.goHorizonMoves : positions.length;
          for (let move = 0; move < botMoves; move++) {
            const ply = move * 2 + side;
            // Every gomoku move fills a point: the game ends at a full 15x15 board.
            const legalCount = variant === 'gomoku' ? 225 - ply : positions[move]!.legalCount;
            if (legalCount <= 0) break;
            const input: SimInput = {
              variant,
              rule,
              engineId,
              roomId: `sim-${variant}-${side}`,
              ply,
              legalCount,
              initialMs: tc.initialMs,
              incrementMs: tc.incrementMs,
              remainingMs,
              ceilingMs: 8_000,
              flatReserveMs: 1_000,
              floorMs: 50,
              engineVsEngine: false,
              pacingEnabled: true,
            };
            const label = `${variant} ${rule} ${tc.initialMs}+${tc.incrementMs} side=${side} move=${move}`;
            const computeMs = liveBotMoveTime(input).movetimeMs;
            if (!(computeMs > 0)) return `${label}: movetime ${computeMs}`;
            // cp 0 is the longest wait the balance rule allows, so the cap is checked at its worst.
            const pace = replyPace({ ...input, computeMs, cp: 0, mate: null, enabled: true });
            const waitMs = hold(input, pace, computeMs);
            const overheadMs = lowClockOverheadMs(variant, engineId);
            const roomMs = turnAllowanceMs({ ...input, remainingMs }) - computeMs - overheadMs;
            if (waitMs > Math.max(0, roomMs) + 1) {
              return `${label}: hold ${waitMs} over the turn's room ${Math.round(roomMs)} from ${remainingMs}`;
            }
            const leftMs = remainingMs - computeMs;
            const wantsHold = pace.targetMs - computeMs >= 50 && roomMs >= 100;
            // The hold stops at the band's edge, so a clock sitting on it has none to take.
            const overBandMs = leftMs - lowClockEmergencyMs(variant, engineId);
            if (overBandMs >= 50 && wantsHold && waitMs === 0) {
              return `${label}: no hold at ${leftMs} ms left (target ${pace.targetMs}, room ${Math.round(roomMs)})`;
            }
            remainingMs -= computeMs + overheadMs + waitMs;
            if (remainingMs <= 0) return `${label}: flagged, ${remainingMs}`;
            remainingMs += tc.incrementMs;
          }
        }
      }
    }
  }
  return null;
}

test('whole-game clock simulations: the hold comes out of the turn and the bot never stops', () => {
  assert.equal(simulateHolds(currentHold), null);
});

test('planted failure: the old 5 s pacing reserve breaks the simulation', () => {
  // The pre-2026-12-13 hold rode on top of the turn and stopped under 10 s.
  const broken = simulateHolds(plantedOldHold);
  assert.match(broken ?? '', /hold/, `the planted rule passed: ${broken}`);
});

test('the hold stops only in the emergency band: 20 cheapest moves (700 ms for Pikafish)', () => {
  const base = {
    variant: 'xiangqi',
    roomId: 'emergency',
    // Late in a long game the low-clock reserve is 100 moves x 35 ms, so 9 s is above it.
    ply: 400,
    legalCount: 40,
    initialMs: 30_000,
    incrementMs: 0,
    cp: 0,
    mate: null,
    computeMs: 10,
    enabled: true,
  };
  assert.equal(lowClockEmergencyMs('xiangqi'), 700);
  // 9 s left: the old rule (no hold under 10 s) went instant; the hold now stays.
  const nine = replyPace({ ...base, remainingMs: 9_000 });
  assert.equal(nine.reason, 'paced');
  assert.ok(nine.waitMs > 0, `hold at 9 s: ${nine.waitMs}`);
  assert.equal(replyPace({ ...base, remainingMs: 600 }).reason, 'low-clock');
  assert.equal(replyPace({ ...base, remainingMs: 600 }).waitMs, 0);
});
