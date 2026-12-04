import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChineseCheckersPlayerView } from '@mistboard/game';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import pg from 'pg';
import { expectNoErrors, trackPageErrors } from './support';

// Chinese checkers (#1232), unreleased: four flows between people, driven in a
// browser. Local persistent pair only, with both flags on, against the shared
// local Postgres (the spec makes its own accounts there). Not part of any gate.
//
//   MISTBOARD_DEV_PORT_BASE=3100 MISTBOARD_CHINESE_CHECKERS_ENABLED=true \
//   VITE_CHINESE_CHECKERS_ENABLED=true MISTBOARD_RATED_ENABLED=true \
//   MISTBOARD_CORRESPONDENCE_RATED_ENABLED=true npm run dev:persistent  # one shell
//   E2E_BASE_URL=http://127.0.0.1:3100 npm run test:e2e -- chinese-checkers.spec.ts \
//     --project=desktop --workers=1                                # another
//
// With the flags off nothing is reachable; that is covered at the server level
// (chinese-checkers-{lobby,correspondence,invite,watch,card,rules-page}.test.ts,
// routes/chinese-checkers-games.test.ts, game-spec-request-gate.test.ts,
// study-flag-gate.test.ts), so no browser test repeats it.
test.skip(({ isMobile }) => isMobile, 'the Chinese checkers journeys are desktop');
test.describe.configure({ mode: 'serial' });

// A fixed opening from the start position, Red first: a step each, then a
// two-hop chain each (path 0-3-10 and 41-39-30), so a hop chain is played and
// drawn through the real board.
const OPENING = [
  { from: 3, to: 12, path: [3, 12] },
  { from: 39, to: 35, path: [39, 35] },
  { from: 0, to: 10, path: [0, 3, 10] },
  { from: 41, to: 30, path: [41, 39, 30] },
] as const;

const DB = 'postgres://mistboard:mistboard@localhost:5435/mistboard';

type Account = { userId: string; sessionId: string; handle: string; page: Page };

let pool: pg.Pool;
const contexts: BrowserContext[] = [];
const accounts: Account[] = [];
let ratedRoomId = '';

test.beforeAll(() => {
  pool = new pg.Pool({ connectionString: DB, connectionTimeoutMillis: 5000, max: 2 });
});

test.afterAll(async () => {
  for (const context of contexts) await context.close().catch(() => undefined);
  try {
    for (const { userId, sessionId } of accounts) {
      await pool.query('DELETE FROM account_sessions WHERE id = $1', [sessionId]);
      // Rated play needs counted accounts; once done, keep their games out of
      // the local stats like every other test account.
      await pool.query('UPDATE users SET stats_excluded_at = now() WHERE id = $1', [userId]);
    }
  } finally {
    await pool.end();
  }
});

function localOrigin(baseURL: string | undefined): URL {
  const origin = new URL(baseURL ?? 'http://127.0.0.1:3100');
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(origin.hostname);
  expect(origin.protocol).toBe('http:');
  return origin;
}

/** A fresh counted player account signed in through a DB session (rated play
 *  refuses stats-excluded accounts), in its own browser context. */
