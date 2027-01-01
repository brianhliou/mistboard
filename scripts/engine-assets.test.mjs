// The engine recipe lives in scripts/engine-assets.sh; three other files have
// to agree with it by hand (the workflow's push paths, the Railway watch
// patterns, the railpack build step), and none of them typechecks. This test
// is the mirror check: a pin added to the recipe but not to the workflow would
// build once and never rebuild; one missing from the watch patterns would move
// the pin without a deploy; a railpack step that compiles again would put the
// 2.5 minutes back.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { railwayWatchConfigFiles } from './lib/railway-config.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = resolve(repoRoot, 'scripts/engine-assets.sh');
const recipe = readFileSync(script, 'utf8');
const workflow = readFileSync(resolve(repoRoot, '.github/workflows/build-engines.yml'), 'utf8');
const railpack = readFileSync(resolve(repoRoot, 'railpack.json'), 'utf8');

function recipeInputs() {
  const line = recipe.match(/^RECIPE_INPUTS="([^"]+)"$/m);
  assert.ok(line, 'engine-assets.sh declares RECIPE_INPUTS on one line');
  return line[1].trim().split(/\s+/);
}

function run(...args) {
  return execFileSync('sh', [script, ...args], { cwd: repoRoot, encoding: 'utf8' }).trim();
}

const pikafishPatch = 'pikafish-cc0-net.patch';
const notices = recipe.match(/^NOTICES="([^"]+)"$/m)[1].split(/\s+/);
// The notices of the libraries KataGomo compiles in (all but its own LICENSE).
const kataLibraryNotices = notices.filter(
  (name) => name.startsWith('katago-jungle-') && name !== 'katago-jungle-LICENSE',
);
// The same libraries in lightvector's KataGo (Go 9x9), at its own versions.
const goLibraryNotices = notices.filter(
  (name) => name.startsWith('katago-go-') && name !== 'katago-go-LICENSE',
);
const patches = recipe.match(/^PATCHES="([^"]+)"$/m)[1].split(/\s+/);
const pikafishPatchSha = '790609318c020e3aeeb71a76ee7e987ee346d66005bb5eb26675544b2182d10b';

test('the unchanged upstream Pikafish pin applies the supplied CC0 patch before compiling', () => {
  assert.equal(
    readFileSync(resolve(repoRoot, 'pikafish.ref'), 'utf8').split('\n')[0],
    '6a59ee2f7b105bff64d9efc2692591107787e2b1',
  );
  const patch = readFileSync(resolve(repoRoot, pikafishPatch));
  assert.equal(createHash('sha256').update(patch).digest('hex'), pikafishPatchSha);
  const build = recipe.slice(recipe.indexOf('  ref=$(pin pikafish.ref)'));
  const fetch = build.indexOf(
    'fetch_source "$work/pikafish" https://github.com/official-pikafish/Pikafish.git "$ref"',
  );
  const apply = build.indexOf('git -C "$work/pikafish" apply "$ROOT/pikafish-cc0-net.patch"');
  assert.ok(fetch >= 0 && apply > fetch);
  assert.ok(build.indexOf('sf_make "$work/pikafish/src"') > apply);
});

