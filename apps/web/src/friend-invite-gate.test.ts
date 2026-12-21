// #1436: a visitor opening a live friend link is not seated until they press
// Join; the creator coming back with their seat token dials at once.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  awaitFriendInviteJoin,
  friendInviteFacts,
  friendInviteHeading,
  friendInviteJoinerSide,
  parseFriendInvite,
} from './friend-invite-gate.js';
import {
  buildFriendLinkBlock,
  buildFriendNotifyButton,
  friendInviteLink,
  friendInviteQrLink,
} from './friend-link-block.js';
import { encodeQr, qrSvg } from './qr-code.js';
import { noteInAppRoomEntry } from './room-entry.js';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track,
}));

vi.mock('./start-position-board.js', () => ({
  renderStartPositionSvg: () => Promise.resolve(null),
}));

const ROOM = 'xq_friend1436';
const ROOM_PATH = `/xiangqi/room/${ROOM}`;
const invite = {
  gameSpecId: 'xiangqi',
  timeControl: { initialMs: 180_000, incrementMs: 2_000 },
  rated: false,
  creatorName: 'Alice',
  creatorRating: null,
  creatorColor: 'red',
};

// A stand-in for the browser's Notification, installed on window for one test.
function installNotification(permission: NotificationPermission, answer?: NotificationPermission) {
  const requestPermission = vi.fn(async () => {
    if (answer) fake.permission = answer;
    return fake.permission;
  });
  const fake = { permission, requestPermission };
  Object.defineProperty(window, 'Notification', { configurable: true, value: fake });
  return fake;
}

function removeNotification() {
  Reflect.deleteProperty(window, 'Notification');
}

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
  removeNotification();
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
    // The class that hides the board's Connecting cover, without a page-wide :has().
    expect(document.body.classList.contains('friend-invite-open')).toBe(true);

    document.querySelector<HTMLButtonElement>('[data-friend-invite-join]')?.click();
    expect(await settled(gate)).toBe(true);
    expect(document.querySelector('[data-friend-invite]')).toBeNull();
    expect(document.body.classList.contains('friend-invite-open')).toBe(false);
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

  it('gives a rated inviter their rating, with a ? while provisional', () => {
    const settled = parseFriendInvite({
      ...invite,
      creatorRating: { rating: 1650, provisional: false },
    });
    expect(settled && friendInviteHeading(settled)).toBe(
      'Alice (1650) invited you to Xiangqi, 3\u00a0+\u00a02',
    );
    const provisional = parseFriendInvite({
      ...invite,
      creatorRating: { rating: 1500, provisional: true },
    });
    expect(provisional && friendInviteHeading(provisional)).toContain('Alice (1500?)');
  });

  it('sets no space after a guest in Chinese, and keeps it beside a latin name', () => {
    const guest = parseFriendInvite({ ...invite, creatorName: null });
    const named = parseFriendInvite(invite);
    try {
      window.history.replaceState(null, '', `/zh-hant${ROOM_PATH}`);
      expect(guest && friendInviteHeading(guest)).toMatch(/^一位訪客邀請你下/);
      expect(named && friendInviteHeading(named)).toMatch(/^Alice 邀請你下/);
      const untimed = parseFriendInvite({ ...invite, creatorName: null, timeControl: null });
      expect(untimed && friendInviteHeading(untimed)).toMatch(/^一位訪客邀請你下\S+$/);
      window.history.replaceState(null, '', `/zh-hans${ROOM_PATH}`);
      expect(guest && friendInviteHeading(guest)).toMatch(/^一位访客邀请你下/);
      expect(named && friendInviteHeading(named)).toMatch(/^Alice 邀请你下/);
    } finally {
      window.history.replaceState(null, '', ROOM_PATH);
    }
    expect(guest && friendInviteHeading(guest)).toBe(
      'A guest invited you to Xiangqi, 3\u00a0+\u00a02',
    );
  });

  it('shows no rating for a guest, even if one were sent', () => {
    const parsed = parseFriendInvite({
      ...invite,
      creatorName: null,
      creatorRating: { rating: 1650, provisional: false },
    });
    expect(parsed?.creatorRating).toBeNull();
    expect(parsed && friendInviteHeading(parsed)).not.toMatch(/\d{4}/);
  });
});