async function playerPage(
  browser: import('@playwright/test').Browser,
  origin: URL,
): Promise<Account> {
  const context = await browser.newContext({
    baseURL: origin.origin,
    viewport: { width: 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  contexts.push(context);
  const userId = randomUUID();
  const sessionId = randomUUID();
  const handle = `cce2e-${userId.slice(0, 8)}`;
  const token = randomBytes(32).toString('base64url');
  const expires = Math.floor(Date.now() / 1000) + 3600;
  await pool.query(
    `INSERT INTO users (id, email, email_verified_at, handle, display_name, account_role)
     VALUES ($1, $2, now(), $3, $3, 'player')`,
    [userId, `${userId}@example.com`, handle],
  );
  await pool.query(
    `INSERT INTO account_sessions (id, user_id, token_hash, expires_at)
     VALUES ($1, $2, $3, to_timestamp($4))`,
    [sessionId, userId, createHash('sha256').update(token).digest('hex'), expires],
  );
  const account = { userId, sessionId, handle, page: await context.newPage() };
  accounts.push(account);
  await context.addCookies([
    {
      name: 'mistboard_session',
      value: `${sessionId}.${token}`,
      url: origin.origin,
      httpOnly: true,
      sameSite: 'Lax',
      expires,
    },
  ]);
  const me = await account.page.request.get('/api/auth/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).user?.id).toBe(userId);
  return account;
}

type Wire = { seat: string; view: ChineseCheckersPlayerView | undefined; plies: number[] };

function watchRoom(page: Page): Wire {
  const wire: Wire = { seat: '', view: undefined, plies: [] };
  page.on('websocket', (socket) => {
    if (!new URL(socket.url()).searchParams.get('room')?.startsWith('ccp_')) return;
    socket.on('framereceived', ({ payload }) => {
      let frame: { seat?: string; state?: ChineseCheckersPlayerView };
      try {
        frame = JSON.parse(String(payload));
      } catch {
        return;
      }
      if (frame.seat) wire.seat = frame.seat;
      if (frame.state) {
        wire.view = frame.state;
        wire.plies.push(frame.state.ply);
      }
    });
  });
  return wire;
}

/** The standard friend setup on Chinese checkers, opened once auth has
 *  resolved (the dialog reads the signed-in hint the first page load stores). */
async function openFriendSetup(page: Page): Promise<void> {
  const authed = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/me');
  await page.goto('/');
  expect((await authed).status()).toBe(200);
  await page.goto('/?play=friend&gameSpecId=chinese-checkers&side=red');
  const dialog = page.locator('.landing-setup-dialog');
  await expect(
    dialog
      .getByRole('radiogroup', { name: 'Game' })
      .getByRole('radio', { name: /Chinese Checkers$/ }),
  ).toHaveAttribute('aria-checked', 'true');
}

/** Red opens the standard friend setup, picks the game type and starts a room. */
async function startFriendGame(
  page: Page,
  rated: boolean,
): Promise<{ roomId: string; url: string; body: Record<string, unknown> }> {
  await openFriendSetup(page);
  const dialog = page.locator('.landing-setup-dialog');
  // Picked explicitly, whichever the dialog opens on.
  const gameType = dialog.getByRole('radiogroup', { name: 'Rating' });
  const choice = gameType.getByRole('radio', { name: rated ? 'Rated' : 'Casual', exact: true });
  await choice.click();
  await expect(choice).toHaveAttribute('aria-checked', 'true');
  const creating = page.waitForResponse(
    (res) => new URL(res.url()).pathname === '/api/rooms' && res.request().method() === 'POST',
  );
  await dialog.locator('button.landing-setup-start').click();
  const created = await creating;
  expect(created.status(), 'force both Chinese checkers flags on the local pair').toBe(201);
  const body = created.request().postDataJSON() as Record<string, unknown>;
  const room = (await created.json()) as { roomId: string; url: string };
  expect(room.roomId).toMatch(/^ccp_/);
  await expect(page).toHaveURL(new RegExp(`/room/${room.roomId}$`));
  return { ...room, body };
}

/** Play one move by clicking its piece, then its destination hole. A
 *  correspondence move waits for the player's Confirm before it is sent. */
async function play(
  page: Page,
  wire: Wire,
  move: { from: number; to: number },
  confirm = false,
): Promise<void> {
  await expect
    .poll(() => wire.view?.legalMoves.some((m) => m.from === move.from && m.to === move.to), {
      message: `${move.from}-${move.to} must be legal for ${wire.seat}`,
    })
    .toBe(true);
  const before = wire.view?.ply;
  const board = page.locator('.cc-live-board');
  await board.locator(`[data-hole="${move.from}"]`).click();
  await board.locator(`[data-hole="${move.to}"]`).click();
  if (!confirm) return;
  await expect(page.getByText('Confirm your move', { exact: true })).toBeVisible();
  expect(wire.view?.ply, 'nothing is sent before Confirm').toBe(before);
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
}

async function playOpening(
  red: Page,
  redWire: Wire,
  blue: Page,
  blueWire: Wire,
  plies: number,
  confirm = false,
): Promise<void> {
  for (let i = 0; i < plies; i += 1) {
    const move = OPENING[i];
    const [page, wire] = i % 2 === 0 ? [red, redWire] : [blue, blueWire];
    await play(page, wire, move, confirm);
    for (const w of [redWire, blueWire]) {
      await expect.poll(() => w.view?.ply).toBe(i + 1);
      expect(w.view?.lastMove).toEqual(move);
    }
    await expect(red.locator(`.cc-piece[data-piece-hole="${move.to}"]`)).toHaveCount(1);
    await expect(red.locator(`.cc-piece[data-piece-hole="${move.from}"]`)).toHaveCount(0);
  }
}

test('Chinese checkers: two accounts play a rated live game to a finish', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const origin = localOrigin(baseURL);
  const red = await playerPage(browser, origin);
  const blue = await playerPage(browser, origin);
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);

  const room = await startFriendGame(red.page, true);
  expect(room.body).toMatchObject({
    gameSpecId: 'chinese-checkers',
    mode: 'pvp',
    preferredColor: 'red',
    rated: true,
  });
  await expect.poll(() => redWire.seat).toBe('red');
  await blue.page.goto(room.url);
  await expect.poll(() => blueWire.seat).toBe('blue');
  await expect(blue.page.locator('.cc-live-board')).toBeVisible();

  await playOpening(red.page, redWire, blue.page, blueWire, OPENING.length);
  expect(redWire.view?.lastMove?.path.length).toBeGreaterThanOrEqual(3);

  await blue.page.locator('[data-game-action="resign"]').click();
  await blue.page.locator('[data-game-action="confirm-yes"]').click();
  for (const wire of [redWire, blueWire]) {
    await expect
      .poll(() => wire.view?.status)
      .toEqual({
        type: 'finished',
        winner: 'red',
        reason: 'resignation',
      });
  }

  // The stored game is rated and both accounts have a Chinese checkers rating
  // from it (the pool is private while the spec is hidden, so read the table).
  await expect
    .poll(async () => {
      const game = await pool.query('SELECT rated, ply_count FROM games WHERE room_id = $1', [
        room.roomId,
      ]);
      return game.rows[0] ?? null;
    })
    .toEqual({ rated: true, ply_count: OPENING.length });
  await expect
    .poll(async () => {
      const result = await pool.query(
        `SELECT 1 FROM user_ratings
          WHERE variant = 'chinese_checkers' AND user_id = ANY($1::text[])`,
        [[red.userId, blue.userId]],
      );
      return result.rows.length;
    })
    .toBe(2);
  const rows = (
    await pool.query(
      `SELECT user_id, elo_rating, games_played FROM user_ratings
        WHERE variant = 'chinese_checkers' AND user_id = ANY($1::text[])`,
      [[red.userId, blue.userId]],
    )
  ).rows as Array<{ user_id: string; elo_rating: number; games_played: number }>;
  const byUser = new Map(rows.map((row) => [row.user_id, row]));
  expect(byUser.get(red.userId)?.games_played).toBe(1);
  expect(byUser.get(blue.userId)?.games_played).toBe(1);
  // Both were new to the pool (no rows before this game) and so started level;
  // the winner now stands above the loser.
  const redElo = byUser.get(red.userId)?.elo_rating ?? 0;
  const blueElo = byUser.get(blue.userId)?.elo_rating ?? 0;
  expect(redElo).toBeGreaterThan(blueElo);

  const record = await red.page.request.get(`/api/chinese-checkers/games/${room.roomId}`);
  expect(record.status()).toBe(200);
  expect((await record.json()).game).toMatchObject({ rated: true });
  ratedRoomId = room.roomId;
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: the finished game reviews with grades and a chart, and becomes a study', async () => {
  test.setTimeout(180_000);
  expect(ratedRoomId, 'runs after the rated game').not.toBe('');
  const page = accounts[0]?.page;
  if (!page) throw new Error('no red account');
  const errors = trackPageErrors(page, [], 'review');

  await page.goto(`/chinese-checkers/game/${ratedRoomId}`);
  await expect(page.locator('.chinese-checkers-review')).toBeVisible();
  await page.getByRole('button', { name: 'Request computer analysis', exact: true }).click();
  await expect(page.locator('.advantage-chart')).toBeVisible({ timeout: 60_000 });
  const points = await page.locator('.advantage-chart__line').getAttribute('points');
  expect(points?.trim().split(/\s+/)).toHaveLength(OPENING.length + 1);
  expect(points).not.toMatch(/NaN|Infinity/);
  // Move grades: the per-player summary (inaccuracies, mistakes, blunders) and
  // a score beside each move.
  await expect(page.locator('.analysis-summary__player')).toHaveCount(2);
  await expect(page.locator('.analysis-summary__player').first()).toContainText(/Inaccurac/);
  // The mainline (rows, not the engine's side lines) carries a score per move,
  // and at least one move is graded with a suffix.
  const mainline = page.locator('.review-move-list__row > button.review-move-list__move');
  await expect(mainline).toHaveCount(OPENING.length);
  await expect(mainline.locator('.review-move-list__eval')).toHaveText(
    Array.from({ length: OPENING.length }, () => /^[+-]?\d/),
  );
  await expect(
    mainline.locator('.review-move-list__suffix[class*="review-move--"]').first(),
  ).toBeVisible();
  const gameMoves = await mainline.locator('.review-move-list__san').allTextContents();
  expect(gameMoves).toHaveLength(OPENING.length);

  // The live game's seat strips carry its clocks: a 3+2 game resigned within a
  // minute shows each side between 2:00 and 3:10, never a day allowance.
  const clocks = await page.locator('.review-seat__clock').allTextContents();
  expect(clocks).toHaveLength(2);
  for (const clock of clocks) expect(clock).toMatch(/^(2:[0-5]\d|3:0\d)/);

  await page.locator('[data-move-nav-menu]').click();
  const creating = page.waitForResponse(
    (res) => new URL(res.url()).pathname === '/api/studies' && res.request().method() === 'POST',
  );
  await page.getByText('New study from this game', { exact: true }).click();
  const created = await creating;
  expect(created.status()).toBe(201);
  await expect(page).toHaveURL(/\/study\/[^/]+$/);
  const studyId = new URL(page.url()).pathname.split('/').pop() ?? '';
  const study = (await (await page.request.get(`/api/studies/${studyId}`)).json()) as {
    study: { variant?: string; chapters?: unknown[] };
  };
  expect(JSON.stringify(study)).toContain('chinese-checkers');
  // The chapter opens on the game's mainline: the same four moves, no more.
  await expect(
    page.locator('.review-move-list__row > button.review-move-list__move .review-move-list__san'),
  ).toHaveText(gameMoves);
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: a signed-out visitor watches a live game and sees moves arrive', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = localOrigin(baseURL);
  const [red, blue] = accounts;
  if (!red || !blue) throw new Error('runs after the rated game');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);
  const room = await startFriendGame(red.page, false);
  expect(room.body).toMatchObject({ gameSpecId: 'chinese-checkers', rated: false });
  await blue.page.goto(room.url);
  await expect.poll(() => blueWire.seat).toBe('blue');

  const visitorContext = await browser.newContext({
    baseURL: origin.origin,
    viewport: { width: 1280, height: 900 },
  });
  contexts.push(visitorContext);
  const visitor = await visitorContext.newPage();
  const errors = trackPageErrors(visitor, [], 'visitor');
  const visitorWire = watchRoom(visitor);
  expect(await (await visitor.request.get('/api/auth/me')).json()).toEqual({ user: null });
  await visitor.goto(room.url);
  await expect.poll(() => visitorWire.seat).toBe('spectator');
  await expect(visitor.locator('.cc-live-board')).toBeVisible();
  await expect(visitor.locator('.cc-piece')).toHaveCount(20);
  expect(visitorWire.view?.legalMoves).toEqual([]);

  await playOpening(red.page, redWire, blue.page, blueWire, 3);
  await expect.poll(() => visitorWire.view?.ply).toBe(3);
  expect(visitorWire.view?.lastMove).toEqual(OPENING[2]);
  expect(visitorWire.plies).toEqual(expect.arrayContaining([0, 1, 2, 3]));
  for (const move of OPENING.slice(0, 3)) {
    await expect(visitor.locator(`.cc-piece[data-piece-hole="${move.to}"]`)).toHaveCount(1);
    await expect(visitor.locator(`.cc-piece[data-piece-hole="${move.from}"]`)).toHaveCount(0);
  }
  await red.page.locator('[data-game-action="resign"]').click();
  await red.page.locator('[data-game-action="confirm-yes"]').click();
  await expect.poll(() => visitorWire.view?.status.type).toBe('finished');
  expectNoErrors(withoutClosedDoors(errors));
});

/** Drag a marble with the real mouse: press on its hole, move past the drag
 *  threshold in steps, release over `to`. */
async function dragMarble(page: Page, from: number, to: number): Promise<void> {
  const board = page.locator('.cc-live-board');
  const centre = async (hole: number) => {
    const box = await board.locator(`.cc-hit[data-hole="${hole}"]`).boundingBox();
    if (!box) throw new Error(`hole ${hole} is not on screen`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const a = await centre(from);
  const b = await centre(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await expect(page.locator('.board-drag-ghost')).toHaveCount(1);
  await page.mouse.up();
}

test('Chinese checkers: a marble is dragged to its hole, and an illegal drop plays nothing', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = localOrigin(baseURL);
  const red = await playerPage(browser, origin);
  const blue = await playerPage(browser, origin);
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);
  const room = await startFriendGame(red.page, false);
  await blue.page.goto(room.url);
  await expect.poll(() => blueWire.seat).toBe('blue');
  await expect.poll(() => redWire.view?.legalMoves.length ?? 0).toBeGreaterThan(0);

  // An illegal drop: 3 onto a hole it cannot reach. Nothing is sent, the
  // marble stays home, and nothing stays selected.
  const unreachable = redWire.view?.board.findIndex(
    (side, hole) =>
      side === null && !redWire.view?.legalMoves.some((m) => m.from === 3 && m.to === hole),
  );
  expect(unreachable).toBeGreaterThanOrEqual(0);
  await dragMarble(red.page, 3, unreachable!);
  await expect(red.page.locator('.board-drag-ghost')).toHaveCount(0);
  await expect(red.page.locator('.cc-selected')).toHaveCount(0);
  await expect(red.page.locator('.cc-piece[data-piece-hole="3"]')).toBeVisible();
  await red.page.waitForTimeout(500);
  expect(redWire.view?.ply).toBe(0);

  // A step and, two plies on, a hop chain chosen by its end hole (0-3-10).
  for (const [i, move] of OPENING.entries()) {
    if (i % 2 === 0) await dragMarble(red.page, move.from, move.to);
    else await play(blue.page, blueWire, move);
    for (const w of [redWire, blueWire]) {
      await expect.poll(() => w.view?.ply).toBe(i + 1);
      expect(w.view?.lastMove).toEqual(move);
    }
    await expect(red.page.locator(`.cc-piece[data-piece-hole="${move.to}"]`)).toBeVisible();
    await expect(red.page.locator(`.cc-piece[data-piece-hole="${move.from}"]`)).toHaveCount(0);
    await expect(red.page.locator('.board-drag-ghost')).toHaveCount(0);
  }
  // No focus box: the press focused no hole.
  expect(await red.page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  await red.page.locator('[data-game-action="resign"]').click();
  await red.page.locator('[data-game-action="confirm-yes"]').click();
  await expect.poll(() => redWire.view?.status.type).toBe('finished');
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: a correspondence game between the accounts reviews with no clock', async () => {
  test.setTimeout(120_000);
  const [red, blue] = accounts;
  if (!red || !blue) throw new Error('runs after the rated game');
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);

  await openFriendSetup(red.page);
  const dialog = red.page.locator('.landing-setup-dialog');
  await dialog
    .getByRole('radiogroup', { name: 'Pace' })
    .getByRole('radio', { name: /^Correspondence/ })
    .click();
  const posting = red.page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/correspondence/seeks' &&
      res.request().method() === 'POST',
  );
  await dialog.locator('button.landing-setup-start').click();
  const posted = await posting;
  expect(posted.status()).toBe(201);
  expect(posted.request().postDataJSON()).toMatchObject({ gameSpecId: 'chinese-checkers' });
  // The dialog navigates to the seek's challenge link at once, so the response
  // body is gone; read the link from the page instead.
  await expect(red.page).toHaveURL(/\/challenge\/[^/]+$/);
  const challengeUrl = new URL(red.page.url()).pathname;

  await blue.page.goto(challengeUrl);
  await blue.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(blue.page).toHaveURL(/\/room\/ccp_/);
  const roomId = new URL(blue.page.url()).pathname.split('/').pop() ?? '';
  await red.page.goto(`/room/${roomId}`);
  await expect.poll(() => redWire.seat).toBe('red');
  await expect.poll(() => blueWire.seat).toBe('blue');
  await playOpening(red.page, redWire, blue.page, blueWire, 2, true);

  // A correspondence game has no finished record until it ends; resign so the
  // review page has a game to show, then read its clocks.
  await red.page.locator('[data-game-action="resign"]').click();
  await red.page.locator('[data-game-action="confirm-yes"]').click();
  await expect.poll(() => redWire.view?.status.type).toBe('finished');
  await red.page.goto(`/chinese-checkers/game/${roomId}`);
  await expect(red.page.locator('.chinese-checkers-review')).toBeVisible();
  await expect(
    red.page.locator('.review-move-list__row > button.review-move-list__move'),
  ).toHaveCount(2);
  // Like every other review, a correspondence game draws no clock: the day
  // allowance is not a remaining time.
  await expect(red.page.locator('.review-seat')).toHaveCount(2);
  await expect(red.page.locator('.review-seat__clock')).toHaveCount(0);
  const text = await red.page.locator('main').innerText();
  expect(text).not.toMatch(/NaN|Infinity|\d{3,}:\d{2}:\d{2}/);
  expectNoErrors(withoutClosedDoors(errors));
});

const REPO = new URL('../../', import.meta.url);

// The committed postgame fixture: a 76-ply game Blue wins with all ten pieces
// home under today's rule (its setup carries winRule all-pieces-home, as every
// new game's does). Played again move by move through the real board.
const ALL_HOME_MOVES = readFileSync(
  new URL('apps/server/fixtures/variant-postgame/chinese-checkers.jsonl', REPO),
  'utf8',
)
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line) as { type: string; move?: { from: number; to: number } })
  .flatMap((event) => (event.type === 'move-played' && event.move ? [event.move] : []));

