import { renderChineseCheckersBoardSvg } from '@mistboard/board-render';
import {
  applyChineseCheckersMove,
  CHINESE_CHECKERS_DEFAULT_RULES,
  CHINESE_CHECKERS_HOLE_COUNT,
  type ChineseCheckersSide,
  type ChineseCheckersState,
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
  if (id === null) throw new Error(`Chinese checkers rules diagram: no hole ${name}`);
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
  if (!parsed.ok) throw new Error(`Chinese checkers rules diagram: ${parsed.error}`);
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
      `Chinese checkers rules diagram: ${from}-${to} is ${played.ok ? 'pathless' : played.reason}`,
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
  return ccRulesPosition([...without(RED_HOME, ['i5']), 'i9'], BLUE_HOME);
}

/** Red's i9 next to a Blue piece at j9 and its own piece at k10. */
export function ccRulesHopPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(RED_HOME, ['i5', 'j5']), 'i9', 'k10'],
    [...without(BLUE_HOME, ['i13']), 'j9'],
  );
}

/** One hop: i9 over j9 to k9. */
export function ccRulesSingleHop(): CcRulesMove {
  return ccRulesPlay(ccRulesHopPosition(), 'i9', 'k9');
}

/** A chain: i9 over j9 to k9, over k10 to k11, over j11 to i11. */
export function ccRulesChainPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(RED_HOME, ['i5', 'j5']), 'i9', 'k10'],
    [...without(BLUE_HOME, ['i13', 'h13']), 'j9', 'j11'],
  );
}

export function ccRulesChainHop(): CcRulesMove {
  return ccRulesPlay(ccRulesChainPosition(), 'i9', 'i11');
}

/** The holes a hop chain can stop on before its last hop. */
export const CC_RULES_CHAIN_STOPS = ['k9', 'k11'] as const;

/** Red one step from filling its target; two holes of Blue's target still empty. */
export function ccRulesFinishPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(BLUE_HOME, ['i13']), 'i12'],
    [...without(RED_HOME, ['i5', 'm5']), 'j7', 'k7'],
  );
}

export function ccRulesFinish(): CcRulesMove {
  return ccRulesPlay(ccRulesFinishPosition(), 'i12', 'i13');
}

/** A Blue piece left in Red's target at g14; Red fills every other hole. */
export function ccRulesBlockerPosition(): ChineseCheckersState {
  return ccRulesPosition(
    [...without(BLUE_HOME, ['i13', 'g14']), 'i12', 'i9'],
    [...without(RED_HOME, ['i5', 'm5', 'l5']), 'g14', 'j7', 'k7'],
  );
}

export function ccRulesBlocker(): CcRulesMove {
  return ccRulesPlay(ccRulesBlockerPosition(), 'i12', 'i13');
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
    'Chinese checkers board: the starting position, Red at the bottom and Blue at the top',
  );

export const CC_STEP_SVG = () => {
  const state = ccRulesStepPosition();
  const from = ccRulesHole('i9');
  return figure(state, 'Chinese checkers board: a Red piece and the six holes it can step to', {
    selected: from,
    destinations: getChineseCheckersDestinations(state, from),
  });
};

export const CC_HOP_SVG = () => {
  const hop = ccRulesSingleHop();
  return figure(hop.after, 'Chinese checkers board: Red has hopped over a Blue piece', {
    lastMovePath: hop.path,
  });
};

export const CC_CHAIN_SVG = () => {
  const chain = ccRulesChainHop();
  return figure(
    chain.after,
    'Chinese checkers board: a Red piece has made three hops in one move',
    {
      lastMovePath: chain.path,
    },
  );
};

export const CC_FINISH_SVG = () => {
  const finish = ccRulesFinish();
  return figure(finish.after, 'Chinese checkers board: Red has filled its target and won', {
    lastMovePath: finish.path,
  });
};

export const CC_BLOCKER_SVG = () => {
  const blocker = ccRulesBlocker();
  return figure(
    blocker.after,
    'Chinese checkers board: a Blue piece sits in Red’s target and Red has won anyway',
    { lastMovePath: blocker.path },
  );
};
