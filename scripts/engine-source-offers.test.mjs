// Every engine the web build serves to browsers keeps its licence and its
// source directions in the same directory as the binary (GPL-3.0 section 6d:
// source offered from the same place, or clear directions next to the object
// code). Blind spots, on purpose: this does not rebuild anything, so it cannot
// tell whether a shipped .wasm was really built from the source it names, and
// it does not check that an upstream link still resolves.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const engines = join(root, 'apps/web/public/engine');

const GPL = /GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/;
const MIT = /^MIT License/;

/** One row per served engine directory. `source` strings must appear in `notice`. */
const OFFERS = {
  'ab-jchess': {
    license: 'COPYING.txt',
    text: GPL,
    notice: 'README.md',
    source: [
      'efc83867230a26bbcd4a6c4cf644b69e154b452e',
      'ab-jchess-wasm-entry.patch',
      'abjchess-source-efc83867.tar.gz',
      'LICENSE-jqe-MIT.txt',
    ],
    served: ['abjchess-source-efc83867.tar.gz', 'LICENSE-jqe-MIT.txt', 'net.json'],
  },
  'fairy-stockfish': {
    license: 'COPYING.txt',
    text: GPL,
    notice: 'README.md',
    source: [
      'https://github.com/fairy-stockfish/fairy-stockfish.wasm/tree/db432abaf83a1e7c265ff9c8554f83977d3441f5',
      '(fairy-stockfish-atomic-xiangqi.patch)',
      '(build-fairy-stockfish-wasm.sh)',
      '(COPYING.txt)',
    ],
    served: ['fairy-stockfish-atomic-xiangqi.patch', 'build-fairy-stockfish-wasm.sh'],
  },
  pikafish: {
    license: 'COPYING.txt',
    text: GPL,
    notice: 'README.md',
    source: ['6a59ee2f7b105bff64d9efc2692591107787e2b1', 'source.patch', 'pikafish-cc0-net.patch'],
    served: ['source.patch', 'pikafish-cc0-net.patch', 'build.sh', 'NNUE-License.md', 'net.json'],
  },
  'pikafish-jieqi': {
    license: 'COPYING.txt',
    text: GPL,
    notice: 'README.md',
    source: ['https://github.com/brianhliou/pikafish-jieqi-wasm'],
    served: ['jieqi-net-LICENSE'],
  },
  rapfi: {
    license: 'GPL-3.0.txt',
    text: GPL,
    notice: 'THIRD_PARTY.md',
    source: ['/rapfi/archive/1387d11312.tar.gz', 'https://github.com/brianhliou/rapfi-wasm'],
    served: ['BUILD.txt', 'NETWORKS-CC0.txt', 'net.json'],
  },
  // MIT: no source offer is owed, but the recipe, patch and pins sit beside it,
  // with Eigen's MPL 2.0 and the network's licence (served beside the net).
  katago: {
    license: 'LICENSE-KataGo.txt',
    text: /Copyright 2025 David J Wu \("lightvector"\)[\s\S]*Permission is hereby granted, free of charge/,
    notice: 'README.md',
    source: [
      'https://github.com/lightvector/KataGo',
      'fefd554bfaf0daa00d97ac3a767c7aef8d303545b135b0fbf8bd6837772f8bf9',
      'katago-wasm.patch',
      'build-katago-wasm.sh',
      'COPYING-Eigen-MPL2.txt',
      'LICENSE-network.txt',
    ],
    served: ['COPYING-Eigen-MPL2.txt', 'LICENSE-network.txt', 'net.json', 'worker.js'],
  },
  'misty-banqi': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: ['https://github.com/brianhliou/misty-banqi'],
    served: [],
  },
  // MIT owes no source offer, and this engine's repository is not public yet.
  'misty-duck-xiangqi': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: ['LICENSE.txt', 'build-misty-duck-xiangqi-wasm.sh', '63b05967'],
    served: ['worker.js'],
  },
  'misty-ffq-banqi': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: [
      'https://github.com/brianhliou/misty-ffq-banqi',
      'build-misty-ffq-banqi-wasm.sh',
      'b6526c39',
    ],
    served: [],
  },
  'misty-three-kingdoms-banqi': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: [
      'https://github.com/brianhliou/misty-three-kingdoms-banqi',
      'build-misty-three-kingdoms-banqi-wasm.sh',
      'ddd5412a',
    ],
    served: [],
  },
  'misty-jungle': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: ['https://github.com/brianhliou/misty-jungle'],
    served: [],
  },
  'misty-jungle-flip': {
    license: 'LICENSE.txt',
    text: MIT,
    notice: 'README.md',
    source: ['https://github.com/brianhliou/misty-flip-jungle'],
    served: [],
  },
};