describe('friendInviteFacts', () => {
  it('says Casual or Rated and the side the joiner plays when the seat is fixed', () => {
    const casual = parseFriendInvite(invite);
    expect(casual && friendInviteFacts(casual)).toBe('Casual \u00b7 You play Black');
    const rated = parseFriendInvite({ ...invite, rated: true, creatorColor: 'black' });
    expect(rated && friendInviteFacts(rated)).toBe('Rated \u00b7 You play Red');
    const chess = parseFriendInvite({ ...invite, gameSpecId: 'dark-chess', creatorColor: 'white' });
    expect(chess && friendInviteJoinerSide(chess)).toBe('Black');
  });

  it('leaves the side out when it is unknown or decided in play', () => {
    const unknown = parseFriendInvite({ ...invite, creatorColor: null });
    expect(unknown && friendInviteFacts(unknown)).toBe('Casual');
    // Banqi binds colours on the first flip.
    const banqi = parseFriendInvite({ ...invite, gameSpecId: 'banqi', creatorColor: 'red' });
    expect(banqi && friendInviteJoinerSide(banqi)).toBeNull();
    const nonsense = parseFriendInvite({ ...invite, creatorColor: 'green' });
    expect(nonsense && friendInviteJoinerSide(nonsense)).toBeNull();
  });
});

describe('the Join panel', () => {
  it('shows marker, facts, Join and a Not now link home that takes no seat', async () => {
    mockFetch(200, {
      invite: { ...invite, rated: true, creatorRating: { rating: 1712, provisional: false } },
    });
    const gate = awaitFriendInviteJoin(ROOM);
    expect(await settled(gate)).toBe(false);
    const panel = document.querySelector('[data-friend-invite]');
    expect(panel?.querySelector('.friend-invite-marker')).not.toBeNull();
    expect(panel?.textContent).toContain('Alice (1712) invited you');
    expect(panel?.querySelector('[data-friend-invite-facts]')?.textContent).toBe(
      'Rated \u00b7 You play Black',
    );
    const notNow = panel?.querySelector<HTMLAnchorElement>('[data-friend-invite-not-now]');
    expect(notNow?.textContent).toBe('Not now');
    expect(notNow?.getAttribute('href')).toBe('/');
    // Following it leaves the page; the gate never resolves, so no socket dials.
    expect(await settled(gate)).toBe(false);
    expect(panel?.textContent).not.toMatch(/\u2014/);
  });

  it('focuses Join for the keyboard without asking for a ring', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      mockFetch(200, { invite });
      void awaitFriendInviteJoin(ROOM);
      await vi.waitFor(() => expect(document.querySelector('[data-friend-invite]')).not.toBeNull());
      const join = document.querySelector<HTMLButtonElement>('[data-friend-invite-join]');
      expect(document.activeElement).toBe(join);
      expect(focus).toHaveBeenCalledWith({ focusVisible: false });
      // No class or attribute paints a ring of its own: the ring is the
      // stylesheet's :focus-visible alone.
      expect(join?.className).toBe('friend-invite-join');
      expect(join?.getAttributeNames().sort()).toEqual([
        'class',
        'data-friend-invite-join',
        'type',
      ]);
    } finally {
      focus.mockRestore();
    }
  });

  it('keeps the ring off pointer focus in the stylesheet, and on for the keyboard', () => {
    const css = readFileSync(resolve(__dirname, 'friend-invite-gate.css'), 'utf8');
    expect(css).toMatch(/\.friend-invite-join:focus:not\(:focus-visible\)\s*\{\s*outline: none;/);
    expect(css).toMatch(/\.friend-invite-join:focus-visible\s*\{\s*outline: 3px solid/);
  });
});

describe('buildFriendLinkBlock', () => {
  it('shows the instruction, the link and Copy link, and Share only with a share sheet', () => {
    removeNotification();
    const url = 'https://mistboard.com/room/xq_1?utm_source=share';
    const plain = buildFriendLinkBlock(url);
    expect(plain.textContent).toContain(
      'Send this link to your friend. The game starts when they join.',
    );
    expect(plain.querySelector<HTMLInputElement>('.friend-link-url')?.value).toBe(url);
    expect([...plain.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Copy link',
      'QR code',
    ]);

    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
    const sharing = buildFriendLinkBlock(url);
    Reflect.deleteProperty(navigator, 'share');
    expect([...sharing.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Copy link',
      'Share',
      'QR code',
    ]);
  });
});

