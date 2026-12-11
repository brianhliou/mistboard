import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GOMOKU_DEALT_OPENINGS, getGomokuPlayerView } from '@mistboard/game';
import { goTenant } from './go-tenant.js';
import { gomokuTenant } from './gomoku-tenant.js';

import {
  DEFAULT_PLY_CAP,
  fixtureJsonl,
  fixtureRoomId,
  playRandomGame,
  VARIANTS,
} from './variant-postgame-fixtures.js';
import { createTenantRuntimeRoomFromEvents } from './variant-tenant/runtime.js';

// #401: two committed fixtures stopped matching their seeds after kernel changes
// and nobody noticed until a regeneration turned up a 600-line diff. Each
// committed file must be exactly what the current kernel plays from the seed in
// its room id, so the commit that moves a kernel also moves its fixture.
const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/variant-postgame');
const REGENERATE = 'npm run generate:variant-fixtures --workspace @mistboard/server';

// Fixtures a kernel change has already moved, with the change that moved them.
// The test asserts they still drift, so regenerating one fails here until its
// entry is deleted: the list can only shrink.
const AWAITING_REGENERATION: Record<string, string> = {
  'crazyhouse-xiangqi': 'd06dfd2fe (soldiers drop on any empty point) moved it at ply 61',
};

test('Gomoku has a deterministic dealt-opening fixture that finishes on a five', () => {
  const spec = VARIANTS.find((entry) => entry.tenant.gameSpecId === 'gomoku');
  assert.ok(spec, 'Gomoku must have a fixture generator');
  const result = playRandomGame(spec, 7, DEFAULT_PLY_CAP);
  assert.ok(result.finished, result.status);
  assert.deepEqual(playRandomGame(spec, 7, DEFAULT_PLY_CAP), result);
  const first = result.events[0] as { setup: { stones: unknown[]; turn: string } };
  assert.ok(
    GOMOKU_DEALT_OPENINGS.some(
      ({ stones, turn }) => JSON.stringify({ stones, turn }) === JSON.stringify(first.setup),
    ),
    'use a recorded mined opening from the dealt pool',
  );
  assert.ok(first.setup.stones.length > 0);
  const hydration = createTenantRuntimeRoomFromEvents(gomokuTenant, result.events as never[]);
  assert.ok(hydration.ok, hydration.ok ? '' : hydration.error);
  const state = hydration.room.projection.state;
  assert.ok(state.status.type === 'finished');
  assert.equal(state.status.reason, 'five');
  assert.equal(state.ply, first.setup.stones.length + result.plies);
  assert.ok(getGomokuPlayerView(state, 'black', true).winningLine.length >= 5);
});

test('Go has a deterministic fixture that finishes on a score both seats accepted', () => {
  const spec = VARIANTS.find((entry) => entry.tenant.gameSpecId === 'go');
  assert.ok(spec, 'Go must have a fixture generator');
  const result = playRandomGame(spec, 7, DEFAULT_PLY_CAP);
  assert.ok(result.finished, result.status);
  assert.deepEqual(playRandomGame(spec, 7, DEFAULT_PLY_CAP), result);
  const moves = result.events.slice(1) as { color: string; move: { type: string; by?: string } }[];
  // Scoring actions are logged under the seat that took them, as a live room logs them.
  for (const { color, move } of moves) if (move.by) assert.equal(color, move.by);
  assert.deepEqual(
    moves.slice(-2).map(({ move }) => move.type),
    ['accept', 'accept'],
  );
  const hydration = createTenantRuntimeRoomFromEvents(goTenant, result.events as never[]);
  assert.ok(hydration.ok, hydration.ok ? '' : hydration.error);
  const state = hydration.room.projection.state;
  assert.ok(state.status.type === 'finished');
  assert.equal(state.status.reason, 'score');
  assert.ok(state.go.result, 'the kernel finalized a score');
});

function committedSeed(roomId: string): number {
  const match = /sample_(\d+)$/.exec(roomId);
  assert.ok(match, `fixture room id ${roomId} does not carry a seed`);
  return Number.parseInt(match[1]!, 10);
}

test('every committed variant-postgame fixture has a generator entry', () => {
  const committed = readdirSync(FIXTURES)
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => file.replace(/\.jsonl$/, ''))
    .sort();
  const generated = VARIANTS.map((spec) => spec.tenant.gameSpecId as string).sort();
  assert.deepEqual(committed, generated);
});

for (const spec of VARIANTS) {
  const gameSpecId = spec.tenant.gameSpecId as string;

  test(`${gameSpecId} fixture is what the current kernel plays from its seed`, () => {
    const raw = readFileSync(resolve(FIXTURES, `${gameSpecId}.jsonl`), 'utf8');
    const lines = raw.split('\n').filter((line) => line.length > 0);
    const first = JSON.parse(lines[0]!) as { roomId: string };
    const seed = committedSeed(first.roomId);
    assert.equal(first.roomId, fixtureRoomId(spec, seed));

    const result = playRandomGame(spec, seed, DEFAULT_PLY_CAP);
    const regenerated = fixtureJsonl(result.events);
    const awaiting = AWAITING_REGENERATION[gameSpecId];
    if (awaiting) {
      assert.notEqual(
        regenerated,
        raw,
        `${gameSpecId}.jsonl reproduces again: delete its AWAITING_REGENERATION entry`,
      );
      return;
    }
    if (regenerated !== raw) {
      const fresh = regenerated.split('\n').filter((line) => line.length > 0);
      const diverges = fresh.findIndex((line, index) => line !== lines[index]);
      assert.fail(
        `${gameSpecId}.jsonl no longer reproduces from seed ${seed}: committed ${lines.length - 1} ` +
          `plies, the kernel now plays ${result.plies} (${result.status}); first difference at ` +
          `event ${diverges === -1 ? Math.min(fresh.length, lines.length) : diverges}. ` +
          `Run \`${REGENERATE}\` and commit the fixture with the rule change that moved it.`,
      );
    }

    // The committed log is a clean finished game the seeder can replay.
    assert.ok(result.finished, `${gameSpecId} seed ${seed} did not finish: ${result.status}`);
    const hydration = createTenantRuntimeRoomFromEvents(spec.tenant, result.events as never[]);
    assert.ok(hydration.ok, hydration.ok ? '' : hydration.error);
    assert.equal(hydration.room.projection.state.status.type, 'finished');
  });
}
