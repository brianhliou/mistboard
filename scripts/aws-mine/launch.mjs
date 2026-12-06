#!/usr/bin/env node
// Launch spot boxes that mine a corpus run from S3 alone. The Mac may sleep or
// power off once this returns: boxes claim shards in S3, sync results there
// and terminate themselves (README).
//
//   node scripts/aws-mine/launch.mjs --source <checkout> --games <jsonl> \
//     --classification <jsonl> --rungs 4-10 --profile v5 --max-price 1.10 \
//     [--count 1] [--instance-type c7a.16xlarge] [--shards N | --games-per-shard N] \
//     [--slots 2] [--max-minutes 180] [--prior-store <root>] [--run-id <id>] \
//     [--region R] [--az AZ] [--dry-run] [--yes]
//   node scripts/aws-mine/launch.mjs --resume <run-id> --max-price 1.10 [--count 1] ...
//
// --dry-run makes only read calls and `run-instances --dry-run`; it uploads
// nothing and creates nothing.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';
import {
  BUDGET,
  ENGINE_ID,
  loadConfig,
  MINER,
  PROFILE_AWS,
  parseArgs,
  ROLE_NAME,
  RUN_TAG,
  runPrefix,
  SECURITY_GROUP_NAME,
} from './lib/config.mjs';
import { eligibleGames, parseRungs, planShards } from './lib/games.mjs';
import { aws, s3Store } from './lib/s3.mjs';
import { renderUserData } from './lib/user-data.mjs';

const BOOLEANS = ['dry-run', 'yes'];
const RUN_ID = /^[a-z0-9][a-z0-9-]{2,62}$/;

export function parseLaunchOptions(argv) {
  const a = parseArgs(argv, BOOLEANS);
  const maxPrice = Number(a['max-price']);
  if (!a['max-price'] || !Number.isFinite(maxPrice) || maxPrice <= 0)
    throw new Error(
      'Refusing to launch without a spot price cap: pass --max-price <USD per box-hour>',
    );
  const options = {
    dryRun: Boolean(a['dry-run']),
    yes: Boolean(a.yes),
    resume: a.resume ?? null,
    runId: a.resume ?? a['run-id'] ?? defaultRunId(),
    source: a.source ? resolve(a.source) : null,
    games: a.games ? resolve(a.games) : null,
    classification: a.classification ? resolve(a.classification) : null,
    priorStore: a['prior-store'] ? resolve(a['prior-store']) : null,
    rungs: a.rungs ?? '4-10',
    profile: a.profile ?? 'v5',
    count: Number(a.count ?? 1),
    instanceType: a['instance-type'] ?? 'c7a.16xlarge',
    shards: a.shards ? Number(a.shards) : null,
    gamesPerShard: a['games-per-shard'] ? Number(a['games-per-shard']) : null,
    // null: a new run takes 2, a resume keeps the run's own.
    slots: a.slots === undefined ? null : Number(a.slots),
    maxMinutes: Number(a['max-minutes'] ?? 180),
    maxPrice,
    region: a.region ?? null,
    az: a.az ?? null,
  };
  if (!RUN_ID.test(options.runId))
    throw new Error(`Bad run id ${options.runId}: [a-z0-9-], 3-63 chars`);
  if (!Number.isInteger(options.count) || options.count < 1 || options.count > 20)
    throw new Error('--count must be 1-20');
  if (
    options.slots !== null &&
    (!Number.isInteger(options.slots) || options.slots < 1 || options.slots > 8)
  )
    throw new Error('--slots must be 1-8');
  if (!options.resume && !options.dryRun)
    for (const name of ['source', 'games', 'classification'])
      if (!options[name]) throw new Error(`--${name} is required for a new run`);
  return options;
}

function defaultRunId() {
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  return `aws-${stamp}-${Math.random().toString(16).slice(2, 6)}`;
}

