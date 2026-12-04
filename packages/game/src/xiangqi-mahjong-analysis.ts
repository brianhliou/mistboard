/**
 * Xiangqi mahjong's analysis table (#1300 slice 2, spike): one hand, every tile
 * face up, both seats played by the reader, draws taken from a wall fixed in the
 * link. Never a match: no scores, no hand number, no next deal.
 *
 * SANDBOX ONLY, like the Fanfanqi dealt FEN. The text format below names the
 * wall order and both concealed hands, so it is the analysis board's own
 * position format and nothing a live or unfinished game ever emits; a room's
 * walls stay the server secret they are (`XmjRoomSetup`).
 *
 * The position text, eight space-separated fields:
 *
 *   1 hands     seat 0 / seat 1 concealed tiles          `KAEHh/rcpp`
 *   2 melds     seat 0 / seat 1, melds comma-separated,  `-/PPP`
 *               each three tiles, the claimed tile first
 *   3 ponds     seat 0 / seat 1 discards, oldest first;  `H*p/-`
 *               `*` after a tile thrown straight from the draw
 *   4 wall      the tiles still to draw, front first     `kPa...` or `-`
 *   5 seats     dealer then turn, `0` or `1`             `01`
 *   6 phase     `D<mayWin 0|1><drawn tile or ->`         `D1H`
 *               `C` (the turn seat's last discard is open to a claim)
 *               `Ws<tile>` / `Wd<tile>` (the turn seat won, self-drawn or on a discard)
 *               `X` (the wall ran out)
 *   7 table     the 台 table, `1`, `2` or `3`
 *   8 history   draws0.draws1.claimed.declared            `3.2.0.00` (declared `-` off table 3)
 *
 * A tile is one letter, xiangqi FEN style: red upper case, black lower case,
 * K A E R H C P. Every position is checked against the 32-tile set, the hand
 * sizes its phase implies and the wall's draw count, and a won position is
 * re-scored by replaying the winning action through the kernel, so a pasted
 * text cannot carry a score the rules would not give.
 */

import {
  meldKindOf,
  tileColor,
  tilePiece,
  XMJ_COPIES,
  XMJ_DEALER_TILES,
  XMJ_OTHER_TILES,
  XMJ_TILE_KINDS,
  type XmjClaimKind,
  type XmjHandState,
  type XmjMeld,
  type XmjPiece,
  type XmjSeatIndex,
  type XmjTaiTable,
  type XmjTile,
  xmjCanDiscard,
  xmjCanSelfDraw,
  xmjClaim,
  xmjClaimsOpen,
  xmjDeal,
  xmjDeclarationDiscards,
  xmjDeclareReady,
  xmjDiscard,
  xmjHandOver,
  xmjIsDeclared,
  xmjOtherSeat,
  xmjPass,
  xmjSelfDraw,
  xmjSortTiles,
} from './xiangqi-mahjong.js';
import {
  type XmjLegalActions,
  type XmjPlayerView,
  type XmjSeat,
  type XmjViewPhase,
  xmjSeatName,
} from './xiangqi-mahjong-room.js';

const WALL_AT_DEAL = 32 - XMJ_DEALER_TILES - XMJ_OTHER_TILES;

// ---------------------------------------------------------------- tiles

function tileLetter(tile: XmjTile): string {
  const piece = tilePiece(tile);
  return tileColor(tile) === 'r' ? piece : piece.toLowerCase();
}

function letterTile(letter: string): XmjTile | null {
  const upper = letter.toUpperCase();
  if (letter.length !== 1 || !'KAERHCP'.includes(upper)) return null;
  return `${letter === upper ? 'r' : 'b'}${upper as XmjPiece}` as XmjTile;
}

function tilesText(tiles: readonly XmjTile[]): string {
  return tiles.length === 0 ? '-' : tiles.map(tileLetter).join('');
}

function parseTiles(text: string): XmjTile[] | null {
  if (text === '-') return [];
  const out: XmjTile[] = [];
  for (const letter of text) {
    const tile = letterTile(letter);
    if (!tile) return null;
    out.push(tile);
  }
  return out;
}

