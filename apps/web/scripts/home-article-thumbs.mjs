#!/usr/bin/env node
// Writes the homepage copy of every article photo thumbnail:
// public/article-thumbs/<path>.{jpg,png,webp} -> public/article-thumbs/home/<path>.webp
//
// The homepage card is at most ~280 x 175 CSS px, so each copy is scaled (never
// up) until it covers 560 x 350, twice that box, and encoded as WebP. The copies
// are committed: the build host has no image encoder. Needs `cwebp` and macOS
// `sips` (brew install webp). Skips a copy newer than its source unless --force.
//
//   npm run thumbs:home --workspace @mistboard/web [-- --force]
//
// home-article-thumb.test.ts fails when a photo thumbnail has no copy.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(WEB, 'public');
const TARGET_WIDTH = 560;
const TARGET_HEIGHT = 350;
const QUALITY = '80';
const force = process.argv.includes('--force');

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|mts)$/.test(entry.name) && !entry.name.includes('.test.')) out.push(path);
  }
  return out;
}

const THUMB =
  /thumbnail:\s*\{\s*kind:\s*['"]image['"],\s*src:\s*['"](\/article-thumbs\/[^'"]+)['"]/g;
const srcs = new Set();
for (const file of [...sourceFiles(join(WEB, 'src/articles')), join(WEB, 'src/articles-data.ts')]) {
  for (const match of readFileSync(file, 'utf8').matchAll(THUMB)) srcs.add(match[1]);
}

function dimensions(path) {
  const out = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path], {
    encoding: 'utf8',
  });
  const width = Number(/pixelWidth:\s*(\d+)/.exec(out)?.[1]);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(out)?.[1]);
  if (!width || !height) throw new Error(`no size for ${path}`);
  return { width, height };
}

let written = 0;
for (const src of [...srcs].sort()) {
  const match = /^\/article-thumbs\/(.+)\.(?:jpe?g|png|webp)$/i.exec(src);
  if (!match) continue;
  const input = join(PUBLIC, src);
  const output = join(PUBLIC, 'article-thumbs/home', `${match[1]}.webp`);
  try {
    if (!force && statSync(output).mtimeMs >= statSync(input).mtimeMs) continue;
  } catch {
    // No copy yet.
  }
  const { width, height } = dimensions(input);
  const scale = Math.min(1, Math.max(TARGET_WIDTH / width, TARGET_HEIGHT / height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  mkdirSync(dirname(output), { recursive: true });
  execFileSync('cwebp', [
    '-quiet',
    '-q',
    QUALITY,
    '-resize',
    String(w),
    String(h),
    input,
    '-o',
    output,
  ]);
  console.log(`${src} ${width}x${height} -> ${w}x${h} ${statSync(output).size} B`);
  written += 1;
}
console.log(`${written} written, ${srcs.size} photo thumbnails`);
