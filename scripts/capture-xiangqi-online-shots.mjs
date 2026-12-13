#!/usr/bin/env node
// Screenshots for the xiangqi hub article (/blog/xiangqi-online), each in a
// light and a dark theme, written to apps/web/public/article-thumbs as
// xiangqi-online-<name>.png and xiangqi-online-<name>-dark.png.
//
//   node scripts/capture-xiangqi-online-shots.mjs [base] [--prod-base <url>] [--only a,b]
//
// base (default http://127.0.0.1:3010) is a LOCAL persistent pair
// (started as PLAY_GRID's comment below says). Shots of a signed-in
// page (rated pairing, the rating graph, correspondence) sign in two test
// accounts with the dev login code and make their games there, so the script
// refuses to set up anything against a base that is not localhost. The rating
// graph's games are written straight into the local database: a test account
// has no rated history, and none of it ever reaches prod.
//
// Shots of real games (the reviewed game, Three Kingdoms Banqi, /watch) are read
// logged-out from --prod-base (default https://mistboard.com): GET pages only,
// nothing is played, solved or posted there.
//
// Every PNG is a desktop-width crop, squeezed with pngquant when it is
// installed, and must come out under 400 KB.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { launchChromium } from './lib/launch-browser.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(here, '..', 'apps', 'web', 'public', 'article-thumbs');
const MAX_BYTES = 400 * 1024;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const positional = args.filter(
  (a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')),
);
const BASE = (positional[0] ?? 'http://127.0.0.1:3010').replace(/\/$/, '');
const PROD = flag('prod-base', 'https://mistboard.com').replace(/\/$/, '');
const ONLY = flag('only', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const DATABASE_URL = flag(
  'database-url',
  'postgres://mistboard:mistboard@localhost:5435/mistboard',
);

const isLocal = (url) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

// The positions and games each shot shows. Change one here and re-run.
//
// Analysis: 2026 National Individual Championship (men), round 6, Wang Yubo
// (Red) v Yin Sheng, drawn (dpxq.com view_m_146417, our broadcast board
// ...-r06-bfeo7hj), stopped after Black's 17th move. Red to play move 18:
//   2bak4/4a4/4b3n/r3C1p2/pcp2c2p/4PNP2/n1PR4P/N8/4C4/2BAKAB2 w - - 1 18
// Local Pikafish (CC0 net) at depth 22 has three plans within 0.2 of each
// other: the central cannon pushes on (+0.19), the edge horse comes back to
// c1 (0.00), the bottom cannon lifts (-0.05).
const ANALYSIS_MOVES =
  'h3-e3 h10-g8 g4-g5 c7-c6 h1-g3 b10-c8 i1-h1 i10-h10 b1-a3 a7-a6 b3-c3 c8-b6 a1-a2 a10-a7 a2-d2 f10-e9 c3-c2 b6-a4 e4-e5 g10-e8 h1-h7 h8-i8 h7-h10 g8-h10 d2-d4 i8-f8 g3-f5 f8-f6 c2-g2 h10-i8 g2-e2 i7-i6 e3-e7 b8-b6';
const REVIEW_GAME = 'xq_dc740ac2-fa8b-4104-8124-e8479018b6a6';
const THREE_KINGDOMS_GAME = 'tkb_cd831963-b8c6-4f10-9a0b-74242813ac8c';
// The broadcast event page: a ten-board team match, every board of its last
// round at once with the results.
const BROADCAST_TOUR = '2026-guangdong-tigers-v-shandong';
// The variants strip: two prod games replayed on the local analysis board (the
// moves as the article lists them), and the Three Kingdoms game above on prod.
// Duck Xiangqi dkx_b10a784f (a guest beats Fairy-Stockfish L4), after 16 turns.
const DUCK_MOVES =
  'b3e3@c8 b8b4@e6 b1c3@d4 b10c8@e2 a1b1@c6 b4b10@e2 c4c5@g8 b10b4@b2 h3g3@c4 a10b10@b3 g3g7@c4 h10g8@b2 c3d5@f4 b10b5@g9 g7c7@f4 c10e8@e2';
// Crazyhouse Xiangqi chx_01895e2a (FS L4 v a guest), after 26 plies: Black
// holds a horse, four elephants and an advisor in hand.
const CRAZYHOUSE_MOVES =
  'b1d2 b8e8 A@e3 b10c8 h1g3 a10d10 h3h10 i10h10 i1f1 d10d3 B@g1 C@i1 B@h1 h8h4 a1a2 h4e4 g3e4 e8e4 e3d4 h10h1 A@h3 h1g1 C@e5 P@e6 N@f8 A@f9';
// Ply of the Three Kingdoms game the strip shows (the move list's nth button).
const THREE_KINGDOMS_PLY = 14;
// Finished prod games for the other three variants, each shown at a mid-game
// ply (the move list's nth button), read logged-out.
const VARIANT_GAMES = {
  jieqi: {
    path: 'jieqi/game/jq_060c2e89-acff-478a-9dd1-a1b64ff01170',
    ply: 24,
    board: 'svg.jieqi-board',
  },
  banqi: {
    path: 'banqi/game/bq_7905277b-e900-4dd8-b3bf-84641b67b07e',
    ply: 16,
    board: 'svg.banqi-board',
  },
  ffq: {
    path: 'ffq-banqi/game/ffq_c6d19f6f-9fec-4ca8-806f-4140173b417d',
    ply: 18,
    board: 'svg.banqi-board',
  },
};
// Per-shot viewport, where the default 1280x900 crops badly.
const VIEWPORTS = {
  review: { width: 1600, height: 1200 },
  broadcast: { width: 1440, height: 1400 },
  // Narrow, so the crazyhouse hand strip is as wide as its board; 2x so the
  // boards stay sharp when the strip scales them down.
  variants: { width: 520, height: 1100, deviceScaleFactor: 2 },
};
// A seed puzzle (packages/game/seed/puzzles/xiangqi.json), solved on the local
// pair so no attempt is ever written to prod.
const LOCAL_PUZZLE = {
  id: 'xq-mined-hxq_2253229719a466bb699d2a4f-50',
  moves: [
    ['f7', 'f9'],
    ['g9', 'f7'],
  ],
};
// Crop selectors for the signed-in shots.
const PUZZLE_BOARD = '.puzzle-board';
const PUZZLE_SIDE = '.puzzle-side-panel';
const RATING_GRAPH = '.pf-chart';
const RATING_AREA = ['.pf-rail', '.pf-header', '.pf-prof'];
// The first plain section is "Your move" (open seeks come later).
const CORR_LIST = 'section[class="correspondence-section"]';
const CORR_CLOCK = '.clocks';
const CORR_CLOCK_AREA = ['.board-stage', 'aside.moves-panel'];
const ACCOUNTS = {
  red: { email: 'xq-article-red@example.test', handle: 'river_chariot' },
  black: { email: 'xq-article-black@example.test', handle: 'palace_horse' },
};
// The correspondence list belongs to its own account, with one game against
// each of three opponents: different variants, Red in some and Black in others.
const CORR_VIEWER = { email: 'xq-article-viewer@example.test', handle: 'cannon_screen_xq' };
const CORR_GAMES = [
  {
    // The opponent seeks as Red, so the viewer is Black; three plies leave it on Black.
    gameSpecId: 'jieqi',
    opponent: { email: 'xq-article-elephant@example.test', handle: 'horse_leg_lock' },
    seekerColor: 'first',
    daysPerMove: 3,
    hit: 'g.jieqi-hit',
    plies: [
      ['h3', 'e3'],
      ['h10', 'g8'],
      ['b1', 'c3'],
    ],
  },
  {
    // The opponent seeks as Black, so the viewer is Red; four plies leave it on Red.
    gameSpecId: 'xiangqi',
    opponent: { email: 'xq-article-soldier@example.test', handle: 'crossing_soldier' },
    seekerColor: 'second',
    daysPerMove: 2,
    hit: 'g.xq-live-hit',
    plies: [
      ['h3', 'e3'],
      ['h10', 'g8'],
      ['h1', 'g3'],
      ['b10', 'c8'],
    ],
  },
  {
    // Created last, so it may stay at move 1: the viewer (Red) owes the first move.
    gameSpecId: 'duck-xiangqi',
    opponent: { email: 'xq-article-advisor@example.test', handle: 'palace_steps' },
    seekerColor: 'second',
    daysPerMove: 7,
    hit: 'g.xq-live-hit',
    plies: [],
  },
];
// The variants the Play dialog must list, as on prod. Fanfanqi and Xiangqi
// Mahjong are build flags that scripts/dev.mjs leaves off, and Rated stays
// "coming soon" until the server's rated switch is on, so start the pair as
//   MISTBOARD_DEV_PORT_BASE=3010 MISTBOARD_RATED_ENABLED=true \
//     VITE_FFQ_BANQI_ENABLED=true VITE_XIANGQI_MAHJONG_ENABLED=true npm run dev:persistent
const PLAY_GRID = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'xiangqi-mahjong',
  'gomoku',
];

// ---------- local setup (never against prod) ----------

async function send(base, method, path, body, cookie) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, ok: res.ok, json, headers: res.headers };
}

