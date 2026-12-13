import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EngineAlertEmailPayload } from './engine-alert-email.js';
import { missingEngineBinaries, verifyEngineBinariesAtBoot } from './engine-boot-check.js';
import { goKatagoFiles, goKatagoPath } from './go-katago-engine.js';

function harness() {
  const errors: Array<Record<string, unknown>> = [];
  const infos: Array<Record<string, unknown>> = [];
  const alerts: EngineAlertEmailPayload[] = [];
  const deps = {
    logger: {
      info: (obj: object) => {
        infos.push(obj as Record<string, unknown>);
      },
      error: (obj: object) => {
        errors.push(obj as Record<string, unknown>);
      },
    },
    alert: async (payload: EngineAlertEmailPayload) => {
      alerts.push(payload);
      return { status: 'disabled' as const };
    },
  };
  return { deps, errors, infos, alerts };
}

const presentEngine = (variant: string) => ({
  variant,
  binary: `${variant}-engine`,
  enabled: () => true,
  resolvePath: () => `/app/bin/${variant}-engine`,
});

const missingEngine = (variant: string) => ({
  variant,
  binary: `${variant}-engine`,
  enabled: () => true,
  resolvePath: (): string => {
    throw new Error(`${variant}-engine not found`);
  },
});

const disabledEngine = (variant: string) => ({
  variant,
  binary: `${variant}-engine`,
  enabled: () => false,
  resolvePath: (): string => {
    throw new Error('should never be called for a disabled variant');
  },
});

test('all enabled binaries present → no alerts, info summary logged', () => {
  const { deps, errors, infos, alerts } = harness();
  const result = verifyEngineBinariesAtBoot(
    [presentEngine('jungle'), presentEngine('banqi')],
    deps,
  );

  assert.deepEqual(result.present, ['jungle', 'banqi']);
  assert.equal(result.missing.length, 0);
  assert.equal(result.checked, 2);
  assert.equal(alerts.length, 0);
  assert.equal(errors.length, 0);
  assert.equal(infos.length, 1);
  assert.equal(infos[0]!.kind, 'engine_boot_check');
});

test('an enabled-but-missing binary alerts (critical) and logs an error per variant', () => {
  const { deps, errors, alerts } = harness();
  const result = verifyEngineBinariesAtBoot(
    [presentEngine('jungle'), missingEngine('jieqi')],
    deps,
  );

  assert.deepEqual(result.present, ['jungle']);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0]!.variant, 'jieqi');
  assert.equal(result.checked, 2);

  // One per-variant error + the aggregate "N of M missing" error.
  assert.equal(errors.length, 2);
  assert.ok(errors.some((e) => e.kind === 'engine_binary_missing' && e.variant === 'jieqi'));

  // Exactly one critical alert for the missing engine.
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]!.severity, 'critical');
  assert.equal(alerts[0]!.alert_kind, 'engine_binary_missing');
  assert.equal(alerts[0]!.variant, 'jieqi');
});

test('a disabled variant is skipped entirely (never probed, never alerts)', () => {
  const { deps, errors, alerts } = harness();
  const result = verifyEngineBinariesAtBoot(
    [disabledEngine('banqi'), presentEngine('jungle')],
    deps,
  );

  assert.equal(result.checked, 1);
  assert.deepEqual(result.present, ['jungle']);
  assert.equal(result.missing.length, 0);
  assert.equal(alerts.length, 0);
  assert.equal(errors.length, 0);
});

test('missingEngineBinaries lists enabled-but-missing engines without alerting', () => {
  assert.deepEqual(
    missingEngineBinaries([
      presentEngine('jungle'),
      missingEngine('jieqi'),
      disabledEngine('banqi'),
    ]),
    [{ variant: 'jieqi', binary: 'jieqi-engine' }],
  );
});

