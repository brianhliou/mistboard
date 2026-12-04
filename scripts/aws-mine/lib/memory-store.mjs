// An in-memory stand-in for the S3 calls lib/lease.mjs makes, with S3's
// conditional-write semantics (If-None-Match: * and If-Match: <etag>), a
// settable clock for LastModified, and an optional random yield before each
// call so concurrent claimers interleave the way they would over the network.
let counter = 0;

export function memoryStore({ clock = Date.now, jitter = false } = {}) {
  const objects = new Map();
  const pause = () =>
    jitter
      ? new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 3)))
      : Promise.resolve();
  const write = (key, body) => {
    counter += 1;
    const etag = `"e${counter}"`;
    objects.set(key, { body, etag, lastModified: new Date(clock()) });
    return { ok: true, etag };
  };
  return {
    objects,
    async list(prefix) {
      await pause();
      return [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, o]) => ({ key, etag: o.etag, lastModified: o.lastModified }));
    },
    async get(key) {
      await pause();
      return objects.get(key)?.body ?? null;
    },
    async put(key, body) {
      await pause();
      return write(key, body);
    },
    async putIfAbsent(key, body) {
      await pause();
      if (objects.has(key)) return { ok: false };
      return write(key, body);
    },
    async putIfMatch(key, body, etag) {
      await pause();
      if (objects.get(key)?.etag !== etag) return { ok: false };
      return write(key, body);
    },
  };
}
