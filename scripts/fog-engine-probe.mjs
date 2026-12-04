#!/usr/bin/env node
// Probe a deployed fog engine service (apps/server/src/fog-engine-main.ts) and
// print the numbers that decide where it is hosted:
//
//   cold wake   time from the first request after idle to the first /health 200,
//               polling the way web does (short timeouts, backoff), plus how
//               many probes it took and what the failures were;
//   warm        p50/p95/max of /health round trips once awake, and, with
//               --turn-fixture, of real engine turns (reserve, N turns, release);
//   memory      the /health memory report (node RSS, process tree RSS, cgroup
//               current/peak/limit), read at the start and after the turns.
//
// Usage:
//   node scripts/fog-engine-probe.mjs --url https://fog.example.com
//     [--idle-minutes 6]           wait this long first, so the host sleeps the service
//     [--warm 20]                  warm /health samples
//     [--turn-fixture turn.json]   an EngineTurnRequest JSON to time as a real move
//     [--turns 10]                 how many turns to time with the fixture
//     [--token-env NAME]           env var holding the bearer token
//                                  (default MISTBOARD_FOG_ENGINE_TOKEN, then
//                                  MISTBOARD_INTERNAL_ENGINE_TOKEN); never printed
//     [--wake-budget-ms 60000]     give up waking after this long
//     [--json]                     print one JSON object instead of text
//
// /health needs no token; only --turn-fixture does. Run --idle-minutes as a
// detached job (it sleeps), and read the output when it exits.

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string' },
    'idle-minutes': { type: 'string', default: '0' },
    warm: { type: 'string', default: '20' },
    'turn-fixture': { type: 'string' },
    turns: { type: 'string', default: '10' },
    'token-env': { type: 'string' },
    'wake-budget-ms': { type: 'string', default: '60000' },
    json: { type: 'boolean', default: false },
  },
});

if (!values.url) {
  console.error('usage: node scripts/fog-engine-probe.mjs --url <fog engine base URL> [options]');
  process.exit(2);
}

const BACKOFF_MS = [250, 500, 1000, 2000];
const PROBE_TIMEOUT_MS = 3000;
const base = new URL(values.url);
if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`;
const at = (path) => new URL(path.replace(/^\//, ''), base).toString();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function timed(fn) {
  const started = performance.now();
  try {
    const value = await fn();
    return { ok: true, ms: performance.now() - started, value };
  } catch (error) {
    return { ok: false, ms: performance.now() - started, error: String(error?.message ?? error) };
  }
}

async function getHealth(timeoutMs = PROBE_TIMEOUT_MS) {
  const response = await fetch(at('/health'), { signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  if (response.status !== 200) throw new Error(`health HTTP ${response.status}`);
  return JSON.parse(text);
}

function percentile(samples, p) {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function summary(samples) {
  const round = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    n: samples.length,
    p50Ms: round(percentile(samples, 50)),
    p95Ms: round(percentile(samples, 95)),
    maxMs: round(samples.length ? Math.max(...samples) : null),
  };
}

function memoryLine(memory) {
  if (!memory) return null;
  const mib = (b) => (typeof b === 'number' ? Math.round(b / 1048576) : null);
  return {
    nodeRssMiB: mib(memory.node?.rssBytes),
    nodeMaxRssMiB: mib(memory.node?.maxRssBytes),
    treeProcesses: memory.tree?.processes ?? null,
    treeRssMiB: mib(memory.tree?.rssBytes),
    treeSampledPeakMiB: mib(memory.tree?.sampledPeakRssBytes),
    treeHwmSumMiB: mib(memory.tree?.hwmSumBytes),
    cgroupCurrentMiB: mib(memory.cgroup?.currentBytes),
    cgroupPeakMiB: mib(memory.cgroup?.peakBytes),
    cgroupLimitMiB: mib(memory.cgroup?.limitBytes),
    systemTotalMiB: mib(memory.system?.totalBytes),
    uptimeSeconds: memory.uptimeSeconds ?? null,
  };
}

function token() {
  const names = values['token-env']
    ? [values['token-env']]
    : ['MISTBOARD_FOG_ENGINE_TOKEN', 'MISTBOARD_INTERNAL_ENGINE_TOKEN'];
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return { name, value };
  }
  return null;
}

async function wake() {
  const budget = Number(values['wake-budget-ms']);
  const started = performance.now();
  const failures = [];
  let attempts = 0;
  let health = null;
  while (performance.now() - started < budget) {
    attempts += 1;
    const left = budget - (performance.now() - started);
    const probe = await timed(() => getHealth(Math.max(1, Math.min(PROBE_TIMEOUT_MS, left))));
    if (probe.ok) {
      health = probe.value;
      break;
    }
    failures.push(probe.error);
    await sleep(Math.min(BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)], left));
  }
  return {
    awake: health !== null,
    wakeMs: Math.round(performance.now() - started),
    attempts,
    failures: [...new Set(failures)],
    // Uptime that is about the wake time means this request booted it (cold);
    // a long uptime means it was already awake and the idle did not sleep it.
    serviceUptimeSeconds: health?.memory?.uptimeSeconds ?? null,
    health,
  };
}

async function engineJson(path, body, auth, timeoutMs, extraHeaders = {}) {
  const response = await fetch(at(path), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${auth.value}`,
      'content-type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${path} HTTP ${response.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