// #1462: the invite link as a QR code, tagged apart from the sent link.
describe('the invite QR code', () => {
  const ROOM_URL = 'https://mistboard.com/room/xq_b7e6dbaf-2132-44b0-8248-77330744dc5f';
  const QR_URL = `${ROOM_URL}?utm_source=qr&utm_medium=qr&utm_campaign=friend-invite`;

  const stubMatchMedia = (matches: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  };

  afterEach(() => {
    Reflect.deleteProperty(window, 'matchMedia');
    document.querySelector('.friend-qr-overlay')?.remove();
  });

  it('carries the room link with the qr campaign in place of the share tags', () => {
    expect(friendInviteQrLink(friendInviteLink(`${ROOM_URL}?moves=1`))).toBe(
      `${ROOM_URL}?moves=1&utm_source=qr&utm_medium=qr&utm_campaign=friend-invite`,
    );
    expect(
      friendInviteQrLink(`${ROOM_URL}?utm_source=share&utm_medium=referral&utm_campaign=invite`),
    ).toBe(QR_URL);
    expect(friendInviteQrLink(`${ROOM_URL}?utm_content=x&utm_term=y`)).toBe(QR_URL);
  });

  it('draws the code of the qr link in the block, and reports it once when it is on screen', async () => {
    track.mockClear();
    stubMatchMedia(true);
    const block = buildFriendLinkBlock(friendInviteLink(ROOM_URL));
    const svg = await vi.waitFor(() => {
      const found = block.querySelector('.friend-link-qr svg');
      if (!found) throw new Error('no QR yet');
      return found;
    });
    expect(svg.getAttribute('aria-label')).toBe('QR code of the invite link');
    expect(svg.outerHTML).toBe(
      qrSvg(encodeQr(QR_URL, 'M'), 'QR code of the invite link').outerHTML,
    );
    expect(block.querySelector('.friend-link-qr figcaption')?.textContent).toBe(
      'Your friend can scan this to join.',
    );
    await vi.waitFor(() => expect(track).toHaveBeenCalled());
    expect(track.mock.calls).toEqual([['friend_invite_qr_shown', { surface: 'inline' }]]);
  });

  it('keeps the code behind the QR code button on a phone, and reports each opening', async () => {
    track.mockClear();
    stubMatchMedia(false);
    const block = buildFriendLinkBlock(friendInviteLink(ROOM_URL));
    document.body.append(block);
    await settled(Promise.resolve());
    expect(track).not.toHaveBeenCalled();

    const button = [...block.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'QR code',
    );
    expect(button?.getAttribute('aria-label')).toBe('Show QR code');
    button?.click();
    const overlay = document.querySelector('.friend-qr-overlay');
    expect(overlay?.getAttribute('role')).toBe('dialog');
    const svg = await vi.waitFor(() => {
      const found = overlay?.querySelector('svg');
      if (!found) throw new Error('no QR yet');
      return found;
    });
    expect(svg.outerHTML).toBe(
      qrSvg(encodeQr(QR_URL, 'M'), 'QR code of the invite link').outerHTML,
    );
    expect(track.mock.calls).toEqual([['friend_invite_qr_shown', { surface: 'overlay' }]]);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.friend-qr-overlay')).toBeNull();
    expect(document.activeElement).toBe(button);

    button?.click();
    document.querySelector<HTMLButtonElement>('.friend-qr-close')?.click();
    expect(document.querySelector('.friend-qr-overlay')).toBeNull();
    expect(track).toHaveBeenCalledTimes(2);
    block.remove();
  });
});

describe('Notify me when they join', () => {
  it('is offered only while the browser has not been asked', () => {
    removeNotification();
    expect(buildFriendNotifyButton()).toBeNull();
    installNotification('granted');
    expect(buildFriendNotifyButton()).toBeNull();
    installNotification('denied');
    expect(buildFriendNotifyButton()).toBeNull();
    installNotification('default');
    const block = buildFriendLinkBlock('https://mistboard.com/room/xq_1');
    expect(block.querySelector('[data-friend-link-notify]')?.textContent).toBe(
      'Notify me when they join',
    );
  });

  it('is not offered on Android, where a page notification needs a service worker', () => {
    installNotification('default');
    const ua = vi
      .spyOn(navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 14)');
    expect(buildFriendNotifyButton()).toBeNull();
    ua.mockRestore();
  });

  it('asks for permission on the press and never before, then goes away', async () => {
    const fake = installNotification('default', 'granted');
    const block = buildFriendLinkBlock('https://mistboard.com/room/xq_1');
    document.body.append(block);
    expect(fake.requestPermission).not.toHaveBeenCalled();
    const button = block.querySelector<HTMLButtonElement>('[data-friend-link-notify]');
    button?.click();
    expect(fake.requestPermission).toHaveBeenCalledTimes(1);
    await settled(Promise.resolve());
    expect(button?.hidden).toBe(true);
  });

  it('reports each press once, with the browser answer', async () => {
    track.mockClear();
    installNotification('default', 'denied');
    const button = buildFriendNotifyButton();
    expect(track).not.toHaveBeenCalled();
    button?.click();
    await settled(Promise.resolve());
    expect(track.mock.calls).toEqual([['friend_notify_asked', { result: 'denied' }]]);
  });

  it('stays for another try when the prompt is dismissed', async () => {
    const fake = installNotification('default');
    const button = buildFriendNotifyButton();
    button?.click();
    await settled(Promise.resolve());
    expect(fake.requestPermission).toHaveBeenCalledTimes(1);
    expect(button?.hidden).toBe(false);
    expect(button?.disabled).toBe(false);
  });
});
