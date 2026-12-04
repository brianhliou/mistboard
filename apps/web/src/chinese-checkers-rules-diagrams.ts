import {
  CHINESE_CHECKERS_EQUILATERAL_ROW_FRACTION,
  CHINESE_CHECKERS_PAGE_COLORS,
  type ChineseCheckersStarMarble,
  chineseCheckersNeighbourScale,
  chineseCheckersRowFraction,
  chineseCheckersStarViewBox,
  chineseCheckersViewBox,
  renderChineseCheckersBoardSvg,
  renderChineseCheckersStarDiagramSvg,
} from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  type ChineseCheckersCorner,
  type ChineseCheckersHole,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersBoardHoles,
  chineseCheckersHoleName,
  chineseCheckersHomeHoles,
  chineseCheckersMovePath,
  chineseCheckersPosition,
  createChineseCheckersGame,
  getChineseCheckersDestinations,
  parseChineseCheckersHole,
  parseChineseCheckersPosition,
} from '@mistboard/game';

// Diagrams for the unlaunched Chinese checkers rules page (#1232). Every
// position is parsed under the room's rules and every move is played through
// the kernel, so a figure cannot show a board the room would refuse;
// chinese-checkers-rules-article.test.ts pins what each one demonstrates.

const RULES = CHINESE_CHECKERS_DEFAULT_RULES;
const PIECES = RULES.piecesPerSide;

export function ccRulesHole(name: string): number {
  const id = parseChineseCheckersHole(name);
  if (id === null) throw new Error(`Chinese Checkers rules diagram: no hole ${name}`);
  return id;
}

/** A position from the holes each side holds, parsed under the room's rules. */
export function ccRulesPosition(
  red: readonly string[],
  blue: readonly string[],
  turn: ChineseCheckersSide = 'red',
): ChineseCheckersState {
  const board: (ChineseCheckersSide | null)[] = new Array(CHINESE_CHECKERS_HOLE_COUNT).fill(null);
  for (const name of red) board[ccRulesHole(name)] = 'red';
  for (const name of blue) board[ccRulesHole(name)] = 'blue';
  const parsed = parseChineseCheckersPosition(chineseCheckersPosition({ board, turn }), RULES);
  if (!parsed.ok) throw new Error(`Chinese Checkers rules diagram: ${parsed.error}`);
  return parsed.state;
}

export type CcRulesMove = {
  readonly before: ChineseCheckersState;
  readonly after: ChineseCheckersState;
  readonly path: readonly number[];
};

export function ccRulesPlay(state: ChineseCheckersState, from: string, to: string): CcRulesMove {
  const move = { from: ccRulesHole(from), to: ccRulesHole(to) };
  const path = chineseCheckersMovePath(state, move);
  const played = applyChineseCheckersMove(state, move);
  if (!played.ok || path === null) {
    throw new Error(
      `Chinese Checkers rules diagram: ${from}-${to} is ${played.ok ? 'pathless' : played.reason}`,
    );
  }
  return { before: state, after: played.state, path };
}

const homeNames = (side: ChineseCheckersSide) =>
  chineseCheckersHomeHoles(side, PIECES).map((id) => chineseCheckersHoleName(id));

const RED_HOME = homeNames('red');
const BLUE_HOME = homeNames('blue');
const without = (holes: readonly string[], drop: readonly string[]) =>
  holes.filter((hole) => !drop.includes(hole));

/** A Red piece in the middle, Blue still at home. */
export function ccRulesStepPosition(): ChineseCheckersState {
  return ccRulesPosition([...without(RED_HOME, ['d4']), 'd7'], BLUE_HOME);
}

/** Red's d7 next to a Blue piece at e7 and its own piece at e8, Blue's c9
 * out too: the chain diagram's position, so the two figures read as one. */
export function ccRulesHopPosition(): ChineseCheckersState {
  return ccRulesChainPosition();
}

/** One hop: d7 over e7 to f7. */
export function ccRulesSingleHop(): CcRulesMove {
  return ccRulesPlay(ccRulesHopPosition(), 'd7', 'f7');
}

/** A chain: d7 over e7 to f7, over e8 to d9, over c9 to b9. */
export function ccRulesChainPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(RED_HOME, ['d4', 'e4']), 'd7', 'e8'],
    [...without(BLUE_HOME, ['d10', 'c10']), 'e7', 'c9'],
  );
}

export function ccRulesChainHop(): CcRulesMove {
  return ccRulesPlay(ccRulesChainPosition(), 'd7', 'b9');
}