test('KataGomo applies the repetition-draw patch before cmake, and verify refuses a build without it', () => {
  const patch = 'katago-jungle.patch';
  assert.ok(recipeInputs().includes(patch));
  assert.ok(patches.includes(patch), 'the patch ships in the archive');
  const build = recipe.slice(recipe.indexOf('  ref=$(pin katago-jungle.ref)'));
  const fetch = build.indexOf(
    'fetch_source "$work/katago-jungle" https://github.com/hzyhhzy/KataGomo.git "$ref"',
  );
  const apply = build.indexOf('git -C "$work/katago-jungle" apply "$ROOT/katago-jungle.patch"');
  assert.ok(fetch >= 0 && apply > fetch);
  assert.ok(build.indexOf('cmake -S "$work/katago-jungle/cpp"') > apply);
  // The driver sends `kata-set-rule repetitiondraw 3`, which an unpatched
  // binary refuses; verify looks for the option name in the binary.
  assert.match(recipe, /grep -q repetitiondraw "\$bin\/katago-jungle"/);
  const text = readFileSync(resolve(repoRoot, patch), 'utf8');
  assert.match(text, /key == "repetitiondraw"/);
  assert.match(text, /^\+\s*if\(hist\.rules\.repetitionDraw > 0\)/m);
  // Search only: the patch must not touch what the net reads.
  assert.doesNotMatch(text, /^diff --git a\/cpp\/neuralnet\//m);
});

test('the Pikafish licence is copied from the file upstream ships at the pin', () => {
  // Pikafish 6a59ee2f has Copying.txt at its root and no COPYING; copying the
  // wrong name failed the 2026-11-10 engines build at packaging, after compiling.
  const build = recipe.slice(recipe.indexOf('  ref=$(pin pikafish.ref)'));
  const step = build.slice(0, build.indexOf('pikafish_net "$bin"'));
  assert.match(step, /cp "\$work\/pikafish\/Copying\.txt" "\$bin\/COPYING"/);
  assert.doesNotMatch(step, /\$work\/pikafish\/COPYING/);
});

test('the CC0 patch is hashed and watched by the release workflow and all Railway services', () => {
  assert.match(recipe, /^RECIPE_VERSION=7$/m);
  assert.ok(recipeInputs().includes(pikafishPatch));
  assert.ok(workflow.includes(`      - ${pikafishPatch}\n`));
  for (const file of railwayWatchConfigFiles(repoRoot)) {
    const { build } = JSON.parse(readFileSync(resolve(repoRoot, file), 'utf8'));
    assert.ok(build.watchPatterns.includes(`/${pikafishPatch}`), file);
  }
  const root = mkdtempSync(resolve(tmpdir(), 'pikafish-recipe-hash-'));
  try {
    mkdirSync(resolve(root, 'scripts'));
    writeFileSync(resolve(root, 'scripts/engine-assets.sh'), recipe);
    for (const input of recipeInputs()) {
      mkdirSync(dirname(resolve(root, input)), { recursive: true });
      writeFileSync(resolve(root, input), readFileSync(resolve(repoRoot, input)));
    }
    const hash = () => execFileSync('sh', [resolve(root, 'scripts/engine-assets.sh'), 'hash']);
    const before = hash();
    writeFileSync(resolve(root, pikafishPatch), 'changed patch fixture');
    assert.notDeepEqual(hash(), before, 'changing only the patch must change the recipe hash');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Pikafish uses the public FSF xiangqi net pins and verifies its NNUE and fixed bench', () => {
  const fsfNet = readFileSync(resolve(repoRoot, 'scripts/fetch-fsf-xiangqi-net.sh'), 'utf8');
  const net = fsfNet.match(/^net=(.+)$/m)[1];
  const url = fsfNet.match(/^url=(.+)$/m)[1].replace('$net', net);
  const sha = fsfNet.match(/^net_sha=(.+)$/m)[1];
  assert.equal(recipe.match(/^PIKAFISH_NET=(.+)$/m)?.[1], net);
  const recipeUrl = recipe.match(/^PIKAFISH_NET_URL=(.+)$/m)?.[1];
  assert.equal(recipeUrl?.replace('$PIKAFISH_NET', net), url);
  assert.equal(recipe.match(/^PIKAFISH_NET_SHA256=(.+)$/m)?.[1], sha);
  assert.match(recipe, /curl .*"\$bin\/\$PIKAFISH_NET" "\$PIKAFISH_NET_URL"/);
  assert.match(recipe, /net_pinned "\$bin\/\$PIKAFISH_NET"/);
  assert.doesNotMatch(recipe, /fetch-pikafish-net\.mjs|7d13d73569a9b571/);
  assert.match(recipe, /NNUE evaluation using/);
  assert.match(recipe, /grep -F "\$2"/);
  assert.match(recipe, /\[ -n "\$loaded" \] \|\| die/);
  assert.match(recipe, /net_search_ok "\$bin\/pikafish" "\$bin\/\$PIKAFISH_NET"/);
  assert.match(recipe, /bench 16 1 13 default depth/);
  assert.match(recipe, /\[ "\$nodes" = 1650882 \] \|\| die/);
});

test('every recipe input exists and each .ref pins a full commit sha on line 1', () => {
  for (const input of recipeInputs()) {
    assert.ok(existsSync(resolve(repoRoot, input)), `${input} is listed but missing`);
    if (input.endsWith('.ref')) {
      const first = readFileSync(resolve(repoRoot, input), 'utf8').split('\n')[0].trim();
      assert.match(first, /^[0-9a-f]{40}$/, `${input} line 1 must be a 40-char sha`);
    }
  }
});

test('the recipe tag is engines-<12 hex> and deterministic', () => {
  const tag = run('tag');
  assert.match(tag, /^engines-[0-9a-f]{12}$/);
  assert.equal(run('tag'), tag);
  assert.equal(tag, `engines-${run('hash')}`);
});

test('the Build engines workflow re-runs on every recipe input, the script and itself', () => {
  const paths = workflow
    .split('\n')
    .filter((line) => /^\s{6}- \S/.test(line))
    .map((line) => line.trim().slice(2));
  for (const input of [
    ...recipeInputs(),
    'scripts/engine-assets.sh',
    '.github/workflows/build-engines.yml',
  ]) {
    assert.ok(paths.includes(input), `build-engines.yml on.push.paths must list ${input}`);
  }
});

test('every Railway service watches every recipe input, so a pin bump deploys', () => {
  for (const file of railwayWatchConfigFiles(repoRoot)) {
    const { build } = JSON.parse(readFileSync(resolve(repoRoot, file), 'utf8'));
    for (const input of [...recipeInputs(), 'scripts/engine-assets.sh']) {
      assert.ok(build.watchPatterns.includes(`/${input}`), `${file} must watch /${input}`);
    }
  }
});

test('railpack fetches the published engines, verifies them, and compiles none of them', () => {
  const fetch = railpack.indexOf('sh /app/scripts/engine-assets.sh fetch /app/bin');
  const verify = railpack.indexOf(
    'sh /app/scripts/engine-assets.sh verify /app/bin /app/apps/server/src',
  );
  assert.doesNotMatch(
    railpack,
    /fetch-pikafish-net\.mjs|pikafish\.nnue/,
    'the image no longer stages the official Pikafish net; verify fetches the CC0 net',
  );
  const net = railpack.indexOf('sh /app/scripts/fetch-fsf-xiangqi-net.sh /app/bin');
  assert.ok(fetch > 0, 'railpack.json must fetch the engine assets');
  assert.ok(verify > fetch, 'verify runs after fetch');
  assert.ok(
    net > verify,
    'the xiangqi NNUE gate runs the fetched binary, so it comes after verify',
  );
  assert.doesNotMatch(
    railpack,
    /make -C \/tmp\/(fairy-stockfish|stockfish|pikafish)/,
    'no server engine is compiled at image build time any more',
  );
});

test('the recipe builds and verifies the same eleven binaries the image expects', () => {
  const binaries = recipe.match(/^BINARIES="([^"]+)"$/m)[1].split(/\s+/);
  assert.deepEqual(binaries, [
    'fairy-stockfish-xiangqi',
    'fairy-stockfish-duck-xiangqi',
    'fairy-stockfish-atomic-xiangqi',
    'stockfish',
    'pikafish-jieqi',
    'pikafish',
    'ab-jchess',
    'katago-jungle',
    'katago-go',
    'jqe',
    'rapfi',
  ]);
  // Every binary is built with the ISA the container was measured for; AB-JChess
  // alone targets avx2 (its NNUE is its strength; ab-jchess.ref).
  assert.match(recipe, /^ARCH=x86-64-sse41-popcnt$/m);
  assert.match(recipe, /^ABJ_ARCH=x86-64-avx2$/m);
  // KataGo-AnimalChess: the Eigen CPU backend with AVX2, linked static (katago-jungle.ref).
  assert.match(recipe, /^KATA_CMAKE_FLAGS=".*-DUSE_BACKEND=EIGEN .*-DUSE_AVX2=1 .*-static"$/m);
  assert.match(recipe, /echo "kata-cmake=\$KATA_CMAKE_FLAGS"/, 'the cmake flags are in the hash');
});

test('jieqi NNUE builds the renamed binary and ships the embedded net license', () => {
  const ref = readFileSync(resolve(repoRoot, 'pikafish-jieqi.ref'), 'utf8').split('\n')[0];
  assert.equal(ref, 'bc398e6ef546fe33b35b73989457bc446ea2882a');
  const step = recipe.slice(
    recipe.indexOf('  ref=$(pin pikafish-jieqi.ref)'),
    recipe.indexOf('  ref=$(pin pikafish.ref)'),
  );
  assert.match(step, /cp "\$work\/pikafish-jieqi\/src\/pikafish" "\$bin\/pikafish-jieqi"/);
  assert.match(
    step,
    /cp "\$work\/pikafish-jieqi\/src\/jieqi-net-LICENSE" "\$bin\/jieqi-net-LICENSE"/,
  );
  assert.doesNotMatch(step, /src\/PikaJieQi|curl|wget/);
});

test('Rapfi pins its native recipe, data extractor and full source SHA', async () => {
  assert.ok(recipeInputs().includes('rapfi.ref'));
  assert.ok(recipeInputs().includes('scripts/rapfi-assets.mjs'));
  assert.match(
    readFileSync(resolve(repoRoot, 'rapfi.ref'), 'utf8'),
    /^1387d11312190ec66665d361ff07a7c70221b78a\n/,
  );
  assert.match(
    recipe,
    /^RAPFI_CMAKE_FLAGS=".*-DUSE_SSE=ON .*-DUSE_AVX2=ON .*-DUSE_BMI2=ON .*-DNO_COMMAND_MODULES=OFF .*-march=haswell .*-static"$/m,
  );
  assert.match(recipe, /echo "rapfi-cmake=\$RAPFI_CMAKE_FLAGS"/);
  assert.match(recipe, /verify-rapfi\)/);
  assert.match(recipe, /rapfi_search_ok "\$bin"/);
  const { BUNDLE } = await import('./rapfi-assets.mjs');
  const webPin = JSON.parse(
    readFileSync(resolve(repoRoot, 'apps/web/public/engine/rapfi/net.json')),
  );
  assert.equal(BUNDLE.sha256, webPin.sha256);
  assert.equal(BUNDLE.bytes, webPin.bytes);
  assert.equal(BUNDLE.url, webPin.url);
});