/** The problems with one engine directory's offer; empty when it is complete. */
function offerProblems(dir, offer) {
  const problems = [];
  const read = (file) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : null;
  const license = read(offer.license);
  if (license === null) problems.push(`missing ${offer.license}`);
  else if (!offer.text.test(license)) problems.push(`${offer.license} is not the expected licence`);
  const notice = read(offer.notice);
  if (notice === null) problems.push(`missing ${offer.notice}`);
  for (const needle of offer.source) {
    if (notice !== null && !notice.includes(needle)) {
      problems.push(`${offer.notice} does not name ${needle}`);
    }
  }
  for (const file of offer.served) {
    if (read(file) === null) problems.push(`missing ${file}`);
  }
  return problems;
}

test('every served engine directory has an offer row', () => {
  const dirs = readdirSync(engines, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(dirs, Object.keys(OFFERS).sort());
});

for (const [name, offer] of Object.entries(OFFERS)) {
  test(`${name} ships its licence and source directions beside the binary`, () => {
    assert.deepEqual(offerProblems(join(engines, name), offer), []);
  });
}

test('the check catches a directory with a wrong licence, no patch and a bare upstream link', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'engine-source-offer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'COPYING.txt'), 'MIT License\n');
  await writeFile(
    join(dir, 'README.md'),
    'The corresponding source is https://github.com/fairy-stockfish/Fairy-Stockfish\n',
  );
  assert.deepEqual(offerProblems(dir, OFFERS['fairy-stockfish']), [
    'COPYING.txt is not the expected licence',
    `README.md does not name ${OFFERS['fairy-stockfish'].source[0]}`,
    'README.md does not name (fairy-stockfish-atomic-xiangqi.patch)',
    'README.md does not name (build-fairy-stockfish-wasm.sh)',
    'README.md does not name (COPYING.txt)',
    'missing fairy-stockfish-atomic-xiangqi.patch',
    'missing build-fairy-stockfish-wasm.sh',
  ]);
  assert.deepEqual(offerProblems(join(dir, 'absent'), OFFERS['misty-banqi']), [
    'missing LICENSE.txt',
    'missing README.md',
  ]);
});

test('the served Fairy-Stockfish patch and recipe are the ones the build uses', () => {
  const served = join(engines, 'fairy-stockfish');
  assert.equal(
    readFileSync(join(served, 'fairy-stockfish-atomic-xiangqi.patch'), 'utf8'),
    readFileSync(join(root, 'fairy-stockfish-atomic-xiangqi.patch'), 'utf8'),
  );
  const recipe = readFileSync(
    join(root, 'scripts/engine-wasm/build-fairy-stockfish-wasm.sh'),
    'utf8',
  );
  assert.equal(readFileSync(join(served, 'build-fairy-stockfish-wasm.sh'), 'utf8'), recipe);
  assert.match(recipe, /COMMIT=\$\{1:-db432abaf83a1e7c265ff9c8554f83977d3441f5\}/);
});

test('no network file is committed under the served engine directory', () => {
  // Nets are fetched at build time from a pinned public source (net.json), so a
  // tracked weights file is either a leftover or one whose licence nobody pinned.
  const tracked = execFileSync('git', ['ls-files', 'apps/web/public/engine'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => /\.(nnue|bin|lz4|data|onnx)$/.test(file));
  assert.deepEqual(tracked, []);
});

// The CC0 grant for the xiangqi net is a statement in the Pikafish Networks
// README; a link to a branch can change under us, a link to a commit cannot.
const CC0_STATEMENT =
  'https://github.com/official-pikafish/Networks/blob/a238f8da2df269c28fec0e2bd2ca0ffd241f83fe/README.md';

function cc0CitationProblems(text) {
  const problems = [];
  if (!text.includes(CC0_STATEMENT)) problems.push('does not cite the CC0 statement at its commit');
  for (const [link] of text.matchAll(
    /https:\/\/github\.com\/[^\s)]+\/(?:blob|tree)\/(?:master|main)\/[^\s)]*/g,
  )) {
    problems.push(`links a branch: ${link}`);
  }
  return problems;
}

test('the xiangqi net notice cites its CC0 statement at a pinned commit', () => {
  assert.deepEqual(
    cc0CitationProblems(readFileSync(join(engines, 'pikafish/NNUE-License.md'), 'utf8')),
    [],
  );
});

test('the CC0 citation check catches a branch link (planted)', () => {
  assert.deepEqual(
    cc0CitationProblems(
      'See https://github.com/official-pikafish/Networks/blob/master/README.md for the licence.',
    ),
    [
      'does not cite the CC0 statement at its commit',
      'links a branch: https://github.com/official-pikafish/Networks/blob/master/README.md',
    ],
  );
});

