import { formatGoPoint, GO_ROOM_SIZE, parseGoPoint } from '@mistboard/game';
import type { GameSpecId } from '@mistboard/game/game-specs';
import { playPageForGameSpec } from '@mistboard/game/play-pages';
import type { TreeBoardFactoryOptions } from '../review/tree-review.js';
import type { PlayOpening } from './opening-frame.js';
import { loadPlayOpening } from './play-assets.js';

// The board a visitor makes a first move on before there is a game: the Play
// Brian window (play-host-dialog.ts). It draws the play page's opening
// (openings/<game>.json), which is the first seat's own view, so a face-down
// piece is face down here because nothing in the page knows what it is. The
// move picked is the message the room takes; it is sent once the game exists,
// and only the server's answer turns a piece over.

/** A first move, as the room's `move` message. */
export type FirstMove = { type: 'move' } & Record<string, unknown>;

export type FirstMoveBoard = {
  /** Take the move back and ask for another. */
  reset(): void;
  dispose(): void;
};

type View = PlayOpening['state'];
type BoardFactoryOptions = Omit<
  TreeBoardFactoryOptions<Record<string, unknown>, View, string>,
  'onDrawShape'
>;
type Drawn = { render(view: View, perspective: string): void };
type BoardKind = {
  /** The class that sizes and styles this game's board. */
  className: string;
  create(opts: BoardFactoryOptions, opening: PlayOpening): Promise<Drawn>;
  /** The board's own move in the room's words, where they differ. */
  wire?(move: Record<string, unknown>): Record<string, unknown>;
  /** The opening view in the shape this board draws, where it differs. */
  view?(view: View): View;
};

// Each board types its own view and move; the opening file was captured from
// that game's room, so the cast is the same trust the play page has in it.
// biome-ignore lint/suspicious/noExplicitAny: one table over thirteen boards
type AnyFactory = (opts: any) => any;
const board =
  (load: () => Promise<AnyFactory>): BoardKind['create'] =>
  async (opts) =>
    (await load())(opts) as Drawn;

const XIANGQI_BOARD = 'xiangqi-live-board';

/** The games that open on the same position every time. Gomoku and Fanfanqi
 *  deal part of theirs, so no move can be made before the server has. */
const BOARDS: Partial<Record<GameSpecId, BoardKind>> = {
  xiangqi: {
    className: XIANGQI_BOARD,
    create: board(async () => {
      const [module] = await Promise.all([
        import('../xiangqi-board.js'),
        import('../live-xiangqi.css'),
      ]);
      return module.createXiangqiInteractiveBoard;
    }),
  },
  jieqi: {
    className: 'jieqi-live-board',
    create: board(async () => {
      const [module, render] = await Promise.all([
        import('../jieqi-board.js'),
        import('../live-jieqi-render.js'),
        import('../live-xiangqi.css'),
      ]);
      render.installJieqiBoardStyles();
      return module.createJieqiInteractiveBoard;
    }),
  },
  'dark-xiangqi': {
    className: XIANGQI_BOARD,
    create: board(async () => {
      const [module] = await Promise.all([
        import('../dark-xiangqi-tree-board.js'),
        import('../live-xiangqi.css'),
      ]);
      return (opts) => module.createDarkXiangqiInteractiveBoard({ ...opts, fog: true });
    }),
  },
  'duck-xiangqi': {
    className: 'duck-xiangqi-live-board',
    create: board(
      async () =>
        (await import('../review/duck-xiangqi-review.js')).createDuckXiangqiInteractiveBoard,
    ),
  },
  'crazyhouse-xiangqi': {
    className: XIANGQI_BOARD,
    create: async (opts) => {
      const [game, module] = await Promise.all([
        import('@mistboard/game'),
        import('../review/crazyhouse-xiangqi-review.js'),
      ]);
      const input = module.createCrazyhouseXiangqiDropInput();
      const inner = input.createBoard(
        opts as unknown as Parameters<typeof input.createBoard>[0],
      ) as unknown as Drawn;
      // The advisors and elephants start in hand and may be dropped at once, so
      // the player's hand belongs under the board.
      const top = document.createElement('div');
      const bottom = document.createElement('div');
      top.hidden = true;
      bottom.className = 'first-move-hand';
      opts.board.after(bottom);
      const paintHands = input.material({ top, bottom });
      const start = game.createInitialCrazyhouseXiangqiState('first-move');
      const { status, hands } = start;
      return {
        render(view, perspective) {
          inner.render(view, perspective);
          const playing = (view.status as { turn?: string }).turn === perspective;
          paintHands(
            {
              ...start,
              hands: (view.hands ?? hands) as typeof hands,
              status: playing ? status : { type: 'playing', turn: 'black' },
            },
            start,
            false,
          );
        },
      };
    },
  },
  jungle: {
    className: 'jungle-live-board',
    create: board(async () => {
      const [module] = await Promise.all([
        import('../jungle-board.js'),
        import('../live-xiangqi.css'),
      ]);
      return module.createJungleInteractiveBoard;
    }),
  },
  'jungle-flip': {
    className: 'jungle-flip-live-board',
    create: board(async () => {
      const [module] = await Promise.all([
        import('../jungle-flip-board.js'),
        import('../live-xiangqi.css'),
      ]);
      return module.createJungleFlipInteractiveBoard;
    }),
  },
  banqi: {
    className: 'banqi-live-board',
    create: board(async () => {
      const [module, render] = await Promise.all([
        import('../banqi-board.js'),
        import('../live-banqi-render.js'),
      ]);
      render.installBanqiBoardStyles();
      return module.createBanqiInteractiveBoard;
    }),
  },
  'three-kingdoms-banqi': {
    className: 'tk-banqi-live-board',
    create: board(async () => {
      const [module, render] = await Promise.all([
        import('../three-kingdoms-banqi-board.js'),
        import('../live-banqi-render.js'),
        import('../three-kingdoms-banqi-board.css'),
      ]);
      render.installBanqiBoardStyles();
      return module.createThreeKingdomsBanqiInteractiveBoard;
    }),
  },
  go: {
    className: 'go-live-board',
    create: board(async () => {
      const [module] = await Promise.all([
        import('../review/go-review-board.js'),
        import('../go-live.css'),
      ]);
      return module.createGoReviewBoard;
    }),
    view: (view) =>
      ({
        ...view,
        state: view.game,
        legalPoints: view.legalPoints ?? [],
        lastMove: view.lastMove ?? null,
        scoring: null,
      }) as unknown as View,
    wire: (move) => ({ to: formatGoPoint(Number(move.point), GO_ROOM_SIZE) }),
  },
  'chinese-checkers': {
    className: 'cc-live-board',
    create: board(async () => {
      const [module] = await Promise.all([
        import('../review/chinese-checkers-review-board.js'),
        import('../live-chinese-checkers.css'),
      ]);
      return module.createChineseCheckersReviewBoard;
    }),
  },
};