/** Dev login: the local server hands the code back in the start response. */
async function devLogin(email) {
  if (!isLocal(BASE)) throw new Error(`refusing to sign in against ${BASE}: local pairs only`);
  const start = await send(BASE, 'POST', '/api/auth/email/start', { email });
  if (start.status === 429) {
    throw new Error(
      `dev login for ${email} is rate limited (3 starts per 10 minutes per email); wait and re-run`,
    );
  }
  const { loginId, devCode } = start.json ?? {};
  if (!devCode) throw new Error('no devCode in the start response: not a dev server');
  const confirm = await send(BASE, 'POST', '/api/auth/email/confirm', { loginId, code: devCode });
  const cookie = (confirm.headers.get('set-cookie') ?? '')
    .split(/,(?=[^;]+=)/)
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
  if (!cookie) throw new Error('dev login returned no session cookie');
  return cookie;
}

// Sessions are cached between runs: the local confirm step allows only ten
// sign-ins per ten minutes, and a run signs in two accounts.
const SESSION_CACHE = resolve(tmpdir(), 'mistboard-xiangqi-online-sessions.json');

function readSessionCache() {
  try {
    return JSON.parse(readFileSync(SESSION_CACHE, 'utf8'));
  } catch {
    return {};
  }
}

async function signInAccount(account) {
  const cache = readSessionCache();
  let cookie = cache[account.email];
  const cached = cookie ? await send(BASE, 'GET', '/api/auth/me', undefined, cookie) : null;
  if (!(cached?.ok && (cached.json?.user ?? cached.json)?.email === account.email)) {
    cookie = await devLogin(account.email);
    writeFileSync(
      SESSION_CACHE,
      JSON.stringify({ ...readSessionCache(), [account.email]: cookie }),
    );
  }
  const me = (await send(BASE, 'GET', '/api/auth/me', undefined, cookie)).json;
  const user = me?.user ?? me;
  if (user?.handle !== account.handle) {
    const res = await send(
      BASE,
      'PATCH',
      '/api/account/profile',
      { handle: account.handle, usernamePromptHandled: true },
      cookie,
    );
    if (!res.ok) console.warn(`  could not set handle ${account.handle}: ${res.status}`);
  }
  const fresh = (await send(BASE, 'GET', '/api/auth/me', undefined, cookie)).json;
  return { cookie, user: fresh?.user ?? fresh };
}

