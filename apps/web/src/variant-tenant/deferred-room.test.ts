import { describe, expect, it, vi } from 'vitest';
import { createDeferredSocketClient, type TenantPageRoom } from './deferred-room.js';
import type {
  TenantSocketClient,
  TenantSocketClientOptions,
  TenantSocketFrame,
} from './socket-client.js';

const frame = (name: string) => ({ type: 'hello', name }) as unknown as TenantSocketFrame;
const move = { type: 'move', from: 'a4', to: 'a5' };

function setup(openRoom: TenantPageRoom['openRoom'] = async () => 'room-1') {
  const shown: unknown[] = [];
  const sent: unknown[] = [];
  const hooks = { onRoomOpen: vi.fn(), onOpenFailed: vi.fn() };
  let dialled: TenantSocketClientOptions | null = null;
  let connection: ReturnType<TenantSocketClient['connection']> = 'connecting';
  let retries = 0;
  const opener = vi.fn(openRoom);
  const real = {
    connect: vi.fn(),
    close: vi.fn(),
    startPing: vi.fn(),
    send: (payload: unknown) => {
      sent.push(payload);
      return true;
    },
    connection: () => connection,
    noticeTier: () => 'lost',
    reconnectAttempt: () => retries,
  } as unknown as TenantSocketClient;
  const client = createDeferredSocketClient(
    {
      room: 'play-page',
      applyHello: (hello: unknown) => shown.push(hello),
      render: () => {},
    } as unknown as TenantSocketClientOptions,
    { opening: frame('opening'), openRoom: opener },
    (options) => {
      dialled = options;
      return real;
    },
    hooks,
  );
  return {
    client,
    shown,
    sent,
    hooks,
    opener,
    real,
    dialled: () => dialled,
    hello: (name = 'live') => dialled!.applyHello(frame(name)),
    drop: () => {
      connection = 'reconnecting' as typeof connection;
      retries = 1;
    },
  };
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('the room of a play page', () => {
  it('shows the opening and makes no room until the board is touched', () => {
    const { client, shown, opener } = setup();
    client.connect();
    expect(shown).toEqual([frame('opening')]);
    expect(client.connection()).toBe('connected');
    expect(client.started()).toBe(false);
    expect(opener).not.toHaveBeenCalled();
  });

  it('holds the first move until the room answers, then sends it once', async () => {
    const { client, sent, hello, hooks, opener, dialled } = setup();
    client.connect();
    expect(client.send(move)).toBe(true);
    // A second move, before the first is on the server, is refused.
    expect(client.send({ ...move, to: 'a6' })).toBe(false);
    await settled();
    expect(opener).toHaveBeenCalledTimes(1);
    expect(dialled()?.room).toBe('room-1');
    expect(sent).toEqual([]);
    expect(hooks.onRoomOpen).not.toHaveBeenCalled();
    hello();
    expect(hooks.onRoomOpen).toHaveBeenCalledWith('room-1');
    expect(sent).toEqual([move]);
    // A reconnect says hello again: the move must not be played twice.
    hello();
    expect(sent).toEqual([move]);
    expect(hooks.onRoomOpen).toHaveBeenCalledTimes(1);
  });

  it('opens a game for a move and for nothing else', async () => {
    const { client, opener } = setup();
    client.connect();
    for (const type of ['resign', 'draw-offer', 'chat', 'abort']) {
      expect(client.send({ type }), type).toBe(false);
    }
    await settled();
    expect(opener).not.toHaveBeenCalled();
  });

  it('puts the opening back and forgets the move when the room cannot open', async () => {
    let fail = true;
    const { client, shown, sent, hooks, hello } = setup(async () => {
      if (fail) throw new Error('engine_busy');
      return 'room-2';
    });
    client.connect();
    client.send(move);
    await settled();
    expect(hooks.onOpenFailed).toHaveBeenCalledTimes(1);
    expect(client.started()).toBe(false);
    expect(shown).toEqual([frame('opening'), frame('opening')]);
    // The next try is a clean one.
    fail = false;
    client.open();
    await settled();
    hello();
    expect(sent).toEqual([]);
  });

  it('takes another opening only while nothing has started', async () => {
    const { client, shown } = setup();
    client.connect();
    client.setOpening(frame('level 5'));
    expect(shown.at(-1)).toEqual(frame('level 5'));
    client.open();
    client.setOpening(frame('level 6'));
    await settled();
    client.setOpening(frame('level 7'));
    expect(shown.at(-1)).toEqual(frame('level 5'));
  });

  it('says nothing about dialling, and says so when the line is down', async () => {
    const { client, drop } = setup();
    client.connect();
    client.open();
    await settled();
    expect(client.connection()).toBe('connected');
    expect(client.noticeTier()).toBe('none');
    drop();
    expect(client.connection()).toBe('reconnecting');
    expect(client.noticeTier()).toBe('lost');
  });

  it('dials nothing once the page has closed it', async () => {
    const { client, dialled } = setup();
    client.connect();
    client.open();
    client.close();
    await settled();
    expect(dialled()).toBeNull();
  });
});
