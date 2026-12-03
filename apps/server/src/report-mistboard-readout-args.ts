import { type MistboardReadoutTrigger, weeklyPeriodEnd } from './mistboard-readout.js';

// Argument handling for `npm run readout:mistboard`, apart from the script so
// it can be tested without a database. The CLI never sends email; only the
// /generate route does, so a backfill cannot mail an old week.
export type ReadoutCliArgs = {
  trigger: MistboardReadoutTrigger | 'auto';
  periodEnd?: Date;
  format: 'markdown' | 'json';
  dryRun: boolean;
};

export function parseReadoutCliArgs(
  values: { trigger?: string; format?: string; 'period-end'?: string; 'dry-run'?: boolean },
  now: Date,
): ReadoutCliArgs {
  const format = values.format ?? 'markdown';
  if (format !== 'markdown' && format !== 'json') {
    throw new Error('--format must be markdown or json');
  }
  const dryRun = values['dry-run'] === true;
  const raw = values['period-end'];
  if (raw !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error('--period-end must be YYYY-MM-DD');
    const periodEnd = new Date(`${raw}T00:00:00Z`);
    if (Number.isNaN(periodEnd.getTime()) || periodEnd.toISOString().slice(0, 10) !== raw) {
      throw new Error('--period-end must be a real date');
    }
    if (periodEnd.getUTCDay() !== 1) {
      throw new Error('--period-end must be a Monday: weeks run Monday to Monday, UTC');
    }
    if (periodEnd.getTime() > weeklyPeriodEnd(now).getTime()) {
      throw new Error('--period-end must end a completed week');
    }
    if (
      values.trigger !== undefined &&
      values.trigger !== 'manual' &&
      values.trigger !== 'weekly'
    ) {
      throw new Error('--period-end builds a weekly; leave out --trigger');
    }
    return { trigger: 'weekly', periodEnd, format, dryRun };
  }
  const trigger = values.trigger ?? 'manual';
  if (trigger !== 'auto' && trigger !== 'daily' && trigger !== 'weekly' && trigger !== 'manual') {
    throw new Error('--trigger must be auto, daily, weekly, or manual');
  }
  return { trigger, format, dryRun };
}

export async function readoutCliPlan(
  args: ReadoutCliArgs,
  now: Date,
  resolveAuto: (now: Date) => Promise<'weekly' | 'daily'>,
): Promise<{ trigger: MistboardReadoutTrigger; now: Date; periodEnd?: Date }> {
  if (args.periodEnd) return { trigger: 'weekly', now, periodEnd: args.periodEnd };
  const trigger = args.trigger === 'auto' ? await resolveAuto(now) : args.trigger;
  return { trigger, now };
}