function pair<T>(text: string, parse: (part: string) => T | null): [T, T] | null {
  const parts = text.split('/');
  if (parts.length !== 2) return null;
  const a = parse(parts[0] as string);
  const b = parse(parts[1] as string);
  return a === null || b === null ? null : [a, b];
}

// ---------------------------------------------------------------- writer

function meldsText(melds: readonly XmjMeld[]): string {
  if (melds.length === 0) return '-';
  return melds
    .map((meld) => {
      const claimed = meld.claimed ?? (meld.tiles[0] as XmjTile);
      const rest = [...meld.tiles];
      rest.splice(rest.indexOf(claimed), 1);
      return tilesText([claimed, ...rest]);
    })
    .join(',');
}

function pondText(tiles: readonly XmjTile[], fromDraw: readonly boolean[]): string {
  if (tiles.length === 0) return '-';
  return tiles.map((tile, i) => `${tileLetter(tile)}${fromDraw[i] ? '*' : ''}`).join('');
}

function phaseText(state: XmjHandState): string {
  const phase = state.phase;
  switch (phase.type) {
    case 'discard':
      return `D${phase.mayWin ? 1 : 0}${phase.drawn ? tileLetter(phase.drawn) : '-'}`;
    case 'claim':
      return 'C';
    case 'won':
      return `W${phase.selfDrawn ? 's' : 'd'}${tileLetter(phase.winningTile)}`;
    case 'exhausted':
      return 'X';
  }
}

/** The position text for a hand state (see the module comment). */
export function xmjHandToText(state: XmjHandState): string {
  const table = state.taiTable ?? 1;
  const declared =
    table === 3 ? `${xmjIsDeclared(state, 0) ? 1 : 0}${xmjIsDeclared(state, 1) ? 1 : 0}` : '-';
  return [
    `${tilesText(xmjSortTiles(state.hands[0]))}/${tilesText(xmjSortTiles(state.hands[1]))}`,
    `${meldsText(state.melds[0])}/${meldsText(state.melds[1])}`,
    `${pondText(state.discards[0], state.drawnDiscards[0])}/${pondText(state.discards[1], state.drawnDiscards[1])}`,
    tilesText(state.wall),
    `${state.dealer}${state.turn}`,
    phaseText(state),
    String(table),
    `${state.draws[0]}.${state.draws[1]}.${state.claimed ? 1 : 0}.${declared}`,
  ].join(' ');
}

// ---------------------------------------------------------------- parser

function parseMelds(text: string): XmjMeld[] | null {
  if (text === '-') return [];
  const melds: XmjMeld[] = [];
  for (const part of text.split(',')) {
    const tiles = parseTiles(part);
    if (!tiles || tiles.length !== 3) return null;
    const kind = meldKindOf(tiles);
    if (!kind) return null;
    melds.push({ kind, tiles: xmjSortTiles(tiles), claimed: tiles[0] as XmjTile });
  }
  return melds;
}

function parsePond(text: string): { tiles: XmjTile[]; fromDraw: boolean[] } | null {
  if (text === '-') return { tiles: [], fromDraw: [] };
  const tiles: XmjTile[] = [];
  const fromDraw: boolean[] = [];
  for (const letter of text) {
    if (letter === '*') {
      if (fromDraw.length === 0 || fromDraw[fromDraw.length - 1]) return null;
      fromDraw[fromDraw.length - 1] = true;
      continue;
    }
    const tile = letterTile(letter);
    if (!tile) return null;
    tiles.push(tile);
    fromDraw.push(false);
  }
  return { tiles, fromDraw };
}

function seatDigit(char: string | undefined): XmjSeatIndex | null {
  return char === '0' ? 0 : char === '1' ? 1 : null;
}

function nonNegative(text: string | undefined): number | null {
  return text !== undefined && /^\d{1,2}$/.test(text) ? Number(text) : null;
}

