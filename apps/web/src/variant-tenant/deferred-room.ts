import type {
  TenantSocketClient,
  TenantSocketClientOptions,
  TenantSocketFrame,
} from './socket-client.js';

// The live room of a play page (/play/<game>). The page shows the opening
// position with no server room behind it, so a visitor who only looks (or a
// crawler) makes no game. The first touch of the board opens the real room;
// a move played before the room answers waits here and goes out behind its
// first hello. From that hello on this is the ordinary socket client.

/** The id the opening position carries until a server room replaces it. */
export const OPENING_VIEW_ID = 'play-page';

export type PageRoomStatus = 'playing' | 'finished' | 'aborted';

/** What a play page hands `bootstrap` in place of the room in the URL. */
export type TenantPageRoom = {
  /** Mount here: the page owns the nav, the heading and everything below. */
  root: HTMLDivElement;
  /** A room this page already opened (a reload of ?room=…), or null. */
  room: string | null;
  /** The opening position as the hello the server would send; for a game dealt
   *  at random, the board before the deal. */
  opening: TenantSocketFrame;
  /** Create the room on the server and resolve to its id. */
  openRoom(): Promise<string>;
  /** The client is up: the page keeps the handle for its own controls. */
  onReady?(handle: PageRoomHandle): void;
  /** The room is live: its first hello has landed. */
  onRoomOpen?(roomId: string): void;
  onOpenFailed?(error: unknown): void;
  /** The game's status, and how many moves this seat has made, on each change. */
  onStatus?(status: PageRoomStatus, ownMoves: number): void;
};

export type PageRoomHandle = {
  /** Open the room now, without waiting for a touch (the bot plays first). */
  open(): void;
  /** Show another opening (level or pace changed). Ignored once opening. */
  setOpening(frame: TenantSocketFrame): void;
  /** Whether a room is open or on its way. */
  started(): boolean;
  /** Drop a room nobody has played in, so it does not linger as a game in progress. */
  abandonUntouched(): void;
};

export type DeferredSocketClient = TenantSocketClient & {
  open(): void;
  setOpening(frame: TenantSocketFrame): void;
  started(): boolean;
};

export type DeferredSocketHooks = {
  /** Called with the room's id just before its first hello is applied. */
  onRoomOpen(roomId: string): void;
  /** The room could not be opened: the opening position is back. */
  onOpenFailed(error: unknown): void;
};

function isMove(payload: unknown): boolean {
  return (payload as { type?: unknown } | null)?.type === 'move';
}

export function createDeferredSocketClient(
  options: TenantSocketClientOptions,
  page: Pick<TenantPageRoom, 'opening' | 'openRoom'>,
  dial: (options: TenantSocketClientOptions) => TenantSocketClient,
  hooks: DeferredSocketHooks,
): DeferredSocketClient {
  let opening = page.opening;
  let phase: 'waiting' | 'opening' | 'open' = 'waiting';
  let real: TenantSocketClient | null = null;
  // Whether the room's first hello has landed; until then the board shown is
  // still the opening position and moves queue.
  let live = false;
  let queuedMove: unknown = null;
  let closed = false;

  function showOpening(): void {
    options.applyHello(opening);
    options.render();
  }

  async function open(): Promise<void> {
    if (phase !== 'waiting' || closed) return;
    phase = 'opening';
    let room: string;
    try {
      room = await page.openRoom();
    } catch (error) {
      if (closed) return;
      phase = 'waiting';
      queuedMove = null;
      hooks.onOpenFailed(error);
      showOpening();
      return;
    }
    if (closed) return;
    phase = 'open';
    const socket = dial({
      ...options,
      room,
      applyHello(frame) {
        const first = !live;
        if (first) {
          live = true;
          hooks.onRoomOpen(room);
        }
        options.applyHello(frame);
        if (!first || queuedMove === null) return;
        const move = queuedMove;
        queuedMove = null;
        socket.send(move);
      },
    });
    real = socket;
    socket.connect();
    socket.startPing();
  }

  // Before the first hello a socket that is merely dialing reads connected: the
  // board is playable. One that has failed and is retrying says so.
  const showsReal = (): boolean =>
    real !== null && (live || real.reconnectAttempt() > 0 || real.connection() === 'rejected');

  return {
    connect() {
      if (real) real.connect();
      else showOpening();
    },
    close() {
      closed = true;
      real?.close();
    },
    reconnectNow: () => real?.reconnectNow(),
    reclaim: () => real?.reclaim(),
    send(payload) {
      if (live && real) return real.send(payload);
      // Only a move opens a game; everything else (resign, chat, a draw offer)
      // has no room to go to.
      if (!isMove(payload) || queuedMove !== null) return false;
      queuedMove = payload;
      void open();
      return true;
    },
    startPing() {},
    connection: () => (showsReal() && real ? real.connection() : 'connected'),
    noticeTier: () => (showsReal() && real ? real.noticeTier() : 'none'),
    closeReason: () => real?.closeReason() ?? '',
    seatRefusal: () => real?.seatRefusal?.() ?? '',
    clientId: () => real?.clientId() ?? '',
    latencyMs: () => real?.latencyMs() ?? null,
    reconnectAttempt: () => real?.reconnectAttempt() ?? 0,
    open: () => void open(),
    setOpening(frame) {
      if (phase !== 'waiting') return;
      opening = frame;
      showOpening();
    },
    started: () => phase !== 'waiting',
  };
}
