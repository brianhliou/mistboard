// Headless engine smoke: proves every in-browser analysis backend actually RUNS
// end-to-end against prod, not just that their assets serve. This is the check
// that would have caught the 2026-07-06 prod outage (five stacked
// serving/isolation bugs, all hidden behind green deploys because nothing
// exercised a real search).
//
// Backends (see apps/web/src/review/engine/):
//   fsf   - Fairy-Stockfish pthread wasm on /analysis/fortress-xiangqi and
//           /analysis/atomic-xiangqi (needs COOP/COEP cross-origin isolation +
//           SharedArrayBuffer). ceval.ts.
//           The atomic board is gated on BEHAVIOUR: the vendored build is
//           patched for atomic's rules, and a stock build loads the same .ini
//           without complaint and plays a different game.
//   pikafish - patched Pikafish pthread wasm on /analysis/xiangqi with its
//           CC0 NNUE net (about 11 MB) (pikafish-ceval.ts). Gated on the net's versioned URL
//           serving AND on the engine naming itself and reading a dead-drawn
//           endgame near 0.0: Pikafish refuses to search without a net, so a
//           panel that answers at all proves the net loaded.
//   misty - Misty single-threaded wasm on /analysis/jungle,
//           /analysis/jungle-flip, plus MistyBanqi on a finished banqi game's
//           review page. --banqi-room selects an explicitly seeded fixture for
//           a local gate; otherwise discover from /api/watch?channel=banqi.
//           Note: the review document carries COEP, so the dedicated worker
//           script must itself be served with a compatible COEP header or
//           Chrome blocks the load (net::ERR_BLOCKED_BY_RESPONSE) - the exact
//           class that broke FSF on 2026-07-06. A header preflight asserts
//           this before the browser run so the failure names the real cause.
//   pika  - PikaJieQi pthread wasm on /analysis/jieqi?engine=pikajieqi, the
//           jieqi fallback. This exercises the redacted Jieqi FEN, persistent
//           UCI worker, and streaming MultiPV.
//   abjchess - AB-JChess pthread wasm on /analysis/jieqi, the default jieqi
//           backend since 2026-11-27 (#800).
//
// Each check: load the page, mount the board/panel, toggle the engine on, and
// wait for a real eval + at least one PV line. Fails on engine console errors.
//
// Usage: node scripts/prod-ceval-smoke.mjs [--backend fsf|pikafish|misty|pika|abjchess|all]
//        [--base <url>] [--banqi-room <finished-room-id>]
// Defaults to prod + all backends; point MISTBOARD_WEB_URL at a local build to
// smoke locally. MISTBOARD_CEVAL_SMOKE_BACKEND is the env equivalent.
import { readFileSync } from 'node:fs';

import { launchChromium } from './lib/launch-browser.mjs';

const options = parseArgs(process.argv.slice(2));
const baseUrl = normalizeBaseUrl(
  options.baseUrl ?? process.env.MISTBOARD_WEB_URL ?? 'https://mistboard.com',
);
const timeoutMs = Number(process.env.MISTBOARD_CEVAL_SMOKE_TIMEOUT_MS ?? 45000);
const moves = process.env.MISTBOARD_CEVAL_SMOKE_MOVES ?? 'b3e3,h8e8,b1c3';
const backend = options.backend;

const browserArgs = [];
if (baseUrl.startsWith('http://') && !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::|$)/.test(baseUrl)) {
  // Docker-based local smoke reaches the host through a LAN/bridge address.
  // Treat only that explicitly supplied origin as secure so COOP/COEP can
  // create the same cross-origin-isolated environment as production HTTPS.
  browserArgs.push(`--unsafely-treat-insecure-origin-as-secure=${baseUrl}`);
}
const browser = await launchChromium({ args: browserArgs });
const failures = [];
try {
  if (backend === 'fsf' || backend === 'all') {
    await runCheck('fsf', () => checkFsf(browser));
  }
  if (backend === 'pikafish' || backend === 'all') {
    await runCheck('pikafish', () => checkPikafish(browser));
  }
  if (backend === 'misty' || backend === 'all') {
    await runCheck('misty', () => checkMisty(browser));
  }
  if (backend === 'pika' || backend === 'all') {
    await runCheck('pika', () => checkPika(browser));
  }
  if (backend === 'abjchess' || backend === 'all') {
    await runCheck('abjchess', () => checkAbjchess(browser));
  }
} finally {
  await browser.close();
}
if (failures.length > 0) process.exitCode = 1;

