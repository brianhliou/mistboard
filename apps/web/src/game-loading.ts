import { type I18nKey, t } from './i18n/catalog.js';

// The board-area loading state between "start game" (or opening a room link)
// and the first playable board, shared by the chess live room and the variant
// tenant rooms. A player sees one short line over the board's frame; the
// technical stage (socket opening, waiting for the first state, reconnect
// attempt) goes to a data attribute and a console.debug line for developers.

// A load faster than this flashes nothing: the frame stays empty and the board
// simply appears.
export const LOADING_REVEAL_DELAY_MS = 300;

export type GameLoadingPhase = 'loading' | 'reconnecting';

// Which line a not-yet-playable board shows, or null when the state is not a
// load (connected with a board, or a terminal refusal that says its own thing).
// `hasView` is whether the client already holds a board to render.
export function gameLoadingPhase(
  connectionState: string,
  hasView: boolean,
): GameLoadingPhase | null {
  if (hasView) return null;
  if (connectionState === 'connecting' || connectionState === 'connected') return 'loading';
  if (connectionState === 'reconnecting' || connectionState === 'disconnected') {
    return 'reconnecting';
  }
  return null;
}

// The phase an overlay shows, held steady through a retry: a socket that times
// out before the first board cycles connecting -> reconnecting -> connecting,
// and the line should not flip back to "Loading game" on each attempt. Once an
// overlay says "Reconnecting" it keeps saying so until a board arrives (pass
// null then, which clears it).
export function steadyLoadingPhase(
  el: HTMLElement,
  phase: GameLoadingPhase | null,
): GameLoadingPhase | null {
  if (phase === null) {
    delete el.dataset.loadingPhase;
    return null;
  }
  const held = el.dataset.loadingPhase === 'reconnecting' ? 'reconnecting' : phase;
  el.dataset.loadingPhase = held;
  return held;
}

const PHASE_KEYS: Record<GameLoadingPhase, I18nKey> = {
  loading: 'live.loadingGame',
  reconnecting: 'live.statusReconnecting',
};

export function gameLoadingLabel(phase: GameLoadingPhase): string {
  return t(PHASE_KEYS[phase]);
}

// The developer-facing stage: what the client is actually waiting on. Never
// rendered as text.
export function gameLoadingStage(
  connectionState: string,
  opts: { hasClientId?: boolean; reconnectAttempt?: number } = {},
): string {
  switch (connectionState) {
    case 'connecting':
      return 'socket-opening';
    case 'connected':
      return opts.hasClientId === false ? 'socket-open-awaiting-hello' : 'awaiting-first-state';
    case 'reconnecting':
      return opts.reconnectAttempt
        ? `reconnecting-attempt-${opts.reconnectAttempt}`
        : 'reconnecting';
    default:
      return connectionState;
  }
}

// Shows a board-status overlay's line only after the load has lasted
// LOADING_REVEAL_DELAY_MS. 'now' reveals at once (a refusal is not a load),
// 'delayed' starts (or keeps) the countdown, 'off' cancels it. The overlay
// carries `data-revealed` once its line may show; CSS keeps the line hidden
// until then, so the frame holds the board's place without a flash of text.
export type LoadingRevealMode = 'off' | 'delayed' | 'now';

const revealTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

export function syncLoadingReveal(
  el: HTMLElement,
  mode: LoadingRevealMode,
  delayMs: number = LOADING_REVEAL_DELAY_MS,
): void {
  if (mode === 'delayed') {
    if (el.hasAttribute('data-revealed') || revealTimers.has(el)) return;
    const timer = setTimeout(() => {
      revealTimers.delete(el);
      el.setAttribute('data-revealed', '');
    }, delayMs);
    revealTimers.set(el, timer);
    return;
  }
  const timer = revealTimers.get(el);
  if (timer !== undefined) {
    clearTimeout(timer);
    revealTimers.delete(el);
  }
  el.toggleAttribute('data-revealed', mode === 'now');
}

// Records the technical stage on the overlay and logs each change once.
export function noteLoadingStage(el: HTMLElement, stage: string | null): void {
  const previous = el.dataset.loadingStage ?? null;
  if (stage === previous) return;
  if (stage === null) {
    delete el.dataset.loadingStage;
    return;
  }
  el.dataset.loadingStage = stage;
  console.debug(`[mistboard] room loading: ${stage}`);
}
