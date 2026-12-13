#!/usr/bin/env node

// Read-only rehearsal of the fair-play scorer (decided 2026-12-13): score the
// finished bot games of the last N days the way the scorer would if it were
// switched on, and print what it would have flagged, so its lines can be judged
// before it runs. Nothing is written anywhere: the connection is set read-only
// for the session before the first read (fair-play-rehearsal.test.mjs plants a
// write that must fail), and the output goes to stdout.
//
//   node scripts/fair-play-rehearsal.mjs --days 30
//   node scripts/fair-play-rehearsal.mjs --days 30 --account @handle
//   npm run prod:db -- --read-only node scripts/fair-play-rehearsal.mjs --days 30
//
// The signal code is the scorer's own (fair-play-game-score.ts, the candidate
// query and move replay in persistence-fair-play-scores.ts), loaded through
// tsx. Two differences from the live scorer, both stated in the output:
// - a player's baseline grows from earlier games inside the window, as the live
//   scorer's does from its own first run, so early games in the window have none;
// - engine agreement is read only from analysis already stored (a reader asked
//   for it); the rehearsal never starts an engine.

import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { tsImport } from 'tsx/esm/api';

const SIGNALS = ['fastVsBaseline', 'flatTimes', 'fastReplies', 'engineAgreement'];
const BATCH = 200;

/** A client whose session refuses every write. SET SESSION CHARACTERISTICS
 * sets default_transaction_read_only, which is read back before it is used. */
export async function openReadOnlyClient(connectionString, Client = pg.Client) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', []);
    const { rows } = await client.query('SHOW default_transaction_read_only', []);
    if (rows[0]?.default_transaction_read_only !== 'on') {
      throw new Error('fair-play-rehearsal: the session did not become read-only');
    }
  } catch (error) {
    await client.end();
    throw error;
  }
  return client;
}

export async function loadScorerModules() {
  const [score, persistence] = await Promise.all([
    tsImport('../apps/server/src/fair-play-game-score.ts', import.meta.url),
    tsImport('../apps/server/src/persistence-fair-play-scores.ts', import.meta.url),
  ]);
  return { ...score, ...persistence };
}

/** Deciles of a list: p0 (min), p10 … p90, p100 (max). */
export function deciles(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Array.from({ length: 11 }, (_, i) => {
    const at = (sorted.length - 1) * (i / 10);
    const low = Math.floor(at);
    return sorted[low] + (sorted[Math.ceil(at)] - sorted[low]) * (at - low);
  });
}

