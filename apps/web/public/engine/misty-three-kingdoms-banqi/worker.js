// MistyThreeKingdomsBanqi client-engine worker. Runs the vendored wasm-bindgen build
// off the main thread; single-threaded wasm, so no cross-origin isolation is needed.
//
// The main thread (misty-ceval.ts) posts the versioned asset URLs in `init`, so
// cache-busting lives there. The engine reads only the public engine FEN (covered
// tiles as X, the covered pool as public counts). Three Kingdoms banqi's
// no-progress clock is part of the FEN, so `noProgressLimit` is ignored. The search
// reports one line; `multipv` is accepted and ignored.
// Message protocol (the misty-banqi worker's):
//   → { type: 'init', jsUrl, wasmUrl, netUrl? } ← { type: 'ready' } | { type: 'error', error }
//   → { type: 'analyze', id, fen, nodes, multipv } ← { type: 'result', id, json }
//   → { type: 'step', id, sessionId, fen?, nodes, multipv } ← { type: 'result', id, json }
//   → { type: 'cancel', sessionId }
// A step re-searches with twice the previous budget (the first with `nodes`); its
// JSON says `"done":true` once more budget would not change the answer.
//
// `netUrl` (optional) names a TKNN network file: the worker fetches it and hands its
// bytes to the engine, which then evaluates with the net instead of the classical
// evaluation. No caller passes one yet; with none, the search is classical.
let mod = null;
let readyPromise = null;
const sessions = new Map();

async function ensureReady(jsUrl, wasmUrl, netUrl) {
  if (!readyPromise) {
    readyPromise = (async () => {
      mod = await import(jsUrl);
      await mod.default(wasmUrl); // default export = wasm-bindgen init(wasmUrl)
      if (typeof netUrl === 'string' && netUrl) {
        const response = await fetch(netUrl);
        if (!response.ok) throw new Error(`net ${response.status}`);
        mod.set_net(new Uint8Array(await response.arrayBuffer()));
      }
    })();
  }
  return readyPromise;
}

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      await ensureReady(msg.jsUrl, msg.wasmUrl, msg.netUrl);
      self.postMessage({ type: 'ready' });
      return;
    }
    if (msg.type === 'analyze') {
      if (!mod) throw new Error('engine not initialized');
      self.postMessage({ type: 'result', id: msg.id, json: mod.analyze(msg.fen, msg.nodes, msg.multipv) });
      return;
    }
    if (msg.type === 'step') {
      if (!mod) throw new Error('engine not initialized');
      let session = sessions.get(msg.sessionId);
      if (!session) {
        if (typeof msg.fen !== 'string') throw new Error('analysis session requires a FEN');
        session = new mod.AnalysisSession(msg.fen, msg.multipv);
        sessions.set(msg.sessionId, session);
      }
      self.postMessage({ type: 'result', id: msg.id, json: session.step(msg.nodes) });
      return;
    }
    if (msg.type === 'cancel') {
      sessions.get(msg.sessionId)?.free?.();
      sessions.delete(msg.sessionId);
    }
  } catch (err) {
    const error = String((err && err.message) || err);
    self.postMessage(msg && msg.id !== undefined ? { type: 'error', id: msg.id, error } : { type: 'error', error });
  }
};