async function runCheck(name, fn) {
  try {
    const result = await fn();
    console.log(JSON.stringify({ ok: true, check: name, baseUrl, ...result }));
  } catch (err) {
    failures.push(name);
    console.error(
      JSON.stringify({ ok: false, check: name, baseUrl, error: err?.message ?? String(err) }),
    );
  }
}

// ── Fairy-Stockfish on the standalone analysis board ────────────────────────
async function checkFsf(browser) {
  const fortressXiangqi = await checkFsfAnalysisSurface(browser, {
    slug: 'fortress-xiangqi',
    boardSelector: '.fortress-xiangqi-live-board svg',
  });
  const atomicXiangqi = await checkAtomicXiangqiPatched(browser);
  return { surfaces: { fortressXiangqi, atomicXiangqi } };
}

// ── Pikafish on the standalone xiangqi analysis board ───────────────────────
async function checkPikafish(browser) {
  const netUrl = await assertPikafishAssetHeaders();
  // The pasted move list: the board reconstructs it, the engine searches it,
  // and the best-move arrow proves the PV came back in the board's a1-i10
  // coordinates (the backend shifts ranks both ways; a bad shift draws an
  // arrow from an empty point, or none).
  const xiangqi = await checkFsfAnalysisSurface(browser, {
    slug: 'xiangqi',
    query: `?moves=${encodeURIComponent(moves)}`,
    boardSelector: '.xiangqi-live-board svg',
  });
  const nnue = await checkPikafishNetLoaded(browser);
  return { netUrl, xiangqi, nnue };
}

/**
 * Assert the browser engine plays ATOMIC xiangqi, not xiangqi with an .ini it
 * half-understood.
 *
 * The vendored Fairy-Stockfish is built with fairy-stockfish-atomic-xiangqi.patch
 * (the bot's patch); stock Fairy-Stockfish ignores the four options it adds and
 * loads the variant anyway, so an asset-level check cannot tell the two apart.
 * The probe is the blast gate railpack runs on the native binary: a red chariot
 * on the advisor file with nothing between it and the black advisor. Under the
 * patch, taking the advisor blows up the general beside it, mate in one; a
 * build that half-loaded the stanza reads it as a quiet position.
 */
async function checkAtomicXiangqiPatched(browser) {
  const probeFen = '3ak4/9/9/9/9/9/9/3R5/9/4K4 w - - 0 1';
  const url = `${baseUrl}/analysis/atomic-xiangqi?fen=${encodeURIComponent(probeFen)}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);
    await page
      .locator('.xiangqi-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    const panel = await readPanel(page);
    if (panel.eval !== '#1') {
      throw new Error(
        `atomic xiangqi analysis reads ${JSON.stringify(panel.eval)} where the chariot takes the advisor and ` +
          'blows up the general (#1): the browser engine is not the patched build, or atomic-xiangqi.ini ' +
          'did not load (apps/web/public/engine/fairy-stockfish/README.md).',
      );
    }
    assertNoFatalErrors(errors);
    return { url, eval: panel.eval, lines: panel.lines };
  } finally {
    await page.close();
  }
}

/**
 * Assert the xiangqi analysis board is Pikafish on its net, not a fallback.
 *
 * Pikafish has no classical evaluation: a missing or mismatched net terminates
 * the engine, so a panel that names Pikafish and answers with a number has
 * loaded the net. The number is still checked, on the same dead-drawn basic
 * endgame the FSF gate used (a red soldier stranded on the last rank plus an
 * elephant). Measured on the CC0 wasm (2026-11-09, local pair, two runs):
 * -0.1, so the 0.8 bound keeps its margin.
 */
async function checkPikafishNetLoaded(browser) {
  const probeFen = '5P3/9/3k5/9/9/2B6/9/9/9/4K4 w - - 17 17';
  const maxAbsEval = 0.8;
  const url = `${baseUrl}/analysis/xiangqi?fen=${encodeURIComponent(probeFen)}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);
    await page
      .locator('.xiangqi-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    const panel = await readPanel(page);
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel__name')?.textContent ?? '').includes('Pikafish'),
    );
    if (!engineNamed) throw new Error('engine panel did not name Pikafish on /analysis/xiangqi');
    const score = Number.parseFloat(String(panel.eval ?? '').replace(/[^\d.+-]/g, ''));
    if (!Number.isFinite(score)) {
      throw new Error(
        `could not read an evaluation from the panel (got ${JSON.stringify(panel.eval)})`,
      );
    }
    if (Math.abs(score) > maxAbsEval) {
      throw new Error(
        `Pikafish reads ${panel.eval} on a dead-drawn endgame; expected |eval| <= ${maxAbsEval}. ` +
          'Check that the served CC0 network matches net.json and the engine commit ' +
          '(apps/web/public/engine/pikafish/README.md).',
      );
    }
    assertNoFatalErrors(errors);
    return { url, eval: panel.eval };
  } finally {
    await page.close();
  }
}

