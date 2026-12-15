// Per-chunk English catalog (#1404, part 2). The English strings once shipped
// as one chunk, about 62 KB brotli, that every page preloaded before mount,
// though the home page names about a tenth of the keys. This plugin ships each
// key with the code that names it.
//
// How it works, in the client production build only:
// - src/i18n/en-catalog.ts is replaced by a shared object, globalThis.__mbEn.
// - Each emitted chunk gets a prepended statement that adds to that object the
//   English strings its code names: every string literal equal to a key, and
//   every template or `+` concatenation with a static prefix (`puzzle.tagName.${id}`)
//   expanded to the keys it can produce.
// - A key a chunk's static imports already carry is left out: ES modules run a
//   chunk's static imports before the chunk, so their strings are registered
//   first. Chunks in one import cycle each keep their own copy.
// - Keys built at runtime with no usable static prefix (`${key}One`) must be
//   listed in src/i18n/dynamic-keys.json with the keys they can produce, or the
//   build fails. Type casts to a key type are listed there too, and a test
//   fails on an unlisted one (src/i18n/en-catalog-split.test.ts).
// - After minification the emitted chunks are parsed again, and the build fails
//   if any chunk names a key that neither it nor a chunk it statically imports
//   carries.
//
// Dev, vitest, SSR and the prerender read the full English module unchanged.

import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RolldownMagicString } from 'rolldown';
import { parseAst } from 'vite';

export const EN_GLOBAL = '__mbEn';
// A static-prefix template that matches more keys than this is treated as a
// runtime key and must be listed in the manifest.
export const PATTERN_MATCH_LIMIT = 64;

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(WEB_ROOT, '../..');
export const EN_MODULE = resolve(WEB_ROOT, 'src/i18n/en-catalog.ts');
export const DYNAMIC_KEYS_MANIFEST = resolve(WEB_ROOT, 'src/i18n/dynamic-keys.json');
// The per-domain English modules; none may reach a client chunk.
const ENGLISH_DOMAIN_MODULE = /[\\/]src[\\/]i18n[\\/]catalogs[\\/][a-z]+\.ts$/;

const CLIENT_EN_MODULE = `export const EN = globalThis.${EN_GLOBAL} || (globalThis.${EN_GLOBAL} = {});\n`;

/** Repo-relative path of a module id, the form the manifest uses. */
export function repoPath(id) {
  return relative(REPO_ROOT, id.split('?')[0]).split('\\').join('/');
}

export async function loadEnglish() {
  const { tsImport } = await import('tsx/esm/api');
  const { EN } = await tsImport(EN_MODULE, import.meta.url);
  return EN;
}

export function readManifest(path = DYNAMIC_KEYS_MANIFEST) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

// --- scanning --------------------------------------------------------------

function walk(node, parent, visit) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, node, visit);
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walk(value, node, visit);
    }
  }
}

function isStringLiteral(node) {
  return node?.type === 'Literal' && typeof node.value === 'string';
}

/** A string literal's value, or a template's with no expressions (the minifier writes those). */
function staticString(node) {
  if (isStringLiteral(node)) return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
}

// A property name or import path is not a value: `{ 'nav.home': ... }` in a zh
// catalog names a key without using its English string.
function isNameNotValue(node, parent) {
  if (!parent) return false;
  if ((parent.type === 'Property' || parent.type === 'PropertyDefinition') && parent.key === node) {
    return !parent.computed;
  }
  if (parent.type === 'MethodDefinition' && parent.key === node) return !parent.computed;
  if (parent.type === 'ImportExpression' && parent.source === node) return true;
  return (
    parent.type === 'ImportDeclaration' ||
    parent.type === 'ExportNamedDeclaration' ||
    parent.type === 'ExportAllDeclaration' ||
    parent.type === 'ImportSpecifier' ||
    parent.type === 'ExportSpecifier'
  );
}