async function withRapfiAssets(t, callback) {
  const bundle = resolve(repoRoot, 'apps/web/public/engine/rapfi/rapfi-single-simd128.data');
  if (!existsSync(bundle)) return t.skip('stage net.json data to exercise native extraction');
  const bin = mkdtempSync(resolve(tmpdir(), 'rapfi-assets-test-'));
  try {
    const assets = await import('./rapfi-assets.mjs');
    await assets.stage(bin, bundle);
    await callback(bin, assets, bundle);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test('Rapfi extracts individually pinned native files from the checked web bundle', async (t) => {
  await withRapfiAssets(t, async (bin, assets, bundle) => {
    await assets.check(bin);
    const config = readFileSync(resolve(bin, 'config.toml'), 'utf8');
    for (const [, file] of config.matchAll(
      /(?:binary_file|weight_file(?:_black|_white)?) = "([^"]+)"/g,
    )) {
      assert.ok(
        assets.FILES.some((entry) => entry.name === file),
        `${file} must be pinned`,
      );
    }
    writeFileSync(resolve(bin, 'bad.data'), 'truncated bundle');
    await assert.rejects(
      assets.stage(bin, resolve(bin, 'bad.data')),
      /bundle.*SHA256|bundle.*size/i,
    );
    writeFileSync(resolve(bin, 'mix9svqfreestyle_bsmix.bin.lz4'), 'replaced net');
    await assert.rejects(assets.check(bin), /mix9svqfreestyle.*SHA256/);
    await assets.stage(bin, bundle);
    await assets.check(bin);
  });
});

function fakeRapfi(bin, mode) {
  const native = `#!/usr/bin/env node
const fs = require('node:fs');
const rl = require('node:readline').createInterface({input: process.stdin});
console.log('MESSAGE Evaluator set to mix9svq.');
rl.on('line', line => {
  fs.appendFileSync('commands.log', line + '\\n');
  if (line === 'YXNBEST 1') {
    if (${JSON.stringify(mode)} === 'hang') return;
    if (${JSON.stringify(mode)} === 'loaded') {
      console.log('MESSAGE mix9svq nnue: load weight from mix9svqfreestyle_bsmix.bin.lz4');
      console.log('MESSAGE mix9svq nnue: weight loaded in 20ms');
    }
    if (${JSON.stringify(mode)} === 'error') console.log('ERROR failed to load nnue weight');
    console.log('INFO PV 0');
    console.log('INFO DEPTH 3');
    console.log('INFO NODES 1024');
    console.log('INFO EVAL 20');
    console.log('INFO BESTLINE 6,6');
    console.log('INFO PV DONE');
    console.log('6,6');
  }
  if (line === 'END') process.exit(0);
});
`;
  writeFileSync(resolve(bin, 'rapfi'), native, { mode: 0o755 });
}

test('Rapfi startup gate requires loaded neural weights and a completed search, and bounds hangs', async (t) => {
  await withRapfiAssets(t, async (bin, assets) => {
    fakeRapfi(bin, 'loaded');
    await assets.search(bin);
    const commands = readFileSync(resolve(bin, 'commands.log'), 'utf8');
    assert.match(commands, /INFO max_memory 33554432/);
    assert.match(commands, /INFO thread_num 1/);
    assert.match(commands, /YXBOARD\n7,7,1\n8,7,2\n8,8,1\nDONE\nYXNBEST 1/);
    for (const mode of ['classical', 'error', 'hang']) {
      fakeRapfi(bin, mode);
      await assert.rejects(
        assets.search(bin, { timeoutMs: 300 }),
        /weight|search.*timed out|ERROR/i,
      );
    }
    fakeRapfi(bin, 'loaded');
    writeFileSync(resolve(bin, 'model210901.bin'), 'bad model');
    await assert.rejects(assets.search(bin), /model210901.*SHA256/);
  });
});

test('Rapfi native data and licences enter the tarball and checksum manifest', async (t) => {
  await withRapfiAssets(t, async (bin, assets) => {
    for (const name of recipe.match(/^BINARIES="([^"]+)"$/m)[1].split(/\s+/)) {
      writeFileSync(resolve(bin, name), 'fixture binary', { mode: 0o755 });
    }
    writeFileSync(resolve(bin, 'pikafish.nnue'), 'fixture net');
    for (const notice of notices) writeFileSync(resolve(bin, notice), `fixture ${notice}`);
    writeFileSync(resolve(bin, 'it014.jqn'), 'fixture net');
    const out = resolve(bin, 'dist');
    run('package', bin, out);
    const tar = execFileSync('tar', ['-tzf', resolve(out, 'engines-x86-64-sse41-popcnt.tar.gz')], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    const manifest = readFileSync(resolve(out, 'MANIFEST'), 'utf8');
    for (const entry of [...assets.FILES, ...assets.LICENSES]) {
      assert.ok(tar.includes(entry.name), `${entry.name} is packaged`);
      assert.ok(manifest.includes(`${entry.name}=sha256:${entry.sha256}`));
    }
    assert.ok(tar.includes('rapfi'));
    assert.ok(!tar.includes('pikafish.nnue'), 'Pikafish net never enters a public archive');
    assert.ok(
      !tar.some((name) => name.endsWith('.data')),
      'the Emscripten container is not a native net',
    );
  });
});