function isFullSet(tiles: readonly XmjTile[]): boolean {
  if (tiles.length !== 32) return false;
  return XMJ_TILE_KINDS.every(
    (kind) => tiles.filter((tile) => tile === kind).length === XMJ_COPIES[tilePiece(kind)],
  );
}

/** Tiles a seat holds, counting each exposed meld as three. */
function heldCount(state: XmjHandState, seat: XmjSeatIndex): number {
  return state.hands[seat].length + state.melds[seat].length * 3;
}

/**
 * Parse position text into a hand state, or null when it is malformed or not a
 * position the rules can reach in shape (tile count, hand sizes, draw count,
 * phase). Hands come back sorted, the kernel's own order.
 */
export function parseXmjHandText(text: string): XmjHandState | null {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 8) return null;
  const [handsF, meldsF, pondsF, wallF, seatsF, phaseF, tableF, historyF] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const hands = pair(handsF, parseTiles);
  const melds = pair(meldsF, parseMelds);
  const ponds = pair(pondsF, parsePond);
  const wall = parseTiles(wallF);
  if (!hands || !melds || !ponds || !wall || seatsF.length !== 2) return null;
  const dealer = seatDigit(seatsF[0]);
  const turn = seatDigit(seatsF[1]);
  if (dealer === null || turn === null) return null;
  const table =
    tableF === '1' || tableF === '2' || tableF === '3' ? (Number(tableF) as XmjTaiTable) : null;
  if (table === null) return null;
  const history = historyF.split('.');
  if (history.length !== 4) return null;
  const draws0 = nonNegative(history[0]);
  const draws1 = nonNegative(history[1]);
  const claimedF = history[2];
  const declaredF = history[3] as string;
  if (draws0 === null || draws1 === null || (claimedF !== '0' && claimedF !== '1')) return null;
  let declared: readonly [boolean, boolean] | undefined;
  if (table === 3) {
    if (!/^[01]{2}$/.test(declaredF)) return null;
    declared = [declaredF[0] === '1', declaredF[1] === '1'];
  } else if (declaredF !== '-') return null;

  // Every tile of the set is somewhere, once.
  const all = [
    ...hands[0],
    ...hands[1],
    ...melds[0].flatMap((m) => m.tiles),
    ...melds[1].flatMap((m) => m.tiles),
    ...ponds[0].tiles,
    ...ponds[1].tiles,
    ...wall,
  ];
  if (!isFullSet(all)) return null;
  // Each draw took one tile off the wall left after the deal.
  if (draws0 + draws1 !== WALL_AT_DEAL - wall.length) return null;
  // One meld at most: a claim needs two tiles from a meld-free hand of four.
  if (melds[0].length > 1 || melds[1].length > 1) return null;

  const base = {
    dealer,
    wall,
    hands: [xmjSortTiles(hands[0]), xmjSortTiles(hands[1])] as const,
    melds,
    discards: [ponds[0].tiles, ponds[1].tiles] as const,
    drawnDiscards: [ponds[0].fromDraw, ponds[1].fromDraw] as const,
    turn,
    draws: [draws0, draws1] as const,
    claimed: claimedF === '1',
    taiTable: table,
    ...(declared ? { declared } : {}),
  };
  const other = xmjOtherSeat(turn);
  const phaseKind = phaseF[0];
  let state: XmjHandState;
  if (phaseKind === 'D' && phaseF.length === 3 && (phaseF[1] === '0' || phaseF[1] === '1')) {
    const drawnLetter = phaseF[2] as string;
    const drawn = drawnLetter === '-' ? null : letterTile(drawnLetter);
    if (drawnLetter !== '-' && drawn === null) return null;
    state = { ...base, phase: { type: 'discard', mayWin: phaseF[1] === '1', drawn } };
    if (drawn !== null && !state.hands[turn].includes(drawn)) return null;
    if (heldCount(state, turn) !== 5 || heldCount(state, other) !== 4) return null;
  } else if (phaseF === 'C') {
    const discard = ponds[turn].tiles.at(-1);
    if (discard === undefined) return null;
    state = { ...base, phase: { type: 'claim', discard, discarder: turn } };
    if (heldCount(state, turn) !== 4 || heldCount(state, other) !== 4) return null;
  } else if (phaseKind === 'W' && phaseF.length === 3 && (phaseF[1] === 's' || phaseF[1] === 'd')) {
    const winning = letterTile(phaseF[2] as string);
    if (!winning) return null;
    const won = replayWin(base, phaseF[1] === 's', winning);
    if (!won) return null;
    state = won;
  } else if (phaseF === 'X') {
    if (wall.length !== 0) return null;
    state = { ...base, phase: { type: 'exhausted' } };
    if (heldCount(state, 0) !== 4 || heldCount(state, 1) !== 4) return null;
  } else {
    return null;
  }
  return state;
}

