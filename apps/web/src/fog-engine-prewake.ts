// Start waking the fog engine service when a player picks a fog bot game.
//
// The fog bots run on a service that sleeps when no game uses it; a wake takes
// about 20 s. Setup is where the player spends those seconds anyway (picking a
// side, a pace, a level), so the page tells the server as soon as a fog
// variant is picked against the computer, and the seat request behind the
// start button finds the service awake or waking. The call carries nothing
// about the player or the game and never blocks or reports a failure: if it is
// lost, the seat request wakes the service itself, as before.
import { DARK_CHESS_SPEC_ID, DARK_XIANGQI_SPEC_ID } from '@mistboard/game/game-specs';

export const FOG_ENGINE_PREWAKE_URL = '/api/engines/fog/prewake';
/** The server skips a service that answered within 4 min; ask at most this often. */
const PREWAKE_MIN_GAP_MS = 2 * 60 * 1_000;

const FOG_BOT_SPEC_IDS: ReadonlySet<string> = new Set([DARK_CHESS_SPEC_ID, DARK_XIANGQI_SPEC_ID]);

let lastPrewakeAt: number | null = null;

export function prewakeFogEngineForSetup(
  mode: string,
  gameSpecId: string,
  deps: { fetch?: typeof fetch; now?: () => number } = {},
): boolean {
  if (mode !== 'pve' || !FOG_BOT_SPEC_IDS.has(gameSpecId)) return false;
  const now = (deps.now ?? Date.now)();
  if (lastPrewakeAt !== null && now - lastPrewakeAt < PREWAKE_MIN_GAP_MS) return false;
  lastPrewakeAt = now;
  try {
    const send = deps.fetch ?? globalThis.fetch;
    void send(FOG_ENGINE_PREWAKE_URL, { method: 'POST', keepalive: true }).catch(() => undefined);
  } catch {
    // No fetch (an old browser, a test page): the seat request still wakes it.
  }
  return true;
}

export function resetFogEnginePrewakeForTests(): void {
  lastPrewakeAt = null;
}
