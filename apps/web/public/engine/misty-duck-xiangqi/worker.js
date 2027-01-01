// MistyDuck (Duck Xiangqi) client-engine worker. Runs the vendored wasm-bindgen
// build off the main thread; single-threaded wasm, so no cross-origin isolation
// is needed. It plays on the hand evaluation unless `init` names a net file.
//
// The main thread (duck-xiangqi-ceval.ts) posts the versioned asset URLs in
// `init`, so cache-busting lives there.
// Message protocol:
//   → { type: 'init', jsUrl, wasmUrl, netUrl, hashMb }   ← { type: 'ready' } | { type: 'error', error }
//   → { type: 'analyze', id, fen, moves, movetimeMs, maxDepth }
//        ← { type: 'update', id, json } per finished depth
//        ← { type: 'result', id, json } | { type: 'error', id, error }
// `fen` is the seven-field Duck Xiangqi FEN ('' for the start position) and
// `moves` the turns played from it, space separated. A limit of 0 is no limit.
// The search holds this thread until it ends: terminate the worker to stop it.
let engine = null;

self.onmessage = async (event) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      const mod = await import(msg.jsUrl);
      await mod.default({ module_or_path: msg.wasmUrl });
      const loaded = new mod.DuckEngine(msg.hashMb);
      if (msg.netUrl) {
        const response = await fetch(msg.netUrl);
        if (!response.ok) throw new Error(`net ${response.status}`);
        loaded.loadNet(new Uint8Array(await response.arrayBuffer()));
      }
      engine = loaded;
      self.postMessage({ type: 'ready' });
      return;
    }
    if (msg.type === 'analyze') {
      if (!engine) throw new Error('engine not initialized');
      const { id } = msg;
      const json = engine.search(msg.fen, msg.moves, msg.movetimeMs, 0, msg.maxDepth, (update) =>
        self.postMessage({ type: 'update', id, json: update }),
      );
      self.postMessage({ type: 'result', id, json });
    }
  } catch (err) {
    const error = String((err && err.message) || err);
    self.postMessage(msg && msg.id !== undefined ? { type: 'error', id: msg.id, error } : { type: 'error', error });
  }
};