/**
 * A won position, rebuilt as the position one action before and won through
 * the kernel, so its score is the rules' own. Null when that action does not win.
 */
function replayWin(
  base: Omit<XmjHandState, 'phase'>,
  selfDrawn: boolean,
  winning: XmjTile,
): XmjHandState | null {
  const winner = base.turn;
  if (selfDrawn) {
    // The dealer's opening five has no drawn tile; any other self-draw drew it.
    const heavenly =
      winner === base.dealer &&
      base.draws[winner] === 0 &&
      base.discards[0].length === 0 &&
      base.discards[1].length === 0;
    const before: XmjHandState = {
      ...base,
      phase: { type: 'discard', mayWin: true, drawn: heavenly ? null : winning },
    };
    if (!heavenly && !base.hands[winner].includes(winning)) return null;
    const after = xmjSelfDraw(before);
    return after.phase.type === 'won' && after.phase.winningTile === winning ? after : null;
  }
  // On a discard: the tile came out of the hand and back onto the other pond.
  const hand = [...base.hands[winner]];
  const at = hand.indexOf(winning);
  if (at < 0) return null;
  hand.splice(at, 1);
  const discarder = xmjOtherSeat(winner);
  const before: XmjHandState = {
    ...base,
    turn: discarder,
    hands: setSeat(base.hands, winner, hand),
    discards: setSeat(base.discards, discarder, [...base.discards[discarder], winning]),
    drawnDiscards: setSeat(base.drawnDiscards, discarder, [
      ...base.drawnDiscards[discarder],
      false,
    ]),
    phase: { type: 'claim', discard: winning, discarder },
  };
  const after = xmjClaim(before, { kind: 'win', fromHand: [] });
  return after.phase.type === 'won' ? after : null;
}

function setSeat<T>(p: readonly [T, T], seat: XmjSeatIndex, value: T): [T, T] {
  return seat === 0 ? [value, p[1]] : [p[0], value];
}

/** A fresh hand from a 32-tile wall, as the room deals it (spec 3). */
export function xmjAnalysisDeal(
  wall: readonly XmjTile[],
  dealer: XmjSeatIndex,
  taiTable: XmjTaiTable,
): XmjHandState | null {
  return isFullSet(wall) ? xmjDeal(wall, dealer, taiTable) : null;
}

// ---------------------------------------------------------------- moves

/** One action on the analysis table. The seat is implied by the position. */
export type XmjAnalysisMove =
  | {
      readonly action: 'discard' | 'declare-ready';
      readonly tile: XmjTile;
      readonly handCopy?: true;
    }
  | { readonly action: 'self-draw' }
  | { readonly action: 'pass' }
  | {
      readonly action: 'claim';
      readonly kind: XmjClaimKind;
      readonly fromHand: readonly XmjTile[];
    };

/** The seat whose decision the position waits on, or null once the hand is over. */
export function xmjAnalysisActor(state: XmjHandState): XmjSeatIndex | null {
  if (state.phase.type === 'discard') return state.turn;
  if (state.phase.type === 'claim') return xmjOtherSeat(state.phase.discarder);
  return null;
}

function sameTiles(a: readonly XmjTile[], b: readonly XmjTile[]): boolean {
  return xmjSortTiles(a).join() === xmjSortTiles(b).join();
}