test('Rapfi offline source path uses the pinned clean tree and the production CMake recipe', async (t) => {
  await withRapfiAssets(t, async (bin, assets, bundle) => {
    const source = resolve(bin, 'local source');
    const tools = resolve(bin, 'tools');
    mkdirSync(resolve(source, 'Rapfi'), { recursive: true });
    mkdirSync(tools);
    writeFileSync(resolve(source, 'Rapfi/CMakeLists.txt'), 'fixture pinned source');
    const log = resolve(bin, 'recipe.log');
    const executable = (name, code) =>
      writeFileSync(resolve(tools, name), `#!${process.execPath}\n${code}`, { mode: 0o755 });
    executable(
      'git',
      `
const {execFileSync}=require('node:child_process');
const args=process.argv.slice(2);
if(args[0]==='rev-parse') console.log(process.env.RAPFI_TEST_WRONG_PIN ? '0'.repeat(40) : '1387d11312190ec66665d361ff07a7c70221b78a');
else if(args[0]==='archive') execFileSync('tar',['-cf',args[1].slice('--output='.length),'Rapfi']);
else process.exit(1);
`,
    );
    executable(
      'cmake',
      `
const fs=require('node:fs');const path=require('node:path');const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
if(args[0]==='--build') {
  // Rapfi/CMakeLists.txt sets OUTPUT_NAME "pbrain-rapfi" on the rapfi target.
  fs.writeFileSync(path.join(args[1],'pbrain-rapfi'),'fixture native binary');
} else {
  if(fs.readFileSync(path.join(args[args.indexOf('-S')+1],'CMakeLists.txt'),'utf8')!=='fixture pinned source') process.exit(1);
  fs.mkdirSync(args[args.indexOf('-B')+1],{recursive:true});
}
`,
    );
    executable('strip', `require('node:fs').copyFileSync(process.argv[4],process.argv[3]);`);
    executable('curl', `throw new Error('offline source path must never download');`);
    const env = { ...process.env, PATH: `${tools}:${process.env.PATH}` };
    execFileSync('sh', [script, 'build-rapfi', bin, source, bundle], { env });
    const [configure, build] = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const expected = recipe.match(/^RAPFI_CMAKE_FLAGS="([^"]+)"$/m)[1].split(' ');
    assert.deepEqual(configure.slice(4), expected);
    assert.ok(configure[1].endsWith('/source/Rapfi'));
    assert.ok(!configure[3].startsWith(source), 'build output stays outside shared source');
    assert.deepEqual(build.slice(-2), ['--target', 'rapfi']);
    assert.equal(readFileSync(resolve(bin, 'rapfi'), 'utf8'), 'fixture native binary');
    await assets.check(bin);
    assert.throws(
      () =>
        execFileSync('sh', [script, 'build-rapfi', bin, source, bundle], {
          env: { ...env, RAPFI_TEST_WRONG_PIN: '1' },
          stdio: 'pipe',
        }),
      /not pinned/,
    );
  });
});

// jqe's net is MIT like its code (jqe.ref), so unlike AB-JChess's and KataGo's it
// ships in our engines release: pinned by sha, packaged beside the binary, and
// loaded by the verify gate, which also refuses a build that fell back to the
// classical eval because the net did not load.
test('the jqe net is pinned by hash, packaged with the binary, and loaded by verify', () => {
  assert.match(recipe, /^JQE_NET=it014\.jqn$/m);
  assert.match(
    recipe,
    /^JQE_NET_SHA256=f90bd44e8ee244405eb08eb4f784e3f156900f0691f651b5124d50032f8ba160$/m,
  );
  assert.match(recipe, /^JQE_CMAKE_FLAGS=".*-DJQE_NATIVE=OFF .*-march=haswell .*-static"$/m);
  assert.match(recipe, /echo "jqe-cmake=\$JQE_CMAKE_FLAGS"/, 'the cmake flags are in the hash');
  assert.match(recipe, /echo "jqe-net=\$JQE_NET_SHA256"/, 'the net sha is in the hash');
  assert.match(recipe, /-czf "\$out\/\$ASSET" \$BINARIES "\$JQE_NET"/);
  assert.match(recipe, /jqe_search_ok "\$bin\/jqe" "\$bin\/\$JQE_NET"/);
  assert.match(
    recipe,
    /EvalFile loaded/,
    'verify wants the net loaded, not the classical fallback',
  );
  assert.match(
    readFileSync(resolve(repoRoot, 'jqe.ref'), 'utf8').split('\n')[0],
    /^331a6e612a038c4a04cf980f7b9482910fd50078$/,
  );
});

// The KataGo-AnimalChess net has no release of its own; it ships inside Kouza's
// Dandelion 4 GUI zip. We run it with hzyhhzy's agreement (hzyhhzy/KataGomo#12)
// and never re-host it: the engines tarball never contains it, and the image
// checks the zip and the net before the fetched binary plays a move on it.
test('the KataGo jungle net is fetched from Dandelion, checksummed, and never packaged', () => {
  assert.doesNotMatch(
    recipe,
    /b10c384|katago-jungle-net/,
    'engine-assets.sh never touches the net',
  );
  const fetchNet = readFileSync(resolve(repoRoot, 'scripts/fetch-katago-jungle-net.sh'), 'utf8');
  assert.match(
    fetchNet,
    /^url=https:\/\/github\.com\/lxsgx23\/Dandelion-Chess\/releases\/download\/v4\.0\//m,
  );
  assert.match(fetchNet, /^zip_sha=[0-9a-f]{64}$/m, 'the zip is checked');
  assert.match(fetchNet, /^net_sha=[0-9a-f]{64}$/m, 'the extracted net is checked');
  assert.match(fetchNet, /Loaded model/, 'the fetched binary loads the net');
  const step = railpack.indexOf(
    'sh /app/scripts/fetch-katago-jungle-net.sh /app/bin /app/apps/server/src/katago-jungle-gtp.cfg',
  );
  assert.ok(step > 0, 'railpack.json runs the net script with the seat config');
  assert.ok(
    step > railpack.indexOf('sh /app/scripts/engine-assets.sh verify'),
    'the net gate runs the fetched binary, so it comes after verify',
  );
  assert.ok(
    existsSync(resolve(repoRoot, 'apps/server/src/katago-jungle-gtp.cfg')),
    'the config the step loads is in the repo',
  );
});

// KataGo's nets for Go 9x9 come from KataGo's own site and releases. The script
// runs here against a planted curl, so the soft-fail is exercised, not read.
function runGoNets({ curl, engine }) {
  const root = mkdtempSync(resolve(tmpdir(), 'katago-go-nets-'));
  const bin = resolve(root, 'bin');
  const tools = resolve(root, 'tools');
  mkdirSync(bin);
  mkdirSync(tools);
  writeFileSync(resolve(tools, 'curl'), `#!/bin/sh\n${curl}\n`, { mode: 0o755 });
  if (engine) writeFileSync(resolve(bin, 'katago-go'), `#!/bin/sh\n${engine}\n`, { mode: 0o755 });
  const result = spawnSync(
    'sh',
    [
      resolve(repoRoot, 'scripts/fetch-katago-go-nets.sh'),
      bin,
      resolve(repoRoot, 'apps/server/src/katago-go-gtp.cfg'),
    ],
    { env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, encoding: 'utf8' },
  );
  const installed = readdirSync(bin).filter((name) => name.endsWith('.gz'));
  rmSync(root, { recursive: true, force: true });
  return { ...result, installed };
}

