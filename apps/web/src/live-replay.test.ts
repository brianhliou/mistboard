import {
  type GameEvent,
  type PlayerView,
  replayGameEvents,
  type Square,
  variantForId,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureFogView,
  getFogViewHistory,
  handleReplayButtonClick,
  replayMetaLabel,
  resetReplayState,
} from './live-replay.js';
import { playSound } from './live-sound.js';
import { liveState } from './live-state.js';
import { currentView } from './live-view.js';
import { allSquares } from './web-utils.js';

vi.mock('./live-sound.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./live-sound.js')>();
  return { ...actual, playSound: vi.fn() };
});

const roomId = 'fog-terminal-forfeit';

const roomCreated: GameEvent = {
  type: 'room-created',
  at: 1,
  roomId,
  variant: 'dark-chess',
};

const whiteFirstMove: GameEvent = {
  type: 'move-played',
  at: 2,
  roomId,
  color: 'white',
  move: { from: 'e2', to: 'e4' },
};

const whiteSecondMove: GameEvent = {
  type: 'move-played',
  at: 4,
  roomId,
  color: 'white',
  move: { from: 'e4', to: 'd5' },
  capturedRole: 'pawn',
};

const blackForfeit: GameEvent = {
  type: 'seat-forfeited',
  at: 5,
  roomId,
  color: 'black',
};

const whiteKingCapture: GameEvent = {
  type: 'move-played',
  at: 6,
  roomId,
  color: 'white',
  move: { from: 'e6', to: 'e7' },
  capturedRole: 'king',
};

afterEach(() => {
  vi.clearAllMocks();
  resetReplayState();
  liveState.events = [];
  liveState.roomMode = 'pvp';
  liveState.seat = 'spectator';
  liveState.state = null;
});