/** Whether `move` is legal in `state`. */
export function xmjAnalysisIsLegal(state: XmjHandState, move: XmjAnalysisMove): boolean {
  switch (move.action) {
    case 'discard':
      return xmjCanDiscard(state, move.tile, move.handCopy === true);
    case 'declare-ready':
      return xmjDeclarationDiscards(state).includes(move.tile);
    case 'self-draw':
      return xmjCanSelfDraw(state);
    case 'pass':
      return state.phase.type === 'claim';
    case 'claim':
      return xmjClaimsOpen(state).some(
        (claim) => claim.kind === move.kind && sameTiles(claim.fromHand, move.fromHand),
      );
  }
}

/** Every legal move in `state`, a hand copy listed only where it differs from the draw. */
export function xmjAnalysisLegalMoves(state: XmjHandState): XmjAnalysisMove[] {
  const moves: XmjAnalysisMove[] = [];
  const phase = state.phase;
  if (phase.type === 'claim') {
    for (const claim of xmjClaimsOpen(state)) {
      moves.push({ action: 'claim', kind: claim.kind, fromHand: claim.fromHand });
    }
    moves.push({ action: 'pass' });
    return moves;
  }
  if (phase.type !== 'discard') return moves;
  if (xmjCanSelfDraw(state)) moves.push({ action: 'self-draw' });
  const hand = state.hands[state.turn];
  const twin = (tile: XmjTile) => phase.drawn === tile && hand.filter((t) => t === tile).length > 1;
  for (const tile of new Set(hand)) {
    if (xmjCanDiscard(state, tile)) moves.push({ action: 'discard', tile });
    if (twin(tile) && xmjCanDiscard(state, tile, true)) {
      moves.push({ action: 'discard', tile, handCopy: true });
    }
  }
  for (const tile of xmjDeclarationDiscards(state)) {
    moves.push({ action: 'declare-ready', tile });
    if (twin(tile)) moves.push({ action: 'declare-ready', tile, handCopy: true });
  }
  return moves;
}

/**
 * Apply a legal move. A discard nobody can claim settles as the pass the room
 * would make when its pause ends, so the next row is the other seat's draw and
 * discard; a window with a claim in it waits for the reader. Perfect
 * information, so an empty window here tells nobody anything.
 */
export function xmjAnalysisApply(state: XmjHandState, move: XmjAnalysisMove): XmjHandState {
  if (!xmjAnalysisIsLegal(state, move)) return state;
  let next: XmjHandState;
  switch (move.action) {
    case 'discard':
      next = xmjDiscard(state, move.tile, move.handCopy === true);
      break;
    case 'declare-ready':
      next = xmjDeclareReady(state, move.tile, move.handCopy === true);
      break;
    case 'self-draw':
      return xmjSelfDraw(state);
    case 'pass':
      return xmjPass(state);
    case 'claim':
      return xmjClaim(state, { kind: move.kind, fromHand: move.fromHand });
  }
  return xmjClaimsOpen(next).length === 0 ? xmjPass(next) : next;
}

/**
 * The move's stable key, also its link token: `d.H` discard, `dh.H` the hand's
 * copy of the drawn tile, `r.H` / `rh.H` declare ready with that discard,
 * `w` self-drawn win, `p` pass, `cw` / `cp.PP` / `cc.AE` win, pung, chow claims.
 */
export function xmjAnalysisMoveKey(move: XmjAnalysisMove): string {
  switch (move.action) {
    case 'discard':
    case 'declare-ready':
      return `${move.action === 'discard' ? 'd' : 'r'}${move.handCopy ? 'h' : ''}.${tileLetter(move.tile)}`;
    case 'self-draw':
      return 'w';
    case 'pass':
      return 'p';
    case 'claim':
      return move.kind === 'win'
        ? 'cw'
        : `c${move.kind === 'pung' ? 'p' : 'c'}.${move.fromHand.map(tileLetter).join('')}`;
  }
}