let homeRoomId = '';
const homeAccounts: Account[] = [];

test('Chinese checkers: a game played until all pieces are home ends so in the room and in review', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  expect(ALL_HOME_MOVES).toHaveLength(76);
  const origin = localOrigin(baseURL);
  const red = await playerPage(browser, origin);
  const blue = await playerPage(browser, origin);
  homeAccounts.push(red, blue);
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);
  const room = await startFriendGame(red.page, false);
  await blue.page.goto(room.url);
  await expect.poll(() => blueWire.seat).toBe('blue');

  // The server closes a socket that sends more than 40 messages in 10 seconds
  // (MISTBOARD_WS_MESSAGE_LIMIT), and 38 moves a side played at test speed,
  // plus pings, can cross it. Pace each side to one move per 600 ms (about 17
  // a window), still far faster than a person plays.
  const lastMoveAt = { red: 0, blue: 0 };
  for (const [i, move] of ALL_HOME_MOVES.entries()) {
    const side = i % 2 === 0 ? 'red' : 'blue';
    const [page, wire] = side === 'red' ? [red.page, redWire] : [blue.page, blueWire];
    const wait = lastMoveAt[side] + 600 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    lastMoveAt[side] = Date.now();
    await play(page, wire, move);
    for (const w of [redWire, blueWire]) await expect.poll(() => w.view?.ply).toBe(i + 1);
  }
  for (const wire of [redWire, blueWire]) {
    await expect
      .poll(() => wire.view?.status)
      .toEqual({ type: 'finished', winner: 'blue', reason: 'home' });
  }
  // The room names the finish in its result line, on both seats.
  for (const page of [red.page, blue.page]) {
    await expect(page.locator('main')).toContainText(/all pieces home/i);
  }
  await expect
    .poll(async () => {
      const game = await pool.query(
        'SELECT result, termination, ply_count FROM games WHERE room_id = $1',
        [room.roomId],
      );
      return game.rows[0] ?? null;
    })
    .toEqual({ result: 'blue-wins', termination: 'race', ply_count: 76 });

  await red.page.goto(`/chinese-checkers/game/${room.roomId}`);
  await expect(red.page.locator('.chinese-checkers-review')).toBeVisible();
  await expect(red.page.locator('.game-meta-card__status')).toContainText('All pieces home');
  await expect(red.page.locator('.game-meta-card__status')).toContainText(/Blue/);
  homeRoomId = room.roomId;
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: each player finds the finished game on their own profile', async () => {
  test.setTimeout(60_000);
  expect(homeRoomId, 'runs after the all-pieces-home game').not.toBe('');
  const [red, blue] = homeAccounts;
  if (!red || !blue) throw new Error('no all-pieces-home accounts');
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const href = `/chinese-checkers/game/${homeRoomId}`;

  for (const [account, tone] of [
    [red, 'loss'],
    [blue, 'win'],
  ] as const) {
    await account.page.goto(`/@/${account.handle}`);
    // The profile opens on Activity; the rows are under the Games tab.
    await account.page.locator('.profile-tab-list [role="tab"]', { hasText: 'Games' }).click();
    const row = account.page.locator('.profile-game-row', {
      has: account.page.locator(`a.profile-game-row-open[href="${href}"]`),
    });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.profile-game-variant')).toHaveText(/Chinese Checkers/);
    await expect(row.locator(`.profile-game-outcome-${tone}`)).toBeVisible();
  }

  // The row opens the game's review page.
  await red.page.locator(`a.profile-game-row-open[href="${href}"]`).click();
  await expect(red.page).toHaveURL(new RegExp(`${href}$`));
  await expect(red.page.locator('.chinese-checkers-review')).toBeVisible();

  // While the variant is hidden, a player's Chinese checkers games are listed
  // only to that player (profileListedHiddenSpecs, persistence-profiles.ts):
  // Red, looking at Blue's profile, does not see it.
  const loaded = red.page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/api/users/${blue.handle}/profile`,
  );
  await red.page.goto(`/@/${blue.handle}`);
  const profile = await loaded;
  expect(profile.status()).toBe(200);
  expect(JSON.stringify(await profile.json())).not.toContain(homeRoomId);
  await expect(red.page.locator('h1')).toContainText(blue.handle);
  await expect(red.page.locator(`a.profile-game-row-open[href="${href}"]`)).toHaveCount(0);
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: no TV channel and no current-games channel while the variant is hidden', async ({
  request,
}) => {
  // By design, not a gap: the spec's publicSurface is 'hidden', and
  // watch-channels.ts lists a hidden spec nowhere (LISTED_ONLY_WHEN_PUBLIC), so
  // /watch and /games carry no Chinese checkers channel even with the flag on.
  // Rooms stay watchable by their URL (the signed-out visitor test above).
  // This pins the rule; it is expected to change at launch.
  for (const path of ['/api/watch', '/api/games/current']) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { channels: Array<{ id: string; gameSpecIds: string[] }> };
    expect(body.channels.length, `${path} lists channels`).toBeGreaterThan(1);
    expect(body.channels.flatMap((c) => c.gameSpecIds)).not.toContain('chinese-checkers');
    expect(body.channels.map((c) => c.id)).not.toContain('chinese-checkers');
  }
});

// A game stored before the all-pieces-home rule: its setup has no winRule, so
// it replays under the old filled-target rule, where Red's fifth ply (12-43)
// fills Blue's corner tip and wins. Stored through the repo's own fixture
// seeder, never hand-written SQL.
const OLD_RULE_ROOM = 'ccp_e2e_oldrule';
const OLD_RULE_MOVES: Array<[string, number, number]> = [
  ['red', 8, 12],
  ['blue', 43, 34],
  ['red', 1, 17],
  ['blue', 34, 29],
  ['red', 12, 43],
];

test('Chinese checkers: a game stored under the old filled-target rule reviews as finished, Red won', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const at = Date.UTC(2026, 0, 1);
  const lines = [
    {
      type: 'room-created',
      at,
      roomId: OLD_RULE_ROOM,
      gameSpecId: 'chinese-checkers',
      setup: { homeDeadlineMove: 50 },
    },
    ...OLD_RULE_MOVES.map(([color, from, to], i) => ({
      type: 'move-played',
      at: at + (i + 1) * 3000,
      roomId: OLD_RULE_ROOM,
      color,
      move: { from, to },
    })),
  ];
  const dir = mkdtempSync(join(tmpdir(), 'cc-oldrule-'));
  try {
    writeFileSync(
      join(dir, 'chinese-checkers.jsonl'),
      `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
    );
    const out = execFileSync(
      fileURLToPath(new URL('node_modules/.bin/tsx', REPO)),
      ['src/seed-variant-fixtures.ts', '--dir', dir],
      {
        cwd: fileURLToPath(new URL('apps/server/', REPO)),
        env: { ...process.env, DATABASE_URL: DB, MISTBOARD_CHINESE_CHECKERS_ENABLED: 'true' },
        encoding: 'utf8',
        timeout: 90_000,
      },
    );
    expect(out).toContain(`${OLD_RULE_ROOM} plies=5 red-wins / home`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const errors = trackPageErrors(page, [], 'old-rule');
  const record = await page.request.get(`/api/chinese-checkers/games/${OLD_RULE_ROOM}`);
  expect(record.status()).toBe(200);
  expect((await record.json()).game).toMatchObject({ result: 'red-wins' });
  await page.goto(`/chinese-checkers/game/${OLD_RULE_ROOM}`);
  await expect(page.locator('.chinese-checkers-review')).toBeVisible();
  await expect(page.locator('.game-meta-card__status')).toContainText(/Red is victorious/);
  await expect(page.locator('.review-move-list__row > button.review-move-list__move')).toHaveCount(
    OLD_RULE_MOVES.length,
  );
  expectNoErrors(withoutClosedDoors(errors));
});