test('the KataGo Go nets are fetched from KataGo, checksummed, and never packaged', () => {
  assert.doesNotMatch(recipe, /b6c96|b10c128|humanv0|kata9x9/, 'engine-assets.sh never has a net');
  const fetchNets = readFileSync(resolve(repoRoot, 'scripts/fetch-katago-go-nets.sh'), 'utf8');
  for (const name of ['small', 'large', 'human', 'analysis']) {
    assert.match(fetchNets, new RegExp(`^${name}_sha=[0-9a-f]{64}$`, 'm'));
    const file = fetchNets.match(new RegExp(`^${name}=(\\S+)$`, 'm'))[1];
    const server = readFileSync(resolve(repoRoot, 'apps/server/src/go-katago-engine.ts'), 'utf8');
    assert.ok(server.includes(`'/app/bin/${file}'`), `the server looks for ${file}`);
  }
  const step = railpack.indexOf(
    'sh /app/scripts/fetch-katago-go-nets.sh /app/bin /app/apps/server/src/katago-go-gtp.cfg',
  );
  assert.ok(step > railpack.indexOf('sh /app/scripts/engine-assets.sh verify'));
  for (const file of railwayWatchConfigFiles(repoRoot)) {
    const { build } = JSON.parse(readFileSync(resolve(repoRoot, file), 'utf8'));
    assert.ok(build.watchPatterns.includes('/scripts/fetch-katago-go-nets.sh'), file);
  }
});

test('a failed or altered Go net download installs nothing and does not block the deploy (planted)', () => {
  const engine = 'cat >/dev/null; echo "= E5"';
  const down = runGoNets({ curl: 'exit 22', engine });
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.stderr, /WARNING: download failed/);
  assert.deepEqual(down.installed, []);
  const altered = runGoNets({
    curl: 'while [ "$1" != -o ]; do shift; done; echo tampered > "$2"',
    engine,
  });
  assert.equal(altered.status, 0, altered.stderr);
  assert.match(altered.stderr, /WARNING: katago-go-small\.txt\.gz sha256 mismatch/);
  assert.deepEqual(altered.installed, []);
  const noEngine = runGoNets({ curl: 'exit 22' });
  assert.equal(noEngine.status, 1, 'a missing binary is our fault, so it fails the build');
});

// The author allowed site use on the terms that we fetch his net from his own
// release and never re-host it (lxsgx23/AB-JChess#1). So the net must never
// enter our engines tarball, and the image must check it before using it.
test('the AB-JChess net is fetched from the author, checksummed, and never packaged', () => {
  assert.doesNotMatch(recipe, /abjchess-\d+\.nnue/, 'engine-assets.sh never touches the net');
  const fetchNet = readFileSync(resolve(repoRoot, 'scripts/fetch-abjchess-net.sh'), 'utf8');
  assert.match(fetchNet, /^url=https:\/\/github\.com\/lxsgx23\/AB-JChess\/releases\/download\//m);
  assert.match(fetchNet, /^zip_sha=[0-9a-f]{64}$/m, 'the zip is checked');
  assert.match(fetchNet, /^net_sha=[0-9a-f]{64}$/m, 'the extracted net is checked');
  assert.match(fetchNet, /EvalFile loaded/, 'the fetched binary loads the net');
  assert.match(
    fetchNet,
    /^bench_nodes=43125$/m,
    'the fetched binary matches the author bench signature',
  );
  const step = railpack.indexOf('sh /app/scripts/fetch-abjchess-net.sh /app/bin');
  assert.ok(step > 0, 'railpack.json runs the net script');
  assert.ok(
    step > railpack.indexOf('sh /app/scripts/engine-assets.sh verify'),
    'the net gate runs the fetched binary, so it comes after verify',
  );
});

// Railpack cuts an inline build command at its first single quote and still
// passes the build (2026-09-30): the AB-JChess net step ran only its download,
// and the Fairy-Stockfish xiangqi net step only its download too, so neither
// checksum nor load check ever ran. Logic with quotes goes in a set -eu script
// under scripts/, which railpack runs as `sh /app/scripts/<name> ...`.
function railpackCommands() {
  const { steps } = JSON.parse(railpack);
  return Object.values(steps).flatMap((step) =>
    (step.commands ?? []).filter((command) => typeof command === 'string'),
  );
}

test('no railpack build command contains a single quote', () => {
  const quoted = railpackCommands().filter((command) => command.includes("'"));
  assert.deepEqual(
    quoted,
    [],
    'railpack cuts inline commands at the first single quote; move these into scripts/*.sh',
  );
});

test('every script railpack runs exists, fails fast, and redeploys every service when it changes', () => {
  const scripts = new Set();
  for (const command of railpackCommands()) {
    for (const match of command.matchAll(/\/app\/scripts\/([\w.-]+)/g)) scripts.add(match[1]);
  }
  assert.ok(scripts.size > 0, 'railpack runs scripts from /app/scripts');
  for (const name of scripts) {
    const path = resolve(repoRoot, 'scripts', name);
    assert.ok(existsSync(path), `railpack runs scripts/${name}, which does not exist`);
    if (name.endsWith('.sh')) {
      assert.match(readFileSync(path, 'utf8'), /^set -eu$/m, `scripts/${name} must set -eu`);
    }
  }
  for (const file of railwayWatchConfigFiles(repoRoot)) {
    const { build } = JSON.parse(readFileSync(resolve(repoRoot, file), 'utf8'));
    for (const name of scripts) {
      assert.ok(
        build.watchPatterns.includes(`/scripts/${name}`),
        `${file} must watch /scripts/${name}, or a change to it never deploys`,
      );
    }
  }
});

test('the Fairy-Stockfish xiangqi net is checksummed and loaded after the binaries are verified', () => {
  const fetchNet = readFileSync(resolve(repoRoot, 'scripts/fetch-fsf-xiangqi-net.sh'), 'utf8');
  assert.match(fetchNet, /^net_sha=[0-9a-f]{64}$/m, 'the net is checked');
  assert.match(fetchNet, /NNUE evaluation using/, 'the fetched binary loads the net');
  assert.match(fetchNet, /fairy-stockfish-xiangqi-nnue-ok/, 'the step prints its success line');
});

// Every binary or data file the image downloads is checked against a sha256
// pinned in this repo (2026-10-02): the inline curl steps for our own engines
// checked only that the file existed, so a replaced release asset would ship.
test('railpack downloads nothing inline except the rust toolchain installer', () => {
  const inline = railpackCommands().filter(
    (command) => /\bcurl\b/.test(command) && !command.includes('https://sh.rustup.rs'),
  );
  assert.deepEqual(inline, [], 'download through a checksummed scripts/fetch-*.sh instead');
});

test('Banqi serves the published v0.3.0 asset with its verified sha256', () => {
  const script = readFileSync(resolve(repoRoot, 'scripts/fetch-release-asset.sh'), 'utf8');
  const entry = script.match(/^ {2}banqi-engine\)\n([\s\S]*?);;/m);
  assert.ok(entry, 'Banqi has a release asset pin');
  assert.match(entry[1], /repo=brianhliou\/misty-banqi tag=v0\.3\.0 mode=exec/);
  assert.match(entry[1], /sha=9a5fb0f16438bf5521e321bc64a50417cda4715aac607ba238875db6430da068\b/);
});