/** Correspondence games between the two accounts, each waiting on Red's move. */
// Opening moves played in each new correspondence game, so the list shows
// games at different points. Moves go over the room websocket, so they are
// played in the browser: Red, then Black, leaving each game on Red's move.
const CORR_OPENINGS = [
  [
    ['h3', 'e3'],
    ['h8', 'e8'],
    ['h1', 'g3'],
    ['h10', 'g8'],
  ],
  [
    ['c4', 'c5'],
    ['b10', 'c8'],
  ],
  [],
];

async function playMoves(browser, account, url, moves, hit = 'g.xq-live-hit') {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    await signedIn(context, account);
    const page = await context.newPage();
    await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
    await page.locator(`${hit}[data-square]`).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    for (const square of moves) {
      const box = await page.locator(`${hit}[data-square="${square}"] rect`).first().boundingBox();
      if (!box) throw new Error(`no point ${square} in ${url}`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(400);
    }
    // Correspondence asks to confirm each move before it is sent.
    await page
      .getByRole('button', { name: 'Confirm', exact: true })
      .first()
      .click({ timeout: 10_000 });
    await page.waitForTimeout(1500);
  } finally {
    await context.close();
  }
}

async function ensureCorrespondenceGames(red, black, browser) {
  // Clear the test accounts' own open seeks so the page shows games, not seeks.
  for (const account of [red, black]) {
    const board = await send(BASE, 'GET', '/api/correspondence/seeks', undefined, account.cookie);
    for (const seek of board.json?.seeks ?? []) {
      if (seek.isMine) {
        await send(
          BASE,
          'DELETE',
          `/api/correspondence/seeks/${seek.id}`,
          undefined,
          account.cookie,
        );
      }
    }
  }
  const listGames = async () =>
    (await send(BASE, 'GET', '/api/correspondence/games', undefined, red.cookie)).json?.games ?? [];
  let games = await listGames();
  for (let i = games.length; i < CORR_OPENINGS.length; i += 1) {
    // Red owes the first move of any game still at move 1 before it may join
    // another, so play the previous game's opening first.
    const owed = games.find((game) => game.moveNumber === 1 && game.isYourMove);
    if (owed) {
      const opening = CORR_OPENINGS[i - 1].length
        ? CORR_OPENINGS[i - 1]
        : [
            ['b3', 'e3'],
            ['b8', 'e8'],
          ];
      for (const [n, move] of opening.entries()) {
        await playMoves(browser, n % 2 === 0 ? red : black, owed.url, move);
      }
    }
    const seek = await send(
      BASE,
      'POST',
      '/api/correspondence/seeks',
      {
        gameSpecId: 'xiangqi',
        daysPerMove: [3, 2, 7][i],
        preferredColor: 'second', // Black, so each game waits on Red
        rated: false,
        visibility: 'public',
      },
      black.cookie,
    );
    if (!seek.ok) throw new Error(`seek failed: ${seek.status} ${JSON.stringify(seek.json)}`);
    const seekId = seek.json?.seek?.id ?? seek.json?.id;
    const accept = await send(
      BASE,
      'POST',
      `/api/correspondence/seeks/${seekId}/accept`,
      {},
      red.cookie,
    );
    if (!accept.ok)
      throw new Error(`accept failed: ${accept.status} ${JSON.stringify(accept.json)}`);
    games = await listGames();
  }
}

/**
 * The viewer's three correspondence games (CORR_GAMES), each left on the
 * viewer's move. Idempotent: a variant the viewer already has a game in is
 * skipped. Games are made in order because nobody may seek or accept while a
 * game of theirs has fewer than two moves played.
 */