/** Score every account seat of the bot games that finished in the window. */
export async function rehearse(db, m, { days, now = new Date(), log = () => {} }) {
  const from = new Date(now.getTime() - days * 24 * 60 * 60_000);
  const totals = await db.query(
    `SELECT count(*)::int AS games FROM games
     WHERE mode = 'pve' AND status = 'completed' AND ended_at >= $1
       AND ended_at < now() - interval '2 minutes'`,
    [from],
  );
  const seats = [];
  const replayErrors = [];
  const seatedGames = new Set();
  const baselines = new Map();
  let cursor = { endedAt: from, roomId: '' };
  for (;;) {
    let batch;
    try {
      batch = await m.listFairPlayCandidates(cursor, BATCH, db);
    } catch (error) {
      // The live scorer would stall its cursor here. Step one game at a time to
      // name the game that throws and go on past it.
      const next = await db.query(
        `SELECT room_id, ended_at, variant FROM games
         WHERE mode = 'pve' AND status = 'completed'
           AND ended_at < now() - interval '2 minutes'
           AND (ended_at, room_id) > ($1, $2)
         ORDER BY ended_at, room_id LIMIT 1`,
        [cursor.endedAt, cursor.roomId],
      );
      const game = next.rows[0];
      if (!game) break;
      try {
        batch = await m.listFairPlayCandidates(cursor, 1, db);
      } catch (inner) {
        replayErrors.push({
          gameId: game.room_id,
          variant: game.variant,
          error: inner instanceof Error ? inner.message : String(inner ?? error),
        });
        cursor = { endedAt: game.ended_at, roomId: game.room_id };
        continue;
      }
    }
    if (!batch.lastRead) break;
    cursor = batch.lastRead;
    for (const seat of batch.seats) {
      seatedGames.add(seat.gameId);
      seats.push(scoreSeat(seat, m, baselines));
    }
    log(`read through ${cursor.endedAt.toISOString()} (${seats.length} seats)`);
  }

  // Engine agreement where an analysis is already stored, for seats the timing
  // screen would send to the engine lane.
  for (const seat of seats) {
    if (!seat.screened) continue;
    const game = await m.loadFairPlayEngineInput(
      {
        gameId: seat.gameId,
        color: seat.color,
        variant: seat.variant,
        timeClass: seat.timeClass,
        endedAt: seat.endedAt,
        signals: seat.signals,
      },
      db,
    );
    const engine = game.analysis ? m.scoreFairPlayEngine(game) : null;
    seat.analysisStored = Boolean(game.analysis);
    if (engine) {
      seat.signals = { ...seat.signals, engineAgreement: engine };
      seat.fullFlagged = m.isFairPlayFlagged(seat.signals);
    }
  }
  return {
    from,
    now,
    days,
    pveGames: totals.rows[0]?.games ?? 0,
    gamesWithAccountSeat: seatedGames.size,
    seats,
    replayErrors,
  };
}

function scoreSeat(seat, m, baselines) {
  const key = `${seat.accountId}|${seat.variant}|${seat.timeClass}`;
  const earlier = baselines.get(key) ?? [];
  const base = {
    gameId: seat.gameId,
    color: seat.color,
    accountId: seat.accountId,
    variant: seat.variant,
    timeClass: seat.timeClass,
    endedAt: seat.endedAt,
  };
  if (seat.excluded) {
    return { ...base, skip: 'excluded_variant', excludedReason: seat.excluded, signals: {} };
  }
  if (!seat.moves) return { ...base, skip: 'replay_failed', signals: {} };
  // The live scorer's baseline query: games of 20+ timed moves only, newest
  // first, at most 20 of them.
  const baseline = earlier
    .filter((game) => game.timedMoves >= m.FAIR_PLAY_MIN_TIMED_MOVES)
    .slice(-20)
    .reverse();
  const timing = m.scoreFairPlayTiming({
    variant: seat.variant,
    timeClass: seat.timeClass,
    color: seat.color,
    moves: seat.moves,
    baseline,
  });
  if (timing.medianMs !== null) {
    baselines.set(key, [...earlier, { medianMs: timing.medianMs, timedMoves: timing.timedMoves }]);
  }
  // Earlier games existed, but too few or too short to be a baseline.
  const thinBaseline = earlier.length > 0 && m.usableFairPlayBaseline(baseline).length === 0;
  const skip =
    seat.timeClass === 'correspondence'
      ? 'correspondence'
      : timing.timedMoves < m.FAIR_PLAY_MIN_TIMED_MOVES
        ? timing.timedMoves === 0
          ? 'no_clock_times'
          : 'under_20_timed_moves'
        : null;
  const timingOver = m.FAIR_PLAY_TIMING_SIGNALS.filter((n) => timing.signals[n]?.over).length;
  return {
    ...base,
    skip,
    plies: seat.moves.length,
    signals: timing.signals,
    medianMs: timing.medianMs,
    timedMoves: timing.timedMoves,
    timingOver,
    thinBaseline,
    timingFlagged: timingOver >= m.FAIR_PLAY_FLAG_SIGNALS,
    screened: m.passesTimingScreen(timing.signals),
    fullFlagged: m.isFairPlayFlagged(timing.signals),
    analysisStored: false,
  };
}

