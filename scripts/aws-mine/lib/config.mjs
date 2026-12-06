// Pins and settings shared by the AWS corpus-mine scripts. The engine pins
// match scripts/modal/xiangqi_corpus_mine.py so AWS and Modal evidence land
// under one engine id; the bucket and region are read from the environment or
// a non-secret file, never committed.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ENGINE_ID = 'pikafish-e5c4810e9889-c07e94a5c7cb';
export const BUDGET = 'scan-60000n-mpv2-h64';
export const BENCH_NODES = 1650882;
export const NET_NAME = 'xiangqi-c07e94a5c7cb.nnue';
export const MINER = 'scripts/variant-lab/xiangqi-corpus-mine.ts';
export const PROFILE_AWS = 'compute';
export const ROLE_NAME = 'mistboard-mining-box';
export const SECURITY_GROUP_NAME = 'mistboard-mining-no-inbound';
export const RUN_TAG = 'mistboard-run';
export const CONFIG_FILE = join(homedir(), '.config/mistboard/aws-mining.env');
export const SPEND_LEDGER = join(homedir(), '.local/share/mistboard/aws-spend.jsonl');
export const MINING_RUNS = join(homedir(), 'projects/xiangqi-corpus/mining-runs');

/** KEY=VALUE lines; blank lines and # comments ignored. */
export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) out[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/** BUCKET and REGION from the environment, else the config file. */
export function loadConfig({ env = process.env, file = CONFIG_FILE } = {}) {
  const fromFile = existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {};
  return {
    bucket: env.BUCKET || fromFile.BUCKET || '',
    region: env.REGION || fromFile.REGION || '',
  };
}

export function requireConfig(config) {
  const missing = ['bucket', 'region'].filter((k) => !config[k]);
  if (missing.length)
    throw new Error(
      `Set ${missing.map((k) => k.toUpperCase()).join(' and ')} in the environment or ${CONFIG_FILE} (README § Setup)`,
    );
  return config;
}

export function runPrefix(runId) {
  return `runs/${runId}/`;
}

/** Minimal --flag value / --flag parser: flags listed in `booleans` take no value. */
export function parseArgs(argv, booleans = []) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (booleans.includes(name)) out[name] = true;
    else if (inline !== undefined) out[name] = inline;
    else {
      if (i + 1 >= argv.length) throw new Error(`--${name} needs a value`);
      out[name] = argv[++i];
    }
  }
  return out;
}