async function ensureViewerGames(viewer, browser) {
  const listGames = async () =>
    (await send(BASE, 'GET', '/api/correspondence/games', undefined, viewer.cookie)).json?.games ??
    [];
  for (const plan of CORR_GAMES) {
    if ((await listGames()).some((game) => game.gameSpecId === plan.gameSpecId)) continue;
    const opponent = await signInAccount(plan.opponent);
    for (const account of [viewer, opponent]) {
      const board = await send(BASE, 'GET', '/api/correspondence/seeks', undefined, account.cookie);
      for (const seek of board.json?.seeks ?? []) {
        if (seek.isMine) {
          await send(
            BASE,
            'DELETE',
            `/api/correspondence/seeks/${seek.id}`,
            undefined,
            account.cookie,
          );
        }
      }
    }
    const seek = await send(
      BASE,
      'POST',
      '/api/correspondence/seeks',
      {
        gameSpecId: plan.gameSpecId,
        daysPerMove: plan.daysPerMove,
        preferredColor: plan.seekerColor,
        rated: false,
        visibility: 'public',
      },
      opponent.cookie,
    );
    if (!seek.ok)
      throw new Error(
        `${plan.gameSpecId} seek failed: ${seek.status} ${JSON.stringify(seek.json)}`,
      );
    const seekId = seek.json?.seek?.id ?? seek.json?.id;
    const accept = await send(
      BASE,
      'POST',
      `/api/correspondence/seeks/${seekId}/accept`,
      {},
      viewer.cookie,
    );
    if (!accept.ok) {
      throw new Error(
        `${plan.gameSpecId} accept failed: ${accept.status} ${JSON.stringify(accept.json)}`,
      );
    }
    const game = (await listGames()).find((g) => g.gameSpecId === plan.gameSpecId);
    if (!game) throw new Error(`no ${plan.gameSpecId} game after accepting the seek`);
    // Red moves first: the seeker when it asked for 'first'.
    const order = plan.seekerColor === 'first' ? [opponent, viewer] : [viewer, opponent];
    for (const [n, move] of plan.plies.entries()) {
      await playMoves(browser, order[n % 2], game.url, move, plan.hit);
    }
    const after = (await listGames()).find((g) => g.roomId === game.roomId);
    if (!after?.isYourMove) throw new Error(`${plan.gameSpecId} game is not on the viewer's move`);
  }
}

/**
 * Twenty rated blitz games for the red account, written into the local
 * database so its profile has a rating graph. Idempotent: rooms are keyed by
 * a fixed prefix and replaced on each run.
 */
async function seedRatedHistory(red, black) {
  if (!isLocal(BASE)) throw new Error('refusing to seed: local pairs only');
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("DELETE FROM game_participants WHERE game_id LIKE 'xq-article-rated-%'");
    await client.query("DELETE FROM games WHERE room_id LIKE 'xq-article-rated-%'");
    // A plausible climb with a few losses, from a 1500 start.
    const deltas = [
      14, 12, -9, 11, 10, -8, 9, 12, -11, 8, 7, 9, -7, 10, 6, -9, 8, 7, 9, -6, 8, 7, 5, -8, 7,
    ];
    let rating = 1500;
    let opp = 1640;
    const end = Date.now() - 60 * 60 * 1000;
    const dayMs = 24 * 60 * 60 * 1000;
    for (const [i, delta] of deltas.entries()) {
      const roomId = `xq-article-rated-${String(i).padStart(2, '0')}`;
      const endedAt = new Date(end - (deltas.length - 1 - i) * dayMs * 1.4);
      const startedAt = new Date(endedAt.getTime() - 9 * 60 * 1000);
      const won = delta > 0;
      const redIsWhite = i % 2 === 0;
      const result = won === redIsWhite ? 'white-wins' : 'black-wins';
      await client.query(
        `INSERT INTO games (room_id, variant, ply_count, started_at, ended_at, mode, status,
           rated, result, termination, initial_ms, increment_ms, visibility)
         VALUES ($1, 'xiangqi', $2, $3, $4, 'pvp', 'completed', true, $5, 'checkmate',
           180000, 2000, 'public')`,
        [roomId, 60 + ((i * 7) % 50), startedAt, endedAt, result],
      );
      const seats = [
        {
          user: red.user,
          color: redIsWhite ? 'white' : 'black',
          before: rating,
          after: rating + delta,
        },
        {
          user: black.user,
          color: redIsWhite ? 'black' : 'white',
          before: opp,
          after: opp - delta,
        },
      ];
      for (const seat of seats) {
        await client.query(
          `INSERT INTO game_participants (game_id, color, subject_type, subject_id, display_name,
             elo_before, elo_after, visibility)
           VALUES ($1, $2, 'user', $3, $4, $5, $6, 'public')`,
          [roomId, seat.color, seat.user.id, seat.user.handle, seat.before, seat.after],
        );
      }
      rating += delta;
      opp -= delta;
    }
    for (const [user, elo] of [
      [red.user, rating],
      [black.user, opp],
    ]) {
      await client.query(
        `INSERT INTO user_ratings (user_id, variant, time_class, elo_rating, games_played,
           rating_deviation, last_rated_at)
         VALUES ($1, 'xiangqi', 'blitz', $2, $3, 70, now())
         ON CONFLICT (user_id, variant, time_class)
         DO UPDATE SET elo_rating = EXCLUDED.elo_rating, games_played = EXCLUDED.games_played,
           rating_deviation = 70, last_rated_at = now(), updated_at = now()`,
        [user.id, elo, deltas.length],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}

let accountsPromise = null;
/** Both test accounts, signed in once per run (the dev login is rate limited). */
function accounts() {
  accountsPromise ??= (async () => {
    const red = await signInAccount(ACCOUNTS.red);
    const black = await signInAccount(ACCOUNTS.black);
    console.log(`  signed in @${red.user?.handle} and @${black.user?.handle}`);
    return { red, black };
  })();
  return accountsPromise;
}

async function signedIn(context, account) {
  await context.addCookies(cookieParams(account.cookie, BASE));
}

// ---------- capture ----------

function cookieParams(cookie, base) {
  const { hostname } = new URL(base);
  return cookie.split('; ').map((pair) => {
    const eq = pair.indexOf('=');
    return { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: hostname, path: '/' };
  });
}

async function unionClip(page, selectors, pad = 12) {
  const box = await page.evaluate(
    ({ selectors, pad }) => {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        x0 = Math.min(x0, r.left);
        y0 = Math.min(y0, r.top);
        x1 = Math.max(x1, r.right);
        y1 = Math.max(y1, r.bottom);
      }
      if (!Number.isFinite(x0)) return null;
      return {
        x: Math.max(0, x0 - pad + window.scrollX),
        y: Math.max(0, y0 - pad + window.scrollY),
        width: x1 - x0 + 2 * pad,
        height: y1 - y0 + 2 * pad,
      };
    },
    { selectors, pad },
  );
  if (!box) throw new Error(`none of ${selectors.join(', ')} is on the page`);
  return box;
}

/** Grow a clip upward, for the player strip above a review board. */
function withTop(clip, px) {
  const y = Math.max(0, clip.y - px);
  return { ...clip, y, height: clip.height + (clip.y - y) };
}

function squeeze(file) {
  try {
    execFileSync('pngquant', ['--quality', '70-92', '--force', '--ext', '.png', '--', file]);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.status !== 99) throw err;
  }
  const bytes = statSync(file).size;
  if (bytes > MAX_BYTES) throw new Error(`${file} is ${bytes} bytes, over ${MAX_BYTES}`);
  return bytes;
}

