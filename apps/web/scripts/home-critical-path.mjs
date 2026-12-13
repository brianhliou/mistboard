// Build-time guard for the home page's critical path (#1404): the JS a cold
// load of `/` needs before the landing mounts is the entry's static import
// graph plus landing.ts's own (main.ts imports landing.js and nothing renders
// until it has run). The game package once rode along whole, about 1 MB raw of
// rules engines, because the web app imported its barrel and the bundler kept
// every module it re-exports in a chunk the entry loads. The home page renders
// boards and lists variants; it does not need the rules.
//
// The check walks the emitted chunks, so it sees what the bundler placed, not
// what the source imports: a module that is tree-shaken away does not count.

// Rules engines and board stacks that only a game, review or replay needs.
// Each one is a module the home page must load after mount, never before.
export const HOME_FORBIDDEN_MODULES = [
  /packages\/game\/dist\/variants\.js$/, // the hub that imports every variant's rules
  /packages\/game\/dist\/variants-go\.js$/,
  /packages\/game\/dist\/variants-chinese-checkers\.js$/,
  /packages\/game\/dist\/go-bot\.js$/,
  /packages\/game\/dist\/go-playout-board\.js$/,
  /node_modules\/chessops\//,
  /node_modules\/chessground\//,
];

// Rendered bytes (minified, before compression) of game-package code on the
// critical path. Measured 2026-12-13: 1,050 KB before #1404, 103 KB after
// (the variant specs and bot ladders the menus read, plus the Xiangqi rules
// the daily-puzzle board draws from). The headroom absorbs ordinary growth; a
// barrel import that drags the engines back in adds several hundred KB.
export const HOME_GAME_PACKAGE_BUDGET = 160 * 1024;

const GAME_PACKAGE = /packages\/game\/dist\//;

/**
 * The chunks a cold `/` loads before the landing mounts: the static import
 * closure of the HTML entry and of the landing chunk. `chunks` maps file name
 * to { facadeModuleId, imports, modules: { [id]: renderedLength } }.
 */
export function homeCriticalChunks(chunks) {
  const roots = Object.entries(chunks)
    .filter(
      ([, c]) =>
        c.facadeModuleId?.endsWith('/index.html') || c.facadeModuleId?.endsWith('/src/landing.ts'),
    )
    .map(([file]) => file);
  const seen = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || !chunks[file]) continue;
    seen.add(file);
    queue.push(...(chunks[file].imports ?? []));
  }
  return { roots, files: [...seen] };
}

/** Problems with the home critical path, one line each; empty when it passes. */
export function homeCriticalPathMisses(
  chunks,
  { forbidden = HOME_FORBIDDEN_MODULES, gameBudget = HOME_GAME_PACKAGE_BUDGET } = {},
) {
  const { roots, files } = homeCriticalChunks(chunks);
  const lines = [];
  if (roots.length < 2) {
    lines.push(`expected the index.html and src/landing.ts chunks, found ${roots.length}`);
  }
  let gameBytes = 0;
  for (const file of files) {
    for (const [id, length] of Object.entries(chunks[file].modules ?? {})) {
      if (GAME_PACKAGE.test(id)) gameBytes += length;
      if (forbidden.some((re) => re.test(id))) {
        lines.push(`${file} carries ${id.replace(/^.*?(packages|node_modules)\//, '$1/')}`);
      }
    }
  }
  if (gameBytes > gameBudget) {
    lines.push(
      `game package code before mount: ${Math.round(gameBytes / 1024)} KB, budget ${Math.round(gameBudget / 1024)} KB`,
    );
  }
  return lines;
}

/** Vite plugin: fail the build when the home critical path regresses. */
export function homeCriticalPathGuard() {
  return {
    name: 'mistboard-home-critical-path',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = {};
      for (const [file, out] of Object.entries(bundle)) {
        if (out.type !== 'chunk') continue;
        const modules = {};
        for (const [id, m] of Object.entries(out.modules)) modules[id] = m.renderedLength;
        chunks[file] = { facadeModuleId: out.facadeModuleId, imports: out.imports, modules };
      }
      const misses = homeCriticalPathMisses(chunks);
      if (misses.length > 0) {
        this.error(
          `home critical path (#1404): rules code is back before the landing mounts.\n  ${misses.join('\n  ')}\nImport from a deep @mistboard/game/<module> path, not the barrel, or load it with import().`,
        );
      }
    },
  };
}

// Chunking for the shared packages (#1404). Deep imports let the bundler split
// the game and board-render packages by which routes reach each module, which
// cut them into a score of small chunks: the bytes an article loads were the
// same, but its modulepreload count rose by twelve and broke the content-page
// budget (prerender-preload-budget.mjs). So the package modules are placed in
// two chunks: `packages-home`, the ones the home page's static graph reaches (it
// loads them before mount anyway), and `packages`, every other one, which is the
// old barrel chunk without the home part.
const PACKAGE_DIST = /[\\/]packages[\\/](game|board-render)[\\/]dist[\\/]/;
const HOME_SOURCE_ROOTS = [/[\\/]src[\\/]main\.ts$/, /[\\/]src[\\/]landing\.ts$/];

/** Static import closure of `roots` over `importedIds(id)`. */
export function staticClosure(roots, importedIds) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...(importedIds(id) ?? []));
  }
  return seen;
}

/** The chunk a shared-package module belongs in, or null to leave it alone. */
export function packageChunkName(id, homeModules) {
  if (!PACKAGE_DIST.test(id)) return null;
  return homeModules.has(id) ? 'packages-home' : 'packages';
}

/**
 * `{ plugin, codeSplitting }`: the plugin records the home page's static module
 * graph once the graph is built, and the code-splitting groups read it.
 */
export function homePackageChunking() {
  let homeModules = null;
  const known = () => {
    if (!homeModules) throw new Error('home package chunking: the module graph was not recorded');
    return homeModules;
  };
  const plugin = {
    name: 'mistboard-home-package-chunking',
    apply: 'build',
    buildStart() {
      homeModules = null;
    },
    buildEnd() {
      const ids = [...this.getModuleIds()];
      const roots = ids.filter((id) => HOME_SOURCE_ROOTS.some((re) => re.test(id)));
      if (roots.length !== HOME_SOURCE_ROOTS.length) {
        this.error(`home package chunking: expected main.ts and landing.ts, found ${roots.length}`);
      }
      homeModules = staticClosure(roots, (id) => this.getModuleInfo(id)?.importedIds);
    },
  };
  const codeSplitting = {
    groups: [
      {
        name: 'packages-home',
        priority: 2,
        test: (id) => packageChunkName(id, known()) === 'packages-home',
      },
      { name: 'packages', priority: 1, test: (id) => packageChunkName(id, known()) === 'packages' },
    ],
  };
  return { plugin, codeSplitting };
}