async function checkFsfAnalysisSurface(browser, { slug, query = '', boardSelector }) {
  const url = `${baseUrl}/analysis/${slug}${query}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);
    if (!isolated) {
      throw new Error(
        'page is not cross-origin isolated: COOP/COEP missing, so SharedArrayBuffer (and the WASM engine) is unavailable',
      );
    }

    // The board must reconstruct from the pasted move list.
    await page.locator(boardSelector).first().waitFor({ state: 'attached', timeout: timeoutMs });

    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveArrow(page);
    const result = await readPanel(page);
    assertNoFatalErrors(errors);
    return { url, ...result };
  } finally {
    await page.close();
  }
}

// ── MistyBanqi wasm on a finished banqi game's review page ──────────────────
async function checkMisty(browser) {
  // Preflight: the review document is served with COEP, so the dedicated
  // worker script must carry a compatible COEP of its own or Chrome refuses to
  // start it. Assert the served headers first so a regression fails with the
  // real cause instead of an opaque "worker error".
  await assertMistyAssetHeaders('misty-banqi', 'banqi_wasm');
  await assertMistyAssetHeaders('misty-jungle', 'jungle_wasm');
  await assertMistyAssetHeaders('misty-jungle-flip', 'jungle_flip_wasm');
  await assertMistyAssetHeaders('misty-ffq-banqi', 'ffq_banqi_wasm');
  await assertMistyAssetHeaders('misty-three-kingdoms-banqi', 'three_kingdoms_banqi_wasm');

  const jungle = await checkMistyJungle(browser);
  const jungleFlip = await checkMistyJungleFlip(browser);
  const banqi = await checkMistyBanqiAnalysis(browser);
  const banqiGame = await checkMistyBanqiGame(browser);
  return { surfaces: { jungle, jungleFlip, banqi, banqiGame } };
}

async function checkMistyJungle(browser) {
  const url = `${baseUrl}/analysis/jungle`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    await page
      .locator('.jungle-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveArrow(page);
    const result = await readPanel(page);
    const continuous = await exerciseContinuousAnalysis(page, 8);
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel')?.textContent ?? '').includes('MistyJungle'),
    );
    if (!engineNamed) throw new Error('engine panel did not name MistyJungle');
    assertNoFatalErrors(errors);
    return { url, engine: 'MistyJungle', ...result, continuous };
  } finally {
    await page.close();
  }
}

async function checkMistyJungleFlip(browser) {
  const url = `${baseUrl}/analysis/jungle-flip`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    await page
      .locator('.jungle-flip-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveIndicator(page);
    const result = await readPanel(page);
    const continuous = await exerciseContinuousAnalysis(page, 3);
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel')?.textContent ?? '').includes('MistyJungleFlip'),
    );
    if (!engineNamed) throw new Error('engine panel did not name MistyJungleFlip');
    assertNoFatalErrors(errors);
    return { url, engine: 'MistyJungleFlip', ...result, continuous };
  } finally {
    await page.close();
  }
}

async function checkMistyBanqiAnalysis(browser) {
  const url = `${baseUrl}/analysis/banqi`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    await page
      .locator('.banqi-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveIndicator(page);
    const result = await readPanel(page);
    const continuous = await exerciseContinuousAnalysis(page, 2);
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel')?.textContent ?? '').includes('MistyBanqi'),
    );
    if (!engineNamed) throw new Error('engine panel did not name MistyBanqi');
    assertNoFatalErrors(errors);
    return { url, engine: 'MistyBanqi', ...result, continuous };
  } finally {
    await page.close();
  }
}

async function checkMistyBanqiGame(browser) {
  const roomId = options.banqiRoomId ?? (await discoverFinishedBanqiGame());
  if (!roomId) {
    // Watch feed had no finished banqi game to open (feed drained). The asset
    // preflight above already passed; report the degraded mode loudly instead
    // of failing a deploy on missing content.
    return { mode: 'assets-only', reason: 'no finished banqi game in /api/watch?channel=banqi' };
  }

  const url = `${baseUrl}/banqi/game/${encodeURIComponent(roomId)}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    await page.locator('.engine-panel').waitFor({ state: 'attached', timeout: timeoutMs });

    await toggleEngineOn(page);
    const finalState = await waitForEvalOrGameOver(page);
    // A rules-terminal final position has no root move to search. The review
    // panel must say so instead of sending Misty's single-shot engine into a
    // non-returning search. Step back to prove the same enabled panel resumes.
    if (finalState === 'game-over') {
      await page.keyboard.press('ArrowLeft');
      await waitForEvalAndLines(page);
    }
    await waitForBestMoveIndicator(page);
    const result = await readPanel(page);

    // Prove the Misty backend answered, not FSF: the panel names its engine.
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel')?.textContent ?? '').includes('MistyBanqi'),
    );
    if (!engineNamed) throw new Error('engine panel did not name MistyBanqi');
    assertNoFatalErrors(errors);
    return { url, engine: 'MistyBanqi', ...result };
  } finally {
    await page.close();
  }
}