async function shoot(page, name, theme, clip) {
  const file = resolve(OUT_DIR, `xiangqi-online-${name}${theme === 'dark' ? '-dark' : ''}.png`);
  await page.screenshot({ path: file, clip, fullPage: true });
  const bytes = squeeze(file);
  console.log(`  ${file.replace(`${OUT_DIR}/`, '')} ${(bytes / 1024).toFixed(0)} KB`);
}

const outFile = (name, theme) =>
  resolve(OUT_DIR, `xiangqi-online-${name}${theme === 'dark' ? '-dark' : ''}.png`);

/** One element on a transparent page, so its rounded corners stay see-through. */
async function shootBare(page, locator, name, theme) {
  const file = outFile(name, theme);
  await locator.screenshot({ path: file, omitBackground: true });
  const bytes = squeeze(file);
  console.log(`  ${file.replace(`${OUT_DIR}/`, '')} ${(bytes / 1024).toFixed(0)} KB`);
}

// The variants grid: rows of boards, each row scaled so its boards share one
// height and the row fills the same width as every other row (a row marked
// matchPrevious keeps the row above's height and is centred instead). A label
// sits under each board, on the page's background. Python (PIL) does the
// layout, with the site's own Roboto for the labels.
const COMPOSE_STRIP_PY = String.raw`
import json, sys
from PIL import Image, ImageDraw, ImageFont
spec = json.loads(sys.argv[1])
W, PAD, GAP, ROW_GAP, LABEL_GAP = spec['width'], spec['pad'], spec['gap'], spec['rowGap'], spec['labelGap']
font = ImageFont.truetype(spec['font'], spec['fontSize'])
font.set_variation_by_name('Medium')
ascent, descent = font.getmetrics()
label_h = LABEL_GAP + ascent + descent
rows = []
prev_h = None
for row in spec['rows']:
    raw = [(Image.open(t['board']).convert('RGBA'), Image.open(t['above']).convert('RGBA') if t.get('above') else None, t['label']) for t in row['tiles']]
    if row.get('matchPrevious') and prev_h:
        h = prev_h
    else:
        h = (W - GAP * (len(raw) - 1)) / sum(b.width / b.height for b, _, _ in raw)
    h = round(h)
    tiles = []
    for board, above, label in raw:
        scale = h / board.height
        board = board.resize((round(board.width * scale), h), Image.LANCZOS)
        if above:
            above = above.resize((round(above.width * scale), round(above.height * scale)), Image.LANCZOS)
        tiles.append((board, above, label))
    top = max((a.height + spec['aboveGap']) if a else 0 for _, a, _ in tiles)
    rows.append((h, top, tiles))
    prev_h = h
height = PAD * 2 + sum(top + h + label_h for h, top, _ in rows) + ROW_GAP * (len(rows) - 1)
bg = tuple(spec['background'])
img = Image.new('RGBA', (W + PAD * 2, height), bg + (255,))
draw = ImageDraw.Draw(img)
y0 = PAD
for h, top, tiles in rows:
    row_w = sum(b.width for b, _, _ in tiles) + GAP * (len(tiles) - 1)
    x = PAD + (W - row_w) // 2
    y = y0 + top
    for board, above, label in tiles:
        if above:
            ax = x + (board.width - above.width) // 2
            img.alpha_composite(above, (ax, y - spec['aboveGap'] - above.height))
        img.alpha_composite(board, (x, y))
        tw = draw.textlength(label, font=font)
        draw.text((x + (board.width - tw) / 2, y + h + LABEL_GAP), label, font=font, fill=tuple(spec['color']))
        x += board.width + GAP
    y0 += top + h + label_h + ROW_GAP
img.convert('RGB').save(spec['out'])
`;

function parseRgb(css) {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`not an rgb colour: ${css}`);
  return m[1]
    .split(',')
    .slice(0, 3)
    .map((n) => Math.round(Number(n)));
}

async function waitForDepth(page, minDepth, timeout = 60_000) {
  await page.waitForFunction(
    (min) => {
      const text = document.querySelector('.engine-panel__sub')?.textContent ?? '';
      const m = text.match(/Depth\s+(\d+)/);
      return (
        m && Number(m[1]) >= min && document.querySelectorAll('.engine-panel__line').length >= 3
      );
    },
    minDepth,
    { timeout },
  );
}