export function parseXmjAnalysisMoveKey(key: string): XmjAnalysisMove | null {
  if (key === 'w') return { action: 'self-draw' };
  if (key === 'p') return { action: 'pass' };
  if (key === 'cw') return { action: 'claim', kind: 'win', fromHand: [] };
  const match = /^(d|dh|r|rh|cp|cc)\.([KAERHCPkaerhcp]{1,2})$/.exec(key);
  if (!match) return null;
  const [, head, letters] = match as unknown as [string, string, string];
  const tiles = parseTiles(letters);
  if (!tiles) return null;
  if (head === 'cp' || head === 'cc') {
    if (tiles.length !== 2) return null;
    return { action: 'claim', kind: head === 'cp' ? 'pung' : 'chow', fromHand: tiles };
  }
  if (tiles.length !== 1) return null;
  const tile = tiles[0] as XmjTile;
  const action = head.startsWith('d') ? 'discard' : 'declare-ready';
  return head.endsWith('h') ? { action, tile, handCopy: true } : { action, tile };
}

// ---------------------------------------------------------------- the view

const NO_ACTIONS: XmjLegalActions = {
  discard: [],
  selfDraw: false,
  claims: [],
  pass: false,
  nextHand: false,
};

function legalFor(state: XmjHandState): XmjLegalActions {
  const table3 = state.taiTable === 3 ? { declareReady: xmjDeclarationDiscards(state) } : {};
  if (state.phase.type === 'claim') {
    // A window is only ever left open with a claim in it (xmjAnalysisApply),
    // but a pasted position may hold one with none: Pass keeps it moving.
    return { ...NO_ACTIONS, claims: xmjClaimsOpen(state), pass: true, ...table3 };
  }
  if (state.phase.type !== 'discard') return NO_ACTIONS;
  return {
    ...NO_ACTIONS,
    discard: [...new Set(state.hands[state.turn])].filter((tile) => xmjCanDiscard(state, tile)),
    selfDraw: xmjCanSelfDraw(state),
    ...table3,
  };
}

function viewPhase(state: XmjHandState): XmjViewPhase {
  const phase = state.phase;
  switch (phase.type) {
    case 'discard':
      return phase;
    case 'claim':
      return { type: 'claim', discard: phase.discard, discarder: xmjSeatName(phase.discarder) };
    case 'won':
      return { ...phase, winner: xmjSeatName(phase.winner) };
    case 'exhausted':
      return phase;
  }
}

/**
 * The table's view of an analysis position: both hands and the drawn tile face
 * up, the legal actions of whichever seat the position waits on, and no match
 * (hand 1 of 1, no scores, no deadlines). `bottom` is the seat drawn at the
 * foot of the table. A finished hand reads as between hands, so the table lays
 * its result over the middle band, with nothing offered after it.
 */
export function xmjAnalysisView(state: XmjHandState, bottom: XmjSeat): XmjPlayerView {
  // East is seat 0, as in the room.
  const bySeat = <T>(pick: (index: XmjSeatIndex) => T) => ({ east: pick(0), west: pick(1) });
  const over = xmjHandOver(state);
  const actor = xmjAnalysisActor(state);
  return {
    id: '',
    perspective: bottom,
    status: { type: 'playing', turn: xmjSeatName(actor ?? state.turn) },
    moveNumber: 0,
    handNumber: 1,
    handsInMatch: 1,
    scores: { east: 0, west: 0 },
    dealer: xmjSeatName(state.dealer),
    turn: xmjSeatName(state.turn),
    wallCount: state.wall.length,
    hands: bySeat((i) => [...state.hands[i]]),
    handCounts: bySeat((i) => state.hands[i].length),
    melds: bySeat((i) => state.melds[i]),
    discards: bySeat((i) => state.discards[i]),
    drawnDiscards: bySeat((i) => state.drawnDiscards[i]),
    phase: viewPhase(state),
    between: over,
    ready: [],
    ...(state.taiTable === 3 ? { declared: bySeat((i) => xmjIsDeclared(state, i)) } : {}),
    claimPauseEndsAt: null,
    nextHandAt: null,
    results: [],
    legal: over ? NO_ACTIONS : legalFor(state),
    correspondence: false,
  };
}