async function discoverFinishedBanqiGame() {
  const feedUrl = `${baseUrl}/api/watch?channel=banqi`;
  const response = await fetch(feedUrl);
  if (!response.ok) {
    // The in-memory local server has no persistence-backed watch feed. Let its
    // browser smoke continue in assets-only Banqi mode, while HTTPS staging and
    // production still fail closed on an unavailable feed.
    if (baseUrl.startsWith('http://') && response.status === 503) return null;
    throw new Error(`${feedUrl} returned HTTP ${response.status}`);
  }
  const feed = await response.json();
  const game = (feed.unlocked ?? []).find((entry) => typeof entry.roomId === 'string');
  return game?.roomId ?? null;
}

// ── PikaJieQi wasm on the standalone Jieqi analysis board ──────────
async function checkPika(browser) {
  await assertPikaAssetHeaders();

  const url = `${baseUrl}/analysis/jieqi?engine=pikajieqi`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);

    const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);
    if (!isolated) {
      throw new Error(
        'Jieqi analysis page is not cross-origin isolated, so PikaJieQi pthread wasm is unavailable',
      );
    }

    await page
      .locator('.jieqi-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveArrow(page);
    const result = await readPanel(page);
    const engineNamed = await page.evaluate(() =>
      (document.querySelector('.engine-panel')?.textContent ?? '').includes('PikaJieQi'),
    );
    if (!engineNamed) throw new Error('engine panel did not name PikaJieQi');
    assertNoFatalErrors(errors);
    return { url, engine: 'PikaJieQi', ...result };
  } finally {
    await page.close();
  }
}

// ── AB-JChess wasm on the Jieqi analysis board (#800) ───────
// ?engine=abjchess forces it on even in a build that switched it off. Proves
// the engine itself answered rather than the PikaJieQi fallback: the panel
// names it and shows a single line.
async function checkAbjchess(browser) {
  await assertAbjchessAssetHeaders();

  const url = `${baseUrl}/analysis/jieqi?engine=abjchess`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const errors = collectErrors(page);
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    if (!response?.ok())
      throw new Error(`${url} returned HTTP ${response?.status() ?? 'no response'}`);
    const isolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);
    if (!isolated) {
      throw new Error(
        'Jieqi analysis page is not cross-origin isolated, so AB-JChess pthread wasm is unavailable',
      );
    }
    await page
      .locator('.jieqi-live-board svg')
      .first()
      .waitFor({ state: 'attached', timeout: timeoutMs });
    await toggleEngineOn(page);
    await waitForEvalAndLines(page);
    await waitForBestMoveArrow(page);
    const result = await readPanel(page);
    const name = await page.evaluate(
      // The name alone: the header also says what it evaluates with ("· NNUE 580 KB").
      () =>
        (
          document.querySelector('.engine-panel__name-text') ??
          document.querySelector('.engine-panel__name')
        )?.textContent?.trim() ?? '',
    );
    if (name !== 'AB-JChess') {
      throw new Error(`engine panel names ${name || 'nothing'}, expected AB-JChess (fell back?)`);
    }
    if (result.lines !== 1) throw new Error(`AB-JChess showed ${result.lines} lines, expected 1`);
    assertNoFatalErrors(errors);
    return { url, engine: 'AB-JChess', ...result };
  } finally {
    await page.close();
  }
}