const SHOTS = {
  // The analysis board mid-game with Pikafish on: three lines, eval bar, arrows,
  // then three close-ups of the panel (choosing lines, previewing, deeper).
  async analysis(page, theme) {
    const url = `${BASE}/analysis/xiangqi?moves=${encodeURIComponent(ANALYSIS_MOVES)}`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const toggle = page.locator('[aria-label="Toggle local engine"]').first();
    await toggle.waitFor({ timeout: 20_000 });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    await waitForDepth(page, 20);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(600);
    await shoot(
      page,
      'analysis',
      theme,
      await unionClip(page, ['.review-stage', '.review-shell__right', '.engine-panel']),
    );

    // Previewing a line: hover the third move of the top line.
    const pv = page
      .locator('.engine-panel__line')
      .first()
      .locator('.engine-panel__pv-move--playable')
      .nth(2);
    await pv.hover();
    await page.waitForTimeout(500);
    await shoot(
      page,
      'analysis-preview',
      theme,
      await unionClip(page, ['.engine-panel', '.review-line-preview'], 8),
    );
    await page.mouse.move(5, 5);

    // Going deeper: the "+" button shows once the timed search has finished.
    await page
      .locator('.engine-panel__deeper')
      .first()
      .waitFor({ state: 'visible', timeout: 90_000 });
    // Press it and wait for the search to pass the depth it had stopped at.
    const depthNow = await page.evaluate(() => {
      const m = (document.querySelector('.engine-panel__sub')?.textContent ?? '').match(
        /Depth\s+(\d+)/,
      );
      return m ? Number(m[1]) : 0;
    });
    await page.locator('.engine-panel__deeper').first().click();
    await waitForDepth(page, depthNow + 4, 180_000);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await shoot(page, 'analysis-deeper', theme, await unionClip(page, ['.engine-panel'], 8));
    await page.mouse.move(5, 5);

    // Choosing lines: the settings menu with the Multiple lines slider.
    await page.locator('.engine-panel__gear').first().click();
    await page.locator('.engine-panel__settings').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    await shoot(
      page,
      'analysis-lines',
      theme,
      await unionClip(
        page,
        ['.engine-panel', '.engine-panel__settings', '.engine-panel__lines'],
        8,
      ),
    );
  },

  // A reviewed game on prod: the move list with its marks, the advantage graph
  // and the accuracy summary.
  async review(page, theme) {
    await page.goto(`${PROD}/xiangqi/game/${REVIEW_GAME}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.advantage-chart__svg').first().waitFor({ timeout: 30_000 });
    await page.locator('.analysis-summary').first().waitFor({ timeout: 30_000 });
    await page.addStyleTag({ content: '.board-resize-grip { display: none !important; }' });
    await page.waitForTimeout(1500);
    await shoot(
      page,
      'review',
      theme,
      // The chart's svg, not the underboard panel, sets the bottom: the panel
      // runs on below it in an empty band.
      withTop(
        await unionClip(page, ['.review-stage', '.advantage-chart__svg', '.analysis-summary']),
        30,
      ),
    );
  },

  // A finished Three Kingdoms Banqi game on prod.
  async 'three-kingdoms'(page, theme) {
    await page.goto(`${PROD}/three-kingdoms-banqi/game/${THREE_KINGDOMS_GAME}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.locator('svg.banqi-board').first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shoot(
      page,
      'three-kingdoms',
      theme,
      withTop(
        await unionClip(page, ['.review-stage', '.review-shell__right .review-move-list']),
        30,
      ),
    );
  },

  // Every variant the article lists, mid-game, each named underneath: Duck
  // Xiangqi with the duck down, Crazyhouse Xiangqi with pieces in hand (the
  // hand strip sits above its board) and Jieqi on top; Banqi and Fanfanqi
  // below; Three Kingdoms Banqi last. Duck and Crazyhouse are prod games
  // replayed on the LOCAL analysis board; the rest are read from prod.
  async variants(page, theme) {
    const dir = mkdtempSync(resolve(tmpdir(), 'xq-variants-'));
    const files = {
      duck: resolve(dir, 'duck.png'),
      crazyhouse: resolve(dir, 'crazyhouse.png'),
      hand: resolve(dir, 'hand.png'),
      tkb: resolve(dir, 'tkb.png'),
      jieqi: resolve(dir, 'jieqi.png'),
      banqi: resolve(dir, 'banqi.png'),
      ffq: resolve(dir, 'ffq.png'),
    };
    const board = page.locator('.review-stage svg.xq-live-svg').first();
    const hideGrip = () =>
      page.addStyleTag({ content: '.board-resize-grip { display: none !important; }' });

    await page.goto(`${BASE}/analysis/duck-xiangqi?moves=${encodeURIComponent(DUCK_MOVES)}`, {
      waitUntil: 'domcontentloaded',
    });
    await board.waitFor({ timeout: 20_000 });
    await hideGrip();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1200);
    await board.screenshot({ path: files.duck });
    // The site's background and text colours in this theme, for the strip.
    const colours = await page.evaluate(() => {
      const paint = (el) => getComputedStyle(el).backgroundColor;
      const clear = (c) => c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
      const bg = [document.body, document.documentElement].map(paint).find((c) => !clear(c));
      return {
        background: bg ?? 'rgb(255, 255, 255)',
        color: getComputedStyle(document.body).color,
      };
    });

    await page.goto(
      `${BASE}/analysis/crazyhouse-xiangqi?moves=${encodeURIComponent(CRAZYHOUSE_MOVES)}`,
      { waitUntil: 'domcontentloaded' },
    );
    await board.waitFor({ timeout: 20_000 });
    await hideGrip();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1200);
    await board.screenshot({ path: files.crazyhouse });
    await page.locator('.drop-pocket.has-captures').first().screenshot({ path: files.hand });

    await page.goto(`${PROD}/three-kingdoms-banqi/game/${THREE_KINGDOMS_GAME}`, {
      waitUntil: 'domcontentloaded',
    });
    const tkb = page.locator('svg.banqi-board').first();
    await tkb.waitFor({ timeout: 30_000 });
    await hideGrip();
    await page.waitForTimeout(1500);
    await page
      .locator('.review-move-list__move')
      .nth(THREE_KINGDOMS_PLY - 1)
      .click();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1000);
    await tkb.screenshot({ path: files.tkb });

    for (const [key, game] of Object.entries(VARIANT_GAMES)) {
      await page.goto(`${PROD}/${game.path}`, { waitUntil: 'domcontentloaded' });
      const el = page.locator(`.review-stage ${game.board}`).first();
      await el.waitFor({ timeout: 30_000 });
      await hideGrip();
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page
        .locator('.review-move-list__move')
        .nth(game.ply - 1)
        .click();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(1000);
      await el.screenshot({ path: files[key] });
    }

    const fontsDir = resolve(here, '..', 'apps', 'web', 'public', 'fonts');
    const font = readdirSync(fontsDir).find((f) => /^roboto-latin.*\.woff2$/.test(f));
    if (!font) throw new Error(`no roboto-latin font in ${fontsDir}`);
    const out = outFile('variants', theme);
    const spec = {
      out,
      font: resolve(fontsDir, font),
      fontSize: 30,
      width: 1170,
      pad: 24,
      gap: 32,
      rowGap: 36,
      aboveGap: 8,
      labelGap: 14,
      background: parseRgb(colours.background),
      color: parseRgb(colours.color),
      rows: [
        {
          tiles: [
            { board: files.duck, label: 'Duck Xiangqi' },
            { board: files.crazyhouse, above: files.hand, label: 'Crazyhouse Xiangqi' },
            { board: files.jieqi, label: 'Jieqi' },
          ],
        },
        {
          tiles: [
            { board: files.banqi, label: 'Banqi' },
            { board: files.ffq, label: 'Fanfanqi' },
          ],
        },
        { matchPrevious: true, tiles: [{ board: files.tkb, label: 'Three Kingdoms Banqi' }] },
      ],
    };
    execFileSync('python3', ['-c', COMPOSE_STRIP_PY, JSON.stringify(spec)], { stdio: 'inherit' });
    const bytes = squeeze(out);
    console.log(`  ${out.replace(`${OUT_DIR}/`, '')} ${(bytes / 1024).toFixed(0)} KB`);
  },

  // A finished broadcast event on prod: the round's results down the side, the
  // event header and the round's boards with their results.
  async broadcast(page, theme) {
    await page.goto(`${PROD}/broadcast/xiangqi/${BROADCAST_TOUR}`, {
      waitUntil: 'domcontentloaded',
    });
    await page.locator('.xqb-board-grid .xqb-board-card').first().waitFor({ timeout: 30_000 });
    // The piece images arrive after the boards draw; a shot taken early shows
    // blank discs.
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    // The chat box is empty to a logged-out reader; hide it.
    await page.addStyleTag({ content: '.xqb-event-chat { display: none !important; }' });
    await page.mouse.move(1, 1);
    await page.waitForTimeout(1500);
    // Down to the second row of boards, which ends level with the round's list.
    const clip = await unionClip(page, ['.xqb-side-rail', '.xqb-event-header'], 8);
    const bottom = await page.evaluate(() => {
      const card = document.querySelectorAll('.xqb-board-grid .xqb-board-card')[7];
      return card.getBoundingClientRect().bottom + window.scrollY;
    });
    await shoot(page, 'broadcast', theme, { ...clip, height: bottom + 6 - clip.y });
  },

  // The broadcasts page on prod: the latest event and the ones before it.
  async broadcasts(page, theme) {
    await page.goto(`${PROD}/broadcast/xiangqi`, { waitUntil: 'domcontentloaded' });
    await page.locator('.xqb-tour-card').first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2000);
    const clip = await unionClip(page, ['.xqb-section-panel'], 8);
    await shoot(page, 'broadcasts', theme, { ...clip, height: Math.min(clip.height, 720) });
  },

  // A seed puzzle solved on the LOCAL pair (never prod: an attempt there
  // writes to the puzzle quality cohort).
  async puzzle(page, theme) {
    if (!isLocal(BASE)) throw new Error('refusing to solve a puzzle off a local pair');
    await page.goto(`${BASE}/puzzles/${LOCAL_PUZZLE.id}`, { waitUntil: 'domcontentloaded' });
    await page.locator('g.xq-live-hit[data-square]').first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const tap = async (square) => {
      const rect = page.locator(`g.xq-live-hit[data-square="${square}"] rect`).first();
      const box = await rect.boundingBox();
      if (!box) throw new Error(`no point ${square} on the puzzle board`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(350);
    };
    for (const [from, to] of LOCAL_PUZZLE.moves) {
      await tap(from);
      await tap(to);
      await page.waitForTimeout(1500); // the reply plays before the next move
    }
    await page.getByText('Success', { exact: false }).first().waitFor({ timeout: 15_000 });
    await page.mouse.move(5, 5);
    await page.waitForTimeout(800);
    await shoot(page, 'puzzle', theme, await unionClip(page, [PUZZLE_BOARD, PUZZLE_SIDE], 10));
  },

  // Find opponent with Rated chosen, signed in on the local pair.
  async rated(page, theme, context) {
    const { red } = await accounts();
    await signedIn(context, red);
    await page.goto(`${BASE}/?play=lobby&gameSpecId=xiangqi&rated=1`, {
      waitUntil: 'domcontentloaded',
    });
    const dialog = page.locator('.landing-setup-dialog--open').first();
    await dialog.waitFor({ timeout: 20_000 });
    const listed = await dialog
      .locator('.landing-variant-card[data-game-spec]')
      .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-game-spec')));
    const missing = PLAY_GRID.filter((id) => !listed.includes(id));
    if (missing.length) {
      throw new Error(
        `the Play dialog lacks ${missing.join(', ')}: start the pair with the build flags in PLAY_GRID's comment`,
      );
    }
    await dialog.getByText('3 + 2', { exact: true }).first().click();
    const rated = dialog.getByText('Rated', { exact: true }).first();
    await rated.click();
    await page.mouse.move(5, 5);
    // Only the dialog paints, on a transparent page: the figure supplies the
    // background (article-figure-bare), and the rounded corners stay clear.
    await page.addStyleTag({
      content: `html, body, .landing-setup-overlay { background: transparent !important; }
        .landing-setup-overlay::before, .landing-setup-overlay::after { display: none !important; }
        body * { visibility: hidden !important; }
        .landing-setup-dialog--open, .landing-setup-dialog--open * { visibility: visible !important; }
        .landing-setup-dialog--open { box-shadow: none !important; }`,
    });
    await page.waitForTimeout(500);
    await shootBare(page, dialog, 'rated', theme);
  },

  // The rating graph on a profile, from rated games seeded into the LOCAL db.
  async 'rating-graph'(page, theme, context) {
    const { red, black } = await accounts();
    await seedRatedHistory(red, black);
    await signedIn(context, red);
    await page.goto(`${BASE}/@/${red.user.handle}`, { waitUntil: 'domcontentloaded' });
    const graph = page.locator(RATING_GRAPH).first();
    await graph.waitFor({ timeout: 20_000 });
    await graph.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    await shoot(page, 'rating-graph', theme, await unionClip(page, RATING_AREA, 10));
  },

  // Correspondence on the LOCAL pair: the list of games waiting on you, three
  // variants against three opponents, Red in some and Black in others.
  async correspondence(page, theme, context) {
    const viewer = await signInAccount(CORR_VIEWER);
    await ensureViewerGames(viewer, page.context().browser());
    await signedIn(context, viewer);
    await page.goto(`${BASE}/correspondence`, { waitUntil: 'domcontentloaded' });
    await page.locator(CORR_LIST).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    // The first section is "Your move"; crop it to the width its cards use.
    const list = await unionClip(page, [CORR_LIST], 10);
    const cardsRight = await page.evaluate((sel) => {
      const cards = document.querySelector(sel)?.querySelectorAll('.current-game-card') ?? [];
      return Math.max(0, ...[...cards].map((card) => card.getBoundingClientRect().right + scrollX));
    }, CORR_LIST);
    if (cardsRight > 0) list.width = Math.min(list.width, cardsRight + 10 - list.x);
    await shoot(page, 'correspondence', theme, list);
  },

  // A correspondence game's days-per-move clock, between the two older test
  // accounts.
  async 'correspondence-clock'(page, theme, context) {
    const { red, black } = await accounts();
    await ensureCorrespondenceGames(red, black, page.context().browser());
    await signedIn(context, red);
    const games = await send(BASE, 'GET', '/api/correspondence/games', undefined, red.cookie);
    // The game with the most moves played, so its move list is not empty.
    const game = [...(games.json?.games ?? [])].sort((a, b) => b.moveNumber - a.moveNumber)[0];
    const href = game.url;
    await page.goto(`${BASE}${href}`, { waitUntil: 'domcontentloaded' });
    await page.locator(CORR_CLOCK).first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await shoot(page, 'correspondence-clock', theme, await unionClip(page, CORR_CLOCK_AREA, 10));
  },
};

async function main() {
  const names = ONLY.length ? ONLY : Object.keys(SHOTS);
  const unknown = names.filter((n) => !SHOTS[n]);
  if (unknown.length) throw new Error(`unknown shot(s): ${unknown.join(', ')}`);
  console.log(`local ${BASE}, prod ${PROD} (read-only)`);

  const browser = await launchChromium();
  try {
    for (const name of names) {
      for (const theme of ['light', 'dark']) {
        const { deviceScaleFactor = 1, ...viewport } = VIEWPORTS[name] ?? {
          width: 1280,
          height: 900,
        };
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor,
          colorScheme: theme,
        });
        await context.addInitScript((t) => {
          try {
            localStorage.setItem('mistboard.siteTheme', t);
          } catch {}
        }, theme);
        const page = await context.newPage();
        console.log(`${name} (${theme})`);
        try {
          await SHOTS[name](page, theme, context);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(String(err?.stack ?? err));
  process.exit(1);
});
