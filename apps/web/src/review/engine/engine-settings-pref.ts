// The local engine's settings, kept in this browser (#1285): search time, the
// number of lines, threads and memory. One value each for every engine; an
// engine clamps a stored thread count or hash size to what it offers. Storage
// that throws (private mode, blocked site data) reads as nothing stored.

const KEYS = {
  searchMs: 'mistboard.review.engineSearchMs',
  lines: 'mistboard.review.engineLines',
  threads: 'mistboard.review.engineThreads',
  hashMb: 'mistboard.review.engineHashMb',
} as const;

export type EngineSettingKey = keyof typeof KEYS;

/** Stored for an unlimited search time. */
const UNLIMITED = 'infinite';

function read(key: EngineSettingKey): string | null {
  try {
    return window.localStorage.getItem(KEYS[key]);
  } catch {
    return null;
  }
}

function write(key: EngineSettingKey, value: string): void {
  try {
    window.localStorage.setItem(KEYS[key], value);
  } catch {
    // Not kept; the setting still applies for this page.
  }
}

function positiveInt(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The stored search time in ms, `null` for unlimited, undefined when unset. */
export function readEngineSearchMs(): number | null | undefined {
  const raw = read('searchMs');
  if (raw === UNLIMITED) return null;
  return positiveInt(raw);
}

export function writeEngineSearchMs(searchMs: number | null): void {
  write('searchMs', searchMs === null ? UNLIMITED : String(Math.round(searchMs)));
}

export function readEngineSetting(key: 'lines' | 'threads' | 'hashMb'): number | undefined {
  return positiveInt(read(key));
}

export function writeEngineSetting(key: 'lines' | 'threads' | 'hashMb', value: number): void {
  write(key, String(Math.round(value)));
}