// Our tagged copies of four upstream engines (verified 2026-11-28 with
// `git ls-remote`: each tag is the commit the build pins). Every source
// direction for one of them names the tag as where to get the exact source,
// beside the upstream credit. A pin bump fails the tag check below until the
// fork carries a mistboard-<first 12> tag at the new commit and this table and
// the directions move with it. Blind spot: offline, so it cannot see whether
// the tag still exists on GitHub.
const FORK_TAGS = [
  {
    url: 'https://github.com/brianhliou/Fairy-Stockfish/tree/mistboard-1b5bdd40499b',
    pins: [
      'fairy-stockfish-xiangqi.ref',
      'fairy-stockfish-duck-xiangqi.ref',
      'fairy-stockfish-atomic-xiangqi.ref',
    ],
    directions: ['SOURCE.md', 'apps/web/src/engine-credits.ts'],
  },
  {
    url: 'https://github.com/brianhliou/fairy-stockfish.wasm/tree/mistboard-db432abaf83a',
    pins: ['scripts/engine-wasm/build-fairy-stockfish-wasm.sh'],
    directions: ['apps/web/public/engine/fairy-stockfish/README.md'],
  },
  {
    url: 'https://github.com/brianhliou/pikafish-jieqi-wasm/tree/mistboard-6a59ee2f7b10',
    pins: ['pikafish.ref'],
    directions: [
      'SOURCE.md',
      'apps/web/public/engine/pikafish/README.md',
      'apps/web/src/engine-credits.ts',
    ],
  },
  {
    url: 'https://github.com/brianhliou/rapfi/tree/mistboard-1387d1131219',
    pins: ['rapfi.ref'],
    directions: [
      'SOURCE.md',
      'apps/web/public/engine/rapfi/THIRD_PARTY.md',
      'apps/web/src/engine-credits.ts',
    ],
  },
];

/** The commit a pin file names: a .ref's first line, or the wasm recipe's default COMMIT. */
function pinnedCommit(file, text) {
  if (file.endsWith('.ref')) return text.split('\n')[0].trim();
  return text.match(/COMMIT=\$\{1:-([0-9a-f]{40})\}/)?.[1] ?? '';
}

/**
 * The problems with the fork-tag directions. `read(path)` returns a file's text
 * (SOURCE.md is the generated release notice); empty when complete.
 */
function forkTagProblems(read, forks = FORK_TAGS) {
  const problems = [];
  for (const fork of forks) {
    const tag = fork.url.slice(fork.url.lastIndexOf('/') + 1);
    for (const pin of fork.pins) {
      const sha = pinnedCommit(pin, read(pin));
      if (tag !== `mistboard-${sha.slice(0, 12)}`) {
        problems.push(`${pin} pins ${sha}, not the commit ${tag} names`);
      }
    }
    for (const direction of fork.directions) {
      if (!read(direction).includes(fork.url))
        problems.push(`${direction} does not name ${fork.url}`);
    }
  }
  return problems;
}

const sourceNotice = () =>
  execFileSync('sh', [join(root, 'scripts/engine-assets.sh'), 'notice'], {
    cwd: root,
    encoding: 'utf8',
  });

test('every source direction for a forked engine names our tag at the pinned commit', () => {
  const notice = sourceNotice();
  const read = (path) => (path === 'SOURCE.md' ? notice : readFileSync(join(root, path), 'utf8'));
  assert.deepEqual(forkTagProblems(read), []);
});

test('the fork-tag check catches an upstream-only direction and a moved pin (planted)', () => {
  const files = {
    'SOURCE.md': `  Source: https://github.com/dotb1ue/rapfi/tree/1387d11312190ec66665d361ff07a7c70221b78a\n`,
    'apps/web/public/engine/rapfi/THIRD_PARTY.md':
      'Source: https://github.com/brianhliou/rapfi/tree/mistboard-1387d1131219\n',
    'apps/web/src/engine-credits.ts': "'https://github.com/dotb1ue/rapfi'\n",
    'rapfi.ref': 'ffffffffffff0ec66665d361ff07a7c70221b78a\n# moved\n',
  };
  const rapfi = FORK_TAGS.find((fork) => fork.pins.includes('rapfi.ref'));
  assert.deepEqual(
    forkTagProblems((path) => files[path], [rapfi]),
    [
      'rapfi.ref pins ffffffffffff0ec66665d361ff07a7c70221b78a, not the commit mistboard-1387d1131219 names',
      `SOURCE.md does not name ${rapfi.url}`,
      `apps/web/src/engine-credits.ts does not name ${rapfi.url}`,
    ],
  );
});