function abjchessAssetVersion() {
  const source = readFileSync(
    new URL('../apps/web/src/engine-credits.ts', import.meta.url),
    'utf8',
  );
  const match = source.match(/ABJCHESS_ENGINE_ASSET_VERSION = '([^']+)'/);
  if (!match) throw new Error('ABJCHESS_ENGINE_ASSET_VERSION not found in engine-credits.ts');
  return match[1];
}

async function assertAbjchessAssetHeaders() {
  const v = encodeURIComponent(abjchessAssetVersion());
  const workerUrl = `${baseUrl}/engine/ab-jchess/worker.js?v=${v}`;
  const worker = await fetch(workerUrl);
  if (!worker.ok) throw new Error(`${workerUrl} returned HTTP ${worker.status}`);
  const workerType = worker.headers.get('content-type') ?? '';
  if (!/javascript/.test(workerType)) {
    throw new Error(`${workerUrl} content-type is ${workerType || 'missing'}, expected javascript`);
  }
  const coep = worker.headers.get('cross-origin-embedder-policy');
  if (coep !== 'require-corp' && coep !== 'credentialless') {
    throw new Error(
      `${workerUrl} is served without a compatible Cross-Origin-Embedder-Policy (got ${coep ?? 'none'})`,
    );
  }
  const wasmUrl = `${baseUrl}/engine/ab-jchess/abjchess.wasm?v=${v}`;
  const wasm = await fetch(wasmUrl, { method: 'HEAD' });
  if (!wasm.ok) throw new Error(`${wasmUrl} returned HTTP ${wasm.status}`);
  const wasmType = wasm.headers.get('content-type') ?? '';
  if (!wasmType.includes('application/wasm')) {
    throw new Error(
      `${wasmUrl} content-type is ${wasmType || 'missing'}, expected application/wasm`,
    );
  }
  const netUrl = `${baseUrl}/engine/ab-jchess/abjchess-20261030.nnue?v=${v}`;
  const net = await fetch(netUrl, { method: 'HEAD' });
  if (!net.ok) throw new Error(`${netUrl} returned HTTP ${net.status}`);
}

// Preflight the exact versioned URLs the client fetches (?v= from
// MISTY_ASSET_VERSION in misty-ceval.ts, read from source so it always matches
// the deployed revision). The bare path is a DIFFERENT edge-cache key and can
// hold a stale header-less copy long after a fix deploys, which is exactly the
// false signal this smoke exists to prevent: worker script must be JS with a
// COEP the isolated review document accepts; the wasm must serve as
// application/wasm.
// The vendored net's filename and the engine asset generation both live in
// ceval.ts; read them from source so a rename or a cache-bust cannot leave this
// gate probing a URL that no longer exists and passing on the 404 check alone.
function fsfSource() {
  return readFileSync(new URL('../apps/web/src/review/engine/ceval.ts', import.meta.url), 'utf8');
}

function fsfAssetVersion() {
  const match = fsfSource().match(/ENGINE_ASSET_VERSION = '([^']+)'/);
  if (!match) throw new Error('ENGINE_ASSET_VERSION not found in ceval.ts');
  return match[1];
}

function pikafishSource() {
  return readFileSync(
    new URL('../apps/web/src/review/engine/pikafish-ceval.ts', import.meta.url),
    'utf8',
  );
}

function pikafishAssetVersion() {
  const match = pikafishSource().match(/PIKAFISH_ASSET_VERSION = '([^']+)'/);
  if (!match) throw new Error('PIKAFISH_ASSET_VERSION not found in pikafish-ceval.ts');
  return match[1];
}

