// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('keeps Banqi NNUE weights and EvalFile out of public browser assets', () => {
  const root = fileURLToPath(new URL('../../../public/', import.meta.url));
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.isFile(),
  );
  for (const file of files) {
    const path = resolve(file.parentPath, file.name);
    const banqi = /banqi/i.test(relative(root, path));
    expect(/\.bqnn$/i.test(file.name) || (banqi && /\.nnue$/i.test(file.name)), path).toBe(false);
    if (banqi && /\.(?:js|json|wasm|nnue|bqnn)$/i.test(file.name)) {
      expect(readFileSync(path).includes(Buffer.from('EvalFile')), path).toBe(false);
    }
  }
});

it('scans the Fanfanqi engine directory with the Banqi rule', () => {
  // misty-ffq-banqi (#1330) ships a search-only wasm: its path matches /banqi/, so
  // the scan above covers it. Fail if the directory moves out of that pattern or
  // its wasm stops being scanned.
  const dir = fileURLToPath(new URL('../../../public/engine/misty-ffq-banqi/', import.meta.url));
  const names = readdirSync(dir);
  expect(names).toContain('ffq_banqi_wasm_bg.wasm');
  expect(names).toContain('worker.js');
  expect(/banqi/i.test('engine/misty-ffq-banqi/ffq_banqi_wasm_bg.wasm')).toBe(true);
  for (const name of names) {
    expect(/\.(?:nnue|bqnn)$/i.test(name), name).toBe(false);
    if (/\.(?:js|wasm)$/i.test(name))
      expect(readFileSync(resolve(dir, name)).includes(Buffer.from('EvalFile')), name).toBe(false);
  }
});

it('ships the Three Kingdoms engine with no network until level 8 is released', () => {
  // misty-three-kingdoms-banqi serves the level 7 search: the wasm can load a
  // TKNN net (set_net), but none is published and no config names one. Shipping
  // level 8 is the deliberate edit to this test: the .tknn file beside the wasm
  // and `netUrl` in misty-ceval.ts.
  const dir = fileURLToPath(
    new URL('../../../public/engine/misty-three-kingdoms-banqi/', import.meta.url),
  );
  const names = readdirSync(dir);
  expect(names).toContain('three_kingdoms_banqi_wasm_bg.wasm');
  expect(names).toContain('worker.js');
  for (const name of names) {
    expect(/\.(?:tknn|nnue|bqnn|bin)$/i.test(name), name).toBe(false);
    if (/\.(?:js|wasm)$/i.test(name))
      expect(readFileSync(resolve(dir, name)).includes(Buffer.from('EvalFile')), name).toBe(false);
  }
  const ceval = readFileSync(fileURLToPath(new URL('./misty-ceval.ts', import.meta.url)), 'utf8');
  expect(ceval).not.toMatch(/netUrl:\s*['"`]/);
});
