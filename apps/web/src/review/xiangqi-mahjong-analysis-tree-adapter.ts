// Xiangqi Mahjong adapter for the free analysis board (#1300). One dealt hand,
// rooted at config.root (a fresh deal minted on the page), both hands face up
// and both seats played by the reader. The deal is the reader's own sandbox,
// never a game's: no game or review links here, and nothing reads a game's wall.
//
// Perfect information: the tree's one view is the hand state itself, and the
// table (xiangqi-mahjong-analysis-table.ts) draws it. Seats do not alternate (a
// claim or a pass hands the move back), so each label names its seat and the
// move list runs one move per row (TreePresentation.moveListLayout 'single').

import {
  parseXmjAnalysisMoveKey,
  type XmjAnalysisMove,
  type XmjHandState,
  type XmjSeat,
  xmjAnalysisActor,
  xmjAnalysisApply,
  xmjAnalysisIsLegal,
  xmjAnalysisMoveKey,
  xmjSeatName,
} from '@mistboard/game';
import { t } from '../i18n/catalog.js';
import { xmjTileName } from '../xiangqi-mahjong-table.js';
import type { ProjectedView, VariantTreeAdapter } from './game-tree.js';

/** The seats' names on the analysis table: the site's East and West. */
export function xmjAnalysisSeatNames(): Record<XmjSeat, string> {
  return { east: t('live.seatEast'), west: t('live.seatWest') };
}

/** A move's row text, naming the seat that made it: "West draws, discards Red
 *  chariot", "East takes for a triplet Black horse", "West passes". */
export function xmjAnalysisMoveLabel(move: XmjAnalysisMove, parent: XmjHandState): string {
  const actor = xmjAnalysisActor(parent);
  const name = actor === null ? '' : xmjAnalysisSeatNames()[xmjSeatName(actor)];
  const phase = parent.phase;
  const claimed = phase.type === 'claim' ? ` ${xmjTileName(phase.discard)}` : '';
  switch (move.action) {
    case 'discard': {
      // Mirrors the room's log: a discard straight after a draw says so.
      const drew = phase.type === 'discard' && phase.drawn !== null;
      const key = drew ? 'live.xmj.log.nameDrawsDiscards' : 'live.xmj.log.nameDiscards';
      return `${t(key, { name })} ${xmjTileName(move.tile)}`;
    }
    case 'declare-ready':
      return `${t('live.xmj.log.nameDeclaresReady', { name })} ${xmjTileName(move.tile)}`;
    case 'self-draw':
      return t('live.xmj.log.nameWinsSelfDraw', { name });
    case 'pass':
      return t('live.xmj.analysis.namePasses', { name });
    case 'claim':
      if (move.kind === 'win') return t('live.xmj.log.nameWinsOn', { name });
      return `${t(move.kind === 'pung' ? 'live.xmj.log.nameClaimsTriplet' : 'live.xmj.log.nameClaimsSequence', { name })}${claimed}`;
  }
}

/** A tree adapter over a dealt hand. There is no recorded game to replay from,
 *  so initialTruth throws: a mount without config.root is a wiring bug, never a
 *  silently fresh deal. */
export function makeXmjAnalysisTreeAdapter(): VariantTreeAdapter<
  XmjAnalysisMove,
  XmjHandState,
  XmjHandState
> {
  return {
    mode: 'perfect-info',
    initialTruth: () => {
      throw new Error('xiangqi mahjong analysis adapter: no deal; mount with config.root');
    },
    isLegal: xmjAnalysisIsLegal,
    applyMove: xmjAnalysisApply,
    project: (truth): ProjectedView<XmjHandState>[] => [
      { key: 'truth', label: 'Board', tier: 'primary', view: truth },
    ],
    moveLabel: xmjAnalysisMoveLabel,
    moveKey: xmjAnalysisMoveKey,
    toEngineUci: xmjAnalysisMoveKey,
    fromUci: (uci) => parseXmjAnalysisMoveKey(uci),
  };
}
