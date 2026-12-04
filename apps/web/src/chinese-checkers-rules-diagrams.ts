import { CHINESE_CHECKERS_SPACING, renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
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

/** The classic star (the kernel's 'star' board, 121 holes) and which of its
 * holes the site's diamond is. Both boards use the same cube coordinates
 * centred on the middle hole, so a diamond hole is the star hole at the same
 * (q, r): the diamond is 49 of the star's holes at the same spacing, not a
 * resized copy (chinese-checkers-rules-article.test.ts holds this). */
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

/** The star drawn equilateral, as the classic board is, with the diamond's
 * holes picked out on a plate of their own. The page board's colours. */
export const CC_STAR_SVG = () => {
  const S = CHINESE_CHECKERS_SPACING;
  const ROW = (S * Math.sqrt(3)) / 2;
  const INK = 'var(--xq-live-ink, #5a3a14)';
  const BOARD = 'var(--xq-live-board-bg, #f5dca8)';
  const mix = (percent: number, base: string) => `color-mix(in srgb, ${INK} ${percent}%, ${base})`;
  const DIM = mix(9, BOARD);
  const r2 = (value: number) => Math.round(value * 100) / 100 || 0;
  const at = (q: number, r: number) => ({ x: r2((q + r / 2) * S), y: r2(-r * ROW) });
  const pts = (corners: readonly (readonly [number, number])[]) =>
    corners
      .map(([q, r]) => at(q, r))
      .map(({ x, y }) => `${x},${y}`)
      .join(' ');
  const { star, diamond } = ccRulesStarHoles();
  // The two triangles whose union is the star, through their tip holes, and
  // the diamond through its four corner holes; each plate is a wide
  // round-joined stroke, an ink pass under a fill pass for a hairline edge.
  const triangles = [
    pts([
      [4, 4],
      [4, -8],
      [-8, 4],
    ]),
    pts([
      [-4, -4],
      [-4, 8],
      [8, -4],
    ]),
  ];
  const ours = star.filter((hole) => diamond.has(hole.id));
  const corner = (key: (hole: ChineseCheckersHole) => number) =>
    ours.reduce((best, hole) => (key(hole) > key(best) ? hole : best));
  const diamondCorners = pts(
    [
      corner((h) => h.r),
      corner((h) => h.q - h.s),
      corner((h) => -h.r),
      corner((h) => h.s - h.q),
    ].map((hole) => [hole.q, hole.r] as const),
  );
  const plate = 0.75 * S * 2;
  const field = 0.45 * S * 2;
  const halfX = 6 * S + plate / 2 + 2;
  const halfY = 8 * ROW + plate / 2 + 2;
  const label =
    'The classic six-pointed star board of 121 holes, with the 49-hole diamond this site plays on marked in the middle';
  const out = [
    `<svg style="width:min(100%,420px);margin:0 auto" class="cc-star" viewBox="${r2(-halfX)} ${r2(-halfY)} ${r2(2 * halfX)} ${r2(2 * halfY)}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${label}">`,
    `<title>${label}</title>`,
    '<g class="cc-star-plate" stroke-linejoin="round" aria-hidden="true">',
    ...triangles.map(
      (points) =>
        `<polygon points="${points}" style="fill:${INK};stroke:${INK}" stroke-width="${plate + 2.4}"/>`,
    ),
    ...triangles.map(
      (points) =>
        `<polygon points="${points}" style="fill:${DIM};stroke:${DIM}" stroke-width="${plate}"/>`,
    ),
    '</g>',
    '<g class="cc-star-diamond" stroke-linejoin="round" aria-hidden="true">',
    `<polygon points="${diamondCorners}" style="fill:${INK};stroke:${INK}" stroke-width="${field + 3}"/>`,
    `<polygon points="${diamondCorners}" style="fill:${BOARD};stroke:${BOARD}" stroke-width="${field}"/>`,
    '</g>',
    '<g class="cc-star-holes" aria-hidden="true">',
  ];
  for (const hole of star) {
    const { x, y } = at(hole.q, hole.r);
    const inside = diamond.has(hole.id);
    const base = inside ? BOARD : DIM;
    out.push(
      `<circle class="cc-star-hole${inside ? ' cc-star-hole--diamond' : ''}" cx="${x}" cy="${y}" r="${inside ? 0.14 * S : 0.12 * S}" style="fill:${base};stroke:${mix(inside ? 60 : 30, base)}" stroke-width="${inside ? 1.3 : 1}"/>`,
    );
  }
  out.push('</g></svg>');
  return out.join('');
};