function pikafishNnueNet() {
  const match = pikafishSource().match(/PIKAFISH_NNUE_NET = '([^']+)'/);
  if (!match) throw new Error('PIKAFISH_NNUE_NET not found in pikafish-ceval.ts');
  return match[1];
}

// The Pikafish worker, wasm and net at the exact versioned URLs the client
// fetches. The net is the one that can silently go missing: it is not tracked
// in git and is fetched into public/ at build time (scripts/fetch-pikafish-net.mjs, public CC0 source),
// so a build that skipped that step ships a 404 the engine cannot recover from.
async function assertPikafishAssetHeaders() {
  const v = encodeURIComponent(pikafishAssetVersion());
  const workerUrl = `${baseUrl}/engine/pikafish/worker.js?v=${v}`;
  const worker = await fetch(workerUrl);
  if (!worker.ok) throw new Error(`${workerUrl} returned HTTP ${worker.status}`);
  const workerType = worker.headers.get('content-type') ?? '';
  if (!/javascript/.test(workerType)) {
    throw new Error(`${workerUrl} content-type is ${workerType || 'missing'}, expected javascript`);
  }
  const coep = worker.headers.get('cross-origin-embedder-policy');
  if (coep !== 'require-corp' && coep !== 'credentialless') {
    throw new Error(
      `${workerUrl} is served without a compatible Cross-Origin-Embedder-Policy (got ${coep ?? 'none'})`,
    );
  }
  const wasmUrl = `${baseUrl}/engine/pikafish/pikafish.wasm?v=${v}`;
  const wasm = await fetch(wasmUrl, { method: 'HEAD' });
  if (!wasm.ok) throw new Error(`${wasmUrl} returned HTTP ${wasm.status}`);
  const wasmType = wasm.headers.get('content-type') ?? '';
  if (!wasmType.includes('application/wasm')) {
    throw new Error(
      `${wasmUrl} content-type is ${wasmType || 'missing'}, expected application/wasm`,
    );
  }
  const netUrl = `${baseUrl}/engine/pikafish/${pikafishNnueNet()}?v=${v}`;
  const net = await fetch(netUrl, { method: 'HEAD' });
  if (!net.ok) {
    throw new Error(
      `${netUrl} returned HTTP ${net.status}: the Pikafish net is not being served, so ` +
        'every xiangqi analysis board fails to start (scripts/fetch-pikafish-net.mjs did not run at build?)',
    );
  }
  const length = Number(net.headers.get('content-length') ?? 0);
  const pin = JSON.parse(
    readFileSync(new URL('../apps/web/public/engine/pikafish/net.json', import.meta.url), 'utf8'),
  );
  if (length > 0 && length !== pin.bytes) {
    throw new Error(`${netUrl} is ${length} bytes; expected ${pin.bytes} for the CC0 net`);
  }
  return netUrl;
}

function mistyAssetVersion() {
  const source = readFileSync(
    new URL('../apps/web/src/review/engine/misty-ceval.ts', import.meta.url),
    'utf8',
  );
  const match = source.match(/MISTY_ASSET_VERSION = '([^']+)'/);
  if (!match) throw new Error('MISTY_ASSET_VERSION not found in misty-ceval.ts');
  return match[1];
}

async function assertMistyAssetHeaders(packageName, moduleName) {
  const v = encodeURIComponent(mistyAssetVersion());
  const workerUrl = `${baseUrl}/engine/${packageName}/worker.js?v=${v}`;
  const worker = await fetch(workerUrl);
  if (!worker.ok) throw new Error(`${workerUrl} returned HTTP ${worker.status}`);
  const workerType = worker.headers.get('content-type') ?? '';
  if (!/javascript/.test(workerType)) {
    throw new Error(`${workerUrl} content-type is ${workerType || 'missing'}, expected javascript`);
  }
  const coep = worker.headers.get('cross-origin-embedder-policy');
  if (coep !== 'require-corp' && coep !== 'credentialless') {
    throw new Error(
      `${workerUrl} is served without a compatible Cross-Origin-Embedder-Policy (got ${coep ?? 'none'}); ` +
        'the COEP review document blocks the worker load (net::ERR_BLOCKED_BY_RESPONSE). ' +
        'Serve /engine/misty-*/ assets with COEP like the /engine/fairy-stockfish/ branch in apps/server/src/server-http.ts.',
    );
  }

  const wasmUrl = `${baseUrl}/engine/${packageName}/${moduleName}_bg.wasm?v=${v}`;
  const wasm = await fetch(wasmUrl, { method: 'HEAD' });
  if (!wasm.ok) throw new Error(`${wasmUrl} returned HTTP ${wasm.status}`);
  const wasmType = wasm.headers.get('content-type') ?? '';
  if (!wasmType.includes('application/wasm')) {
    throw new Error(
      `${wasmUrl} content-type is ${wasmType || 'missing'}, expected application/wasm`,
    );
  }
}