/** A string-building expression as parts: strings are static, null is dynamic. */
function expressionParts(node) {
  if (isStringLiteral(node)) return [node.value];
  if (node.type === 'TemplateLiteral') {
    const parts = [];
    node.quasis.forEach((quasi, index) => {
      parts.push(quasi.value.cooked ?? quasi.value.raw);
      if (index < node.expressions.length) parts.push(...expressionParts(node.expressions[index]));
    });
    return parts;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return [...expressionParts(node.left), ...expressionParts(node.right)];
  }
  return [null];
}

function isConcat(node) {
  return node?.type === 'BinaryExpression' && node.operator === '+';
}

function normalizeParts(parts) {
  const out = [];
  for (const part of parts) {
    const last = out[out.length - 1];
    if (part === null) {
      if (last !== null || out.length === 0) out.push(null);
    } else if (part !== '') {
      if (typeof last === 'string') out[out.length - 1] = last + part;
      else out.push(part);
    }
  }
  return out;
}

/** The manifest's spelling of a pattern: `live.xmj.tai.${}`. */
export function patternSource(parts) {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the manifest writes a dynamic part as `${}` text.
  return parts.map((part) => (part === null ? '${}' : part)).join('');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function patternMatches(parts, keyList) {
  const regex = new RegExp(
    `^${parts.map((part) => (part === null ? '[^]*' : escapeRegExp(part))).join('')}$`,
  );
  return keyList.filter((key) => regex.test(key));
}

/**
 * Keys a piece of JavaScript names. `literals` are string literals equal to a
 * key. `patterns` are templates and concatenations that can produce a key.
 * An `anchored` one starts with a static prefix holding a dot, the shape of a
 * key family (`puzzle.tagName.${id}`); the rest (`${a}-${b}`, `${n}k`) are
 * nearly always not keys and count only when the manifest lists them. Source
 * that hands such a template to t() fails en-catalog-split.test.ts unless it
 * is listed. A template with no static text, such as `${a}${b}`, is not read
 * at all.
 */
export function collectKeyUses(code, keySet, keyList, { lang = 'js' } = {}) {
  const ast = parseAst(code, { lang, sourceType: 'module' });
  const literals = new Set();
  const patterns = [];
  walk(ast, null, (node, parent) => {
    if (isStringLiteral(node)) {
      if (keySet.has(node.value) && !isNameNotValue(node, parent)) literals.add(node.value);
      return;
    }
    const template = node.type === 'TemplateLiteral';
    if (!template && !isConcat(node)) return;
    // The outermost string expression is read whole; its parts are skipped
    // here but still walked for literals inside their own expressions.
    if (isConcat(parent) || (parent?.type === 'TemplateLiteral' && template)) return;
    if (template && node.expressions.length === 0) {
      const value = node.quasis[0].value.cooked;
      if (keySet.has(value)) literals.add(value);
      return;
    }
    const parts = normalizeParts(expressionParts(node));
    if (!parts.some((part) => typeof part === 'string')) return;
    if (!parts.includes(null)) {
      const value = parts.join('');
      if (keySet.has(value)) literals.add(value);
      return;
    }
    const matches = patternMatches(parts, keyList);
    if (matches.length === 0) return;
    const prefix = typeof parts[0] === 'string' ? parts[0] : '';
    patterns.push({ source: patternSource(parts), matches, anchored: prefix.includes('.') });
  });
  return { literals, patterns };
}

// --- planning --------------------------------------------------------------

/** Static import closure of each chunk, over chunks in the bundle only. */
function closures(chunks) {
  const memo = new Map();
  const closureOf = (file) => {
    const cached = memo.get(file);
    if (cached) return cached;
    const seen = new Set();
    const stack = [...(chunks[file]?.imports ?? [])];
    while (stack.length > 0) {
      const next = stack.pop();
      if (seen.has(next) || !chunks[next]) continue;
      seen.add(next);
      stack.push(...(chunks[next].imports ?? []));
    }
    memo.set(file, seen);
    return seen;
  };
  for (const file of Object.keys(chunks)) closureOf(file);
  return memo;
}

/**
 * Chunks guaranteed to have run before `file` runs: its static import closure,
 * less the chunks in an import cycle with it (their order depends on which
 * one the page reaches first).
 */
export function chunksRunBefore(chunks) {
  const closure = closures(chunks);
  const before = {};
  for (const file of Object.keys(chunks)) {
    before[file] = [...closure.get(file)].filter((dep) => !closure.get(dep).has(file));
  }
  return before;
}

/**
 * Keys each chunk must carry: the keys its code names, less those a chunk that
 * runs before it already carries. `chunks[file] = { imports, keys }`.
 */
export function planPayloads(chunks) {
  const before = chunksRunBefore(chunks);
  const payloads = {};
  const done = new Set();
  const visiting = new Set();
  const plan = (file) => {
    if (done.has(file)) return;
    visiting.add(file);
    const carried = new Set();
    for (const dep of before[file]) {
      if (!visiting.has(dep)) plan(dep);
      for (const key of payloads[dep] ?? []) carried.add(key);
    }
    payloads[file] = [...new Set(chunks[file].keys)].filter((key) => !carried.has(key)).sort();
    visiting.delete(file);
    done.add(file);
  };
  for (const file of Object.keys(chunks)) plan(file);
  return payloads;
}

/**
 * Keys a chunk names that neither it nor a chunk run before it carries.
 * `chunks[file] = { imports, used, payload }`.
 */
export function payloadMisses(chunks) {
  const before = chunksRunBefore(chunks);
  const misses = [];
  for (const [file, chunk] of Object.entries(chunks)) {
    const available = new Set(chunk.payload);
    for (const dep of before[file]) for (const key of chunks[dep].payload) available.add(key);
    for (const key of chunk.used) {
      if (!available.has(key)) misses.push(`${file}: "${key}"`);
    }
  }
  return misses.sort();
}

export function payloadCode(keys, english) {
  const strings = {};
  for (const key of keys) strings[key] = english[key];
  const json = JSON.stringify(strings);
  return `Object.assign(globalThis.${EN_GLOBAL}||(globalThis.${EN_GLOBAL}={}),JSON.parse(${JSON.stringify(json)}));\n`;
}

/** The English keys an emitted chunk registers, read back from its code. */
export function extractPayloadKeys(code) {
  const keys = new Set();
  if (!code.includes(EN_GLOBAL)) return keys;
  const ast = parseAst(code, { lang: 'js', sourceType: 'module' });
  walk(ast, null, (node, parent) => {
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      node.callee.object.name === 'JSON' &&
      node.callee.property.name === 'parse' &&
      staticString(node.arguments[0]) !== undefined &&
      parent?.type === 'CallExpression' &&
      code.slice(parent.start, parent.end).includes(EN_GLOBAL)
    ) {
      for (const key of Object.keys(JSON.parse(staticString(node.arguments[0])))) keys.add(key);
    }
  });
  return keys;
}