describe('live fog replay', () => {
  it('does not count terminal non-move snapshots as plies', () => {
    resetReplayState();
    liveState.roomMode = 'pve';
    liveState.seat = 'white';

    capture(makeView(), [roomCreated]);
    capture(
      makeView({
        board: {
          e1: { color: 'white', role: 'king' },
          e4: { color: 'white', role: 'pawn' },
        },
        lastMove: { from: 'e2', to: 'e4' },
        status: { type: 'playing', turn: 'black' },
        visibleSquares: ['e1', 'e4'],
      }),
      [roomCreated, whiteFirstMove],
    );
    capture(
      makeView({
        board: {
          d5: { color: 'black', role: 'pawn' },
          e1: { color: 'white', role: 'king' },
          e4: { color: 'white', role: 'pawn' },
        },
        moveNumber: 2,
        status: { type: 'playing', turn: 'white' },
        visibleSquares: ['d5', 'e1', 'e4'],
      }),
      [roomCreated, whiteFirstMove],
    );
    const afterLastMove = makeView({
      board: {
        d5: { color: 'white', role: 'pawn' },
        e1: { color: 'white', role: 'king' },
      },
      lastMove: { from: 'e4', to: 'd5' },
      moveNumber: 2,
      status: { type: 'playing', turn: 'black' },
      visibleSquares: ['d5', 'e1'],
    });
    capture(afterLastMove, [roomCreated, whiteFirstMove, whiteSecondMove]);
    capture(
      {
        ...afterLastMove,
        status: { type: 'finished', winner: 'white', reason: 'abandonment' },
      },
      [roomCreated, whiteFirstMove, whiteSecondMove, blackForfeit],
    );

    expect(replayMetaLabel()).toBe('Live · ply 3 of 3');

    handleReplayButtonClick('prev');

    expect(replayMetaLabel()).toBe('Replay · ply 2 of 3');
  });

  it('uses the seat-scoped server live view after a finished fog game', () => {
    resetReplayState();
    liveState.roomMode = 'pve';
    liveState.seat = 'white';
    liveState.events = [roomCreated, whiteFirstMove, whiteSecondMove, blackForfeit];
    liveState.state = makeView({
      board: {
        d5: { color: 'white', role: 'pawn' },
        e1: { color: 'white', role: 'king' },
      },
      lastMove: { from: 'e4', to: 'd5' },
      moveNumber: 2,
      status: { type: 'finished', winner: 'white', reason: 'abandonment' },
      visibleSquares: ['d5', 'e1'],
    });

    const view = currentView();

    expect(view).toBe(liveState.state);
    expect(view?.board.d5).toEqual({ color: 'white', role: 'pawn' });
    expect(view?.board.e4).toBeUndefined();
    expect(view?.board.h8).toBeUndefined();
  });

  it.each(['white', 'black'] as const)(
    'replays an opponent capture for %s from only the masked history',
    (seat) => {
      liveState.seat = seat;
      liveState.solo = false;
      const opponent = seat === 'white' ? 'black' : 'white';
      // The opponent event and its piece identity are absent from this seat's log.
      const events = [roomCreated];
      capture(
        makeView({
          perspective: seat,
          moveNumber: 3,
          lastMove: { from: 'e2', to: 'e4' },
          board: { e1: { color: seat, role: 'king' }, e4: { color: seat, role: 'pawn' } },
          visibleSquares: ['e1', 'e4'],
          status: { type: 'playing', turn: opponent },
        }),
        events,
      );
      capture(
        makeView({
          perspective: seat,
          moveNumber: 4,
          board: { e1: { color: seat, role: 'king' } },
          visibleSquares: ['e1'],
          status: { type: 'playing', turn: seat },
        }),
        events,
      );
      const serialized = JSON.stringify({
        events: liveState.events,
        history: [...getFogViewHistory()],
      });

      handleReplayButtonClick('first');
      expect(playSound).not.toHaveBeenCalled();
      handleReplayButtonClick('next');
      expect(vi.mocked(playSound).mock.calls).toEqual([['capture']]);
      expect(JSON.stringify({ events: liveState.events, history: [...getFogViewHistory()] })).toBe(
        serialized,
      );
      expect(serialized).not.toMatch(/capturedRole|queen|rook|bishop|knight/);
    },
  );

  it('replays a quiet hidden opponent move without a capture cue', () => {
    liveState.seat = 'white';
    liveState.solo = false;
    capture(
      makeView({
        moveNumber: 3,
        lastMove: { from: 'e2', to: 'e4' },
        status: { type: 'playing', turn: 'black' },
      }),
      [roomCreated],
    );
    capture(makeView({ moveNumber: 4 }), [roomCreated]);
    handleReplayButtonClick('first');
    handleReplayButtonClick('next');
    expect(vi.mocked(playSound).mock.calls).toEqual([['move']]);
  });

  it('replays the king-capture sound for a visible winning capture', () => {
    resetReplayState();
    liveState.roomMode = 'pvp';
    liveState.seat = 'white';

    capture(
      makeView({
        board: {
          e1: { color: 'white', role: 'king' },
          e6: { color: 'white', role: 'queen' },
          e7: { color: 'black', role: 'king' },
        },
        visibleSquares: ['e1', 'e6', 'e7'],
      }),
      [roomCreated],
    );
    capture(
      makeView({
        board: {
          e1: { color: 'white', role: 'king' },
          e7: { color: 'white', role: 'queen' },
        },
        lastMove: whiteKingCapture.move,
        status: { type: 'finished', winner: 'white', reason: 'king-captured' },
        visibleSquares: ['e1', 'e7'],
      }),
      [roomCreated, whiteKingCapture],
    );

    handleReplayButtonClick('first');
    vi.mocked(playSound).mockClear();
    handleReplayButtonClick('next');

    expect(playSound).toHaveBeenCalledTimes(1);
    expect(playSound).toHaveBeenCalledWith('king-capture');
  });
});

