// #1436: a visitor opening a live friend link is not seated until they press
// Join; the creator coming back with their seat token dials at once.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  awaitFriendInviteJoin,
  friendInviteHeading,
  parseFriendInvite,
} from './friend-invite-gate.js';
import { buildFriendLinkBlock } from './friend-link-block.js';
import { noteInAppRoomEntry } from './room-entry.js';

vi.mock('./start-position-board.js', () => ({
  renderStartPositionSvg: () => Promise.resolve(null),
}));

const ROOM = 'xq_friend1436';
const ROOM_PATH = `/xiangqi/room/${ROOM}`;
const invite = {
  gameSpecId: 'xiangqi',
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  creatorName: 'Alice',
};

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function settled<T>(promise: Promise<T>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

beforeEach(() => {
  Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
  Object.defineProperty(window, 'sessionStorage', { configurable: true, value: memoryStorage() });
  window.history.replaceState(null, '', ROOM_PATH);
  document.body.replaceChildren();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('awaitFriendInviteJoin', () => {
  it('holds the dial behind Join for a visitor the server invites', async () => {
    const fetchMock = mockFetch(200, { invite });
    const gate = awaitFriendInviteJoin(ROOM);
    expect(await settled(gate)).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(`/api/rooms/${ROOM}/invite`);
    const panel = document.querySelector('[data-friend-invite]');
    expect(panel?.textContent).toContain('Alice invited you to Xiangqi, 3\u00a0+\u00a02');
    expect(panel?.textContent).not.toMatch(/—/);

    document.querySelector<HTMLButtonElement>('[data-friend-invite-join]')?.click();
    expect(await settled(gate)).toBe(true);
    expect(document.querySelector('[data-friend-invite]')).toBeNull();
  });

  it('dials at once for the creator reopening the link with their seat token', async () => {
    window.localStorage.setItem(
      `mistboard.seatToken.${ROOM}`,
      JSON.stringify({ seat: 'white', token: 'a'.repeat(40) }),
    );
    const fetchMock = mockFetch(200, { invite });
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('[data-friend-invite]')).toBeNull();
  });

  it('dials at once when the room is no invitation, is missing, or the request fails', async () => {
    mockFetch(200, { invite: null });
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    mockFetch(404, { error: 'room_not_found' });
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    expect(document.querySelector('[data-friend-invite]')).toBeNull();
  });

  it('skips the request for a room this tab just opened itself, once', async () => {
    const fetchMock = mockFetch(200, { invite: null });
    noteInAppRoomEntry(`${ROOM_PATH}?from=lobby`);
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    // The mark is spent: a reload of the same room asks again.
    expect(await settled(awaitFriendInviteJoin(ROOM))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still invites a link opened cold, or one opened after marking another room', async () => {
    // A mark left for some other room (a lobby game started, then a pasted
    // friend link) must not swallow the Join step.
    noteInAppRoomEntry('/xiangqi/room/xq_other');
    const fetchMock = mockFetch(200, { invite });
    const gate = awaitFriendInviteJoin(ROOM);
    expect(await settled(gate)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-friend-invite]')).not.toBeNull();
  });
});

describe('friendInviteHeading', () => {
  it('names a guest creator "A guest" and drops the pace for an untimed room', () => {
    const parsed = parseFriendInvite({ ...invite, creatorName: null, timeControl: null });
    expect(parsed && friendInviteHeading(parsed)).toBe('A guest invited you to Xiangqi');
  });
});

describe('buildFriendLinkBlock', () => {
  it('shows the instruction, the link and Copy link, and Share only with a share sheet', () => {
    const url = 'https://mistboard.com/room/xq_1?utm_source=share';
    const plain = buildFriendLinkBlock(url);
    expect(plain.textContent).toContain(
      'Send this link to your friend. The game starts when they join.',
    );
    expect(plain.querySelector<HTMLInputElement>('.friend-link-url')?.value).toBe(url);
    expect([...plain.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link']);
    expect(plain.innerHTML).not.toMatch(/qr/i);

    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
    const sharing = buildFriendLinkBlock(url);
    Reflect.deleteProperty(navigator, 'share');
    expect([...sharing.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Copy link',
      'Share',
    ]);
  });
});
