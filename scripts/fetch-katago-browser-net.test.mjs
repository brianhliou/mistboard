import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { fetchKatagoBrowserNet, katagoTextModelToBin, PIN } from './fetch-katago-browser-net.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A one-block model in KataGo's text format (version 8, every layer 1x1x1),
 *  its weights numbered 0.5, 1.5, 2.5, ... in file order. */
function tinyModel({ version = 8, extra = '' } = {}) {
  let next = 0;
  const w = (count) =>
    Array.from({ length: count }, () => {
      next += 1;
      return String(next - 0.5);
    }).join(' ');
  const conv = (name) => `${name} 1 1 1 1 1 1\n${w(1)}`;
  const bn = (name) => `${name} 1 1e-20 1 1\n${w(4)}`;
  const act = (name) => name;
  const matmul = (name) => `${name} 1 1\n${w(1)}`;
  const matbias = (name) => `${name} 1\n${w(1)}`;
  const lines = [
    `tiny-net ${version}`,
    '22 19',
    'trunk 1 1 1 1 1 1',
    conv('conv1'),
    matmul('ginput'),
    'ordinary_block',
    'rconv1',
    bn('rconv1/norm1'),
    act('rconv1/actv1'),
    conv('rconv1/w1'),
    bn('rconv1/norm2'),
    act('rconv1/actv2'),
    conv('rconv1/w2'),
    bn('trunk/norm'),
    act('trunk/actv'),
    'policyhead',
    conv('p1/intermediate_conv/w'),
    conv('g1/w'),
    bn('g1/norm'),
    act('g1/actv'),
    matmul('matmulg2w'),
    bn('p1/norm'),
    act('p1/actv'),
    conv('p2/w'),
    matmul('matmulpass'),
    'valuehead',
    conv('v1/w'),
    bn('v1/norm'),
    act('v1/actv'),
    matmul('v2/w'),
    matbias('v2/b'),
    act('v2/actv'),
    matmul('v3/w'),
    matbias('v3/b'),
    matmul('sv3/w'),
    matbias('sv3/b'),
    conv('vownership/w'),
  ];
  return { text: `${lines.join('\n')}\n${extra}`, weights: next };
}

test('the browser pin is the net the server fetches for its large Go levels', async () => {
  const server = await readFile(new URL('./fetch-katago-go-nets.sh', import.meta.url), 'utf8');
  assert.ok(
    server.includes(
      PIN.source.url.replace(
        'https://media.katagotraining.org/uploaded/networks/models/kata1',
        '$kata1',
      ),
    ),
  );
  assert.ok(server.includes(`large_sha=${PIN.source.sha256}`));
  assert.ok(PIN.file.endsWith('.bin'), 'KataGo reads a .bin model as uncompressed binary');
});

test('converts the text model to binary: same header tokens, every float block as @BIN@ float32', () => {
  const { text, weights } = tinyModel();
  const bin = katagoTextModelToBin(text);
  const header = bin.toString('latin1');
  assert.ok(header.startsWith('tiny-net\n8\n22\n19\ntrunk\n1\n'));
  // Every array here holds one float (each layer is 1x1x1, a batch norm is
  // four one-channel arrays), so each block is @BIN@, 4 bytes and "\n".
  const values = [];
  for (let at = bin.indexOf('@BIN@'); at !== -1; at = bin.indexOf('@BIN@', at + 10)) {
    values.push(bin.readFloatLE(at + 5));
    assert.equal(bin[at + 9], 10);
  }
  assert.equal(values.length, weights);
  assert.deepEqual(
    values,
    Array.from({ length: weights }, (_, i) => i + 0.5),
  );
});

test('refuses a model it would read wrong rather than guessing', () => {
  assert.throws(() => katagoTextModelToBin(tinyModel({ version: 7 }).text), /version 7/);
  assert.throws(() => katagoTextModelToBin(tinyModel({ extra: '0.25' }).text), /1 tokens left/);
  const truncated = tinyModel().text.split('\n').slice(0, 20).join('\n');
  assert.throws(() => katagoTextModelToBin(truncated), /unexpected end|bad float/);
  const unknownBlock = tinyModel().text.replace('ordinary_block', 'nested_bottleneck_block');
  assert.throws(() => katagoTextModelToBin(unknownBlock), /unsupported block kind/);
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'katago-net-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, target: join(dir, PIN.file) };
}

const { text } = tinyModel();
const gz = gzipSync(Buffer.from(text));
const bin = katagoTextModelToBin(text);
const pin = {
  ...PIN,
  bytes: bin.length,
  sha256: sha(bin),
  source: { ...PIN.source, bytes: gz.length, sha256: sha(gz) },
};

test('downloads the published net, installs only the verified conversion, then reuses it', async (t) => {
  const { dir, target } = await fixture(t);
  const state = await fetchKatagoBrowserNet(target, {
    pin,
    fetchImpl: async (url, options) => {
      assert.equal(url, PIN.source.url);
      assert.ok(options.signal instanceof AbortSignal);
      return new Response(gz);
    },
  });
  assert.equal(state, 'downloaded');
  assert.deepEqual(await readFile(target), bin);
  assert.deepEqual(await readdir(dir), [PIN.file]);
  const noDownload = () => assert.fail('no download expected');
  assert.equal(await fetchKatagoBrowserNet(target, { pin, fetchImpl: noDownload }), 'present');
});

test('a wrong download, a wrong conversion or a failed request installs nothing', async (t) => {
  const { dir, target } = await fixture(t);
  const other = gzipSync(Buffer.from(tinyModel().text.replace('0.5', '0.75')));
  await assert.rejects(
    fetchKatagoBrowserNet(target, { pin, fetchImpl: async () => new Response(other) }),
    /does not match net\.json source/,
  );
  await assert.rejects(
    fetchKatagoBrowserNet(target, {
      pin,
      fetchImpl: async () => new Response('missing', { status: 404 }),
    }),
    /HTTP 404/,
  );
  // The download matches its pin, but the converted bytes do not.
  const wrongBin = { ...pin, sha256: sha(Buffer.from('other')) };
  await assert.rejects(
    fetchKatagoBrowserNet(target, { pin: wrongBin, fetchImpl: async () => new Response(gz) }),
    /Converted KataGo net does not match/,
  );
  assert.deepEqual(await readdir(dir), []);
});