// ── report ───────────────────────────────────────────────────────────────────

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : '-');
const fmt = (v) => (v === null || v === undefined ? '-' : Number(v.toFixed(3)).toString());

function table(head, rows) {
  return [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');
}

function groupBy(list, keyOf) {
  const out = new Map();
  for (const item of list) {
    const key = keyOf(item);
    out.set(key, [...(out.get(key) ?? []), item]);
  }
  return new Map([...out].sort(([a], [b]) => String(a).localeCompare(String(b))));
}

export function formatSummary(result, accounts, m) {
  const { seats } = result;
  const scored = seats.filter((s) => !s.skip);
  const skipped = groupBy(
    seats.filter((s) => s.skip),
    (s) => s.skip,
  );
  const out = [];
  out.push(
    `Window: ${result.from.toISOString()} to ${result.now.toISOString()} (${result.days} days).`,
    `Finished bot games: ${result.pveGames}; with a signed-in seat: ${result.gamesWithAccountSeat}; account seats read: ${seats.length}.`,
    `Seats scored (20+ timed moves past ply 10): ${scored.length} (${pct(scored.length, seats.length)}).`,
    '',
    table(
      ['Skipped because', 'Seats', 'Share of seats', 'By variant'],
      [...skipped].map(([reason, list]) => [
        reason,
        list.length,
        pct(list.length, seats.length),
        [...groupBy(list, (s) => s.variant)]
          .sort(([, a], [, b]) => b.length - a.length)
          .map(([variant, l]) => `${variant} ${l.length}`)
          .join(', '),
      ]),
    ),
    '',
    table(
      ['Variant', 'Account seats', 'Scored', 'Share scored'],
      [...groupBy(seats, (s) => s.variant)].map(([variant, list]) => {
        const n = list.filter((s) => !s.skip).length;
        return [variant, list.length, n, pct(n, list.length)];
      }),
    ),
  );
  const excluded = [
    ...groupBy(
      seats.filter((s) => s.excludedReason),
      (s) => s.variant,
    ),
  ];
  if (excluded.length) {
    out.push(
      '',
      'Variants left out of the timing screen on purpose:',
      ...excluded.map(
        ([variant, list]) => `- ${variant} (${list.length} seats): ${list[0].excludedReason}`,
      ),
    );
  }
  const thin = scored.filter((s) => s.thinBaseline);
  out.push(
    '',
    `Scored seats whose earlier games were too few or too short for a baseline (no fastVsBaseline figure): ${thin.length}${
      thin.length
        ? ` (${[...groupBy(thin, (s) => s.variant)].map(([v, l]) => `${v} ${l.length}`).join(', ')})`
        : ''
    }.`,
  );
  if (result.replayErrors.length) {
    out.push(
      '',
      `Games whose replay threw (the live scorer's cursor would stall on each): ${result.replayErrors.length}`,
      ...result.replayErrors.slice(0, 10).map((e) => `- ${e.variant} ${e.gameId}: ${e.error}`),
    );
  }

  out.push('', '### Signals over their lines, per variant', '');
  const byVariant = groupBy(scored, (s) => s.variant);
  out.push(
    table(
      [
        'Variant',
        'Scored',
        'fastVsBaseline (with baseline)',
        'flatTimes',
        'fastReplies',
        'Screened for engine',
        'engineAgreement (analysis stored)',
        'Flag on timing',
        'Timing flag rate',
        'Flag incl. stored engine',
      ],
      [...byVariant].map(([variant, list]) => {
        const has = (name) => list.filter((s) => s.signals[name]?.value != null).length;
        const over = (name) => list.filter((s) => s.signals[name]?.over).length;
        const screened = list.filter((s) => s.screened);
        const timingFlagged = list.filter((s) => s.timingFlagged).length;
        return [
          variant,
          list.length,
          `${over('fastVsBaseline')} (${has('fastVsBaseline')})`,
          over('flatTimes'),
          m.FAIR_PLAY_PREMOVE_VARIANTS.has(variant) ? 'n/a (premove)' : over('fastReplies'),
          screened.length,
          `${over('engineAgreement')} (${screened.filter((s) => s.analysisStored).length})`,
          timingFlagged,
          pct(timingFlagged, list.length),
          list.filter((s) => s.fullFlagged).length,
        ];
      }),
    ),
  );
  const allTimingFlagged = scored.filter((s) => s.timingFlagged).length;
  out.push(
    '',
    `All variants: ${allTimingFlagged} of ${scored.length} scored seats flag on timing alone (${pct(allTimingFlagged, scored.length)}); ${scored.filter((s) => s.screened).length} would queue for an engine pass.`,
  );

  out.push('', '### Top 15 accounts by timing flags', '');
  const byAccount = [...groupBy(scored, (s) => s.accountId)]
    .map(([accountId, list]) => ({
      accountId,
      scored: list.length,
      flagged: list.filter((s) => s.timingFlagged).length,
      screened: list.filter((s) => s.screened).length,
      variants: [...new Set(list.filter((s) => s.timingFlagged).map((s) => s.variant))],
    }))
    .filter((a) => a.flagged > 0)
    .sort((a, b) => b.flagged - a.flagged || b.scored - a.scored)
    .slice(0, 15);
  out.push(
    byAccount.length
      ? table(
          ['Account', 'Scored', 'Flagged (timing)', 'Share', 'Screened', 'Flagged in'],
          byAccount.map((a) => {
            const who = accounts.get(a.accountId);
            const name = who
              ? `@${who.handle}${who.excluded ? ' (stats-excluded)' : ''}`
              : a.accountId;
            return [
              name,
              a.scored,
              a.flagged,
              pct(a.flagged, a.scored),
              a.screened,
              a.variants.join(', '),
            ];
          }),
        )
      : 'No account has a game that flags on timing.',
  );

  out.push(
    '',
    '### Distribution of each signal (deciles of the value, scored seats with a value)',
    '',
    'Columns p0 (min) to p100 (max). The line and the share of seats over it are on the right.',
    '',
  );
  const head = [
    'Signal',
    'Variant',
    'n',
    ...Array.from({ length: 11 }, (_, i) => `p${i * 10}`),
    'Line',
    'Over',
  ];
  const rows = [];
  for (const name of SIGNALS) {
    const groups = [['all', scored], ...byVariant];
    for (const [variant, list] of groups) {
      const withValue = list.filter((s) => s.signals[name]?.value != null);
      if (!withValue.length) continue;
      const d = deciles(withValue.map((s) => s.signals[name].value));
      const line = variant === 'all' ? '' : fmt(withValue[0].signals[name].line);
      rows.push([
        name,
        variant,
        withValue.length,
        ...d.map(fmt),
        line,
        pct(withValue.filter((s) => s.signals[name].over).length, withValue.length),
      ]);
    }
  }
  out.push(table(head, rows));
  out.push(
    '',
    'Medians of think time (ms) per variant, deciles:',
    '',
    table(
      ['Variant', 'n', ...Array.from({ length: 11 }, (_, i) => `p${i * 10}`)],
      [...byVariant].map(([variant, list]) => {
        const values = list.map((s) => s.medianMs).filter((v) => v !== null);
        return [variant, values.length, ...(deciles(values) ?? []).map((v) => Math.round(v))];
      }),
    ),
  );
  return out.join('\n');
}

export async function formatAccount(db, result, account) {
  const mine = result.seats.filter((s) => s.accountId === account.id);
  const out = [`### @${account.handle}: ${mine.length} bot game seats in the window`, ''];
  if (!mine.length) return out.join('\n');
  const games = await db.query(
    `SELECT g.room_id, g.result, g.initial_ms, g.increment_ms, g.ply_count,
            (SELECT o.display_name FROM game_participants o
             WHERE o.game_id = g.room_id AND o.subject_type <> 'user'
             ORDER BY o.color LIMIT 1) AS opponent
     FROM games g WHERE g.room_id = ANY($1::text[])`,
    [mine.map((s) => s.gameId)],
  );
  const info = new Map(games.rows.map((g) => [g.room_id, g]));
  const cell = (s, name) => {
    const signal = s.signals[name];
    if (!signal) return '';
    return signal.value === null ? '-' : `${fmt(signal.value)}${signal.over ? ' *' : ''}`;
  };
  const scored = mine.filter((s) => !s.skip);
  out.push(
    `Scored ${scored.length}; flag on timing ${scored.filter((s) => s.timingFlagged).length}; screened for engine ${scored.filter((s) => s.screened).length}; skipped ${mine.length - scored.length} (${
      [
        ...groupBy(
          mine.filter((s) => s.skip),
          (s) => s.skip,
        ),
      ]
        .map(([r, l]) => `${r} ${l.length}`)
        .join(', ') || 'none'
    }).`,
    '',
    'A * marks a value over its line.',
    '',
    table(
      [
        'Ended (UTC)',
        'Variant',
        'Clock',
        'Opponent',
        'Result',
        'Plies',
        'Timed moves',
        'Median ms',
        'fastVsBaseline',
        'flatTimes',
        'fastReplies',
        'engineAgreement',
        'Timing flag',
        'Skipped',
      ],
      mine.map((s) => {
        const g = info.get(s.gameId) ?? {};
        const clock =
          g.initial_ms == null
            ? 'untimed'
            : `${g.initial_ms / 1000}+${(g.increment_ms ?? 0) / 1000}`;
        const res = !g.result
          ? '-'
          : g.result === 'draw'
            ? 'draw'
            : g.result.startsWith(s.color)
              ? 'win'
              : 'loss';
        return [
          s.endedAt.toISOString().slice(0, 16).replace('T', ' '),
          s.variant,
          clock,
          g.opponent ?? '-',
          res,
          s.plies ?? g.ply_count ?? '-',
          s.timedMoves ?? '-',
          s.medianMs ?? '-',
          cell(s, 'fastVsBaseline'),
          cell(s, 'flatTimes'),
          cell(s, 'fastReplies'),
          cell(s, 'engineAgreement'),
          s.skip ? '' : s.timingFlagged ? 'yes' : 'no',
          s.skip ?? '',
        ];
      }),
    ),
  );
  return out.join('\n');
}

async function accountsById(db, ids) {
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    'SELECT id, handle, stats_excluded_at IS NOT NULL AS excluded FROM users WHERE id = ANY($1::text[])',
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r]));
}

async function main() {
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '30' },
      account: { type: 'string' },
    },
  });
  const days = Number(values.days);
  if (!Number.isFinite(days) || days <= 0) throw new Error('--days must be a positive number');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('fair-play-rehearsal: DATABASE_URL is not set');
  const m = await loadScorerModules();
  const db = await openReadOnlyClient(url);
  try {
    let account = null;
    if (values.account) {
      const handle = values.account.replace(/^@/, '');
      const { rows } = await db.query(
        'SELECT id, handle FROM users WHERE lower(handle) = lower($1)',
        [handle],
      );
      if (!rows[0]) throw new Error(`no account @${handle}`);
      account = rows[0];
    }
    const result = await rehearse(db, m, {
      days,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    console.log(`## Fair-play rehearsal, ${result.now.toISOString().slice(0, 10)}, read-only`);
    console.log('');
    console.log(
      `Scorer version ${m.FAIR_PLAY_SCORER_VERSION}. Baselines grow inside the window; engine agreement only where an analysis was already stored.`,
    );
    console.log('');
    if (account) {
      console.log(await formatAccount(db, result, account));
    } else {
      const ids = [...new Set(result.seats.map((s) => s.accountId))];
      console.log(formatSummary(result, await accountsById(db, ids), m));
    }
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