/** The holes a hop chain can stop on before its last hop. */
export const CC_RULES_CHAIN_STOPS = ['f7', 'd9'] as const;

/** Red one step from filling its target; two holes of Blue's target still empty. */
export function ccRulesFinishPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(BLUE_HOME, ['d10']), 'd9'],
    [...without(RED_HOME, ['d4', 'g4']), 'd6', 'e6'],
  );
}

export function ccRulesFinish(): CcRulesMove {
  return ccRulesPlay(ccRulesFinishPosition(), 'd9', 'd10');
}

/** A busy middle game where one piece has many places to go: found by
 * self-play search (bots at levels 4 to 6, plies 16 to 40, the position where
 * one piece of the side to move had the most destinations), then hard-coded.
 * The test recomputes its destinations from the kernel. */
export const CC_RULES_MANY_HOPS = {
  red: ['e5', 'f5', 'c6', 'e6', 'f6', 'b8', 'd8', 'a10', 'b11', 'b12'],
  blue: ['g2', 'g4', 'g6', 'b7', 'd7', 'a8', 'c8', 'f8', 'c9', 'b10'],
  piece: 'e5',
  /** Every hole the piece can reach this turn, as the figure marks them. */
  destinations: [
    'd5',
    'd6',
    'f4',
    'e4',
    'g5',
    'e7',
    'g7',
    'g3',
    'c7',
    'e9',
    'g1',
    'a7',
    'a9',
    'c5',
    'a11',
    'c11',
    'a13',
  ],
} as const;

export function ccRulesManyHopsPosition(): ChineseCheckersState {
  return ccRulesPosition(CC_RULES_MANY_HOPS.red, CC_RULES_MANY_HOPS.blue, 'red');
}

/** A Blue piece left in Red's target at b11; Red fills every other hole. */
export function ccRulesBlockerPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(BLUE_HOME, ['d10', 'b11']), 'd9', 'd7'],
    [...without(RED_HOME, ['d4', 'g4', 'f4']), 'b11', 'd6', 'e6'],
  );
}

export function ccRulesBlocker(): CcRulesMove {
  return ccRulesPlay(ccRulesBlockerPosition(), 'd9', 'd10');
}

function figure(
  state: ChineseCheckersState,
  label: string,
  extra: {
    lastMovePath?: readonly number[];
    selected?: number;
    destinations?: readonly number[];
  } = {},
): string {
  return renderChineseCheckersBoardSvg({
    board: state.board,
    piecesPerSide: PIECES,
    title: label,
    ...extra,
  })
    .replace(
      '<svg class="cc-board',
      '<svg style="width:min(100%,420px);margin:0 auto" class="cc-board',
    )
    .replace(/(<svg[^>]*>)/, `$1<title>${label}</title>`);
}

export const CC_START_SVG = () =>
  figure(
    createChineseCheckersGame(RULES),
    'Chinese Checkers board: the starting position, Red at the bottom and Blue at the top',
  );

export const CC_STEP_SVG = () => {
  const state = ccRulesStepPosition();
  const from = ccRulesHole('d7');
  return figure(state, 'Chinese Checkers board: a Red piece and the six holes it can step to', {
    selected: from,
    destinations: getChineseCheckersDestinations(state, from),
  });
};

export const CC_HOP_SVG = () => {
  const hop = ccRulesSingleHop();
  return figure(hop.after, 'Chinese Checkers board: Red has hopped over a Blue piece', {
    lastMovePath: hop.path,
  });
};

export const CC_CHAIN_SVG = () => {
  const chain = ccRulesChainHop();
  return figure(
    chain.after,
    'Chinese Checkers board: a Red piece has made three hops in one move',
    {
      lastMovePath: chain.path,
    },
  );
};

export const CC_FINISH_SVG = () => {
  const finish = ccRulesFinish();
  return figure(finish.after, 'Chinese Checkers board: Red has filled its target and won', {
    lastMovePath: finish.path,
  });
};

export const CC_BLOCKER_SVG = () => {
  const blocker = ccRulesBlocker();
  return figure(
    blocker.after,
    'Chinese Checkers board: a Blue piece sits in Red’s target and Red has won anyway',
    { lastMovePath: blocker.path },
  );
};

export const CC_MANY_HOPS_SVG = () =>
  figure(
    ccRulesManyHopsPosition(),
    `Chinese Checkers board: a middle-game position where one Red piece can move to ${CC_RULES_MANY_HOPS.destinations.length} holes`,
    {
      selected: ccRulesHole(CC_RULES_MANY_HOPS.piece),
      destinations: CC_RULES_MANY_HOPS.destinations.map(ccRulesHole),
    },
  );

