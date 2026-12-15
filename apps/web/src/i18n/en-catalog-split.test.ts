// The per-chunk English catalog (scripts/en-catalog-split.mjs, #1404). The
// build fails when an emitted chunk names a key that neither it nor a chunk it
// statically imports carries; these tests pin that check and the source rules
// the build cannot see.
//
// Blind spots, named: a key that reaches t() from runtime data typed as a key
// with no cast (a fetched JSON field declared `I18nKey`), and a template with
// no static prefix handed to a wrapper with a key-typed parameter rather than
// to t() itself. Both show the key itself on screen and log an error
// (missingEnglish in catalog.ts), never a blank.
/** biome-ignore-all lint/suspicious/noTemplateCurlyInString: key patterns are written as plain `${}` text. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  castManifestProblems,
  collectKeyUses,
  extractPayloadKeys,
  keyCastSites,
  PATTERN_MATCH_LIMIT,
  payloadCode,
  payloadMisses,
  planPayloads,
  readManifest,
  resolveTemplateEntries,
  unanchoredKeyArguments,
  unanchoredManifestProblems,
} from '../../scripts/en-catalog-split.mjs';
import { appTranslationKeys, type I18nKey, t } from './catalog.js';

const KEYS = ['nav.home', 'nav.play', 'puzzle.tagName.fork', 'puzzle.tagName.pin', 'x.countOne'];
const KEY_SET = new Set(KEYS);
const WEB = resolve(__dirname, '../..');
const REPO = resolve(WEB, '../..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.endsWith('.d.ts')) {
      out.push(path);
    }
  }
  return out;
}

describe('collectKeyUses', () => {
  it('reads key literals as values, not as property names', () => {
    const { literals } = collectKeyUses(
      `const zh = { 'nav.play': '下棋' }; label(t("nav.home"));`,
      KEY_SET,
      KEYS,
    );
    expect([...literals]).toEqual(['nav.home']);
  });

  it('expands an anchored template and leaves unanchored ones to the manifest', () => {
    const { patterns } = collectKeyUses(
      'a(`puzzle.tagName.${id}`); b("puzzle." + kind + ".fork"); c(`${k}One`); d(`${x}px`);',
      KEY_SET,
      KEYS,
    );
    expect(patterns).toEqual([
      {
        source: 'puzzle.tagName.${}',
        matches: ['puzzle.tagName.fork', 'puzzle.tagName.pin'],
        anchored: true,
      },
      { source: 'puzzle.${}.fork', matches: ['puzzle.tagName.fork'], anchored: true },
      { source: '${}One', matches: ['x.countOne'], anchored: false },
    ]);
  });
});

describe('planPayloads', () => {
  it('leaves out keys a statically imported chunk already carries', () => {
    const payloads = planPayloads({
      'entry.js': { imports: ['shared.js'], keys: ['nav.home', 'nav.play'] },
      'shared.js': { imports: [], keys: ['nav.home'] },
      'lazy.js': { imports: ['shared.js'], keys: ['nav.home', 'x.countOne'] },
    });
    expect(payloads).toEqual({
      'entry.js': ['nav.play'],
      'shared.js': ['nav.home'],
      'lazy.js': ['x.countOne'],
    });
  });

  it('keeps a copy in each chunk of an import cycle', () => {
    const payloads = planPayloads({
      'a.js': { imports: ['b.js'], keys: ['nav.home'] },
      'b.js': { imports: ['a.js'], keys: ['nav.home'] },
    });
    expect(payloads).toEqual({ 'a.js': ['nav.home'], 'b.js': ['nav.home'] });
  });
});

describe('payloadMisses', () => {
  const chunks = {
    'entry.js': { imports: ['shared.js'], keys: ['nav.home', 'nav.play'] },
    'shared.js': { imports: [], keys: ['nav.home'] },
  };
  const used = { 'entry.js': ['nav.home', 'nav.play'], 'shared.js': ['nav.home'] };

  it('passes a planned bundle', () => {
    const payloads = planPayloads(chunks);
    const out = Object.fromEntries(
      Object.entries(chunks).map(([file, chunk]) => [
        file,
        { imports: chunk.imports, used: used[file as keyof typeof used], payload: payloads[file] },
      ]),
    );
    expect(payloadMisses(out)).toEqual([]);
  });

  it('fails on a planted missing key', () => {
    const payloads = planPayloads(chunks);
    payloads['shared.js'] = payloads['shared.js'].filter((key) => key !== 'nav.home');
    const out = Object.fromEntries(
      Object.entries(chunks).map(([file, chunk]) => [
        file,
        { imports: chunk.imports, used: used[file as keyof typeof used], payload: payloads[file] },
      ]),
    );
    expect(payloadMisses(out)).toEqual(['entry.js: "nav.home"', 'shared.js: "nav.home"']);
  });

  it('does not count a dynamically imported chunk as loaded', () => {
    expect(
      payloadMisses({
        'entry.js': { imports: [], used: ['nav.home'], payload: [] },
        'lazy.js': { imports: [], used: [], payload: ['nav.home'] },
      }),
    ).toEqual(['entry.js: "nav.home"']);
  });
});

describe('payload code', () => {
  it('reads back the keys it registers, in either quote style', () => {
    const code = payloadCode(['nav.home'], { 'nav.home': 'Home `1`' });
    expect([...extractPayloadKeys(`${code}export const x = 1;`)]).toEqual(['nav.home']);
    const minified =
      'Object.assign(globalThis.__mbEn||(globalThis.__mbEn={}),JSON.parse(`{"nav.play":"Play"}`));';
    expect([...extractPayloadKeys(minified)]).toEqual(['nav.play']);
  });
});

describe('resolveTemplateEntries', () => {
  const site = (source: string, matches: string[], anchored: boolean) => ({
    file: 'apps/web/src/a.ts',
    source,
    matches,
    anchored,
  });

  it('fails an anchored template too broad to expand, an unknown key and a stale entry', () => {
    const wide = Array.from({ length: PATTERN_MATCH_LIMIT + 1 }, (_, i) => `nav.k${i}`);
    const { problems } = resolveTemplateEntries(
      [site('nav.${}', wide, true), site('${}One', ['x.countOne'], false)],
      {
        templates: [
          { file: 'apps/web/src/a.ts', pattern: '${}One', keys: ['x.nope'], reason: 'test' },
          { file: 'apps/web/src/gone.ts', pattern: 'x.${}', keys: [], reason: 'test' },
        ],
      },
      KEY_SET,
    );
    expect(problems).toHaveLength(3);
  });

  it('ignores an unlisted unanchored template', () => {
    const { keysByFile, problems } = resolveTemplateEntries(
      [site('${}-${}', ['x.countOne'], false)],
      { templates: [] },
      KEY_SET,
    );
    expect(problems).toEqual([]);
    expect(keysByFile.size).toBe(0);
  });
});

describe('source rules for keys built at runtime', () => {
  const manifest = readManifest();
  const files = sourceFiles(join(WEB, 'src'));

  it('lists every cast to a key type in src/i18n/dynamic-keys.json', () => {
    const sites = files.flatMap((path) =>
      keyCastSites(readFileSync(path, 'utf-8'), relative(REPO, path)),
    );
    expect(castManifestProblems(sites, manifest)).toEqual([]);
  });

  it('lists every unanchored template handed to t()', () => {
    const sites = files.flatMap((path) =>
      unanchoredKeyArguments(readFileSync(path, 'utf-8'), relative(REPO, path)),
    );
    expect(unanchoredManifestProblems(sites, manifest)).toEqual([]);
  });

  it('lists only keys the catalog has', () => {
    const known = new Set<string>(appTranslationKeys());
    const listed = (manifest.templates ?? []).flatMap((entry) => entry.keys ?? []);
    expect(listed.filter((key) => !known.has(key))).toEqual([]);
  });

  it('catches a planted unlisted cast and an unlisted unanchored template', () => {
    const source = 'const a = t(raw as I18nKey); const b = t(n === 1 ? `${key}One` : key);';
    expect(castManifestProblems(keyCastSites(source, 'planted.ts'), { casts: [] })).toEqual([
      'planted.ts: `raw as I18nKey` casts to a key type; list it in src/i18n/dynamic-keys.json',
    ]);
    expect(
      unanchoredManifestProblems(unanchoredKeyArguments(source, 'planted.ts'), manifest),
    ).toHaveLength(1);
  });
});

describe('t() with no English string', () => {
  it('shows the key, never a blank', () => {
    expect(t('planted.missingKey' as I18nKey)).toBe('planted.missingKey');
  });
});