// --- the dynamic-key manifest ---------------------------------------------

/**
 * The keys each file's patterns produce, and the problems found: an anchored
 * pattern too broad to expand, a listed key that does not exist, an entry no
 * code matched. A manifest entry replaces the pattern's own expansion.
 * `sites` = [{ file, source, matches, anchored }].
 */
export function resolveTemplateEntries(sites, manifest, keySet, limit = PATTERN_MATCH_LIMIT) {
  const entries = manifest.templates ?? [];
  const used = new Set();
  const keysByFile = new Map();
  const problems = [];
  const add = (file, keys) => {
    if (!keysByFile.has(file)) keysByFile.set(file, new Set());
    for (const key of keys) keysByFile.get(file).add(key);
  };
  for (const site of sites) {
    const index = entries.findIndex((e) => e.file === site.file && e.pattern === site.source);
    if (index !== -1) {
      used.add(index);
      const keys = entries[index].keys ?? [];
      for (const key of keys) {
        if (!keySet.has(key))
          problems.push(`${site.file}: manifest key "${key}" is not in the catalog`);
      }
      add(site.file, keys);
    } else if (site.anchored && site.matches.length > limit) {
      problems.push(
        `${site.file}: \`${site.source}\` can build ${site.matches.length} keys; list the ones it builds in src/i18n/dynamic-keys.json`,
      );
    } else if (site.anchored) {
      add(site.file, site.matches);
    }
  }
  entries.forEach((entry, index) => {
    if (!used.has(index)) {
      problems.push(
        `${entry.file}: manifest entry \`${entry.pattern}\` matches no code; remove it`,
      );
    }
  });
  return { keysByFile, problems };
}

