/**
 * Backoff for a bot whose move write fails (#1396).
 *
 * A bot turn reschedules itself when it ends, so the next turn starts once the
 * current one settles. When the write of its move throws (the database is down),
 * the bot is still on move and that reschedule would search and write again at
 * once, forever. Each failed write doubles the wait before the next turn, from
 * one second up to a minute; a write that lands resets it.
 */

export const ENGINE_WRITE_RETRY_FIRST_MS = 1_000;
export const ENGINE_WRITE_RETRY_MAX_MS = 60_000;

const failedWrites = new WeakMap<object, number>();

/** Run the bot's write for a room, counting a throw toward its backoff. */
export async function writeEngineEvent<T>(room: object, write: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await write();
  } catch (error) {
    failedWrites.set(room, (failedWrites.get(room) ?? 0) + 1);
    throw error;
  }
  failedWrites.delete(room);
  return result;
}

/** How long the room's next bot turn waits: 0 until a write fails. */
export function engineRetryDelayMs(room: object): number {
  const failures = failedWrites.get(room) ?? 0;
  if (failures === 0) return 0;
  return Math.min(ENGINE_WRITE_RETRY_MAX_MS, ENGINE_WRITE_RETRY_FIRST_MS * 2 ** (failures - 1));
}