async function timeTurns(fixturePath, count) {
  const auth = token();
  if (!auth) {
    return {
      error:
        'no token in --token-env / MISTBOARD_FOG_ENGINE_TOKEN / MISTBOARD_INTERNAL_ENGINE_TOKEN',
    };
  }
  const request = JSON.parse(readFileSync(fixturePath, 'utf8'));
  const seat = await engineJson(
    '/internal/engine/reservations',
    { engineId: request.engineId, color: request.color },
    auth,
    10_000,
  );
  const samples = [];
  const errors = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const turn = await timed(() =>
        engineJson('/internal/engine/turn', request, auth, 30_000, {
          'x-mistboard-engine-reservation-id': seat.reservationId,
          'x-mistboard-engine-timeout-ms': '20000',
          'x-mistboard-engine-compute-budget-ms': '5000',
        }),
      );
      if (turn.ok) samples.push(turn.ms);
      else errors.push(turn.error);
    }
  } finally {
    await engineJson(
      `/internal/engine/reservations/${encodeURIComponent(seat.reservationId)}/release`,
      { reason: 'fog-engine-probe' },
      auth,
      10_000,
    ).catch(() => {});
  }
  return { engineId: request.engineId, tokenFrom: auth.name, ...summary(samples), errors };
}

const idleMinutes = Number(values['idle-minutes']);
if (idleMinutes > 0) {
  if (!values.json)
    console.log(`waiting ${idleMinutes} min idle so the host can sleep the service...`);
  await sleep(idleMinutes * 60_000);
}

const cold = await wake();
const warmSamples = [];
if (cold.awake) {
  for (let i = 0; i < Number(values.warm); i += 1) {
    const sample = await timed(() => getHealth());
    if (sample.ok) warmSamples.push(sample.ms);
  }
}
const turns =
  cold.awake && values['turn-fixture']
    ? await timeTurns(values['turn-fixture'], Number(values.turns))
    : null;
const after = cold.awake ? await timed(() => getHealth()) : null;

const report = {
  url: base.toString(),
  at: new Date().toISOString(),
  idleMinutes,
  coldWake: {
    awake: cold.awake,
    wakeMs: cold.wakeMs,
    attempts: cold.attempts,
    failures: cold.failures,
    serviceUptimeSeconds: cold.serviceUptimeSeconds,
  },
  warmHealth: summary(warmSamples),
  turns,
  memoryAtWake: memoryLine(cold.health?.memory),
  memoryAfter: after?.ok ? memoryLine(after.value.memory) : null,
};

if (values.json) {
  console.log(JSON.stringify(report));
} else {
  console.log(`fog engine probe: ${report.url}`);
  console.log(
    `  cold wake: ${cold.awake ? 'awake' : 'NOT AWAKE'} in ${cold.wakeMs} ms over ${cold.attempts} probe(s)` +
      (cold.serviceUptimeSeconds !== null ? `, service uptime ${cold.serviceUptimeSeconds}s` : '') +
      (cold.failures.length ? `; failures: ${cold.failures.join(' | ')}` : ''),
  );
  const w = report.warmHealth;
  console.log(`  warm /health: n=${w.n} p50 ${w.p50Ms} ms, p95 ${w.p95Ms} ms, max ${w.maxMs} ms`);
  if (turns) {
    console.log(
      turns.error
        ? `  turns: ${turns.error}`
        : `  turns (${turns.engineId}): n=${turns.n} p50 ${turns.p50Ms} ms, p95 ${turns.p95Ms} ms, max ${turns.maxMs} ms` +
            (turns.errors.length ? `; ${turns.errors.length} errors: ${turns.errors[0]}` : ''),
    );
  }
  console.log(`  memory at wake: ${JSON.stringify(report.memoryAtWake)}`);
  console.log(`  memory after:   ${JSON.stringify(report.memoryAfter)}`);
}
process.exit(cold.awake ? 0 : 1);
