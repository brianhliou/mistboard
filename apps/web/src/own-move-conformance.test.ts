// #1397: every live board built on the shared tenant client says how it shows
// the player's own move: 'instant' (drawn at the click) or 'server-decided'
// (with the reason it waits). The config field is required, so the typecheck
// already refuses a client without it; this test also refuses a declaration
// with an unknown mode or a server-decided one with no reason, and it names
// the file. It scans every source file that calls createTenantLiveClient.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(path);
  }
  return out;
}

/** What is wrong with a live client's ownMove declaration, or null. */
function ownMoveProblem(source: string): string | null {
  const call = source.indexOf('createTenantLiveClient<');
  const bare = source.indexOf('createTenantLiveClient(');
  const at = call >= 0 ? call : bare;
  if (at < 0) return null;
  const rest = source.slice(at);
  // Up to the first closing brace: mode, predict and reason come first.
  const field = /ownMove:\s*\{([^}]*)/.exec(rest);
  if (!field) return 'no ownMove declaration';
  const body = field[1];
  const mode = /mode:\s*'([^']+)'/.exec(body)?.[1];
  if (mode === 'instant') return /predict\b/.test(body) ? null : 'instant without predict';
  if (mode === 'server-decided')
    return /reason:\s*(['"`])(?!\1)/.test(body) ? null : 'server-decided without a reason';
  return `unknown ownMove mode ${mode ?? '(none)'}`;
}

const clients = sourceFiles(HERE).filter((path) => {
  if (path.endsWith(join('variant-tenant', 'live-client.ts'))) return false;
  const source = readFileSync(path, 'utf8');
  return /createTenantLiveClient[<(]/.test(source);
});

describe('own move declarations (#1397)', () => {
  it('finds the live clients', () => {
    expect(clients.length).toBeGreaterThanOrEqual(15);
  });

  it('every live client declares how its own move shows', () => {
    const problems = clients
      .map((path) => [relative(HERE, path), ownMoveProblem(readFileSync(path, 'utf8'))] as const)
      .filter(([, problem]) => problem !== null)
      .map(([path, problem]) => `${path}: ${problem}`);
    expect(problems).toEqual([]);
  });

  it('catches a planted client with no declaration, a bad mode and a missing reason', () => {
    const missing = `const client = createTenantLiveClient<C, V, M>({
  tenant,
  boardClass: 'x-live-board',
  renderBoard,
});`;
    expect(ownMoveProblem(missing)).toBe('no ownMove declaration');
    const badMode = missing.replace(
      "boardClass: 'x-live-board',",
      "boardClass: 'x-live-board',\n  ownMove: { mode: 'optimistic', predict },",
    );
    expect(ownMoveProblem(badMode)).toBe('unknown ownMove mode optimistic');
    const noReason = missing.replace(
      "boardClass: 'x-live-board',",
      "boardClass: 'x-live-board',\n  ownMove: { mode: 'server-decided', reason: '' },",
    );
    expect(ownMoveProblem(noReason)).toBe('server-decided without a reason');
    const multiLine = missing.replace(
      "boardClass: 'x-live-board',",
      "boardClass: 'x-live-board',\n  ownMove: {\n    mode: 'server-decided',\n    reason: 'the server decides',\n  },",
    );
    expect(ownMoveProblem(multiLine)).toBeNull();
  });
});
