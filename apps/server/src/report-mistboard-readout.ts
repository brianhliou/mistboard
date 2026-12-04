import { parseArgs } from 'node:util';
import { getBuildInfo } from './build-info.js';
import { renderMistboardReadoutMarkdown } from './mistboard-readout.js';
import { close, getPool, init } from './persistence-db.js';
import {
  generateMistboardReadout,
  resolveAutoReadoutTrigger,
} from './persistence-mistboard-readout.js';
import { parseReadoutCliArgs, readoutCliPlan } from './report-mistboard-readout-args.js';
import { defaultXiangqiBroadcastFetch } from './xiangqi-broadcast-fetch.js';

const { values } = parseArgs({
  options: {
    trigger: { type: 'string', default: 'manual' },
    format: { type: 'string', default: 'markdown' },
    'period-end': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  process.stdout.write(
    'Usage: npm run readout:mistboard -- ' +
      '[--trigger auto|daily|weekly|manual] [--period-end YYYY-MM-DD] ' +
      '[--format markdown|json] [--dry-run]\n' +
      '  --period-end backfills the weekly for the Monday-to-Monday UTC week ending on\n' +
      '  that Monday. It sends no email and does not refresh bot calibration.\n',
  );
  process.exit(0);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
const now = new Date();
const args = parseReadoutCliArgs(values, now);

init(databaseUrl);
try {
  const plan = await readoutCliPlan(args, now, (at) => resolveAutoReadoutTrigger(at, getPool()));
  const { report } = await generateMistboardReadout({
    ...plan,
    dryRun: args.dryRun,
    dpxqIndexFetch: defaultXiangqiBroadcastFetch,
    runtime: {
      revision: getBuildInfo().revision,
      activeGames: 0,
      databaseRequired: true,
      persistence: 'enabled',
      persistenceErrors: { count1m: 0, lastAt: null },
    },
  });
  process.stdout.write(
    args.format === 'json' ? `${JSON.stringify(report)}\n` : renderMistboardReadoutMarkdown(report),
  );
} finally {
  await close();
}
