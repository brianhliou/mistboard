/* Classic worker for the unmodified Rapfi single-thread SIMD build.
 * init -> progress* {loaded, total}, warming, ready; commands -> searching,
 * line*, done {elapsedMs}; errors -> error.
 * sendCommand() is synchronous: the owner must terminate this worker to stop
 * an active search. The generated terminate() calls a missing runtime export.
 *
 * The WASM (1.2 MB) and the data file (40 MB of nets) are fetched here, not by
 * the Emscripten loader, so the download reports its bytes and is kept in
 * Cache Storage (#1297). The loader takes them through its own hooks
 * (instantiateWasm, getPreloadedPackage); the build is unchanged. Where fetch
 * is missing (the Node test harness) the loader fetches as it always did.
 */
let engine = null;
let initializing = false;
// The net loads lazily on the first search and outside Rapfi's own clock; a
// throwaway search during init keeps that load off the first real move.
let warming = false;

// Keyed by the full versioned URL (?v= comes from this worker's own URL), so a
// new version is a miss. Entries for other URLs are deleted once the new pair
// is stored, so an old 40 MB file does not linger.
const ASSET_CACHE = 'mistboard-rapfi-assets';

async function openAssetCache() {
  try {
    return self.caches ? await self.caches.open(ASSET_CACHE) : null;
  } catch {
    // Opaque origins, private modes, or storage switched off: network only.
    return null;
  }
}

async function readCached(cache, url) {
  if (!cache) return null;
  try {
    const hit = await cache.match(url);
    return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
  } catch {
    // A broken entry reads as a miss.
    return null;
  }
}

async function storeAssets(cache, responses) {
  try {
    for (const [url, response] of responses) await cache.put(url, response);
    const keep = new Set(responses.map(([url]) => url));
    for (const request of await cache.keys()) {
      if (!keep.has(request.url)) await cache.delete(request);
    }
  } catch {
    // Quota or storage failure: the next load fetches again, as before.
  }
}

/** Fetch every URL at once and report the bytes read across all of them. */
async function fetchAll(urls) {
  const responses = await Promise.all(urls.map((url) => fetch(url)));
  for (const response of responses) {
    if (!response.ok) throw new Error(`Rapfi asset fetch failed: ${response.status}`);
  }
  // Content-Length is the encoded size; a compressed response can read past
  // it, and then the total is unknown rather than wrong.
  const declared = responses.map((r) => Number(r.headers.get('content-length')) || 0);
  let total = declared.every((size) => size > 0) ? declared.reduce((a, b) => a + b, 0) : 0;
  let loaded = 0;
  const report = () => {
    if (total && loaded > total) total = 0;
    self.postMessage({ type: 'progress', loaded, total });
  };
  report();
  return Promise.all(
    responses.map(async (response) => {
      if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        loaded += bytes.byteLength;
        report();
        return bytes;
      }
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.byteLength;
        loaded += value.byteLength;
        report();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    }),
  );
}

/** The WASM and data bytes, from Cache Storage or the network. Each comes back
 * as a Uint8Array over its own whole ArrayBuffer. */
async function loadAssets(urls) {
  const cache = await openAssetCache();
  const cached = await Promise.all(urls.map((url) => readCached(cache, url)));
  if (cached.every(Boolean)) return cached;
  const bytes = await fetchAll(urls);
  if (cache) {
    // A BufferSource body is copied when the Response is built, so the engine
    // may own `bytes` while the write finishes in the background.
    const responses = urls.map((url, i) => [
      url,
      new Response(bytes[i], { headers: { 'content-type': 'application/octet-stream' } }),
    ]);
    void storeAssets(cache, responses);
  }
  return bytes;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      if (engine || initializing) throw new Error('Rapfi already initialized');
      initializing = true;
      const asset = (file) => {
        const url = new URL(file, self.location.href);
        url.search = self.location.search;
        return url.href;
      };
      importScripts(asset('rapfi-single-simd128.js'));
      const options = {
        locateFile: asset,
        onReceiveStdout: (line) => {
          if (!warming) self.postMessage({ type: 'line', line });
        },
        onReceiveStderr: (line) => self.postMessage({ type: 'error', error: line }),
        onAbort: (reason) => self.postMessage({ type: 'error', error: String(reason) }),
      };
      if (typeof fetch === 'function') {
        const [wasm, pack] = await loadAssets([
          asset('rapfi-single-simd128.wasm'),
          asset('rapfi-single-simd128.data'),
        ]);
        options.instantiateWasm = (imports, receive) => {
          WebAssembly.instantiate(wasm, imports).then(
            ({ instance }) => receive(instance),
            (error) => self.postMessage({ type: 'error', error: String(error) }),
          );
          return {};
        };
        // The loader takes only a synchronous, exact ArrayBuffer here.
        options.getPreloadedPackage = () => pack.buffer;
      }
      // Compiling, unpacking and the warm-up search report nothing: the owner
      // gives this phase its own allowance instead of the download's stall limit.
      self.postMessage({ type: 'warming' });
      engine = await Rapfi(options);
      warming = true;
      for (const command of ['START 15', 'INFO max_node 100', 'BOARD\n7,7,2\nDONE'])
        engine.sendCommand(command);
      warming = false;
      initializing = false;
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'commands') {
      if (!engine) throw new Error('Rapfi is not ready');
      const started = performance.now();
      self.postMessage({ type: 'searching' });
      for (const command of data.commands) engine.sendCommand(command);
      self.postMessage({ type: 'done', elapsedMs: performance.now() - started });
    } else {
      throw new Error('Unknown Rapfi worker message');
    }
  } catch (error) {
    initializing = false;
    warming = false;
    self.postMessage({ type: 'error', error: String(error) });
  }
};