// #1369: a finished Fog Chess room steps through the full game, as /game/:id does.
describe('finished fog chess room replay', () => {
  const play = (at: number, color: 'white' | 'black', from: Square, to: Square): GameEvent => ({
    type: 'move-played',
    at,
    roomId,
    color,
    move: { from, to },
  });
  const fullLog: GameEvent[] = [
    roomCreated,
    play(2, 'white', 'e2', 'e4'),
    play(3, 'black', 'd7', 'd5'),
    play(4, 'white', 'g1', 'f3'),
    play(5, 'black', 'b8', 'c6'),
  ];
  // White's own log: the server drops black's moves while the game is live.
  const whiteLog = (plies: number): GameEvent[] =>
    fullLog
      .slice(0, plies + 1)
      .filter((event) => event.type !== 'move-played' || event.color === 'white');
  const whiteViewAt = (plies: number): PlayerView =>
    variantForId('dark-chess').getPlayerView(
      replayGameEvents(fullLog.slice(0, plies + 1)).state,
      'white',
    );

  // White plays live, one server frame per ply, each its fogged view.
  function playLive(plies: number): void {
    liveState.roomMode = 'pvp';
    liveState.seat = 'white';
    liveState.solo = false;
    for (let ply = 0; ply <= plies; ply += 1) capture(whiteViewAt(ply), whiteLog(ply));
  }

  // The game-end snapshot: the whole log and the whole board (server roomViewPolicy).
  function finish(): void {
    const finalLog: GameEvent[] = [
      ...fullLog,
      { type: 'seat-resigned', at: 6, roomId, color: 'black' },
    ];
    const final = replayGameEvents(finalLog).state;
    capture(
      {
        id: final.id,
        variant: final.variant,
        board: final.board,
        visibleSquares: allSquares,
        legalMoves: [],
        status: final.status,
        perspective: 'white',
        moveNumber: final.moveNumber,
        ...(final.lastMove ? { lastMove: final.lastMove } : {}),
      },
      finalLog,
    );
  }

  it('shows a mid-game ply with the pieces the seat could not see', () => {
    playLive(4);
    // Under fog, white cannot see black's g8 knight after 1.e4 d5.
    expect(whiteViewAt(2).board.g8).toBeUndefined();
    finish();
    expect(liveState.state?.status.type).toBe('finished');

    handleReplayButtonClick('first');
    handleReplayButtonClick('next');
    handleReplayButtonClick('next');

    const view = currentView();
    expect(view?.lastMove).toEqual({ from: 'd7', to: 'd5' });
    expect(view?.board.d5).toEqual({ color: 'black', role: 'pawn' });
    expect(view?.board.g8).toEqual({ color: 'black', role: 'knight' });
    expect(view?.board.b8).toEqual({ color: 'black', role: 'knight' });
    expect(view?.visibleSquares).toHaveLength(64);
  });

  it('keeps a live game on the seat’s fogged views', () => {
    playLive(4);
    expect(liveState.state?.status.type).toBe('playing');

    handleReplayButtonClick('first');
    handleReplayButtonClick('next');
    handleReplayButtonClick('next');

    const view = currentView();
    expect(replayMetaLabel()).toBe('Replay · ply 2 of 4');
    expect(view).toBe(getFogViewHistory().get(2));
    expect(view?.board.g8).toBeUndefined();
    expect(view?.board.b8).toBeUndefined();
    expect(view?.visibleSquares.length).toBeLessThan(64);

    handleReplayButtonClick('latest');
    expect(currentView()).toBe(liveState.state);
    expect(currentView()?.board.b8).toBeUndefined();
  });
});

function capture(view: PlayerView, events: GameEvent[]): void {
  liveState.state = view;
  liveState.events = events;
  captureFogView();
}

function makeView(overrides: Partial<PlayerView> = {}): PlayerView {
  return {
    id: roomId,
    variant: 'dark-chess',
    board: {
      e1: { color: 'white', role: 'king' },
      e2: { color: 'white', role: 'pawn' },
    },
    visibleSquares: ['e1', 'e2'],
    legalMoves: [],
    status: { type: 'playing', turn: 'white' },
    perspective: 'white',
    moveNumber: 1,
    ...overrides,
  };
}
