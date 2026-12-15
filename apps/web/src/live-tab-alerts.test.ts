// #1436: a hidden tab learns that the friend joined, or that it is your move.

import { describe, expect, it, vi } from 'vitest';
import {
  createRoomTabAlerts,
  createTitleAlert,
  type RoomAlertInput,
  type TabAlertDeps,
  TITLE_ALERT_INTERVAL_MS,
} from './live-tab-alerts.js';

function harness(hidden = true) {
  const listeners = new Set<() => void>();
  const doc = {
    hidden,
    title: 'Xiangqi · Mistboard',
    addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn),
  };
  let tick: (() => void) | null = null;
  const notifications: { title: string; body: string; tag: string; closed: boolean }[] = [];
  const deps = {
    doc,
    setInterval: vi.fn((fn: () => void, ms: number) => {
      expect(ms).toBe(TITLE_ALERT_INTERVAL_MS);
      tick = fn;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }),
    clearInterval: vi.fn(() => {
      tick = null;
    }),
    notify: vi.fn((title: string, body: string, tag: string) => {
      const entry = { title, body, tag, closed: false };
      notifications.push(entry);
      return () => {
        entry.closed = true;
      };
    }),
  } as unknown as TabAlertDeps & { doc: typeof doc };
  return {
    deps,
    doc,
    notifications,
    tick: () => tick?.(),
    ticking: () => tick !== null,
    show() {
      doc.hidden = false;
      for (const fn of listeners) fn();
    },
  };
}

const base: RoomAlertInput = {
  roomId: 'xq_1',
  gameSpecId: 'xiangqi',
  friendLink: true,
  seated: true,
  opponentPresent: false,
  myTurn: true,
  finished: false,
};

describe('createTitleAlert', () => {
  it('alternates the title about once a second while hidden, and restores it when shown', () => {
    const h = harness();
    const alert = createTitleAlert(h.deps);
    alert.start('Your move');
    expect(h.doc.title).toBe('Your move');
    h.tick();
    expect(h.doc.title).toBe('Xiangqi · Mistboard');
    h.tick();
    expect(h.doc.title).toBe('Your move');
    h.show();
    expect(h.doc.title).toBe('Xiangqi · Mistboard');
    expect(h.ticking()).toBe(false);
  });

  it('never touches a visible tab', () => {
    const h = harness(false);
    createTitleAlert(h.deps).start('Your move');
    expect(h.doc.title).toBe('Xiangqi · Mistboard');
    expect(h.deps.setInterval).not.toHaveBeenCalled();
  });

  it('keeps a title the page set meanwhile', () => {
    const h = harness();
    const alert = createTitleAlert(h.deps);
    alert.start('Your move');
    h.doc.title = 'Xiangqi (2) · Mistboard';
    h.tick();
    expect(h.doc.title).toBe('Your move');
    h.tick();
    expect(h.doc.title).toBe('Xiangqi (2) · Mistboard');
    alert.stop();
    expect(h.doc.title).toBe('Xiangqi (2) · Mistboard');
  });
});

describe('createRoomTabAlerts', () => {
  it('flashes "Your friend joined" and notifies once when the friend arrives', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    alerts.update(base);
    expect(h.ticking()).toBe(false);
    alerts.update({ ...base, opponentPresent: true });
    expect(h.doc.title).toBe('Your friend joined');
    expect(h.notifications).toEqual([
      { title: 'Your friend joined', body: 'Xiangqi', tag: 'mistboard-room-xq_1', closed: false },
    ]);
    // Already the creator's move as the friend sits: no second notification.
    alerts.update({ ...base, opponentPresent: true, myTurn: false });
    alerts.update({ ...base, opponentPresent: true, myTurn: true });
    expect(h.notifications).toHaveLength(1);
    expect(h.doc.title).toBe('Your move');
  });

  it('says "Opponent joined" in a room that is not a friend link, with no notification', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    alerts.update({ ...base, friendLink: false });
    alerts.update({ ...base, friendLink: false, opponentPresent: true });
    expect(h.doc.title).toBe('Opponent joined');
    expect(h.notifications).toHaveLength(0);
  });

  it('notifies the first your-move of a game once, and the title on every one', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    const there = { ...base, opponentPresent: true };
    alerts.update({ ...there, myTurn: false });
    alerts.update({ ...there, myTurn: true });
    expect(h.notifications.map((n) => n.title)).toEqual(['Your move']);
    expect(h.doc.title).toBe('Your move');
    // The move made stops the alert and puts the title back.
    alerts.update({ ...there, myTurn: false });
    expect(h.ticking()).toBe(false);
    expect(h.doc.title).toBe('Xiangqi · Mistboard');
    alerts.update({ ...there, myTurn: true });
    expect(h.doc.title).toBe('Your move');
    expect(h.notifications).toHaveLength(1);
  });

  it('stops on game end and does nothing for a spectator or a visible tab', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    const there = { ...base, opponentPresent: true };
    alerts.update({ ...there, myTurn: false });
    alerts.update({ ...there, myTurn: true });
    alerts.update({ ...there, myTurn: false, finished: true });
    expect(h.ticking()).toBe(false);
    expect(h.doc.title).toBe('Xiangqi · Mistboard');

    const watcher = harness();
    const watching = createRoomTabAlerts(watcher.deps);
    watching.update({ ...base, seated: false });
    watching.update({ ...base, seated: false, opponentPresent: true });
    expect(watcher.ticking()).toBe(false);

    const visible = harness(false);
    const shown = createRoomTabAlerts(visible.deps);
    shown.update(base);
    shown.update({ ...base, opponentPresent: true });
    expect(visible.doc.title).toBe('Xiangqi · Mistboard');
    expect(visible.notifications).toHaveLength(0);
  });

  it('does not flash for an opponent already there on load, or one who reconnects', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    alerts.update({ ...base, opponentPresent: true, myTurn: false });
    expect(h.ticking()).toBe(false);
    alerts.update({ ...base, opponentPresent: false, myTurn: false });
    alerts.update({ ...base, opponentPresent: true, myTurn: false });
    expect(h.ticking()).toBe(false);
    expect(h.notifications).toHaveLength(0);
  });

  it('closes its notification when the tab is shown', () => {
    const h = harness();
    const alerts = createRoomTabAlerts(h.deps);
    alerts.update(base);
    alerts.update({ ...base, opponentPresent: true });
    h.show();
    expect(h.notifications[0]?.closed).toBe(true);
  });
});