test('Flip Jungle serves v0.6.0 with the private r6 net and keeps its v0.5.1 tablebase', () => {
  const fetch = readFileSync(resolve(repoRoot, 'scripts/fetch-release-asset.sh'), 'utf8');
  const entry = fetch.match(/^ {2}jungle-flip-engine\)\n([\s\S]*?);;/m);
  assert.ok(entry);
  assert.match(entry[1], /repo=brianhliou\/misty-flip-jungle tag=v0\.6\.0 mode=exec/);
  assert.match(entry[1], /sha=8f5b97a8c4433034e5763f89d913db2d45946a02f9b0d4ed47a27a241395fe33\b/);
  assert.match(
    fetch.match(/^ {2}jungle_flip_tb_4.bin\)\n([\s\S]*?);;/m)[1],
    /tag=v0\.5\.1 mode=data/,
  );
  const provider = readFileSync(resolve(repoRoot, 'apps/server/src/jungle-flip-engine.ts'), 'utf8');
  assert.match(provider, /JUNGLE_FLIP_ENGINE_VERSION = '0\.6\.0'/);
  assert.doesNotMatch(
    recipe,
    /jungle-flip\.jfnn/,
    'the private net never enters the public engines archive',
  );
  assert.ok(railpack.includes('sh /app/scripts/fetch-private-net.sh /app/bin jungle-flip-net'));
});

test('every release asset railpack fetches has a pinned sha256', () => {
  const script = readFileSync(resolve(repoRoot, 'scripts/fetch-release-asset.sh'), 'utf8');
  const fetched = railpackCommands().flatMap((command) => [
    ...command.matchAll(/fetch-release-asset\.sh \/app\/bin ([\w.-]+)/g),
  ]);
  assert.ok(fetched.length > 0, 'railpack fetches release assets');
  for (const [, name] of fetched) {
    const entry = script.match(
      new RegExp(`^  ${name.replaceAll('.', '\\.')}\\)\\n([\\s\\S]*?);;`, 'm'),
    );
    assert.ok(entry, `scripts/fetch-release-asset.sh has no entry for ${name}`);
    assert.match(entry[1], /sha=[0-9a-f]{64}\b/, `${name} pins a sha256`);
  }
  const largeboard = readFileSync(
    resolve(repoRoot, 'scripts/fetch-fairy-stockfish-largeboard.sh'),
    'utf8',
  );
  assert.match(largeboard, /^sha=[0-9a-f]{64}$/m, 'the largeboard binary pins a sha256');
});

test('Three Kingdoms fetch pins the 0.3.1 binary (search through repetition) and matching served version', () => {
  const fetch = readFileSync(resolve(repoRoot, 'scripts/fetch-release-asset.sh'), 'utf8');
  const entry = fetch.match(/^ {2}three-kingdoms-engine\)\n([\s\S]*?);;/m);
  assert.ok(entry);
  assert.match(entry[1], /repo=brianhliou\/misty-three-kingdoms-banqi tag=v0\.3\.1 mode=exec/);
  assert.match(entry[1], /sha=d7e01dd0e0ce7022066de47cf8ff991588864df43e4a90e6b4b4863b3a0ee6a9\b/);
  const provider = readFileSync(
    resolve(repoRoot, 'apps/server/src/three-kingdoms-banqi-engine.ts'),
    'utf8',
  );
  assert.match(provider, /THREE_KINGDOMS_BANQI_ENGINE_VERSION = '0\.3\.1'/);
});

test('FFQ banqi fetch pins the public v0.1.0 engine and railpack installs it', () => {
  const fetch = readFileSync(resolve(repoRoot, 'scripts/fetch-release-asset.sh'), 'utf8');
  const entry = fetch.match(/^ {2}ffq-banqi-engine\)\n([\s\S]*?);;/m);
  assert.ok(entry);
  assert.match(entry[1], /repo=brianhliou\/misty-ffq-banqi tag=v0\.1\.0 mode=exec/);
  assert.match(entry[1], /sha=62e74d73d6caca517a73036e01e884027316c8f7a7a6c6394e0ac016b4e427ca\b/);
  const railpack = readFileSync(resolve(repoRoot, 'railpack.json'), 'utf8');
  assert.match(railpack, /fetch-release-asset\.sh \/app\/bin ffq-banqi-engine"/);
});

// Build the forbidden path from pieces so this regression test does not match itself.
const publicNetPath = ['releases', 'download', 'pikafish-net-7d13d735'].join('/');
const oldWebNetPath = ['github.com/brianhliou/pikafish-wasm', 'releases', 'download'].join('/');
function publicNetReferences(root, files) {
  return files.filter((file) => {
    if (file === 'CHANGELOG.md' || /(?:^|\/)docs\/.*\d{4}-\d{2}-\d{2}.*\.md$/.test(file))
      return false;
    const path = resolve(root, file);
    if (!existsSync(path)) return false;
    const bytes = readFileSync(path);
    return bytes.includes(publicNetPath) || bytes.includes(oldWebNetPath);
  });
}

test('no repository file points at a public Pikafish net release', () => {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(Boolean);
  assert.deepEqual(publicNetReferences(repoRoot, files), []);
});

