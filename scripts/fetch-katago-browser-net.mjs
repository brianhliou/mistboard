#!/usr/bin/env node
// The browser KataGo's network (apps/web/public/engine/katago/): b10c128 from
// katagotraining.org, the same net the server's Go levels 6 and 7 run, fetched
// as its published .txt.gz (pinned by size and sha256) and converted here to
// KataGo's uncompressed binary model format (.bin, pinned by size and sha256
// too). Parsing the text weights took about 6 s in the browser; the binary
// form loads in well under a second.
//
// The KataGo network licence allows redistribution with its notice
// (https://katagotraining.org/network_license/); we still fetch from the
// source and never commit a net.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const webDir = fileURLToPath(new URL('../apps/web/public/engine/katago/', import.meta.url));
export const PIN = JSON.parse(readFileSync(join(webDir, 'net.json'), 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * KataGo's text model (.txt) to its binary model (.bin): the same header
 * tokens, each float block written as "@BIN@" and little-endian float32s.
 * The grammar mirrors cpp/neuralnet/desc.cpp of KataGo 1.18.2 for model
 * versions 8 to 14 (standard trunk norm, ordinary and gpool blocks, no
 * metadata encoder); any other model is refused rather than guessed at,
 * because a block boundary read wrong still parses into a different net.
 */
export function katagoTextModelToBin(text) {
  const tokens = text.split(/\s+/).filter(Boolean);
  let at = 0;
  const parts = [];
  const header = (count) => {
    const values = [];
    for (let i = 0; i < count; i += 1) {
      const token = tokens[at];
      if (token === undefined) throw new Error('KataGo model: unexpected end of header');
      values.push(token);
      at += 1;
    }
    parts.push(Buffer.from(`${values.join('\n')}\n`, 'utf8'));
    return values;
  };
  const int = (token) => {
    if (!/^-?\d+$/.test(token)) throw new Error(`KataGo model: expected an integer, got ${token}`);
    return Number(token);
  };
  const floats = (count) => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const token = tokens[at];
      const value = Number(token);
      if (token === undefined || !Number.isFinite(value)) {
        throw new Error(`KataGo model: bad float ${token} at token ${at}`);
      }
      out[i] = value;
      at += 1;
    }
    const bytes = Buffer.from(out.buffer);
    if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error('big-endian host');
    parts.push(Buffer.from('@BIN@', 'ascii'), bytes, Buffer.from('\n', 'ascii'));
  };
  const conv = () => {
    const [, y, x, ic, oc] = header(7);
    floats(int(y) * int(x) * int(ic) * int(oc));
  };
  const bn = () => {
    const [, c, , hasScale, hasBias] = header(5);
    const n = int(c);
    floats(n);
    floats(n);
    if (int(hasScale)) floats(n);
    if (int(hasBias)) floats(n);
  };
  const act = () => header(1);
  const matmul = () => {
    const [, ic, oc] = header(3);
    floats(int(ic) * int(oc));
  };
  const matbias = () => {
    const [, c] = header(2);
    floats(int(c));
  };

  const [, versionToken] = header(2);
  const version = int(versionToken);
  if (version < 8 || version > 14) {
    throw new Error(`KataGo model version ${version} is outside the converter's 8 to 14`);
  }
  header(2); // input channels, global input channels
  if (version >= 13) header(7); // post-process multipliers
  const [, blocksToken] = header(7); // trunk name, blocks, trunk/mid/regular/dilated/gpool channels
  conv();
  matmul();
  for (let i = 0; i < int(blocksToken); i += 1) {
    const [kind] = header(1);
    header(1); // block name
    if (kind === 'ordinary_block') {
      bn();
      act();
      conv();
      bn();
      act();
      conv();
    } else if (kind === 'gpool_block') {
      bn();
      act();
      conv();
      conv();
      bn();
      act();
      matmul();
      bn();
      act();
      conv();
    } else {
      throw new Error(`KataGo model: unsupported block kind ${kind}`);
    }
  }
  bn();
  act();
  header(1); // policy head name
  conv();
  conv();
  bn();
  act();
  matmul();
  bn();
  act();
  conv();
  matmul();
  header(1); // value head name
  conv();
  bn();
  act();
  matmul();
  matbias();
  act();
  matmul();
  matbias();
  matmul();
  matbias();
  conv();
  if (at !== tokens.length) {
    throw new Error(`KataGo model: ${tokens.length - at} tokens left after the value head`);
  }
  return Buffer.concat(parts);
}

function matches(bytes, pin) {
  return bytes.length === pin.bytes && digest(bytes) === pin.sha256;
}

export async function fetchKatagoBrowserNet(
  target = join(webDir, PIN.file),
  { fetchImpl = fetch, pin = PIN } = {},
) {
  try {
    if (matches(await readFile(target), pin)) return 'present';
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(dirname(target), { recursive: true });
  const temporary = await mkdtemp(join(dirname(target), '.katago-net-'));
  try {
    const response = await fetchImpl(pin.source.url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`KataGo net download failed: HTTP ${response.status}`);
    const gz = new Uint8Array(await response.arrayBuffer());
    if (!matches(gz, pin.source)) {
      throw new Error(
        `KataGo net does not match net.json source (${pin.source.bytes} bytes, sha256 ${pin.source.sha256}). Not installed.`,
      );
    }
    const bin = katagoTextModelToBin(gunzipSync(gz).toString('utf8'));
    if (!matches(bin, pin)) {
      throw new Error(
        `Converted KataGo net does not match net.json (${pin.bytes} bytes, sha256 ${pin.sha256}). Not installed.`,
      );
    }
    const staged = join(temporary, pin.file);
    await writeFile(staged, bin);
    await rename(staged, target);
    return 'downloaded';
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--convert' && args.length === 3) {
    // Pin refresh: node scripts/fetch-katago-browser-net.mjs --convert in.txt.gz out.bin
    const bin = katagoTextModelToBin(gunzipSync(readFileSync(args[1])).toString('utf8'));
    await writeFile(args[2], bin);
    console.log(`${bin.length} bytes, sha256 ${digest(bin)}`);
  } else if (args.length > 1 || args.some((arg) => arg.startsWith('--'))) {
    console.error('Usage: node scripts/fetch-katago-browser-net.mjs [target-file]');
    process.exitCode = 1;
  } else {
    try {
      const state = await fetchKatagoBrowserNet(args[0] ? resolve(args[0]) : undefined);
      console.log(`katago net: ${state} (${PIN.bytes} bytes, sha256 ok)`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
