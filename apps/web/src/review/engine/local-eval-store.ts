// The local engine's deepest eval per position, kept in this browser (#1281).
// The move list shows it beside a move whose position the reader has had the
// engine on, the way an analysed game shows the server's. Nothing here is ever
// sent anywhere: it lives in this tab's memory and in localStorage only.
//
// A position is keyed by exactly what the engine was asked to search (the
// variant, the base FEN, the move list, the draw limit and the jieqi rule), so
// a stored eval can only ever be shown for an input the engine already scored
// for this reader. Hidden-information variants hand the engine a public FEN, so
// the key and the eval carry no more than the panel already showed.
//
// Storage that throws (private mode, blocked site data) still keeps evals for
// the page; they are just not there after a reload.

import type { CevalRequest } from './ceval-types.js';

/** The engine's best line at one depth, on the panel's score axis (Red, or
 *  Black in Gomoku), exactly as the panel headline formats it. */
export interface LocalEval {
  depth: number;
  cp: number | null;
  mate: number | null;
}

/** What the engine searched: the same fields the panel sends with the request. */
export interface LocalEvalInput {
  readonly movesUci: readonly string[];
  readonly initialFen?: string;
  readonly noProgressLimit?: number;
  readonly jieqiRule?: CevalRequest['jieqiRule'];
}

export interface LocalEvalStore {
  get(key: string): LocalEval | undefined;
  /** Keep `next` unless a deeper eval is already stored. An equal depth
   *  replaces, so the last score a depth settled on wins over its first.
   *  Returns whether the stored value changed. */
  record(key: string, next: LocalEval): boolean;
  /** Write pending changes to storage now. */
  flush(): void;
}

export const LOCAL_EVAL_STORAGE_KEY = 'mistboard.review.localEvals';
/** Positions kept; the least recently scored go first. ~40 bytes each. */
export const LOCAL_EVAL_MAX_ENTRIES = 2000;
const FLUSH_MS = 1000;

/** A short stable key for one engine input. */
export function localEvalKey(variant: string, input: LocalEvalInput): string {
  const raw = [
    variant,
    input.initialFen ?? '',
    input.movesUci.join(' '),
    input.noProgressLimit ?? '',
    input.jieqiRule ?? '',
  ].join('|');
  return `${variant}:${hash(raw)}`;
}

// Two independent 32-bit FNV-1a style lanes, so a 2000-entry store has no
// practical collision risk while keys stay short.
function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

type Row = [key: string, depth: number, cp: number | null, mate: number | null];

function isScore(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function parse(raw: string | null): Map<string, LocalEval> {
  const out = new Map<string, LocalEval>();
  if (!raw) return out;
  try {
    const data = JSON.parse(raw) as { v?: unknown; e?: unknown };
    if (data?.v !== 1 || !Array.isArray(data.e)) return out;
    for (const row of data.e as unknown[]) {
      if (!Array.isArray(row) || row.length !== 4) continue;
      const [key, depth, cp, mate] = row as unknown[];
      if (typeof key !== 'string' || typeof depth !== 'number' || !Number.isFinite(depth)) continue;
      if (!isScore(cp) || !isScore(mate) || (cp === null && mate === null)) continue;
      out.delete(key);
      out.set(key, { depth, cp, mate });
    }
  } catch {
    // A damaged value reads as nothing stored.
  }
  return out;
}

function serialize(entries: Map<string, LocalEval>): string {
  const rows: Row[] = [];
  for (const [key, ev] of entries) rows.push([key, ev.depth, ev.cp, ev.mate]);
  return JSON.stringify({ v: 1, e: rows });
}

export interface LocalEvalStoreOptions {
  /** The storage to keep evals in; null (or a throwing getter) keeps them in memory only. */
  storage?: () => Storage | null;
  maxEntries?: number;
  /** Delay before a change is written, so a search's stream of depths is one write. */
  flushMs?: number;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function createLocalEvalStore(opts: LocalEvalStoreOptions = {}): LocalEvalStore {
  const storageOf = opts.storage ?? defaultStorage;
  const maxEntries = opts.maxEntries ?? LOCAL_EVAL_MAX_ENTRIES;
  const flushMs = opts.flushMs ?? FLUSH_MS;
  const storage = (): Storage | null => {
    try {
      return storageOf();
    } catch {
      return null;
    }
  };
  const read = (): Map<string, LocalEval> => {
    try {
      return parse(storage()?.getItem(LOCAL_EVAL_STORAGE_KEY) ?? null);
    } catch {
      return new Map();
    }
  };

  const entries = read();
  // Keys changed since the last write: merged over what another tab may have
  // written meanwhile, so two open boards do not erase each other's evals.
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const trim = (map: Map<string, LocalEval>): void => {
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

  function flush(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (dirty.size === 0) return;
    const target = storage();
    if (!target) return;
    const merged = read();
    for (const key of dirty) {
      const mine = entries.get(key);
      if (!mine) continue;
      const theirs = merged.get(key);
      merged.delete(key);
      merged.set(key, theirs && theirs.depth > mine.depth ? theirs : mine);
    }
    trim(merged);
    try {
      target.setItem(LOCAL_EVAL_STORAGE_KEY, serialize(merged));
      dirty.clear();
    } catch {
      // Not kept (quota, blocked storage); the evals still show on this page.
    }
  }

  function schedule(): void {
    if (timer !== undefined) return;
    timer = setTimeout(flush, flushMs);
    // Node's timers keep a test process alive; a browser timer has no unref.
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    get: (key) => entries.get(key),
    record(key, next) {
      if (next.cp === null && next.mate === null) return false;
      const prev = entries.get(key);
      if (prev && prev.depth > next.depth) return false;
      if (prev && prev.depth === next.depth && prev.cp === next.cp && prev.mate === next.mate) {
        return false;
      }
      entries.delete(key);
      entries.set(key, { depth: next.depth, cp: next.cp, mate: next.mate });
      trim(entries);
      dirty.add(key);
      schedule();
      return true;
    },
    flush,
  };
}

let shared: LocalEvalStore | null = null;

/** The page's one store, shared by every board it mounts. Pending evals are
 *  written when the page is hidden, so leaving right after a search keeps it. */
export function sharedLocalEvalStore(): LocalEvalStore {
  if (shared) return shared;
  const store = createLocalEvalStore();
  shared = store;
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => store.flush());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') store.flush();
    });
  }
  return store;
}