test('Chinese checkers: the analysis board runs the browser engine and follows a played move', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors = trackPageErrors(page, [], 'analysis');
  await page.goto('/analysis/chinese-checkers');
  await expect(page.locator('.cc-live-board')).toBeVisible();
  const panelEval = page.locator('.engine-panel__eval');
  const line = page.locator('.engine-panel__line').first();
  const arrow = page.locator('.cc-live-board .xq-arrow--pv1');
  // Off until the player turns it on.
  await expect(panelEval).toHaveText('–');
  await expect(page.locator('.engine-panel__line')).toHaveCount(0);

  await page.locator('.engine-panel__switch').click();
  await expect(page.locator('.engine-panel__switch')).toHaveAttribute('aria-checked', 'true');
  // An evaluation, a principal line from Red's first move, and the best move
  // drawn on the board.
  await expect(panelEval).toHaveText(/^[+-]?\d+(\.\d+)?$/, { timeout: 30_000 });
  await expect(line).toHaveText(/^[+-]?\d+(\.\d+)?1\. [a-z]\d+-[a-z]\d+ /, { timeout: 30_000 });
  await expect(arrow).toHaveCount(1);

  // Red steps 3-12 on the board: the move is recorded (URL and move list) and
  // the engine now searches for Blue, its line starting "1...".
  const board = page.locator('.cc-live-board');
  await board.locator('[data-hole="3"]').first().click();
  await board.locator('[data-hole="12"]').first().click();
  await expect(page).toHaveURL(/[?&]moves=[a-z]\d+-[a-z]\d+$/);
  const played = new URL(page.url()).searchParams.get('moves') ?? '';
  await expect(page.locator('.review-move-list__move--current')).toContainText(played);
  await expect(line).toHaveText(/^[+-]?\d+(\.\d+)?1\.\.\. [a-z]\d+-[a-z]\d+ /, {
    timeout: 30_000,
  });
  await expect(panelEval).toHaveText(/^[+-]?\d+(\.\d+)?$/);
  await expect(arrow).toHaveCount(1);
  expectNoErrors(errors);
});

