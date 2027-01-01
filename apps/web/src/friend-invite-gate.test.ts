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
  createFriendInviteCard,
  friendInviteLink,
  friendInviteQrLink,
  friendQrOnDemand,
} from './friend-link-block.js';
import { encodeQr, qrSvg } from './qr-code.js';
import { noteInAppRoomEntry } from './room-entry.js';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('./analytics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./analytics.js')>()),
  track,
}));

// The encoder, watched: a mouse's card must not generate the code before
// "Show QR code" is pressed.
vi.mock('./qr-code.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./qr-code.js')>();
  return { ...actual, encodeQr: vi.fn(actual.encodeQr) };
});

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
  it('shows the link and Copy link, and Share only with a share sheet', () => {
    removeNotification();
    const url = 'https://mistboard.com/room/xq_1?utm_source=share';
    const plain = buildFriendLinkBlock(url);
    expect(plain.querySelector<HTMLInputElement>('.friend-link-url')?.value).toBe(url);
    expect([...plain.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy link']);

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

// #1462: the invite is one card over the board, never in the side column
// (decided 2026-12-21), with the link as a QR code tagged apart from the sent
// link.
describe('the invite card over the board', () => {
  const ROOM_URL = 'https://mistboard.com/room/xq_b7e6dbaf-2132-44b0-8248-77330744dc5f';
  const QR_URL = `${ROOM_URL}?utm_source=qr&utm_medium=qr&utm_campaign=friend-invite`;
  let stage: HTMLElement;
  let column: HTMLButtonElement;
  // The shell's waiting notice, which holds "Show invite".
  let notice: HTMLElement;

  beforeEach(() => {
    removeNotification();
    track.mockClear();
    stage = document.createElement('div');
    stage.className = 'board-stage';
    column = document.createElement('button');
    column.textContent = 'Abort';
    notice = document.createElement('div');
    notice.className = 'action-notice';
    document.body.append(stage, column, notice);
  });

  afterEach(() => {
    stage.remove();
    column.remove();
    notice.remove();
  });

  const cardIn = (host: HTMLElement) =>
    host.querySelector<HTMLElement>('[data-friend-invite-card]');
  const reopenIn = (host: HTMLElement) =>
    host.querySelector<HTMLButtonElement>('[data-friend-invite-reopen]');
  // What a shell does on each render while the invite is open.
  const placeReopen = (invite: ReturnType<typeof createFriendInviteCard>) =>
    notice.replaceChildren(invite.reopenControl());
  const cardOnScreen = (host: HTMLElement) => {
    const card = cardIn(host);
    return card !== null && !(card.parentElement as HTMLElement).hidden;
  };
  const openFor = (
    invite: ReturnType<typeof createFriendInviteCard>,
    room = 'xq_card1',
    host: HTMLElement | null = stage,
  ) => invite.sync({ open: true, room, host, url: friendInviteLink(ROOM_URL) });

  // Decided 2026-12-21: the code is for phones. A mouse gets it on demand.
  const pointerWindow = (mouse: boolean) =>
    ({
      matchMedia: (query: string) => ({
        matches: query === '(hover: hover) and (pointer: fine)' ? mouse : !mouse,
        media: query,
      }),
    }) as unknown as Window;
  const qrShownCalls = () => track.mock.calls.filter(([name]) => name === 'friend_invite_qr_shown');

  it('carries the room link with the qr campaign in place of the share tags', () => {
    expect(friendInviteQrLink(friendInviteLink(`${ROOM_URL}?moves=1`))).toBe(
      `${ROOM_URL}?moves=1&utm_source=qr&utm_medium=qr&utm_campaign=friend-invite`,
    );
    expect(
      friendInviteQrLink(`${ROOM_URL}?utm_source=share&utm_medium=referral&utm_campaign=invite`),
    ).toBe(QR_URL);
    expect(friendInviteQrLink(`${ROOM_URL}?utm_content=x&utm_term=y`)).toBe(QR_URL);
  });

  it('opens by itself over the board with the heading, link, Copy link and QR code', async () => {
    const invite = createFriendInviteCard(pointerWindow(false));
    openFor(invite);
    const card = cardIn(stage);
    expect(card?.getAttribute('role')).toBe('dialog');
    const title = card?.querySelector('h2');
    expect(title?.textContent).toBe('Invite a friend');
    expect(card?.getAttribute('aria-labelledby')).toBe(title?.id);
    expect(card?.textContent).toContain(
      'Send this link to your friend. The game starts when they join.',
    );
    expect(card?.querySelector<HTMLInputElement>('.friend-link-url')?.value).toBe(
      friendInviteLink(ROOM_URL),
    );
    expect(cardOnScreen(stage)).toBe(true);
    expect(invite.shown()).toBe(true);
    // Nothing but the card sits over the board.
    expect(stage.children.length).toBe(1);
    expect(reopenIn(stage)).toBeNull();
    // Focus moves into the card, onto its main action.
    expect(document.activeElement?.textContent).toBe('Copy link');

    const svg = await vi.waitFor(() => {
      const found = card?.querySelector('.friend-invite-qr svg');
      if (!found) throw new Error('no QR yet');
      return found;
    });
    expect(svg.outerHTML).toBe(
      qrSvg(encodeQr(QR_URL, 'M'), 'QR code of the invite link').outerHTML,
    );
    expect(card?.querySelector('.friend-invite-qr figcaption')?.textContent).toBe(
      'Your friend can scan this to join.',
    );
    await vi.waitFor(() => expect(track).toHaveBeenCalled());
    expect(track.mock.calls).toEqual([
      ['friend_invite_qr_shown', { surface: 'card', trigger: 'auto' }],
    ]);
  });

  it('keeps Share to a browser with a share sheet', () => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: vi.fn(async () => {}),
    });
    const invite = createFriendInviteCard();
    openFor(invite);
    Reflect.deleteProperty(navigator, 'share');
    expect(
      [...(cardIn(stage)?.querySelectorAll('.friend-link-buttons button') ?? [])].map(
        (b) => b.textContent,
      ),
    ).toEqual(['Copy link', 'Share']);
  });

  it('closes on Close, Escape and a click outside, and Show invite in the notice brings it back', async () => {
    const invite = createFriendInviteCard(pointerWindow(false));
    openFor(invite);
    placeReopen(invite);
    const reopen = reopenIn(notice);
    expect(reopen?.textContent).toBe('Show invite');
    expect(reopen?.getAttribute('aria-label')).toBe('Show invite link and QR code');
    expect(reopen?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(reopen?.getAttribute('aria-expanded')).toBe('true');
    // A body span, so it takes the instruction's place (and its phone band).
    expect(reopen?.parentElement?.tagName).toBe('SPAN');

    cardIn(stage)?.querySelector<HTMLButtonElement>('.friend-invite-close')?.click();
    expect(cardOnScreen(stage)).toBe(false);
    // Closing the card moves nothing: the button stays where it was.
    expect(reopenIn(notice)).toBe(reopen);
    expect(reopen?.hidden).toBe(false);
    expect(reopen?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(reopen);

    reopen?.click();
    expect(cardOnScreen(stage)).toBe(true);
    expect(document.activeElement?.textContent).toBe('Copy link');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cardOnScreen(stage)).toBe(false);
    expect(document.activeElement).toBe(reopen);

    reopen?.click();
    // A press inside the card or on Show invite leaves it open; one elsewhere
    // in the side column closes it.
    cardIn(stage)?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    reopen?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(cardOnScreen(stage)).toBe(true);
    // Pressing Show invite while the card is open does not count a showing.
    reopen?.click();
    column.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(cardOnScreen(stage)).toBe(false);

    // Each showing reports the code on screen.
    await vi.waitFor(() => expect(track).toHaveBeenCalledTimes(3));
    expect(new Set(track.mock.calls.map((call) => call[1].surface))).toEqual(new Set(['card']));
    expect(new Set(track.mock.calls.map((call) => call[1].trigger))).toEqual(new Set(['auto']));
  });

  it('does not pop again on a reload of a room where it was closed', () => {
    const first = createFriendInviteCard();
    openFor(first);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    first.sync({ open: false, room: 'xq_card1', host: null });

    // A reload: a fresh shell, the same tab and room.
    const reloaded = createFriendInviteCard();
    openFor(reloaded);
    expect(cardOnScreen(stage)).toBe(false);
    expect(reopenIn(stage)).toBeNull();

    // Another room still opens by itself.
    reloaded.sync({ open: false, room: 'xq_card1', host: null });
    openFor(reloaded, 'xq_card2');
    expect(cardOnScreen(stage)).toBe(true);
  });

  it('goes away the moment the friend sits, and a dropped friend does not pop it again', () => {
    const invite = createFriendInviteCard();
    openFor(invite);
    expect(stage.children.length).toBe(1);
    invite.sync({ open: false, room: 'xq_card1', host: stage });
    expect(stage.children.length).toBe(0);
    expect(invite.shown()).toBe(false);
    expect(invite.reopenControl().querySelector('button')?.getAttribute('aria-expanded')).toBe(
      'false',
    );

    // Escape after it is gone does nothing (the listener left with it).
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    openFor(invite);
    expect(cardOnScreen(stage)).toBe(false);
    placeReopen(invite);
    reopenIn(notice)?.click();
    expect(cardOnScreen(stage)).toBe(true);
  });

  it('keeps focus on Show invite across a rebuild of the notice', () => {
    const invite = createFriendInviteCard();
    openFor(invite);
    placeReopen(invite);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    const reopen = reopenIn(notice);
    expect(document.activeElement).toBe(reopen);
    const restore = invite.keepReopenFocus();
    notice.replaceChildren();
    placeReopen(invite);
    restore();
    expect(document.activeElement).toBe(reopen);
    // Without focus there is nothing to restore.
    column.focus();
    const none = invite.keepReopenFocus();
    notice.replaceChildren();
    placeReopen(invite);
    none();
    expect(document.activeElement).toBe(column);
  });

  it('keeps one card across renders, and follows a rebuilt board stage', () => {
    const invite = createFriendInviteCard();
    openFor(invite);
    const card = cardIn(stage);
    openFor(invite);
    expect(cardIn(stage)).toBe(card);
    const rebuilt = document.createElement('div');
    document.body.append(rebuilt);
    openFor(invite, 'xq_card1', rebuilt);
    expect(cardIn(rebuilt)).toBe(card);
    expect(rebuilt.children.length).toBe(1);
    rebuilt.remove();
  });

  it('reads a mouse from hover and a fine pointer, and keeps the code in view without media queries', () => {
    expect(friendQrOnDemand(pointerWindow(true))).toBe(true);
    expect(friendQrOnDemand(pointerWindow(false))).toBe(false);
    expect(friendQrOnDemand({} as Window)).toBe(false);
  });

  it('on touch shows the code with the card, and no Show QR code button', async () => {
    const invite = createFriendInviteCard(pointerWindow(false));
    openFor(invite);
    const card = cardIn(stage);
    expect(card?.querySelector('[data-friend-qr-toggle]')).toBeNull();
    expect(card?.hasAttribute('data-qr-on-demand')).toBe(false);
    await vi.waitFor(() => expect(card?.querySelector('.friend-invite-qr svg')).not.toBeNull());
    expect(qrShownCalls()).toEqual([
      ['friend_invite_qr_shown', { surface: 'card', trigger: 'auto' }],
    ]);
  });

  it('with a mouse opens without the code and generates it only on Show QR code', async () => {
    vi.mocked(encodeQr).mockClear();
    const invite = createFriendInviteCard(pointerWindow(true));
    openFor(invite);
    placeReopen(invite);
    const card = cardIn(stage) as HTMLElement;
    expect(cardOnScreen(stage)).toBe(true);
    expect(card.querySelector('[data-friend-qr]')).toBeNull();
    const toggle = card.querySelector<HTMLButtonElement>('[data-friend-qr-toggle]');
    expect(toggle?.textContent).toBe('Show QR code');
    expect(toggle?.type).toBe('button');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    const region = document.getElementById(toggle?.getAttribute('aria-controls') ?? '');
    expect(region).not.toBeNull();
    expect(card.contains(region)).toBe(true);
    expect(region?.hidden).toBe(true);
    // Under the Copy link row, above Notify me.
    expect(toggle?.previousElementSibling?.hasAttribute('data-friend-link')).toBe(true);
    // Nothing generated and nothing counted while the code is out of view.
    await new Promise((done) => setTimeout(done, 20));
    expect(encodeQr).not.toHaveBeenCalled();
    expect(qrShownCalls()).toEqual([]);

    toggle?.click();
    expect(region?.hidden).toBe(false);
    expect(toggle?.textContent).toBe('Hide QR code');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    const svg = await vi.waitFor(() => {
      const found = region?.querySelector('.friend-invite-qr svg');
      if (!found) throw new Error('no QR yet');
      return found;
    });
    expect(svg.outerHTML).toBe(
      qrSvg(encodeQr(QR_URL, 'M'), 'QR code of the invite link').outerHTML,
    );
    expect(region?.querySelector('figcaption')?.textContent).toBe(
      'Your friend can scan this to join.',
    );
    expect(qrShownCalls()).toEqual([
      ['friend_invite_qr_shown', { surface: 'card', trigger: 'button' }],
    ]);

    // Pressing the button is inside the card: it stays open.
    toggle?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    toggle?.click();
    expect(cardOnScreen(stage)).toBe(true);
    expect(region?.hidden).toBe(true);
    expect(toggle?.textContent).toBe('Show QR code');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');

    // Shown again: counted again, with no second generation.
    toggle?.click();
    expect(qrShownCalls()).toHaveLength(2);
    // Closing and reopening the card starts with the code hidden again, and
    // the card's own showing does not count the code.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    reopenIn(notice)?.click();
    expect(cardOnScreen(stage)).toBe(true);
    expect(region?.hidden).toBe(true);
    expect(toggle?.textContent).toBe('Show QR code');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(qrShownCalls()).toHaveLength(2);
    expect(qrShownCalls().map(([, props]) => props.trigger)).toEqual(['button', 'button']);
    // One encode for the card (the comparison above made the other).
    expect(vi.mocked(encodeQr).mock.calls.filter(([text]) => text === QR_URL)).toHaveLength(2);
  });

  it('keeps the QR code inside the card and nothing for it in the side column', () => {
    const css = readFileSync(resolve(__dirname, 'friend-link-block.css'), 'utf8');
    expect(css).not.toContain('--phone-room-invite');
    expect(css).not.toContain('.room-actions');
    // No pill over the board: the reopen control is the notice's own button.
    expect(css).not.toContain('.friend-invite-reopen');
    expect(readFileSync(resolve(__dirname, 'live-review.css'), 'utf8')).not.toContain(
      '--phone-room-invite',
    );
  });

  it('fills the Copy link button itself, since no side-column rule reaches the card', () => {
    const css = readFileSync(resolve(__dirname, 'friend-link-block.css'), 'utf8');
    const fill = css.match(/\.friend-link-buttons > button\.primary \{([^}]*)\}/);
    expect(fill?.[1]).toContain('background: var(--site-accent-fill');
    expect(fill?.[1]).toContain('color: var(--site-on-accent)');
  });

  it('hides the waiting notice behind the phone sheet only while the sheet is open', () => {
    const css = readFileSync(resolve(__dirname, 'friend-link-block.css'), 'utf8');
    const phone = css.slice(css.indexOf('@media (max-width: 600px)'));
    const rule = phone.match(
      /\.action-notice:has\(\[data-friend-invite-reopen\]\[aria-expanded=["']true["']\]\)\s*\{([^}]*)\}/,
    );
    // Keeps its box (visibility, not display), so closing the sheet moves nothing.
    expect(rule?.[1]).toContain('visibility: hidden');
    expect(rule?.[1]).not.toContain('display');
    expect(css.slice(0, css.indexOf('@media (max-width: 600px)'))).not.toContain('.action-notice');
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
    const stage = document.createElement('div');
    createFriendInviteCard().sync({
      open: true,
      room: 'xq_notify1',
      host: stage,
      url: 'https://mistboard.com/room/xq_1',
    });
    expect(stage.querySelector('[data-friend-link-notify]')?.textContent).toBe(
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
    const button = buildFriendNotifyButton();
    if (button) document.body.append(button);
    expect(fake.requestPermission).not.toHaveBeenCalled();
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