/** The run-instances argument list; tests read it for terminate and the price cap. */
export function runInstancesArgs({
  ami,
  instanceType,
  count,
  subnetId,
  securityGroupId,
  maxPrice,
  userDataFile,
  runId,
  dryRun,
}) {
  if (!(maxPrice > 0)) throw new Error('Refusing to launch without a spot price cap');
  const tags = [
    { Key: 'Name', Value: `mistboard-mine-${runId}` },
    { Key: RUN_TAG, Value: runId },
    { Key: 'purpose', Value: 'xiangqi-corpus-mine' },
  ];
  const tagSpec = ['instance', 'volume', 'spot-instances-request'].map(
    (type) =>
      `ResourceType=${type},Tags=[${tags.map((t) => `{Key=${t.Key},Value=${t.Value}}`).join(',')}]`,
  );
  return [
    'ec2',
    'run-instances',
    ...(dryRun ? ['--dry-run'] : []),
    '--image-id',
    ami,
    '--instance-type',
    instanceType,
    '--count',
    String(count),
    '--subnet-id',
    subnetId,
    ...(securityGroupId ? ['--security-group-ids', securityGroupId] : []),
    '--iam-instance-profile',
    `Name=${ROLE_NAME}`,
    '--instance-initiated-shutdown-behavior',
    'terminate',
    '--instance-market-options',
    JSON.stringify({
      MarketType: 'spot',
      SpotOptions: {
        SpotInstanceType: 'one-time',
        InstanceInterruptionBehavior: 'terminate',
        MaxPrice: String(maxPrice),
      },
    }),
    '--metadata-options',
    'HttpTokens=required,HttpEndpoint=enabled',
    '--block-device-mappings',
    JSON.stringify([
      {
        DeviceName: '/dev/sda1',
        Ebs: { VolumeSize: 40, VolumeType: 'gp3', DeleteOnTermination: true },
      },
    ]),
    '--user-data',
    `file://${userDataFile}`,
    '--tag-specifications',
    ...tagSpec,
    '--output',
    'json',
  ];
}

/** Classify a run-instances --dry-run failure; DryRunOperation is the pass. */
export function readDryRun(text) {
  if (/DryRunOperation/.test(text)) return { ok: true, line: 'PERMISSIONS OK (DryRunOperation)' };
  const code = /An error occurred \(([^)]+)\)/.exec(text)?.[1] ?? 'unknown';
  const message = text
    .trim()
    .split('\n')
    .pop()
    .replace(/Encoded authorization failure message: \S+/, '(encoded message omitted)');
  return { ok: false, code, line: `NOT OK: ${code}: ${message}` };
}

async function json(opts, args) {
  return JSON.parse(await aws(opts, [...args, '--output', 'json']));
}

async function spotPrices(opts, instanceType) {
  const out = await json(opts, [
    'ec2',
    'describe-spot-price-history',
    '--instance-types',
    instanceType,
    '--product-descriptions',
    'Linux/UNIX',
    '--start-time',
    new Date().toISOString(),
  ]);
  const latest = new Map();
  for (const row of out.SpotPriceHistory ?? []) {
    const prev = latest.get(row.AvailabilityZone);
    if (!prev || row.Timestamp > prev.Timestamp) latest.set(row.AvailabilityZone, row);
  }
  return [...latest.values()]
    .map((r) => ({ az: r.AvailabilityZone, price: Number(r.SpotPrice) }))
    .sort((a, b) => a.price - b.price);
}

async function lookups(opts, instanceType) {
  const [types, images, subnets, groups] = await Promise.all([
    json(opts, ['ec2', 'describe-instance-types', '--instance-types', instanceType]),
    json(opts, [
      'ec2',
      'describe-images',
      '--owners',
      '099720109477',
      '--filters',
      'Name=name,Values=ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*',
      'Name=state,Values=available',
    ]),
    json(opts, ['ec2', 'describe-subnets', '--filters', 'Name=default-for-az,Values=true']),
    json(opts, [
      'ec2',
      'describe-security-groups',
      '--filters',
      `Name=group-name,Values=${SECURITY_GROUP_NAME}`,
    ]),
  ]);
  const ami = (images.Images ?? []).sort((a, b) => (a.CreationDate < b.CreationDate ? 1 : -1))[0];
  return {
    vcpus: types.InstanceTypes?.[0]?.VCpuInfo?.DefaultVCpus ?? null,
    ami: ami?.ImageId ?? null,
    amiName: ami?.Name ?? null,
    subnetByAz: new Map((subnets.Subnets ?? []).map((s) => [s.AvailabilityZone, s])),
    group: groups.SecurityGroups?.[0] ?? null,
  };
}