const KEY_TYPE = /^(I18nKey|[A-Z][A-Za-z]*I18nKey|TenantReasonKey|TenantSeatKey)$/;

function namesKeyType(type) {
  let found = false;
  walk(type, null, (node) => {
    if (node.type === 'TSTypeReference' && node.typeName?.type === 'Identifier') {
      if (KEY_TYPE.test(node.typeName.name)) found = true;
    }
  });
  return found;
}

/** Type assertions to a key type in a TypeScript source: `x as I18nKey`. */
export function keyCastSites(source, file) {
  const ast = parseAst(source, { lang: 'ts', sourceType: 'module' });
  const sites = [];
  walk(ast, null, (node) => {
    if (
      (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') &&
      namesKeyType(node.typeAnnotation)
    ) {
      sites.push({ file, expression: source.slice(node.start, node.end) });
    }
  });
  return sites;
}

/**
 * Templates handed straight to t() whose static text cannot anchor them to a
 * key family (`t(\`${key}One\`)`): TypeScript accepts them when `key` is a
 * union of literals, and the build reads them only through the manifest.
 */
export function unanchoredKeyArguments(source, file) {
  const ast = parseAst(source, { lang: 'ts', sourceType: 'module' });
  const sites = [];
  const visitArgument = (node) => {
    if (!node) return;
    if (node.type === 'ConditionalExpression') {
      visitArgument(node.consequent);
      visitArgument(node.alternate);
    } else if (node.type === 'LogicalExpression') {
      visitArgument(node.left);
      visitArgument(node.right);
    } else if (
      node.type === 'TSAsExpression' ||
      node.type === 'TSSatisfiesExpression' ||
      node.type === 'TSNonNullExpression' ||
      node.type === 'ParenthesizedExpression'
    ) {
      visitArgument(node.expression);
    } else if (node.type === 'TemplateLiteral' || isConcat(node)) {
      const parts = normalizeParts(expressionParts(node));
      if (!parts.includes(null)) return;
      const prefix = typeof parts[0] === 'string' ? parts[0] : '';
      if (!prefix.includes('.')) sites.push({ file, pattern: patternSource(parts) });
    }
  };
  walk(ast, null, (node) => {
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 't'
    ) {
      visitArgument(node.arguments[0]);
    }
  });
  return sites;
}

/** Unanchored t() templates the manifest does not list. */
export function unanchoredManifestProblems(sites, manifest) {
  const entries = manifest.templates ?? [];
  return sites
    .filter((site) => !entries.some((e) => e.file === site.file && e.pattern === site.pattern))
    .map(
      (site) =>
        `${site.file}: t(\`${site.pattern}\`) builds a key with no static prefix; list the keys it builds in src/i18n/dynamic-keys.json`,
    );
}

/** Unlisted casts and stale cast entries. */
export function castManifestProblems(sites, manifest) {
  const entries = manifest.casts ?? [];
  const problems = [];
  const used = new Set();
  for (const site of sites) {
    const index = entries.findIndex(
      (e) => e.file === site.file && e.expression === site.expression,
    );
    if (index === -1) {
      problems.push(
        `${site.file}: \`${site.expression}\` casts to a key type; list it in src/i18n/dynamic-keys.json`,
      );
    } else used.add(index);
  }
  entries.forEach((entry, index) => {
    if (!used.has(index))
      problems.push(`${entry.file}: cast entry \`${entry.expression}\` matches no code`);
  });
  return problems;
}

