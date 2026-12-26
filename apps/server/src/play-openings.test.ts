import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PLAY_PAGES, type PlayPage } from '@mistboard/game/play-pages';
import type { WebSocket } from 'ws';
import './variant-tenant/register-tenants.js';
import { registeredVariantTenants } from './variant-tenant/registry.js';

// A play page shows a game's opening position before any room exists, from a
// file in the web client (apps/web/src/play/openings). Each must be what a
// fresh room sends the first seat, or the board would change under the
// visitor's first move. After a rules or payload change, record it again.

const OPENINGS = fileURLToPath(new URL('../../web/src/play/openings/', import.meta.url));

// Each game's own switch, as production has them. This file runs in a process
// of its own, so nothing needs putting back.
for (const name of [
  'BANQI',
  'CHINESE_CHECKERS',
  'CRAZYHOUSE_XIANGQI',
  'DARK_XIANGQI',
  'DUCK_XIANGQI',
  'FFQ_BANQI',
  'GO',
  'GOMOKU',
  'JIEQI',
  'JUNGLE',
  'JUNGLE_FLIP',
  'THREE_KINGDOMS_BANQI',
  'XIANGQI',
]) {
  process.env[`MISTBOARD_${name}_ENABLED`] = 'true';
}

type Opening = {
  seat: string;
  colors: string[];
  extras: Record<string, unknown>;
  state: Record<string, unknown>;
};

/** What the deal decides, for the games whose page shows the board before it. */
const DEALT: Record<string, readonly string[]> = {
  'ffq-banqi': ['board', 'pool', 'legalMoves'],
  gomoku: ['board', 'opening', 'legalMoves', 'ply', 'moveNumber'],
};

const pages = PLAY_PAGES.filter(({ start }) => start !== 'button');
const openingOf = ({ gameSpecId }: PlayPage): Opening =>
  JSON.parse(readFileSync(`${OPENINGS}${gameSpecId}.json`, 'utf8'));

class FakeSocket {
  sent: Record<string, unknown>[] = [];
  readyState = 1;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {}
  on(): this {
    return this;
  }
}

/** The hello the first seat of a new game against a friend is sent. */
async function firstHello(page: PlayPage, seat: string): Promise<Record<string, unknown>> {
  const tenant = registeredVariantTenants().find(
    (entry) => entry.gameSpecId === page.gameSpecId && entry.ownsSpecRouting,
  );
  assert.ok(tenant?.lobby, `${page.slug}: no live tenant`);
  const created = await tenant.lobby.createRoom({ initialMs: 600_000, incrementMs: 5_000 }, false);
  const room = tenant.rooms.get(created.id);
  assert.ok(room, page.slug);
  try {
    const ctx = { defaultRoomRegion: 'test', wsMessageLimit: 1000, wsMessageWindowMs: 1000 };
    for (const id of ['one', 'two']) {
      const socket = new FakeSocket();
      const request = { url: `/?client=${id}`, headers: { host: 'localhost' } } as IncomingMessage;
      await tenant.attachWebSocket(ctx, socket as unknown as WebSocket, request, room);
      const hello = socket.sent.find((message) => message.type === 'hello');
      if (hello?.seat === seat) return hello;
    }
    throw new Error(`${page.slug}: nobody was seated as ${seat}`);
  } finally {
    tenant.clearRuntimeTimers(room);
    tenant.clearRooms();
  }
}

/** The view without the parts that belong to one room or to one deal. */
function comparable(page: PlayPage, state: Record<string, unknown>): Record<string, unknown> {
  const dealt = page.start === 'deal' ? DEALT[page.gameSpecId] : [];
  assert.ok(dealt, `${page.slug}: say in DEALT what its deal decides`);
  const { id: _id, ...rest } = state;
  return Object.fromEntries(Object.entries(rest).filter(([key]) => !dealt.includes(key)));
}

test('every play page with a board has its opening, and no file is left over', () => {
  assert.deepEqual(
    readdirSync(OPENINGS).sort(),
    pages.map(({ gameSpecId }) => `${gameSpecId}.json`).sort(),
  );
});

for (const page of pages) {
  test(`${page.slug}: the page opens on the position a new room deals`, async () => {
    const opening = openingOf(page);
    const hello = await firstHello(page, opening.seat);
    const state = hello.state as Record<string, unknown>;
    assert.deepEqual(comparable(page, opening.state), comparable(page, state));
    assert.deepEqual(
      Object.keys(opening.state).sort(),
      Object.keys(state).sort(),
      'the view has gained or lost a field',
    );
    const clock = hello.clock as { remainingMs: Record<string, number> };
    assert.deepEqual([...opening.colors].sort(), Object.keys(clock.remainingMs).sort());
    // Fields only this game's hello carries; the client reads them.
    for (const [key, value] of Object.entries(opening.extras)) {
      const live = hello[key];
      if (key !== 'liveHistory') assert.deepEqual(value, live, key);
      else assert.equal((value as unknown[]).length, (live as unknown[]).length, key);
    }
  });
}

/** Covered pieces that say more than their side (jieqi) or than nothing. */
function leaks(page: PlayPage, raw: string): string[] {
  const allowed = page.gameSpecId === 'jieqi' ? ['faceDown', 'color'] : ['faceDown'];
  return (raw.match(/\{[^{}]*"faceDown": ?true[^{}]*\}/g) ?? []).filter((piece) =>
    Object.keys(JSON.parse(piece) as object).some((key) => !allowed.includes(key)),
  );
}

test('an opening never shows what lies under a covered piece', () => {
  for (const page of pages) {
    const raw = readFileSync(`${OPENINGS}${page.gameSpecId}.json`, 'utf8');
    assert.deepEqual(leaks(page, raw), [], page.slug);
  }
});

test('the checks above catch a stale board and a leaked piece', () => {
  const jieqi = pages.find(({ slug }) => slug === 'jieqi')!;
  const banqi = pages.find(({ slug }) => slug === 'banqi')!;
  const { state } = openingOf(jieqi);
  const stale = structuredClone(state) as { board: Record<string, unknown> };
  delete stale.board[Object.keys(stale.board)[0]!];
  assert.notDeepEqual(comparable(jieqi, stale), comparable(jieqi, state));
  assert.equal(leaks(jieqi, '{ "color": "red", "faceDown": true, "role": "horse" }').length, 1);
  assert.equal(leaks(banqi, '{ "color": "red", "faceDown": true }').length, 1);
});
