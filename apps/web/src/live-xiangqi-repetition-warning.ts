// The confirm prompt before a standard xiangqi move that loses on the spot by
// perpetual check or perpetual chase. The board is open and the live room
// starts from the opening, so the client replays the game's own moves through
// the same ruled kernel the server uses and asks only when the candidate move
// would end the game against the player who makes it.
import {
  applyStandardXiangqiRuledMove,
  createStandardXiangqiStateFromSetup,
  type StandardXiangqiGameState,
  type StandardXiangqiPlayerView,
  type XiangqiMove,
} from '@mistboard/game';
import { readAccountPreferences } from './account-preferences.js';
import { openConfirmDialog } from './confirm-dialog.js';
import { t } from './i18n/catalog.js';

export type XiangqiRepetitionLoss = 'perpetual-check' | 'perpetual-chase';

/**
 * The loss `move` would give the player making it, or null. `moves` is the
 * game so far from the opening; any mismatch with the live view (a missing or
 * illegal move, a different board or turn) fails closed to null, so the prompt
 * never claims a loss the server would not rule.
 */
export function xiangqiRepetitionLossForMove(
  view: StandardXiangqiPlayerView,
  moves: readonly XiangqiMove[],
  move: XiangqiMove,
): XiangqiRepetitionLoss | null {
  if (view.status.type !== 'playing') return null;
  const mover = view.status.turn;
  let state: StandardXiangqiGameState = createStandardXiangqiStateFromSetup(view.id, view);
  for (const played of moves) {
    const next = applyStandardXiangqiRuledMove(state, played);
    if (next === state || next.status.type !== 'playing') return null;
    state = next;
  }
  if (state.status.type !== 'playing' || state.status.turn !== mover) return null;
  if (boardKey(state.board) !== boardKey(view.board)) return null;
  const after = applyStandardXiangqiRuledMove(state, move);
  if (after.status.type !== 'finished' || after.status.winner === mover) return null;
  if (after.status.winner === null) return null;
  if (after.status.reason === 'chasing') return 'perpetual-check';
  if (after.status.reason === 'perpetual-chase') return 'perpetual-chase';
  return null;
}

function boardKey(board: StandardXiangqiPlayerView['board']): string {
  return JSON.stringify(
    Object.entries(board)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([square, piece]) => [square, piece.color, piece.role]),
  );
}

/** The key a pending prompt is bound to: a confirm after the position moved on
 *  (an opponent move, a reconnect, the game ending) never plays. */
export function xiangqiRepetitionPromptPosition(view: StandardXiangqiPlayerView): string {
  return JSON.stringify([view.id, view.moveNumber, view.status, view.lastMove ?? null]);
}

export function createXiangqiRepetitionPrompt(repaint: () => void) {
  let pending: { position: string; dialog?: HTMLDialogElement } | null = null;
  let current = '';

  function cancel() {
    const previous = pending;
    pending = null;
    previous?.dialog?.close('cancel');
    previous?.dialog?.remove();
  }

  return {
    /** Called on every render with the live view, or null when not live. */
    update(view: StandardXiangqiPlayerView | null) {
      const key =
        view && view.status.type === 'playing' ? xiangqiRepetitionPromptPosition(view) : '';
      if (key !== current) {
        current = key;
        cancel();
      }
    },
    /**
     * Plays the move unless it loses by repetition and the player keeps the
     * confirm prompts on; then the dialog plays it on confirm. Returns true
     * when `play` ran now.
     */
    request(loss: XiangqiRepetitionLoss | null, play: () => void): boolean {
      if (pending) return false;
      if (!loss || !current || !readAccountPreferences().confirmGameActions) {
        play();
        return true;
      }
      const attempt: { position: string; dialog?: HTMLDialogElement } = { position: current };
      pending = attempt;
      const finish = (confirmed: boolean) => {
        if (pending !== attempt) return;
        pending = null;
        if (confirmed && current === attempt.position) play();
        repaint();
      };
      attempt.dialog = openConfirmDialog({
        title: t(
          loss === 'perpetual-check'
            ? 'live.xiangqiRepwarn.checkTitle'
            : 'live.xiangqiRepwarn.chaseTitle',
        ),
        body: t(
          loss === 'perpetual-check'
            ? 'live.xiangqiRepwarn.checkBody'
            : 'live.xiangqiRepwarn.chaseBody',
        ),
        confirmLabel: t('live.xiangqiRepwarn.playMove'),
        cancelLabel: t('setup.cancel'),
        confirmTone: 'danger',
        onConfirm: () => finish(true),
        onCancel: () => finish(false),
      });
      return false;
    },
    isPending: () => pending !== null,
    cancel,
  };
}
