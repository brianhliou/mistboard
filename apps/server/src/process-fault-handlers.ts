// Process-level backstop for errors nothing else caught (#1416).
//
// Node 22 exits on an unhandled rejection, which on this server drops every
// live game, and a crash inside a deployment leaves no mark in Railway's
// deployment list. Both events now log through pino and send through the
// engine-alert email path, each under its own throttle bucket (alert_kind).
//
// - unhandledRejection: log, alert, carry on. The rejected work is lost, but
//   the other rooms on the process are not.
// - uncaughtException: log, alert, then exit(1) as Node would have. State after
//   a synchronous throw escaped the stack is unknown, so the process does not
//   keep serving; it waits at most UNCAUGHT_EXCEPTION_ALERT_GRACE_MS for the
//   alert email first.

import type { EngineAlertEmailPayload } from './engine-alert-email.js';
import { dispatchAlertEmail, logger } from './obs.js';

export const UNHANDLED_REJECTION_ALERT_KIND = 'process_unhandled_rejection';
export const UNCAUGHT_EXCEPTION_ALERT_KIND = 'process_uncaught_exception';
export const UNCAUGHT_EXCEPTION_ALERT_GRACE_MS = 2_000;

const MAX_ERROR_CHARS = 500;
const STACK_FRAMES_IN_ALERT = 5;

type ProcessFaultTarget = Pick<NodeJS.Process, 'on' | 'off'>;

export type ProcessFaultDeps = {
  target?: ProcessFaultTarget;
  notify?: (alert: EngineAlertEmailPayload) => Promise<void>;
  exit?: (code: number) => void;
  graceMs?: number;
};

export function processFaultAlert(
  kind: typeof UNHANDLED_REJECTION_ALERT_KIND | typeof UNCAUGHT_EXCEPTION_ALERT_KIND,
  reason: unknown,
): EngineAlertEmailPayload {
  const error = asError(reason);
  const frames = (error.stack ?? '')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .slice(0, STACK_FRAMES_IN_ALERT)
    .map((line) => line.trim())
    .join(' | ');
  return {
    severity: kind === UNCAUGHT_EXCEPTION_ALERT_KIND ? 'critical' : 'warning',
    alert_kind: kind,
    error_name: error.name,
    error: error.message.slice(0, MAX_ERROR_CHARS),
    ...(frames ? { stack_top: frames } : {}),
  };
}

/** Install both handlers; returns a function that removes them (tests). */
export function installProcessFaultHandlers(deps: ProcessFaultDeps = {}): () => void {
  const target = deps.target ?? process;
  const notify = deps.notify ?? dispatchAlertEmail;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const graceMs = deps.graceMs ?? UNCAUGHT_EXCEPTION_ALERT_GRACE_MS;
  let exiting = false;

  const onRejection = (reason: unknown) => {
    const error = asError(reason);
    logger.error(
      {
        kind: UNHANDLED_REJECTION_ALERT_KIND,
        error_name: error.name,
        error: error.message.slice(0, MAX_ERROR_CHARS),
        stack: error.stack,
      },
      'unhandled promise rejection',
    );
    void notify(processFaultAlert(UNHANDLED_REJECTION_ALERT_KIND, reason)).catch(() => {});
  };

  const onException = (err: unknown, origin?: string) => {
    if (exiting) return;
    exiting = true;
    const error = asError(err);
    try {
      logger.fatal(
        {
          kind: UNCAUGHT_EXCEPTION_ALERT_KIND,
          origin,
          error_name: error.name,
          error: error.message.slice(0, MAX_ERROR_CHARS),
          stack: error.stack,
        },
        'uncaught exception; exiting',
      );
    } catch {
      // Logging must not stand between the process and its exit.
    }
    let delivered: Promise<void>;
    try {
      delivered = notify(processFaultAlert(UNCAUGHT_EXCEPTION_ALERT_KIND, err));
    } catch {
      delivered = Promise.resolve();
    }
    const grace = new Promise<void>((resolve) => setTimeout(resolve, graceMs));
    void Promise.race([delivered.catch(() => {}), grace]).then(() => exit(1));
  };

  target.on('unhandledRejection', onRejection);
  target.on('uncaughtException', onException);
  return () => {
    target.off('unhandledRejection', onRejection);
    target.off('uncaughtException', onException);
  };
}

function asError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === 'string' ? reason : `non-error rejection: ${typeof reason}`);
}