// The build soft-fails when the AB-JChess net cannot be fetched from its authors
// (scripts/fetch-abjchess-net.sh), so the image can ship with the binary and no
// net. The real probe must call that missing, which is what the readout reads.
test('the AB-JChess probe reports a binary without its net as missing', (t) => {
  const keys = ['MISTBOARD_JIEQI_ENABLED', 'MISTBOARD_ABJCHESS_PATH', 'MISTBOARD_ABJCHESS_NET'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  const isAbJchess = (entry: { binary: string }) => entry.binary === 'ab-jchess';
  process.env.MISTBOARD_JIEQI_ENABLED = 'true';
  process.env.MISTBOARD_ABJCHESS_PATH = process.execPath;
  process.env.MISTBOARD_ABJCHESS_NET = '/nonexistent/abjchess.nnue';
  assert.ok(missingEngineBinaries().some(isAbJchess));

  process.env.MISTBOARD_ABJCHESS_NET = process.execPath;
  assert.ok(!missingEngineBinaries().some(isAbJchess));
});

// jqe (held behind MISTBOARD_JQE_ENABLED): the probe asks for it only with the flag on,
// and like AB-JChess a binary without its net is missing.
test('the jqe probe runs only with its flag on, and needs the binary and its net', (t) => {
  const keys = [
    'MISTBOARD_JIEQI_ENABLED',
    'MISTBOARD_JQE_ENABLED',
    'MISTBOARD_JQE_PATH',
    'MISTBOARD_JQE_NET',
  ];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  const isJqe = (entry: { binary: string }) => entry.binary === 'jqe';
  process.env.MISTBOARD_JIEQI_ENABLED = 'true';
  process.env.MISTBOARD_JQE_PATH = '/nonexistent/jqe';
  process.env.MISTBOARD_JQE_NET = '/nonexistent/it014.jqn';
  delete process.env.MISTBOARD_JQE_ENABLED;
  assert.ok(!missingEngineBinaries().some(isJqe), 'flag off: not probed, so never reported');

  process.env.MISTBOARD_JQE_ENABLED = '1';
  assert.ok(missingEngineBinaries().some(isJqe));
  process.env.MISTBOARD_JQE_PATH = process.execPath;
  assert.ok(missingEngineBinaries().some(isJqe), 'a binary without its net is missing');
  process.env.MISTBOARD_JQE_NET = process.execPath;
  assert.ok(!missingEngineBinaries().some(isJqe));
});

// KataGo's nets come from KataGo's own site and soft-fail at build time, and Go then
// plays on with the TypeScript bot, so the probe is the only thing that says so.
test('the go probe runs only with Go on, and needs the binary and all four nets', (t) => {
  const paths = [
    'MISTBOARD_KATAGO_PATH',
    'MISTBOARD_KATAGO_NET_SMALL',
    'MISTBOARD_KATAGO_NET_LARGE',
    'MISTBOARD_KATAGO_NET_HUMAN',
    'MISTBOARD_KATAGO_NET_ANALYSIS',
  ];
  const keys = ['MISTBOARD_GO_ENABLED', ...paths];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  const isGo = (entry: { binary: string }) => entry.binary === 'katago-go';
  for (const key of paths) process.env[key] = process.execPath;
  process.env.MISTBOARD_GO_ENABLED = 'true';
  assert.ok(!missingEngineBinaries().some(isGo));
  for (const key of paths) {
    process.env[key] = '/nonexistent/go';
    assert.ok(missingEngineBinaries().some(isGo), `${key} missing is reported`);
    process.env[key] = process.execPath;
  }
  // Nothing set: the image's own paths, which this machine does not have.
  for (const key of paths) delete process.env[key];
  assert.ok(missingEngineBinaries().some(isGo));
  process.env.MISTBOARD_GO_ENABLED = 'false';
  assert.ok(!missingEngineBinaries().some(isGo), 'flag off: not probed, so never reported');
});

test('a whole KataGo for Go logs the binary and each net it found', () => {
  const env = {
    MISTBOARD_KATAGO_PATH: '/k/katago',
    MISTBOARD_KATAGO_NET_SMALL: '/k/small.gz',
    MISTBOARD_KATAGO_NET_LARGE: '/k/large.gz',
    MISTBOARD_KATAGO_NET_HUMAN: '/k/human.bin.gz',
    MISTBOARD_KATAGO_NET_ANALYSIS: '/k/analysis.bin.gz',
  };
  const { deps, infos, errors } = harness();
  verifyEngineBinariesAtBoot(
    [
      {
        variant: 'go',
        binary: 'katago-go',
        enabled: () => true,
        resolvePath: () => goKatagoPath(env, () => true),
        files: () => goKatagoFiles(env, () => true),
      },
    ],
    deps,
  );
  assert.equal(errors.length, 0);
  assert.deepEqual(infos[0], {
    kind: 'engine_files_present',
    variant: 'go',
    files: {
      binary: '/k/katago',
      small: '/k/small.gz',
      large: '/k/large.gz',
      human: '/k/human.bin.gz',
      analysis: '/k/analysis.bin.gz',
    },
  });
  // Without the human net nothing is listed as present: the probe fails.
  assert.throws(
    () => goKatagoFiles({ ...env, MISTBOARD_KATAGO_NET_HUMAN: '' }, () => true),
    /MISTBOARD_KATAGO_NET_HUMAN/,
  );
});