test('Chinese checkers: a rated correspondence game starts from the form, opening on Casual', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const origin = localOrigin(baseURL);
  const red = await playerPage(browser, origin);
  const blue = await playerPage(browser, origin);
  const errors = trackPageErrors(red.page, [], 'red');
  trackPageErrors(blue.page, errors, 'blue');
  const redWire = watchRoom(red.page);
  const blueWire = watchRoom(blue.page);

  const authed = red.page.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/me');
  await red.page.goto('/');
  expect((await authed).status()).toBe(200);
  await red.page.goto('/correspondence?gameSpecId=chinese-checkers');
  const form = red.page.locator('#start');
  await expect(
    form
      .getByRole('radiogroup', { name: 'Game' })
      .getByRole('radio', { name: /Chinese Checkers$/ }),
  ).toHaveAttribute('aria-checked', 'true');
  // A player who has never picked opens on Casual.
  const rating = form.getByRole('radiogroup', { name: 'Rating' });
  await expect(rating.getByRole('radio', { name: 'Casual', exact: true })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(rating.getByRole('radio', { name: 'Rated', exact: true })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await rating.getByRole('radio', { name: 'Rated', exact: true }).click();
  await form
    .getByRole('radiogroup', { name: 'You play' })
    .getByRole('radio', { name: 'Red', exact: true })
    .click();
  await form
    .getByRole('radiogroup', { name: 'Opponent' })
    .getByRole('radio', { name: 'A link', exact: true })
    .click();
  const posting = red.page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === '/api/correspondence/seeks' &&
      res.request().method() === 'POST',
  );
  await form.getByRole('button', { name: 'Create link', exact: true }).click();
  const posted = await posting;
  expect(posted.status()).toBe(201);
  expect(posted.request().postDataJSON()).toMatchObject({
    gameSpecId: 'chinese-checkers',
    rated: true,
  });
  await expect(red.page).toHaveURL(/\/challenge\/[^/]+$/);
  const challengeUrl = new URL(red.page.url()).pathname;

  await blue.page.goto(challengeUrl);
  await blue.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(blue.page).toHaveURL(/\/room\/ccp_/);
  const roomId = new URL(blue.page.url()).pathname.split('/').pop() ?? '';
  await red.page.goto(`/room/${roomId}`);
  await expect.poll(() => redWire.seat).toBe('red');
  await expect.poll(() => blueWire.seat).toBe('blue');
  // One move each, both confirmed and accepted by the server.
  await playOpening(red.page, redWire, blue.page, blueWire, 2, true);

  // The game is stored when it ends; resign to read it back as rated.
  await red.page.locator('[data-game-action="resign"]').click();
  await red.page.locator('[data-game-action="confirm-yes"]').click();
  await expect.poll(() => redWire.view?.status.type).toBe('finished');
  await expect
    .poll(async () => {
      const game = await pool.query('SELECT rated, mode, ply_count FROM games WHERE room_id = $1', [
        roomId,
      ]);
      return game.rows[0] ?? null;
    })
    .toEqual({ rated: true, mode: 'pvp', ply_count: 2 });
  expectNoErrors(withoutClosedDoors(errors));
});

// Two doors that are closed on purpose; tolerate exactly these 404s, anything
// else still fails. (1) Saving a game is closed while the variant is hidden:
// the favorite route's access check leaves out hidden specs
// (notFFQBanqiGame in persistence-games.ts), so the review's save star gets a
// 404 and removes itself. (2) A correspondence room asks
// /api/correspondence/host who the site host is; a local pair with no host
// handle configured answers 404 host_disabled.
function withoutClosedDoors(errors: string[]): string[] {
  return errors.filter(
    (error) =>
      !/status of 404 \(Not Found\) \(http:\/\/[^/]+\/api\/(games\/ccp_[^/)]+\/favorite|correspondence\/host)\)$/.test(
        error,
      ),
  );
}
