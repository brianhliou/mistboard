#!/usr/bin/env node
// List a run's instances by its tag and terminate them after a y/N prompt.
// Boxes terminate themselves; this is for a run stopped early or a box stuck.
// The S3 run (inputs, claims, results) is kept.
//
//   node scripts/aws-mine/teardown.mjs --run-id <id> [--region R] [--yes]
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, PROFILE_AWS, parseArgs, RUN_TAG } from './lib/config.mjs';
import { aws } from './lib/s3.mjs';

export function describeArgs(runId) {
  return [
    'ec2',
    'describe-instances',
    '--filters',
    `Name=tag:${RUN_TAG},Values=${runId}`,
    'Name=instance-state-name,Values=pending,running,stopping,stopped',
    '--output',
    'json',
  ];
}

async function main(argv) {
  const a = parseArgs(argv, ['yes']);
  const runId = a['run-id'];
  if (!runId) throw new Error('--run-id <id>');
  const region = a.region ?? loadConfig().region;
  if (!region) throw new Error('Set REGION or pass --region');
  const opts = { profile: PROFILE_AWS, region };
  const out = JSON.parse(await aws(opts, describeArgs(runId)));
  const instances = (out.Reservations ?? []).flatMap((r) => r.Instances ?? []);
  if (!instances.length) {
    console.log(`No live instances tagged ${RUN_TAG}=${runId} in ${region}.`);
    return;
  }
  for (const i of instances)
    console.log(
      `${i.InstanceId} ${i.InstanceType} ${i.State.Name} ${i.Placement.AvailabilityZone} launched ${i.LaunchTime}`,
    );
  if (!a.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Terminate these ${instances.length}? [y/N] `);
    rl.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log('Nothing terminated.');
      return;
    }
  }
  const ids = instances.map((i) => i.InstanceId);
  await aws(opts, ['ec2', 'terminate-instances', '--instance-ids', ...ids, '--output', 'json']);
  console.log(
    `Terminating ${ids.join(' ')}. Unfinished shards stay claimable: launch.mjs --resume ${runId}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
