// The build's home critical-path guard (scripts/home-critical-path.mjs, #1404):
// the rules engines must stay out of the JS a cold `/` loads before the landing
// mounts. Blind spots, by design: it reads the chunks the bundler emitted, so
// it does not see bytes a chunk adds outside the game package and the listed
// board stacks (the English catalog, web code), and it trusts that landing.ts
// is the only module main.ts loads before the home page renders.
import { describe, expect, it } from 'vitest';
import {
  HOME_GAME_PACKAGE_BUDGET,
  type HomeChunk,
  homeCriticalChunks,
  homeCriticalPathMisses,
  packageChunkName,
  staticClosure,
} from '../scripts/home-critical-path.mjs';

const ROOT = '/repo/apps/web';
const GAME = '/repo/packages/game/dist';

function bundle(extra: Record<string, HomeChunk> = {}): Record<string, HomeChunk> {
  return {
    'assets/index.js': {
      facadeModuleId: `${ROOT}/index.html`,
      imports: ['assets/game-specs.js'],
      modules: { [`${ROOT}/src/main.ts`]: 200_000 },
    },
    'assets/game-specs.js': {
      facadeModuleId: null,
      imports: [],
      modules: { [`${GAME}/game-specs.js`]: 12_000 },
    },
    'assets/landing.js': {
      facadeModuleId: `${ROOT}/src/landing.ts`,
      imports: ['assets/game-specs.js'],
      modules: { [`${ROOT}/src/landing.ts`]: 80_000 },
    },
    // Loaded on demand by /game/:id: never on the critical path.
    'assets/replay.js': {
      facadeModuleId: `${ROOT}/src/replay.ts`,
      imports: ['assets/rules.js'],
      modules: { [`${ROOT}/src/replay.ts`]: 90_000 },
    },
    'assets/rules.js': {
      facadeModuleId: null,
      imports: [],
      modules: {
        [`${GAME}/variants.js`]: 22_000,
        '/repo/node_modules/chessops/dist/esm/chess.js': 16_000,
      },
    },
    ...extra,
  };
}

describe('home critical-path guard', () => {
  it('walks the entry and landing static graphs only', () => {
    const { roots, files } = homeCriticalChunks(bundle());
    expect(roots.sort()).toEqual(['assets/index.js', 'assets/landing.js']);
    expect(files.sort()).toEqual(['assets/game-specs.js', 'assets/index.js', 'assets/landing.js']);
  });

  it('passes when the rules load only on demand', () => {
    expect(homeCriticalPathMisses(bundle())).toEqual([]);
  });

  it('fails when the landing statically imports the rules again (planted)', () => {
    const chunks = bundle();
    chunks['assets/landing.js'].imports = ['assets/game-specs.js', 'assets/rules.js'];
    const misses = homeCriticalPathMisses(chunks);
    expect(misses).toContain('assets/rules.js carries packages/game/dist/variants.js');
    expect(misses).toContain('assets/rules.js carries node_modules/chessops/dist/esm/chess.js');
  });

  it('fails when game-package code before mount passes the budget (planted barrel)', () => {
    // A barrel import keeps every module it re-exports: many unlisted modules.
    const modules: Record<string, number> = {};
    for (let i = 0; i < 40; i++) modules[`${GAME}/variants-x${i}.js`] = 25_000;
    const chunks = bundle({ 'assets/barrel.js': { facadeModuleId: null, imports: [], modules } });
    chunks['assets/index.js'].imports = ['assets/game-specs.js', 'assets/barrel.js'];
    const misses = homeCriticalPathMisses(chunks);
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatch(/^game package code before mount: \d+ KB, budget 160 KB$/);
    expect(40 * 25_000).toBeGreaterThan(HOME_GAME_PACKAGE_BUDGET);
  });

  it('fails closed when it cannot find the home chunks', () => {
    const chunks = bundle();
    delete chunks['assets/landing.js'];
    expect(homeCriticalPathMisses(chunks)).toEqual([
      'expected the index.html and src/landing.ts chunks, found 1',
    ]);
  });
});

describe('shared-package chunking', () => {
  const graph: Record<string, string[]> = {
    '/w/src/main.ts': ['/w/src/landing.ts', '/r/packages/game/dist/game-specs.js'],
    '/w/src/landing.ts': ['/r/packages/board-render/dist/pieces.js'],
    '/r/packages/game/dist/game-specs.js': [],
    '/r/packages/board-render/dist/pieces.js': [],
    '/r/packages/game/dist/variants.js': ['/r/packages/game/dist/game-specs.js'],
  };
  const home = staticClosure(['/w/src/main.ts', '/w/src/landing.ts'], (id) => graph[id]);

  it('puts what home reaches in packages-home and the rest in packages', () => {
    expect(packageChunkName('/r/packages/game/dist/game-specs.js', home)).toBe('packages-home');
    expect(packageChunkName('/r/packages/board-render/dist/pieces.js', home)).toBe('packages-home');
    expect(packageChunkName('/r/packages/game/dist/variants.js', home)).toBe('packages');
    expect(packageChunkName('/w/src/landing.ts', home)).toBeNull();
    expect(packageChunkName('/w/node_modules/chessops/dist/esm/chess.js', home)).toBeNull();
  });

  it('moves a module to packages-home once home imports it (planted)', () => {
    const leaked = staticClosure(['/w/src/main.ts'], (id) =>
      id === '/w/src/main.ts' ? [...graph[id], '/r/packages/game/dist/variants.js'] : graph[id],
    );
    // The guard above then fails the build on variants.js before mount.
    expect(packageChunkName('/r/packages/game/dist/variants.js', leaked)).toBe('packages-home');
  });
});