function pikaAssetVersion() {
  const source = readFileSync(
    new URL('../apps/web/src/review/engine/pikajieqi-ceval.ts', import.meta.url),
    'utf8',
  );
  const match = source.match(/ENGINE_ASSET_VERSION = '([^']+)'/);
  if (!match) throw new Error('ENGINE_ASSET_VERSION not found in pikajieqi-ceval.ts');
  return match[1];
}

async function assertPikaAssetHeaders() {
  const v = encodeURIComponent(pikaAssetVersion());
  const workerUrl = `${baseUrl}/engine/pikafish-jieqi/worker.js?v=${v}`;
  const worker = await fetch(workerUrl);
  if (!worker.ok) throw new Error(`${workerUrl} returned HTTP ${worker.status}`);
  const workerType = worker.headers.get('content-type') ?? '';
  if (!/javascript/.test(workerType)) {
    throw new Error(`${workerUrl} content-type is ${workerType || 'missing'}, expected javascript`);
  }
  const coep = worker.headers.get('cross-origin-embedder-policy');
  if (coep !== 'require-corp' && coep !== 'credentialless') {
    throw new Error(
      `${workerUrl} is served without a compatible Cross-Origin-Embedder-Policy (got ${coep ?? 'none'})`,
    );
  }

  const wasmUrl = `${baseUrl}/engine/pikafish-jieqi/pikajieqi.wasm?v=${v}`;
  const wasm = await fetch(wasmUrl, { method: 'HEAD' });
  if (!wasm.ok) throw new Error(`${wasmUrl} returned HTTP ${wasm.status}`);
  const wasmType = wasm.headers.get('content-type') ?? '';
  if (!wasmType.includes('application/wasm')) {
    throw new Error(
      `${wasmUrl} content-type is ${wasmType || 'missing'}, expected application/wasm`,
    );
  }
}

// ── shared page steps ────────────────────────────────────────────────────────
function collectErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('requestfailed', (request) => {
    errors.push(`${request.url()} ${request.failure()?.errorText ?? 'request failed'}`);
  });
  return errors;
}

// Toggle the engine on. Programmatic click fires the handler synchronously and
// sets aria-checked, so we can assert the switch actually engaged. The panel head
// is a lichess-style switch (button.engine-panel__switch, role=switch) with no
// text label since 2026-07-16 — select by class, not by "Engine" text.
async function toggleEngineOn(page) {
  const engaged = await page.evaluate(() => {
    const button = document.querySelector('button.engine-panel__switch');
    if (!button) return { ok: false, reason: 'engine toggle button not found' };
    if (button.disabled)
      return { ok: false, reason: 'engine toggle is disabled (engine reported unsupported)' };
    button.click();
    return { ok: button.getAttribute('aria-checked') === 'true', reason: 'toggle did not engage' };
  });
  if (!engaged.ok) throw new Error(engaged.reason);
}

// The engine must return a real eval and at least one principal variation.
async function waitForEvalAndLines(page) {
  await page.waitForFunction(
    () => {
      const panel = document.querySelector('.engine-panel');
      const evalText = panel?.querySelector('.engine-panel__eval')?.textContent?.trim();
      const lineCount = panel?.querySelectorAll('.engine-panel__line').length ?? 0;
      return Boolean(evalText) && lineCount >= 1;
    },
    { timeout: timeoutMs },
  );
}

async function waitForBestMoveArrow(page) {
  await page.locator('.xq-arrow--pv1').first().waitFor({ state: 'attached', timeout: timeoutMs });
}

