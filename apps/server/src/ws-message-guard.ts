// One client message's handler runs inside this guard, on both live stacks
// (chess in server-ws-connection.ts, every variant tenant in
// variant-tenant/ws.ts). Both listeners fire the handler with `void`, so a
// throw used to become an unhandled rejection, which ends a Node 22 process
// and drops every live game on it (#1416). Here it is logged, counted, and
// answered with one generic error frame; the socket stays open.
//
// The log names the room, the client and the message type, never the frame:
// a move payload or a hidden-information field must not reach the logs.

import { logger, wsCounters } from './obs.js';
import { isKnownClientMessageType, parseClientMessage } from './server-ws-messages.js';

export const WS_INTERNAL_ERROR_FRAME = { type: 'error', reason: 'internal_error' } as const;

export type GuardedClientMessage = {
  runtime: string;
  roomId: string;
  clientId: string;
  raw: string;
};

const MAX_ERROR_CHARS = 500;

export async function guardClientMessage(
  message: GuardedClientMessage,
  handle: () => Promise<void>,
  sendError: () => void,
): Promise<void> {
  try {
    await handle();
  } catch (err) {
    wsCounters.recordHandlerFailure();
    const error = err instanceof Error ? err : new Error(String(err));
    logger.error(
      {
        kind: 'ws_message_handler_failure',
        runtime: message.runtime,
        room_id: message.roomId,
        client_id: message.clientId,
        message_type: clientMessageTypeLabel(message.raw),
        error_name: error.name,
        error: error.message.slice(0, MAX_ERROR_CHARS),
        stack: error.stack,
      },
      'ws message handler failed',
    );
    try {
      sendError();
    } catch {
      // The socket is already gone; the log line above is the record.
    }
  }
}

// A label from the fixed message vocabulary only, so a crafted `type` cannot
// put arbitrary text in the logs.
export function clientMessageTypeLabel(raw: string): string {
  const type = parseClientMessage(raw)?.type;
  return typeof type === 'string' && isKnownClientMessageType(type) ? type : 'unknown';
}
