/* KataGo browser GTP worker (apps/web/src/review/engine/katago-ceval.ts).
 *
 * The module is built with PROXY_TO_PTHREAD, so KataGo's main() runs on a
 * pthread and this worker is the runtime's main thread: every stdin read is
 * proxied here and answered by the `stdin` callback below. A GTP session reads
 * stdin between commands, so that callback blocks (Atomics.wait) on a shared
 * ring buffer the page writes command lines into. It blocks only while KataGo
 * is idle between commands: during a search the GTP thread is inside the
 * search command, not reading, so the search threads' output still reaches
 * this thread. The page therefore never sends a command that interrupts a
 * search (no kata-analyze); it searches in short blocking slices instead.
 *
 * Ring buffer (`stdin`, a SharedArrayBuffer): Int32 [0] bytes written so far,
 * Int32 [1] bytes read so far, then the data ring from byte 8. */

// Emscripten starts each pthread from the hosting worker's script (this file,
// named 'em-pthread'), not from the module's own URL. A pthread loads the
// build named in this worker's URL; the module then runs as that pthread.
if (self.name === 'em-pthread') {
  const own = new URL(self.location.href);
  const build = own.searchParams.get('build');
  if (build !== 'simd' && build !== 'fma') throw new Error(`katago worker: unknown build ${build}`);
  const version = own.searchParams.get('v');
  importScripts(
    new URL(`katago-${build}.js${version ? `?v=${encodeURIComponent(version)}` : ''}`, own).href,
  );
}

let started = false;

self.addEventListener('message', async (event) => {
  const message = event.data;
  if (self.name === 'em-pthread' || message?.type !== 'init' || started) return;
  started = true;
  try {
    const counters = new Int32Array(message.stdin, 0, 2);
    const ring = new Uint8Array(message.stdin, 8);
    let readPos = 0;
    let lineEnded = false;
    // One line per read: after a newline the next call returns undefined,
    // which ends the read with the bytes so far (a read that began empty never
    // sees it: the newline was the previous read's last byte).
    const stdin = () => {
      if (lineEnded) {
        lineEnded = false;
        return undefined;
      }
      while (Atomics.load(counters, 0) === readPos) Atomics.wait(counters, 0, readPos);
      const byte = ring[readPos % ring.length];
      readPos += 1;
      Atomics.store(counters, 1, readPos);
      if (byte === 10) lineEnded = true;
      return byte;
    };

    const netResponse = fetch(message.netUrl).catch((error) => ({ fetchError: error }));
    importScripts(message.jsUrl);
    const factory = self.KataGo;
    if (typeof factory !== 'function') throw new Error('KataGo factory missing after script load');
    const module = await factory({
      locateFile: (file) => (file.endsWith('.wasm') ? message.wasmUrl : file),
      stdin,
      print: (line) => self.postMessage({ type: 'line', line: String(line) }),
      printErr: (line) => self.postMessage({ type: 'stderr', line: String(line) }),
      onExit: (code) => self.postMessage({ type: 'exit', code }),
      onAbort: (reason) => self.postMessage({ type: 'error', error: `KataGo aborted: ${reason}` }),
    });

    const response = await netResponse;
    if ('fetchError' in response) throw response.fetchError;
    if (!response.ok) throw new Error(`KataGo net fetch failed: HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length')) || message.netBytes || 0;
    const chunks = [];
    let loaded = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      self.postMessage({ type: 'progress', loaded, total });
    }
    const net = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      net.set(chunk, offset);
      offset += chunk.length;
    }
    module.FS.writeFile(message.netFile, net);
    module.FS.writeFile('/gtp.cfg', message.config);
    self.postMessage({ type: 'ready' });
    module.callMain(['gtp', '-model', message.netFile, '-config', '/gtp.cfg']);
  } catch (error) {
    self.postMessage({
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