async function waitForBestMoveIndicator(page) {
  await page
    .locator('.xq-arrow--pv1, .engine-marker--pv1')
    .first()
    .waitFor({ state: 'attached', timeout: timeoutMs });
}

async function exerciseContinuousAnalysis(page, minDepth) {
  await page.locator('.engine-panel__gear').click();
  // The search time slider's last stop is unlimited (#1285).
  const row = page.locator('.engine-panel__setting[data-engine-setting="searchTime"]');
  const slider = row.locator('input[type="range"]');
  await slider.evaluate((input) => {
    input.value = input.max;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(
    (requiredDepth) => {
      const status = document.querySelector('.engine-panel__sub')?.textContent ?? '';
      const depth = Number(/\bDepth\s+(\d+)/.exec(status)?.[1] ?? 0);
      return status.includes('analyzing') && depth >= requiredDepth;
    },
    minDepth,
    { timeout: timeoutMs },
  );
  await waitForEvalAndLines(page);
  const result = await readPanel(page);
  await page.locator('button.engine-panel__switch').click();
  await page.waitForFunction(
    () =>
      document.querySelector('button.engine-panel__switch')?.getAttribute('aria-checked') ===
      'false',
    { timeout: timeoutMs },
  );
  return { ...result, stopped: true };
}

async function waitForEvalOrGameOver(page) {
  return page
    .waitForFunction(
      () => {
        const panel = document.querySelector('.engine-panel');
        const status = panel?.querySelector('.engine-panel__sub')?.textContent?.trim();
        if (status === 'Game over') return 'game-over';
        const evalText = panel?.querySelector('.engine-panel__eval')?.textContent?.trim();
        const lineCount = panel?.querySelectorAll('.engine-panel__line').length ?? 0;
        return evalText && lineCount >= 1 ? 'evaluated' : false;
      },
      { timeout: timeoutMs },
    )
    .then((handle) => handle.jsonValue());
}

function readPanel(page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.engine-panel');
    return {
      eval: panel?.querySelector('.engine-panel__eval')?.textContent?.trim() ?? null,
      lines: panel?.querySelectorAll('.engine-panel__line').length ?? 0,
      meta: panel?.querySelector('.engine-panel__sub')?.textContent?.trim() ?? null,
      arrows: document.querySelectorAll('.xq-arrow--pv1').length,
      markers: document.querySelectorAll('.engine-marker--pv1').length,
    };
  });
}

function assertNoFatalErrors(errors) {
  const fatal = errors.filter((message) =>
    /pthread|SharedArrayBuffer|ceval|engine global missing|failed to load engine|misty|pikajieqi|pikafish|ab-?jchess|ERR_BLOCKED_BY_RESPONSE|Engine unavailable/i.test(
      message,
    ),
  );
  if (fatal.length > 0) throw new Error(`engine console errors: ${fatal.join(' | ')}`);
}

function parseArgs(args) {
  const parsed = {
    backend: process.env.MISTBOARD_CEVAL_SMOKE_BACKEND ?? 'all',
    baseUrl: null,
    banqiRoomId: null,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--backend') {
      parsed.backend = args[++index];
    } else if (arg === '--base') {
      parsed.baseUrl = args[++index];
    } else if (arg === '--banqi-room') {
      parsed.banqiRoomId = args[++index];
      if (!parsed.banqiRoomId || parsed.banqiRoomId.startsWith('--')) {
        throw new Error('--banqi-room requires a room id');
      }
    } else {
      throw new Error(
        `unknown argument: ${arg} (usage: [--backend fsf|pikafish|misty|pika|abjchess|all] [--base <url>] [--banqi-room <finished-room-id>])`,
      );
    }
  }
  if (
    parsed.backend !== 'fsf' &&
    parsed.backend !== 'pikafish' &&
    parsed.backend !== 'misty' &&
    parsed.backend !== 'pika' &&
    parsed.backend !== 'abjchess' &&
    parsed.backend !== 'all'
  ) {
    throw new Error(
      `--backend must be fsf, pikafish, misty, pika, abjchess, or all (got ${parsed.backend ?? 'nothing'})`,
    );
  }
  if (parsed.baseUrl !== null && !parsed.baseUrl) throw new Error('--base requires a value');
  return parsed;
}

function normalizeBaseUrl(value) {
  return value.replace(/\/+$/, '');
}