/** Whether a first move can be made in this game before the game exists. */
export function firstMoveBoardOffered(gameSpecId: string): boolean {
  return (
    playPageForGameSpec(gameSpecId)?.start === 'board' && BOARDS[gameSpecId as GameSpecId] != null
  );
}

/** The opening with the picked move on it: the mover's piece on its new place,
 *  still face down if it was, and nothing else known. A flip is only marked. */
export function viewAfterFirstMove(view: View, move: FirstMove): View {
  const wasTurn = (view.status as { turn?: string } | undefined)?.turn;
  const next: Record<string, unknown> & { id: string } = {
    ...view,
    // Nobody's turn here: the board takes no second move.
    status: { type: 'playing', turn: null },
    legalMoves: [],
  };
  if ('legalPieceMoves' in view) next.legalPieceMoves = [];
  const from = move.from as string | number | undefined;
  const to = move.to as string | number;
  if ('game' in view) {
    const game = view.game as { board: unknown[] };
    const point = parseGoPoint(String(to), GO_ROOM_SIZE);
    if (point === null) return next;
    const stones = [...game.board];
    stones[point] = wasTurn;
    next.game = { ...game, board: stones };
    next.legalPoints = [];
    next.lastMove = point;
    return next;
  }
  const cells: Record<string | number, unknown> = Array.isArray(view.board)
    ? ([...view.board] as unknown as Record<number, unknown>)
    : { ...(view.board as Record<string, unknown>) };
  if (typeof move.drop === 'string') {
    cells[to] = { role: move.drop, color: wasTurn };
    const hands = view.hands as Record<string, Record<string, number>> | undefined;
    if (hands && wasTurn) {
      const hand = { ...hands[wasTurn] };
      hand[move.drop] = Math.max(0, (hand[move.drop] ?? 0) - 1);
      next.hands = { ...hands, [wasTurn]: hand };
    }
    next.board = cells;
    next.lastMove = { drop: move.drop, to };
    return next;
  }
  if (from !== undefined && from !== to) {
    cells[to] = cells[from];
    if (Array.isArray(cells)) cells[from] = null;
    else delete cells[from];
  }
  next.board = cells;
  if (move.duckTo) next.duck = move.duckTo;
  // Chinese checkers draws the path of the last move, not its two ends.
  next.lastMove = Array.isArray(cells) ? { from, to, path: [from, to] } : { from, to };
  return next;
}

/**
 * Draw the board in `host` and hand over the first move picked on it. With
 * `played` it opens on that move already made (a page that came back from
 * signing in). Null when this game has no board to move on yet.
 */
export async function mountFirstMoveBoard(options: {
  host: HTMLElement;
  gameSpecId: string;
  onMove(move: FirstMove): void;
  played?: FirstMove | null;
}): Promise<FirstMoveBoard | null> {
  const { host, gameSpecId, onMove } = options;
  const page = playPageForGameSpec(gameSpecId);
  const kind = BOARDS[gameSpecId as GameSpecId];
  if (!page || !kind || !firstMoveBoardOffered(gameSpecId)) return null;
  const opening = await loadPlayOpening(page);
  let played: FirstMove | null = options.played ?? null;
  const controller = new AbortController();
  const el = document.createElement('div');
  el.className = kind.className;
  el.dataset.gameSpec = gameSpecId;
  host.replaceChildren(el);
  const shape = kind.view ?? ((view: View) => view);
  const view = (): View =>
    shape(played ? viewAfterFirstMove(opening.state, played) : opening.state);
  const drawn = await kind.create(
    {
      board: el,
      getInteractionView: view,
      getPerspective: () => opening.seat,
      seatFor: () => (played ? null : opening.seat),
      enabled: () => played === null && !controller.signal.aborted,
      onMove: (move) => {
        if (played || controller.signal.aborted) return;
        played = { type: 'move', ...(kind.wire?.(move) ?? move) };
        drawn.render(view(), opening.seat);
        onMove(played);
      },
      signal: controller.signal,
    },
    opening,
  );
  drawn.render(view(), opening.seat);
  return {
    reset() {
      played = null;
      drawn.render(view(), opening.seat);
    },
    dispose() {
      controller.abort();
      host.replaceChildren();
    },
  };
}