async function ensureSecurityGroup(opts, { group, vpcId, dryRun }) {
  if (group)
    return { id: group.GroupId, note: `security group ${group.GroupId} (${SECURITY_GROUP_NAME})` };
  const args = [
    'ec2',
    'create-security-group',
    '--group-name',
    SECURITY_GROUP_NAME,
    '--description',
    'mistboard corpus-mine boxes: no inbound rules, all egress',
    '--vpc-id',
    vpcId,
  ];
  if (dryRun) {
    try {
      await aws(opts, [...args, '--dry-run']);
    } catch (error) {
      const read = readDryRun(String(error.stderr ?? error.message));
      return {
        id: null,
        note: `security group missing; create-security-group --dry-run: ${read.line}`,
      };
    }
    return { id: null, note: 'security group missing' };
  }
  const created = await json(opts, args);
  return {
    id: created.GroupId,
    note: `created security group ${created.GroupId} (no inbound rules)`,
  };
}

function tarPriorStore(root, out) {
  const parts = [
    `evidence/${ENGINE_ID}`,
    `verify-cache/${ENGINE_ID}`,
    `engine-results/dpxq/${ENGINE_ID}`,
  ].filter((p) => existsSync(join(root, p)));
  if (!parts.length) throw new Error(`${root} has no store for ${ENGINE_ID}`);
  execFileSync('tar', ['-czf', out, '-C', root, ...parts], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return { parts, bytes: statSync(out).size };
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

export async function main(argv) {
  const o = parseLaunchOptions(argv);
  const config = loadConfig();
  const region = o.region ?? config.region;
  if (!region)
    throw new Error('Set REGION (env or ~/.config/mistboard/aws-mining.env) or pass --region');
  const bucket = config.bucket || (o.dryRun ? 'bucket-not-configured' : '');
  if (!bucket)
    throw new Error('Set BUCKET (env or ~/.config/mistboard/aws-mining.env); README § Setup');
  const opts = { profile: PROFILE_AWS, region };
  const prefix = runPrefix(o.runId);
  const report = [];
  const say = (line) => {
    report.push(line);
    console.log(line);
  };

  const prices = await spotPrices(opts, o.instanceType);
  const found = await lookups(opts, o.instanceType);
  if (!found.ami) throw new Error('No Ubuntu 24.04 amd64 AMI found');
  say(
    `region ${region}; ${o.instanceType} (${found.vcpus} vCPU); AMI ${found.ami} ${found.amiName}`,
  );
  say(`spot prices: ${prices.map((p) => `${p.az} $${p.price}`).join(', ') || 'none'}`);
  const candidates = prices.filter(
    (p) => p.price <= o.maxPrice && found.subnetByAz.has(p.az) && (!o.az || p.az === o.az),
  );
  if (!candidates.length) {
    say(
      `No AZ at or under the $${o.maxPrice} cap with a default subnet${o.az ? ` in ${o.az}` : ''}; not launching.`,
    );
    if (!o.dryRun) process.exit(2);
  }
  const vpcId = [...found.subnetByAz.values()][0]?.VpcId;
  const sg = await ensureSecurityGroup(opts, { group: found.group, vpcId, dryRun: o.dryRun });
  say(sg.note);

  const scratch = mkdtempSync(join(tmpdir(), 'aws-mine-launch-'));
  const store = o.dryRun ? null : s3Store({ bucket, profile: PROFILE_AWS, region });
  let manifest;
  if (o.resume) {
    if (o.dryRun) manifest = { bundleSha256: '0'.repeat(64) };
    else {
      const text = await store.get(`${prefix}input/manifest.json`);
      if (!text) throw new Error(`No run ${o.runId} in s3://${bucket}`);
      manifest = JSON.parse(text);
    }
    say(`resuming run ${o.runId}`);
    const update = resumeUpdate(manifest, {
      slots: o.slots,
      built: o.source ? bundle({ source: o.source, out: join(scratch, 'bundle.tgz') }) : null,
    });
    for (const line of update.notes) say(line);
    if (update.changed && !o.dryRun) {
      // Boxes already running keep what they read at start; new boxes read this.
      if (update.rebundled)
        await aws(opts, [
          's3',
          'cp',
          '--only-show-errors',
          join(scratch, 'bundle.tgz'),
          `s3://${bucket}/${prefix}input/bundle.tgz`,
        ]);
      await store.put(`${prefix}input/manifest.json`, JSON.stringify(update.manifest, null, 2));
      manifest = update.manifest;
    }
  } else {
    let plan = null;
    if (o.games && o.classification) {
      const games = eligibleGames({
        gamesFile: o.games,
        classificationFile: o.classification,
        rungs: parseRungs(o.rungs),
      });
      const perShard = o.gamesPerShard ?? 4 * (found.vcpus ?? 64);
      const shardCount = o.shards ?? Math.max(1, Math.ceil(games.length / perShard));
      plan = { games: games.length, shardCount, shards: planShards(games, shardCount) };
      say(`${games.length} eligible games in rungs ${o.rungs}; ${shardCount} shards`);
    }
    const built = o.source ? bundle({ source: o.source, out: join(scratch, 'bundle.tgz') }) : null;
    if (built)
      say(
        `bundle ${built.fileCount} files, sourceTree ${built.sourceTree}, sha256 ${built.bundleSha256}`,
      );
    manifest = {
      kind: 'xiangqi-corpus-mine-aws',
      version: 1,
      runId: o.runId,
      miner: MINER,
      profile: o.profile,
      rungs: o.rungs,
      engineId: ENGINE_ID,
      budget: BUDGET,
      shardCount: plan?.shardCount ?? 0,
      games: plan?.games ?? 0,
      shards: plan?.shards ?? [],
      slots: o.slots ?? 2,
      concurrency: 0, // 0 = the box's vCPUs
      syncMinutes: 10,
      heartbeatMinutes: 2,
      staleMinutes: 15,
      maxPrice: o.maxPrice,
      maxMinutes: o.maxMinutes,
      instanceType: o.instanceType,
      bundleSha256: built?.bundleSha256 ?? '0'.repeat(64),
      sourceTree: built?.sourceTree ?? null,
      contentHash: built?.contentHash ?? null,
      sourceGitHead: built?.sourceGitHead ?? null,
      source: built?.source ?? null,
      createdAt: new Date().toISOString(),
    };
    let prior = null;
    if (o.priorStore) {
      prior = tarPriorStore(o.priorStore, join(scratch, 'prior-store.tgz'));
      manifest.priorStore = { root: o.priorStore, ...prior };
      say(`prior store: ${prior.parts.join(', ')} (${(prior.bytes / 1e6).toFixed(1)} MB)`);
    }
    if (!o.dryRun) {
      if (!manifest.shardCount) throw new Error('No games to mine');
      const put = await store.putIfAbsent(
        `${prefix}input/manifest.json`,
        JSON.stringify(manifest, null, 2),
      );
      if (!put.ok)
        throw new Error(`Run ${o.runId} already exists; pick another --run-id or --resume it`);
      const up = (file, key) =>
        aws(opts, ['s3', 'cp', '--only-show-errors', file, `s3://${bucket}/${prefix}input/${key}`]);
      await up(join(scratch, 'bundle.tgz'), 'bundle.tgz');
      await up(o.games, 'games.jsonl');
      await up(o.classification, 'classification.jsonl');
      if (prior) await up(join(scratch, 'prior-store.tgz'), 'prior-store.tgz');
      say(`uploaded inputs to s3://${bucket}/${prefix}input/`);
    }
  }

  const userDataFile = join(scratch, 'user-data.sh');
  writeFileSync(
    userDataFile,
    renderUserData({
      bucket,
      region,
      runId: o.runId,
      bundleSha256: manifest.bundleSha256,
      maxMinutes: o.maxMinutes,
      instanceType: o.instanceType,
    }),
  );
  const worst = o.count * o.maxPrice * (o.maxMinutes / 60);
  say(
    `${o.count} x ${o.instanceType}, cap $${o.maxPrice}/h, hard stop ${o.maxMinutes} min: at most $${worst.toFixed(2)}`,
  );

  if (o.dryRun) {
    const az = candidates[0]?.az ?? prices[0]?.az ?? [...found.subnetByAz.keys()][0];
    const args = runInstancesArgs({
      ami: found.ami,
      instanceType: o.instanceType,
      count: o.count,
      subnetId: found.subnetByAz.get(az)?.SubnetId,
      securityGroupId: sg.id,
      maxPrice: o.maxPrice,
      userDataFile,
      runId: o.runId,
      dryRun: true,
    });
    try {
      await aws(opts, args);
      say(`run-instances --dry-run in ${az}: unexpected success`);
    } catch (error) {
      say(
        `run-instances --dry-run in ${az}: ${readDryRun(String(error.stderr ?? error.message)).line}`,
      );
    }
    return report;
  }

  if (!o.yes && !(await confirm(`Launch ${o.count} spot box(es) for run ${o.runId}?`))) {
    say('Not launched. The run inputs stay in S3; --resume it to launch later.');
    return report;
  }
  for (const { az, price } of candidates) {
    const args = runInstancesArgs({
      ami: found.ami,
      instanceType: o.instanceType,
      count: o.count,
      subnetId: found.subnetByAz.get(az).SubnetId,
      securityGroupId: sg.id,
      maxPrice: o.maxPrice,
      userDataFile,
      runId: o.runId,
      dryRun: false,
    });
    try {
      const out = JSON.parse(await aws(opts, args));
      const instanceIds = out.Instances.map((i) => i.InstanceId);
      const record = {
        instanceIds,
        az,
        region,
        instanceType: o.instanceType,
        spotPrice: price,
        maxPrice: o.maxPrice,
        maxMinutes: o.maxMinutes,
        count: instanceIds.length,
        at: new Date().toISOString(),
      };
      await store.put(
        `${prefix}launches/${record.at.replace(/[:.]/g, '-')}.json`,
        JSON.stringify(record),
      );
      say(`launched ${instanceIds.join(', ')} in ${az} at $${price}/h`);
      say(`watch: node scripts/aws-mine/status.mjs --run-id ${o.runId}`);
      return report;
    } catch (error) {
      say(
        `${az}: ${String(error.stderr ?? error.message)
          .trim()
          .split('\n')
          .pop()}`,
      );
    }
  }
  say('No AZ had capacity under the cap; nothing launched. --resume the run to retry.');
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

/**
 * What a resume changes in a run's manifest: the slots per box, and the
 * bundle when --source is given. A new bundle may change only the box
 * scripts; a different miner tree would mix two miners' results in one run.
 */
export function resumeUpdate(manifest, { slots, built }) {
  const next = { ...manifest };
  const notes = [];
  let rebundled = false;
  if (slots !== null && slots !== undefined && slots !== manifest.slots) {
    notes.push(`slots ${manifest.slots ?? 1} -> ${slots} for boxes launched from now`);
    next.slots = slots;
  }
  if (built) {
    if (manifest.sourceTree && built.sourceTree !== manifest.sourceTree)
      throw new Error(
        `--source has miner tree ${built.sourceTree}, the run mined with ${manifest.sourceTree}; a resume keeps the miner`,
      );
    if (built.bundleSha256 !== manifest.bundleSha256) {
      next.bundleHistory = [
        ...(manifest.bundleHistory ?? []),
        { bundleSha256: manifest.bundleSha256, contentHash: manifest.contentHash },
      ];
      next.bundleSha256 = built.bundleSha256;
      next.contentHash = built.contentHash;
      next.sourceGitHead = built.sourceGitHead;
      notes.push(
        `bundle ${manifest.bundleSha256.slice(0, 12)} -> ${built.bundleSha256.slice(0, 12)} (same miner tree)`,
      );
      rebundled = true;
    } else notes.push('bundle unchanged');
  }
  return { manifest: next, notes, rebundled, changed: rebundled || next.slots !== manifest.slots };
}
