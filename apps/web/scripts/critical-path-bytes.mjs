#!/usr/bin/env node
// Lab bytes on the critical path of three pages, read from a production build
// (#1404). For each page it reports the JS a cold load fetches before the page
// mounts (brotli, quality 11, each file compressed on its own as a CDN
// would), how much of that is English copy, and the modulepreload links in
// the page's HTML.
//
// - home    `/`: dist/index.html plus the static closure of the entry and
//           src/landing.ts (main.ts awaits landing.js before first render).
// - room    a Xiangqi live room: the server sends the dist/index.html shell,
//           and the room mounts after src/live-xiangqi.ts and its closure.
// - article a prerendered article: dist/blog/<slug>.html with its entry and
//           modulepreloads, plus the closure of src/pages-static.ts.
//
// English copy: before the split, the `catalog-*.js` chunk; after it, the
// per-chunk `globalThis.__mbEn` statements (en-catalog-split.mjs), each
// compressed alone. Lab bytes only: no network, no timing.
//
// Usage: node scripts/critical-path-bytes.mjs [--dist dist] [--label name]
//          [--commit sha] [--article slug] [--out file.json]

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { parseAst } from 'vite';

const DEFAULT_ARTICLE = 'ab-jchess-vs-jqe';
const EN_GLOBAL = '__mbEn';
const PRELOAD = /<link\b[^>]*\brel=["']?modulepreload\b[^>]*>/gi;
const HREF = /\bhref=["']?\/?([^"'\s>]+)/i;
const SCRIPT = /<script\b[^>]*\btype=["']?module\b[^>]*\bsrc=["']?\/?([^"'\s>]+)/gi;

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

export function brotli(buffer) {
  return brotliCompressSync(buffer, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
    },
  }).length;
}

/** Module scripts and modulepreload hrefs of a page, as dist-relative files. */
export function htmlScripts(html) {
  const scripts = [...html.matchAll(SCRIPT)].map((m) => m[1]);
  const preloads = (html.match(PRELOAD) ?? []).map((tag) => HREF.exec(tag)?.[1]).filter(Boolean);
  return { scripts, preloads };
}

/** Static closure, by output file, of manifest entries or files. */
export function fileClosure(manifest, roots) {
  const byFile = new Map(Object.values(manifest).map((entry) => [entry.file, entry]));
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const root = stack.pop();
    const entry = manifest[root] ?? byFile.get(root);
    if (!entry || seen.has(entry.file)) continue;
    seen.add(entry.file);
    for (const dep of entry.imports ?? []) stack.push(dep);
  }
  return seen;
}

/** Source text of the English-copy statements in an emitted chunk. */
export function englishStatements(code) {
  if (!code.includes(EN_GLOBAL)) return [];
  const statements = [];
  for (const node of parseAst(code, { lang: 'js', sourceType: 'module' }).body) {
    const text = code.slice(node.start, node.end);
    if (node.type === 'ExpressionStatement' && text.includes(`globalThis.${EN_GLOBAL}`)) {
      statements.push(text);
    }
  }
  return statements;
}

export function measurePage(dist, manifest, { html, roots }) {
  const page = htmlScripts(html);
  const files = new Set([...page.scripts, ...page.preloads].filter((f) => f.endsWith('.js')));
  for (const file of fileClosure(manifest, [...page.scripts, ...roots])) files.add(file);
  let jsBr = 0;
  let catalogBr = 0;
  for (const file of [...files].sort()) {
    const code = readFileSync(resolve(dist, file));
    jsBr += brotli(code);
    if (/^assets\/catalog-[^/]+\.js$/.test(file)) catalogBr += brotli(code);
    for (const statement of englishStatements(code.toString('utf-8'))) {
      catalogBr += brotli(Buffer.from(statement));
    }
  }
  return {
    jsBrotliBytes: jsBr,
    englishCatalogBrotliBytes: catalogBr,
    jsFiles: files.size,
    modulepreloads: page.preloads.length,
  };
}

export function measureBuild(dist, { article = DEFAULT_ARTICLE } = {}) {
  const manifest = JSON.parse(readFileSync(resolve(dist, '.vite/manifest.json'), 'utf-8'));
  const shell = readFileSync(resolve(dist, 'index.html'), 'utf-8');
  const articleHtml = readFileSync(resolve(dist, `blog/${article}.html`), 'utf-8');
  return {
    home: measurePage(dist, manifest, { html: shell, roots: ['src/landing.ts'] }),
    room: measurePage(dist, manifest, { html: shell, roots: ['src/live-xiangqi.ts'] }),
    article: {
      slug: article,
      ...measurePage(dist, manifest, { html: articleHtml, roots: ['src/pages-static.ts'] }),
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = args(process.argv.slice(2));
  const dist = resolve(opts.dist ?? 'dist');
  const record = {
    label: opts.label ?? null,
    commit: opts.commit ?? null,
    measuredAt: new Date().toISOString().slice(0, 10),
    method:
      'apps/web/scripts/critical-path-bytes.mjs: brotli q11 per file, JS fetched before mount (HTML scripts + modulepreloads + static closure of the mount module); lab bytes, no timing',
    pages: measureBuild(dist, { article: opts.article }),
  };
  const json = `${JSON.stringify(record, null, 2)}\n`;
  if (opts.out) writeFileSync(opts.out, json);
  process.stdout.write(json);
}