// --- the plugin ------------------------------------------------------------

/**
 * @param {{ plantMissingKey?: string }} [options] plantMissingKey drops one key
 *   from every payload after planning; the output check must then fail. The
 *   env var MB_EN_SPLIT_PLANT_MISSING does the same for a whole build.
 */
export function enCatalogSplit(options = {}) {
  const plant = options.plantMissingKey ?? process.env.MB_EN_SPLIT_PLANT_MISSING;
  let english;
  let keySet;
  let keyList;
  let manifest;
  let plan = null;

  const buildPlan = (renderedChunks) => {
    const chunks = {};
    const sites = [];
    const moduleFiles = new Map();
    const leaks = [];
    for (const chunk of Object.values(renderedChunks)) {
      const keys = new Set();
      for (const [id, module] of Object.entries(chunk.modules)) {
        if (!module.code) continue;
        if (ENGLISH_DOMAIN_MODULE.test(id.split('?')[0])) {
          leaks.push(`${chunk.fileName}: ${repoPath(id)}`);
        }
        const uses = collectKeyUses(module.code, keySet, keyList);
        for (const key of uses.literals) keys.add(key);
        for (const pattern of uses.patterns) sites.push({ file: repoPath(id), ...pattern });
        moduleFiles.set(repoPath(id), chunk.fileName);
      }
      chunks[chunk.fileName] = { imports: chunk.imports, keys };
    }
    const { keysByFile, problems } = resolveTemplateEntries(sites, manifest, keySet);
    if (leaks.length > 0) {
      problems.push(`English catalog modules reached the client bundle:\n  ${leaks.join('\n  ')}`);
    }
    for (const [file, keys] of keysByFile) {
      const target = chunks[moduleFiles.get(file)];
      for (const key of keys) target.keys.add(key);
    }
    const payloads = planPayloads(chunks);
    if (plant) {
      for (const file of Object.keys(payloads))
        payloads[file] = payloads[file].filter((k) => k !== plant);
    }
    return { payloads, problems };
  };

  return {
    name: 'mistboard:en-catalog-split',
    apply: 'build',
    applyToEnvironment: (environment) => environment.name === 'client',
    async buildStart() {
      english = await loadEnglish();
      keyList = Object.keys(english);
      keySet = new Set(keyList);
      manifest = readManifest();
    },
    load(id) {
      if (id.split('?')[0] === EN_MODULE) return CLIENT_EN_MODULE;
      return null;
    },
    renderStart() {
      plan = null;
    },
    renderChunk(code, chunk, _outputOptions, meta) {
      plan ??= buildPlan(meta.chunks);
      if (plan.problems.length > 0) {
        this.error(`English catalog split (#1404):\n  ${plan.problems.join('\n  ')}`);
      }
      const keys = plan.payloads[chunk.fileName];
      if (!keys || keys.length === 0) return null;
      const out = new RolldownMagicString(code);
      out.prepend(payloadCode(keys, english));
      return out;
    },
    generateBundle(_outputOptions, bundle) {
      const chunks = {};
      for (const [file, out] of Object.entries(bundle)) {
        if (out.type !== 'chunk') continue;
        const uses = collectKeyUses(out.code, keySet, keyList);
        const used = new Set(uses.literals);
        for (const pattern of uses.patterns) {
          if (pattern.anchored && pattern.matches.length <= PATTERN_MATCH_LIMIT) {
            for (const key of pattern.matches) used.add(key);
          }
        }
        chunks[file] = { imports: out.imports, used, payload: extractPayloadKeys(out.code) };
      }
      const misses = payloadMisses(chunks);
      if (misses.length > 0) {
        this.error(
          `English catalog split (#1404): ${misses.length} key(s) used where no loaded chunk carries the string:\n  ${misses.slice(0, 40).join('\n  ')}`,
        );
      }
    },
  };
}
