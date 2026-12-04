#!/usr/bin/env node
// Package a miner working tree as it is on disk (tracked, modified and new
// files alike) for the box, and record what was packed.
//
//   node scripts/aws-mine/bundle.mjs --source <checkout> --out <bundle.tgz>
//
// The file set is the Modal launcher's: packages/game/src (tests left out),
// the miner's static import closure, package.json and the launcher itself,
// listed by copied_files() in scripts/modal/xiangqi_corpus_mine.py run against
// <checkout>. So `sourceTree` here equals the Modal manifest's `sourceTree`
// for the same tree. Added: pikafish.ref and pikafish-cc0-net.patch from
// <checkout> (the box builds the engine from them) and this directory's box
// scripts under aws-mine/ (hashed apart as `launcherTree`).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const ENGINE_FILES = ['pikafish.ref', 'pikafish-cc0-net.patch'];

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** sha256 of the canonical JSON of {path: sha256}, as tree_hash() in the Modal launcher. */
export function treeHash(hashes) {
  const sorted = Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => (a < b ? -1 : 1)));
  return sha256(JSON.stringify(sorted));
}

export function minerFiles(source) {
  const script = [
    'import json, sys',
    'from pathlib import Path',
    `sys.path.insert(0, ${JSON.stringify(join(REPO, 'scripts/modal'))})`,
    'import xiangqi_corpus_mine as m',
    'print(json.dumps(m.copied_files(Path(sys.argv[1]))))',
  ].join('\n');
  const files = JSON.parse(execFileSync('python3', ['-c', script, source], { encoding: 'utf8' }));
  // The launcher is in the Modal set but a checkout may predate it.
  return files.filter((f) => existsSync(join(source, f)));
}

function launcherFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (!name.endsWith('.test.mjs') && name !== 'README.md') out.push(relative(HERE, path));
    }
  };
  walk(HERE);
  return out.sort();
}

export function bundle({ source, out }) {
  const src = resolve(source);
  for (const f of ENGINE_FILES)
    if (!existsSync(join(src, f))) throw new Error(`${src} has no ${f}`);
  const miner = minerFiles(src);
  const sourceHashes = Object.fromEntries(
    miner.map((f) => [f, sha256(readFileSync(join(src, f)))]),
  );
  const engineHashes = Object.fromEntries(
    ENGINE_FILES.map((f) => [f, sha256(readFileSync(join(src, f)))]),
  );
  const launcher = launcherFiles();
  const launcherHashes = Object.fromEntries(
    launcher.map((f) => [`aws-mine/${f}`, sha256(readFileSync(join(HERE, f)))]),
  );
  const stage = mkdtempSync(join(tmpdir(), 'aws-mine-bundle-'));
  try {
    for (const f of [...miner, ...ENGINE_FILES]) {
      mkdirSync(dirname(join(stage, f)), { recursive: true });
      copyFileSync(join(src, f), join(stage, f));
    }
    for (const f of launcher) {
      mkdirSync(dirname(join(stage, 'aws-mine', f)), { recursive: true });
      copyFileSync(join(HERE, f), join(stage, 'aws-mine', f));
    }
    const manifest = {
      kind: 'xiangqi-corpus-mine-aws-bundle',
      source: src,
      sourceGitHead: gitHead(src),
      sourceTree: treeHash(sourceHashes),
      launcherTree: treeHash(launcherHashes),
      contentHash: treeHash({ ...sourceHashes, ...engineHashes, ...launcherHashes }),
      files: { ...sourceHashes, ...engineHashes, ...launcherHashes },
    };
    writeFileSync(join(stage, 'bundle-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(dirname(resolve(out)), { recursive: true });
    execFileSync('tar', ['-czf', resolve(out), '-C', stage, '.'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const { files, ...summary } = manifest;
    return {
      ...summary,
      fileCount: Object.keys(files).length,
      bundleSha256: sha256(readFileSync(resolve(out))),
      path: resolve(out),
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function gitHead(dir) {
  try {
    const head = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', dir, 'status', '--porcelain'], {
      encoding: 'utf8',
    }).trim();
    return dirty ? `${head}+dirty` : head;
  } catch {
    return null;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { parseArgs } = await import('./lib/config.mjs');
  const args = parseArgs(process.argv.slice(2));
  if (!args.source || !args.out)
    throw new Error('--source <checkout> --out <bundle.tgz> are required');
  console.log(JSON.stringify(bundle({ source: args.source, out: args.out }), null, 2));
}
