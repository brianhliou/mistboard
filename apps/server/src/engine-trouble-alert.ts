/**
 * The one way to report that an engine let a game down.
 *
 * `reportEngineFallback` (engine-move-guard.ts) covers the engines that answer
 * through the retry loop and then resign. Everything else used to log a line
 * and carry on: a Go bot playing a weaker move because KataGo had died, a
 * Gomoku game voided, a bot that threw and never moved again. Nobody reads
 * those lines, so a broken engine could serve weak moves for days.
 *
 * Every such path calls `reportEngineTrouble`, which logs the failure under its
 * own kind and emails it. `engine-trouble-alert.test.ts` fails when a server
 * file logs an engine failure without coming through here, so a new game gets
 * the email by default.
 */
import { getBuildInfo } from './build-info.js';
import { type EngineAlertEmailPayload, sendEngineAlertNotification } from './engine-alert-email.js';
import type { EngineMoveAttempt } from './engine-move-guard.js';
import { logger } from './obs.js';

/** What the failure did to the player, which decides severity and throttling. */
export type EngineTroubleEffect =
  /** The game went on, with a worse answer than the engine would have given. */
  | 'weaker-answer'
  /** The bot could not answer and the game ended because of it. */
  | 'game-ended'
  /** The turn threw: the bot may never move in this room again. */
  | 'bot-stuck'
  /** A finished game's engine review failed. No live game is affected. */
  | 'review-failed';

export type EngineTrouble = {
  /** The log kind, also the email's kind: searching the logs for it finds this. */
  kind: string;
  variant: string;
  effect: EngineTroubleEffect;
  error: string;
  roomId?: string;
  engineId?: string;
  ply?: number;
  /** Extra fields for the log line only. Never emailed. */
  detail?: Record<string, unknown>;
};

const EFFECT_TEXT: Record<EngineTroubleEffect, string> = {
  'weaker-answer': 'game continued with a weaker fallback answer',
  'game-ended': 'the game ended because the bot could not answer',
  'bot-stuck': 'the turn threw; the bot may be stuck in this game',
  'review-failed': 'the engine review of a finished game failed',
};

const MAX_ERROR_CHARS = 500;

let emailsStopped = false;

/**
 * Stop the emails for the rest of this process. A deploy closes the engines and
 * the database under whatever was still thinking, so the last seconds of a
 * server log failures that are only the shutdown. The log lines still go out.
 */
export function stopEngineTroubleEmails(stopped = true): void {
  emailsStopped = stopped;
}

/**
 * A game the engine ended is its own incident, so it keeps `room_id`, which the
 * email throttle keys on (one email per game). The other effects repeat across
 * every game an outage touches, so they name the latest room under another
 * field and share one throttle per kind: one email, then a count of the rest.
 */
export function engineTroubleAlert(trouble: EngineTrouble): EngineAlertEmailPayload {
  const perGame = trouble.effect === 'game-ended';
  const critical = perGame || trouble.effect === 'bot-stuck';
  return {
    severity: critical ? 'critical' : 'warning',
    alert_kind: trouble.kind,
    variant: trouble.variant,
    effect: EFFECT_TEXT[trouble.effect],
    ...(trouble.roomId === undefined
      ? {}
      : perGame
        ? { room_id: trouble.roomId }
        : { example_room_id: trouble.roomId }),
    engine_id: trouble.engineId,
    ply: trouble.ply,
    error: trouble.error.slice(0, MAX_ERROR_CHARS),
    revision: getBuildInfo().revision ?? 'unknown',
  };
}

/**
 * Log an engine failure and email it. Never throws and never waits on the
 * email, so a mail outage cannot touch the game.
 *
 * Deliberately not counted in `engineCounters`: a counted fallback also fires
 * the per-minute counter email, which would be a second, vaguer email about the
 * same failure, and these engines do not count their good moves either.
 */
export function reportEngineTrouble(trouble: EngineTrouble): void {
  logger.error(
    {
      ...trouble.detail,
      kind: trouble.kind,
      variant: trouble.variant,
      effect: trouble.effect,
      ...(trouble.roomId === undefined ? {} : { room_id: trouble.roomId }),
      ...(trouble.engineId === undefined ? {} : { engine_id: trouble.engineId }),
      ...(trouble.ply === undefined ? {} : { ply: trouble.ply }),
      error: trouble.error,
      at: Date.now(),
    },
    `${trouble.variant} engine trouble: ${EFFECT_TEXT[trouble.effect]}`,
  );
  if (emailsStopped) return;
  void sendEngineAlertNotification(engineTroubleAlert(trouble)).catch(() => {});
}

/** The message of anything thrown, including the non-errors. */
export function engineErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Why the retry loop gave up, from its last attempt. */
export function attemptErrorText(attempts: readonly EngineMoveAttempt[]): string {
  const last = attempts.at(-1);
  if (!last) return 'the engine was never asked';
  const why = last.error ?? (last.uci === null ? 'no move returned' : `illegal move ${last.uci}`);
  return `${why} (attempt ${attempts.length})`;
}
