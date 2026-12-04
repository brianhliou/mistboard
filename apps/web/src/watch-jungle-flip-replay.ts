// Mistboard TV renderer for Flip Jungle — a thin adapter over the shared tenant
// watch renderer (watch-tenant-replay.ts). Flip Jungle is SYMMETRIC hidden-identity
// (the banqi pattern): one board, defaulting to the as-played masked replay with a
// Reveal/Hide control (and the `h` key) that swaps in the full-reveal overlay. The
// deal has no sides, so orientation is ignored. The board pane draws no captures;
// the rail draws the room's material (jungle-flip-material.ts) via railMaterial.
import { t } from './i18n/catalog.js';
import './live-xiangqi.css';
import {
  type JungleFlipMove,
  type JungleFlipPlayerView,
  jungleFlipLastMoverInk,
  jungleFlipMoveLabelOnBoard,
} from '@mistboard/game';
import { flipSeatInk } from './flip-seat-ink.js';
import { renderJungleFlipMaterial } from './jungle-flip-material.js';
import {
  animateJungleFlipStep,
  type JungleFlipBoardArrow,
  type JungleFlipBoardMarker,
  type JungleFlipRenderBoard,
  renderJungleFlipBoardSvg,
} from './jungle-flip-render.js';
import { jungleFlipResultLabel, jungleFlipSeatInkLabel } from './jungle-flip-result-label.js';
import {
  type JungleFlipPostgameResponse,
  loadJungleFlipPostgame,
  replayMaxPly,
  viewAtPly,
} from './live-jungle-flip-postgame.js';
import type { ReplayHandle } from './replay.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import { watchJungleFlipMoveSound } from './watch-move-sound.js';
import {
  mountTenantWatchReplay,
  type TenantWatchReplayOptions,
  tenantMoveLabelsFromViews,
} from './watch-tenant-replay.js';

export type JungleFlipWatchReplayOptions = TenantWatchReplayOptions;

// 'truth' is the as-played mask (unflipped tiles face-down); 'revealed' is the
// spoiler overlay. The shared chrome defaults to the hidden key and the Reveal
// control swaps to the truth (revealed) key.
type JungleFlipWatchViewKey = 'truth' | 'revealed';

export function mountJungleFlipWatchReplay(
  root: HTMLElement,
  roomId: string,
  options: JungleFlipWatchReplayOptions,
): Promise<ReplayHandle> {
  return mountTenantWatchReplay<
    JungleFlipPostgameResponse,
    JungleFlipPlayerView,
    JungleFlipWatchViewKey
  >(root, roomId, options, {
    variant: 'jungle-flip',
    installStyles: () => {},
    // A piece-set change repaints the board in place (the TV sits on one ply).
    appearanceEvent: xiangqiAppearanceChangedEvent,
    loadPostgame: loadJungleFlipPostgame,
    maxPly: replayMaxPly,
    viewEntries: () => [{ key: 'truth', label: t('watch.truth') }],
    viewAtPly,
    // The site's one Flip Jungle label (flip-move-label.ts): a flip names the animal it
    // turned up, read off the replay's own view after it ("a1(E)"), never "a1-a1".
    moveLabels: (postgame) =>
      tenantMoveLabelsFromViews(
        postgame.timeline,
        (ply) => viewAtPly(postgame, 'truth', ply),
        (move: JungleFlipMove, view) => jungleFlipMoveLabelOnBoard(move, view?.board),
      ),
    paneKind: () => 'truth',
    renderBoard: (view, _orientation, _key, overlay) =>
      renderJungleFlipBoardSvg(view.board as JungleFlipRenderBoard, {
        lastMove: view.lastMove ?? null,
        lastMoveInk: jungleFlipLastMoverInk(view),
        arrows: overlay.arrows as readonly JungleFlipBoardArrow[],
        markers: overlay.glyphs as readonly JungleFlipBoardMarker[],
      }),
    // One-ply steps glide: forward animates the newly rendered view's lastMove,
    // a back step reverse-animates the move the previous ply carried. A flip is a
    // self-move: a step forward turns the tile over, a step back shows the back.
    animateMove: (boardEl, view, prevView, direction) => {
      const move = direction === 'forward' ? view.lastMove : prevView?.lastMove;
      if (!move) return;
      animateJungleFlipStep(boardEl, move, { reverse: direction === 'back' });
    },
    // Spectator cue: the mover's own-move sound (watch-move-sound.ts).
    moveSound: watchJungleFlipMoveSound,
    fillCaptures: () => {},
    // The rail draws the room's material from the view the board shows (the
    // as-played mask on TV): each seat's captured animals and the face-down pool,
    // public arithmetic over that mask. The first mover sits at the bottom.
    railMaterial: (slots, view) =>
      renderJungleFlipMaterial(
        { capturesTop: slots.top, capturesBottom: slots.bottom, hiddenPool: slots.pool },
        view,
        flipSeatInk('red', view.firstColor ?? null),
      ),
    reveal: { hiddenKey: 'truth', truthKey: 'revealed' },
    resultLabel: (result, postgame) => jungleFlipResultLabel(result, postgame.view.firstColor),
    seatLabel: (seat, postgame) => jungleFlipSeatInkLabel(seat, postgame.view.firstColor),
    seatInk: (seat, postgame) => flipSeatInk(seat, postgame.view.firstColor ?? null),
  });
}