/** The classic star (the kernel's 'star' board, 121 holes) and which of its
 * holes the site's diamond is. Both boards use the same cube coordinates
 * centred on the middle hole, so a diamond hole is the star hole at the same
 * (q, r): the diamond is 49 of the star's holes at the same spacing, not a
 * resized copy (chinese-checkers-rules-article.test.ts holds this). The figure
 * draws the star on a true triangular lattice and the diamond as the live
 * board draws it, a little flatter. */
export function ccRulesStarHoles(): {
  readonly star: readonly ChineseCheckersHole[];
  readonly diamond: ReadonlySet<number>;
} {
  const star = chineseCheckersBoardHoles({ ...RULES, board: 'star' });
  const key = (hole: ChineseCheckersHole) => `${hole.q},${hole.r}`;
  const ours = new Set(chineseCheckersBoardHoles(RULES).map(key));
  return {
    star,
    diamond: new Set(star.filter((hole) => ours.has(key(hole))).map((hole) => hole.id)),
  };
}

/** The marble colours of the star figure, one per point, from the common
 * six-colour marble set: the board's own Red and Blue where our two sides
 * start, and green, yellow, black and white for this figure only (the live
 * game has two sides and two colours). White and yellow carry a dark outline,
 * since their fill all but vanishes on the parchment plate; each marble's fill
 * or outline is at least 3:1 against the plate
 * (chinese-checkers-rules-article.test.ts). */
export const CC_RULES_STAR_COLORS = {
  south: CHINESE_CHECKERS_PAGE_COLORS.red,
  north: CHINESE_CHECKERS_PAGE_COLORS.blue,
  southeast: '#2a8a3e',
  northwest: { fill: '#f2c318', stroke: '#6b5200' },
  northeast: { fill: '#ffffff', stroke: '#3d3d3d' },
  southwest: '#222222',
} as const satisfies Record<ChineseCheckersCorner, string | ChineseCheckersStarMarble>;

/** The star's rows: a true triangular lattice, so the star is regular. */
export const CC_RULES_STAR_ROW_FRACTION = CHINESE_CHECKERS_EQUILATERAL_ROW_FRACTION;
/** The diamond's neighbour scale, applied to the star's marbles and margins so
 * both boards have marbles of one size. */
export const ccRulesStarSizeScale = () =>
  chineseCheckersNeighbourScale(chineseCheckersRowFraction());

const STAR_LABEL = 'The classic star, for up to six';
const DIAMOND_LABEL = 'This site’s diamond, for two';

/** The classic star with six full points beside the site's diamond at its
 * start, at one horizontal hole spacing: each board's column is as wide as its
 * viewBox, so a viewBox unit is the same number of pixels in both, and the
 * holes and marbles are the same size. The star's rows are a true triangular
 * lattice; the diamond's are the live board's flatter rows. */
export const CC_STAR_COMPARE_SVG = () => {
  const sizeScale = ccRulesStarSizeScale();
  const star = chineseCheckersStarViewBox(CC_RULES_STAR_ROW_FRACTION, sizeScale);
  const diamond = chineseCheckersViewBox();
  const starSvg = renderChineseCheckersStarDiagramSvg({
    points: CC_RULES_STAR_COLORS,
    rowFraction: CC_RULES_STAR_ROW_FRACTION,
    sizeScale,
    title:
      'The classic six-pointed star board of 121 holes, each of its six points filled with 10 pieces of one colour',
    style: 'width:100%;height:auto;display:block',
  });
  const diamondSvg = CC_START_SVG().replace(
    'style="width:min(100%,420px);margin:0 auto"',
    'style="width:100%;height:auto;display:block"',
  );
  const label = (text: string) =>
    `<span class="cc-star-compare-label" style="align-self:start;text-align:center;font-size:13px;line-height:1.35;color:var(--site-muted)">${text}</span>`;
  return [
    `<div class="cc-star-compare" style="display:grid;grid-template-columns:minmax(0,${star.width}fr) minmax(0,${diamond.width}fr);column-gap:clamp(12px,4%,32px);row-gap:6px;align-items:center;width:100%;max-width:720px;margin:0 auto">`,
    starSvg,
    diamondSvg,
    label(STAR_LABEL),
    label(DIAMOND_LABEL),
    '</div>',
  ].join('');
};