test('the public net reference guard catches planted source, workflow and doc references', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'public-net-reference-'));
  try {
    const files = [
      'scripts/fixture.mjs',
      '.github/workflows/fixture.yml',
      'docs/fetch.md',
      'docs/archive/2026-11-07-fetch.md',
      'CHANGELOG.md',
    ];
    for (const file of files) {
      mkdirSync(dirname(resolve(root, file)), { recursive: true });
      writeFileSync(
        resolve(root, file),
        `https://github.com/brianhliou/mistboard/${publicNetPath}/pikafish.nnue`,
      );
    }
    assert.deepEqual(publicNetReferences(root, files), files.slice(0, 3));
    writeFileSync(resolve(root, files[0]), publicNetPath);
    assert.deepEqual(publicNetReferences(root, [files[0]]), [files[0]]);
    writeFileSync(resolve(root, files[0]), `https://${oldWebNetPath}/v0.1.0/pikafish.nnue`);
    assert.deepEqual(publicNetReferences(root, [files[0]]), [files[0]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the actual archive file list excludes Pikafish even when the net is staged', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'pikafish-archive-'));
  try {
    const bin = resolve(root, 'bin');
    const tools = resolve(root, 'tools');
    mkdirSync(bin);
    mkdirSync(tools);
    const binaries = recipe.match(/^BINARIES="([^"]+)"$/m)[1].split(/\s+/);
    for (const file of [
      ...binaries,
      'it014.jqn',
      'pikafish.nnue',
      'xiangqi-c07e94a5c7cb.nnue',
      'fixture-rapfi.bin',
      ...notices,
    ]) {
      writeFileSync(resolve(bin, file), 'fixture');
    }
    // Only stub Rapfi's unrelated checksum gate and file inventory. The real
    // shell package function, tar, manifest and recipe hash still run.
    writeFileSync(
      resolve(tools, 'node'),
      `#!${process.execPath}
if (!process.argv[2].endsWith('/scripts/rapfi-assets.mjs')) process.exit(1);
if (process.argv[3] === 'files') console.log('fixture-rapfi.bin');
`,
      { mode: 0o755 },
    );
    const out = resolve(root, 'dist');
    execFileSync('sh', [script, 'package', bin, out], {
      cwd: repoRoot,
      env: { ...process.env, PATH: `${tools}:${process.env.PATH}` },
    });
    const files = execFileSync(
      'tar',
      ['-tzf', resolve(out, 'engines-x86-64-sse41-popcnt.tar.gz')],
      { encoding: 'utf8' },
    )
      .trim()
      .split('\n');
    assert.deepEqual(files, [
      ...binaries,
      'it014.jqn',
      'fixture-rapfi.bin',
      ...notices,
      ...patches,
      'SOURCE.md',
    ]);
    assert.ok(!files.includes('pikafish.nnue'));
    assert.ok(
      !files.includes('xiangqi-c07e94a5c7cb.nnue'),
      'fetch the public net; never rehost it',
    );
    const manifest = readFileSync(resolve(out, 'MANIFEST'), 'utf8');
    assert.ok(manifest.includes(`${pikafishPatch}=sha256:${pikafishPatchSha}\n`));
    assert.ok(
      manifest.includes(
        'pikafish-net=sha256:c07e94a5c7cbeae443ed79a8fa412875d833a7f8e04333815e39729c59d52e11\n',
      ),
    );
    assert.equal(
      execFileSync(
        'tar',
        ['-xOzf', resolve(out, 'engines-x86-64-sse41-popcnt.tar.gz'), pikafishPatch],
        {
          encoding: 'utf8',
        },
      ),
      readFileSync(resolve(repoRoot, pikafishPatch), 'utf8'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A staged bin dir with every file package wants, minus `omit`, and the Rapfi
// checksum gate stubbed as in the archive test above. Returns the dist dir.
function packageFixture(root, { omit = [] } = {}) {
  const bin = resolve(root, 'bin');
  const tools = resolve(root, 'tools');
  mkdirSync(bin);
  mkdirSync(tools);
  const binaries = recipe.match(/^BINARIES="([^"]+)"$/m)[1].split(/\s+/);
  for (const file of [...binaries, 'it014.jqn', 'fixture-rapfi.bin', ...notices]) {
    if (!omit.includes(file)) writeFileSync(resolve(bin, file), `fixture ${file}`);
  }
  writeFileSync(
    resolve(tools, 'node'),
    `#!${process.execPath}
if (!process.argv[2].endsWith('/scripts/rapfi-assets.mjs')) process.exit(1);
if (process.argv[3] === 'files') console.log('fixture-rapfi.bin');
`,
    { mode: 0o755 },
  );
  const out = resolve(root, 'dist');
  execFileSync('sh', [script, 'package', bin, out], {
    cwd: repoRoot,
    env: { ...process.env, PATH: `${tools}:${process.env.PATH}` },
    stdio: 'pipe',
  });
  return out;
}

test('every licence notice is copied by the build from the file upstream ships at the pin', () => {
  // The public release is distribution: the GPL text, both MIT notices and the
  // jqe notice AB-JChess carries must travel with the binaries.
  assert.deepEqual(notices, [
    'COPYING',
    'jieqi-net-LICENSE',
    'jqe-LICENSE',
    'katago-jungle-LICENSE',
    ...kataLibraryNotices,
    'katago-go-LICENSE',
    ...goLibraryNotices,
    'ab-jchess-LICENSE-jqe-MIT.txt',
    'ab-jchess-THIRD_PARTY_NOTICES.md',
  ]);
  assert.match(recipe, /cp "\$work\/pikafish\/Copying\.txt" "\$bin\/COPYING"/);
  assert.match(recipe, /cp "\$work\/jqe\/LICENSE" "\$bin\/jqe-LICENSE"/);
  assert.match(recipe, /cp "\$work\/katago-jungle\/LICENSE" "\$bin\/katago-jungle-LICENSE"/);
  // KataGomo's bundled libraries, from the files at the pin (cpp/external, and
  // core/sha2.cpp); the two with no licence file ship their source header.
  for (const line of [
    'cp "$kx/half-2.1.0/LICENSE.txt" "$bin/katago-jungle-half-LICENSE.txt"',
    'cp "$kx/filesystem-1.5.8/LICENSE" "$bin/katago-jungle-filesystem-LICENSE"',
    'licence_header "$kx/nlohmann_json/json.hpp" "$bin/katago-jungle-nlohmann-json-LICENSE"',
    'cp "$kx/tclap-1.2.2/COPYING" "$bin/katago-jungle-tclap-COPYING"',
    'cp "$kx/httplib/LICENSE" "$bin/katago-jungle-httplib-LICENSE"',
    'licence_header "$work/katago-jungle/cpp/core/sha2.cpp" "$bin/katago-jungle-sha2-LICENSE"',
  ]) {
    assert.ok(recipe.includes(`  ${line}\n`), `build runs ${line}`);
  }
  assert.ok(recipe.includes('  kx="$work/katago-jungle/cpp/external"\n'));
  for (const line of [
    'cp "$work/katago-go/LICENSE" "$bin/katago-go-LICENSE"',
    'cp "$gx/half-2.2.0/LICENSE.txt" "$bin/katago-go-half-LICENSE.txt"',
    'cp "$gx/filesystem-1.5.8/LICENSE" "$bin/katago-go-filesystem-LICENSE"',
    'licence_header "$gx/nlohmann_json/json.hpp" "$bin/katago-go-nlohmann-json-LICENSE"',
    'cp "$gx/tclap-1.2.5/COPYING" "$bin/katago-go-tclap-COPYING"',
    'cp "$gx/httplib/LICENSE" "$bin/katago-go-httplib-LICENSE"',
    'licence_header "$work/katago-go/cpp/core/sha2.cpp" "$bin/katago-go-sha2-LICENSE"',
  ]) {
    assert.ok(recipe.includes(`  ${line}\n`), `build runs ${line}`);
  }
  assert.ok(recipe.includes('  gx="$work/katago-go/cpp/external"\n'));
  assert.match(
    recipe,
    /cp "\$work\/ab-jchess\/abjchess\/LICENSE-jqe-MIT\.txt" "\$bin\/ab-jchess-LICENSE-jqe-MIT\.txt"/,
  );
  assert.match(
    recipe,
    /cp "\$work\/ab-jchess\/THIRD_PARTY_NOTICES\.md" "\$bin\/ab-jchess-THIRD_PARTY_NOTICES\.md"/,
  );
  assert.match(recipe, /jieqi-net-LICENSE/);
  for (const patch of patches) {
    assert.ok(recipeInputs().includes(patch), `${patch} is a recipe input`);
    assert.ok(existsSync(resolve(repoRoot, patch)), `${patch} exists`);
  }
});

test('package refuses an archive missing a KataGo library notice (planted)', () => {
  assert.equal(
    kataLibraryNotices.length,
    6,
    'half, filesystem, nlohmann json, tclap, httplib, sha2',
  );
  assert.equal(goLibraryNotices.length, 6, 'the same six for KataGo (Go)');
  for (const missing of [...kataLibraryNotices, 'katago-go-LICENSE', ...goLibraryNotices]) {
    const root = mkdtempSync(resolve(tmpdir(), 'engine-kata-notice-missing-'));
    try {
      assert.throws(
        () => packageFixture(root, { omit: [missing] }),
        (error) => String(error.stderr).includes(`${missing} is missing`),
        `package must fail without ${missing}`,
      );
      assert.ok(
        !existsSync(resolve(root, 'dist/engines-x86-64-sse41-popcnt.tar.gz')),
        'no archive is written',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("licence_header keeps a source file's licence comment and refuses one without a copyright (planted)", () => {
  const fn = recipe.match(/^licence_header\(\) \{\n[\s\S]*?\n\}\n/m)[0];
  const root = mkdtempSync(resolve(tmpdir(), 'engine-licence-header-'));
  const extract = (source) => {
    writeFileSync(resolve(root, 'src.cpp'), source);
    execFileSync(
      'sh',
      [
        '-c',
        `die() { echo "$*" >&2; exit 1; }\n${fn}licence_header "$1" "$2"`,
        'sh',
        'src.cpp',
        'out',
      ],
      { cwd: root, stdio: 'pipe' },
    );
    return readFileSync(resolve(root, 'out'), 'utf8');
  };
  try {
    const header =
      '/*\n * Copyright (c) 2000-2001, Aaron D. Gifford\n * Redistribution ... permitted\n */\n';
    assert.equal(extract(`#include "sha2.h"\n\n${header}\nint x; /* later */\n`), header);
    assert.throws(
      () => extract('#include "x.h"\n/* no notice here */\nint x;\n'),
      (error) => String(error.stderr).includes('no licence header with a copyright line'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('package refuses an archive that lacks a licence notice (planted)', () => {
  for (const missing of notices) {
    const root = mkdtempSync(resolve(tmpdir(), 'engine-notice-missing-'));
    try {
      assert.throws(
        () => packageFixture(root, { omit: [missing] }),
        (error) => String(error.stderr).includes(`${missing} is missing`),
        `package must fail without ${missing}`,
      );
      assert.ok(
        !existsSync(resolve(root, 'dist/engines-x86-64-sse41-popcnt.tar.gz')),
        'no archive is written',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

// [ref file, repo URL without the suffix] for each fetch_source call in
// build(), pairing each with the pin read just before it and resolving "$fsf".
function buildFetches(text) {
  const build = text.slice(text.indexOf('build() {'));
  const fsf = build.match(/^\s*fsf=(\S+)\.git$/m)[1];
  const out = [];
  let ref;
  for (const line of build.split('\n')) {
    const pin = line.match(/ref=\$\(pin ([^)]+)\)/);
    if (pin) ref = pin[1];
    const fetch = line.match(/^\s*fetch_source \S+ (\S+) "\$ref"$/);
    if (fetch) out.push([ref, fetch[1] === '"$fsf"' ? fsf : fetch[1].replace(/\.git$/, '')]);
  }
  return out;
}

test('SOURCE.md names every upstream repository and pin the build fetches, in and beside the archive', () => {
  const root = mkdtempSync(resolve(tmpdir(), 'engine-source-notice-'));
  try {
    const out = packageFixture(root);
    const beside = readFileSync(resolve(out, 'SOURCE.md'), 'utf8');
    const inside = execFileSync(
      'tar',
      ['-xOzf', resolve(out, 'engines-x86-64-sse41-popcnt.tar.gz'), 'SOURCE.md'],
      { encoding: 'utf8' },
    );
    assert.equal(inside, beside);
    assert.equal(beside.trim(), run('notice'));
    const tag = run('tag');
    assert.ok(
      beside.includes(
        `https://github.com/brianhliou/mistboard/blob/${tag}/scripts/engine-assets.sh`,
      ),
    );
    // Every fetch_source <repo>.git and the pin it is fed must appear as
    // <repo>/tree/<sha>, so a new engine or a moved pin cannot skip the notice.
    const fetches = buildFetches(recipe);
    assert.equal(fetches.length, 10, 'every fetch_source call in build is read');
    for (const [ref, url] of fetches) {
      const sha = readFileSync(resolve(repoRoot, ref), 'utf8').split('\n')[0];
      assert.ok(beside.includes(`${url}/tree/${sha}`), `SOURCE.md names ${url} at ${ref}`);
    }
    const rapfi = readFileSync(resolve(repoRoot, 'rapfi.ref'), 'utf8').split('\n')[0];
    assert.ok(beside.includes(`https://github.com/dotb1ue/rapfi/tree/${rapfi}`));
    for (const file of [...notices, ...patches, 'rapfi-GPL-3.0.txt', 'rapfi-NETWORKS-CC0.txt']) {
      assert.ok(beside.includes(`\`${file}\``), `SOURCE.md names ${file}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the SOURCE.md check catches a planted engine with no source line', () => {
  const planted = `${recipe.slice(0, recipe.indexOf('build_rapfi "$bin"'))}
  ref=$(pin jqe.ref)
  fetch_source "$work/x" https://github.com/example/unlisted-engine.git "$ref"
`;
  const notice = run('notice');
  const unlisted = buildFetches(planted).filter(([ref, url]) => {
    const sha = readFileSync(resolve(repoRoot, ref), 'utf8').split('\n')[0];
    return !notice.includes(`${url}/tree/${sha}`);
  });
  assert.deepEqual(
    unlisted.map(([, url]) => url),
    ['https://github.com/example/unlisted-engine'],
  );
});

test('CI caches the CC0 browser net without credentials; private native nets retain their token', () => {
  const ci = readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  const secret = `MISTBOARD_PRIVATE_ASSETS_TOKEN: \${{ secrets.MISTBOARD_PRIVATE_ASSETS_TOKEN }}`;
  assert.ok(workflow.includes(secret));
  for (const job of ['build', 'unit-web']) {
    const block = ci.split(/(?=^ {2}[\w-]+:\n)/m).find((part) => part.startsWith(`  ${job}:\n`));
    assert.ok(!block.includes(secret), `${job} uses the public CC0 net without a repo secret`);
    assert.ok(block.includes('apps/web/public/engine/pikafish/xiangqi-c07e94a5c7cb.nnue'));
    assert.match(block, /key: engine-nets-.*hashFiles.*net\.json/);
  }
});
