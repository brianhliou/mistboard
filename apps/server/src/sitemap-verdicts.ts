// Floor verdicts a sitemap refresh can reuse (#1453). A dynamic section lists a
// page only when its crawler body meets the floor, and judging that means
// rendering the body. Rendering every player, broadcast and study page on each
// half-hourly refresh held the main thread for 17-57 s on prod and stalled
// live games. A page's verdict is kept against a version: a cheap string that
// changes whenever its body would (an updated_at, a count, the record the body
// is built from). A refresh renders a page only when its version moved, or,
// for a section whose version can miss a change, when its recheck is due.

/** The backstop for a section whose version can miss a body change. */
export const SITEMAP_RECHECK_MS = 6 * 60 * 60_000;

type HeldVerdict<T> = { version: string; value: T; dueAt: number };

export type SitemapVerdictWalk<T> = {
  /** The held verdict for `key` at `version`, else `compute`'s, which is kept. */
  judge(key: string, version: string, compute: () => Promise<T>): Promise<T>;
  /** Drop every verdict this walk did not visit. Call only after a full walk,
   *  so a refresh that failed part way keeps the verdicts it never reached. */
  finish(): void;
};

export type SitemapVerdictCache<T> = {
  walk(): SitemapVerdictWalk<T>;
  readonly size: number;
};

// FNV-1a, folded to [0, 1): spreads the rechecks a boot judges all at once
// across the window instead of bringing them due in the same refresh.
function spread(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

export function sitemapVerdictCache<T>(
  opts: { recheckMs?: number; now?: () => number } = {},
): SitemapVerdictCache<T> {
  const held = new Map<string, HeldVerdict<T>>();
  const now = opts.now ?? Date.now;
  const { recheckMs } = opts;
  const dueAt = (key: string): number =>
    recheckMs === undefined
      ? Number.POSITIVE_INFINITY
      : now() + recheckMs * (0.5 + 0.5 * spread(key));
  return {
    get size() {
      return held.size;
    },
    walk() {
      const seen = new Set<string>();
      return {
        async judge(key, version, compute) {
          seen.add(key);
          const verdict = held.get(key);
          if (verdict && verdict.version === version && now() < verdict.dueAt) return verdict.value;
          const value = await compute();
          held.set(key, { version, value, dueAt: dueAt(key) });
          return value;
        },
        finish() {
          for (const key of held.keys()) if (!seen.has(key)) held.delete(key);
        },
      };
    },
  };
}
