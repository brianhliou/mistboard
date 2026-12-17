import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';

// Background-tab alerts in a live room (#1436). A player who sent a friend link
// and switched tabs had no way to know the friend had joined, or that the first
// move was theirs, until the silent first-move window ran out. Two signals,
// both only while the tab is hidden:
//
// - The tab title alternates about once a second between a short alert ("Your
//   friend joined", "Your move") and the page's own title, as Lichess flashes
//   its favicon on your turn. It stops and restores the title the moment the
//   tab is visible again, when the player's move is made, and when the game
//   ends. It never runs on a visible tab.
// - A browser notification, only where the player granted permission (the
//   "Notify me when they join" button in the friend-link block; nothing asks on
//   page load) and only in a friend-link room: one when the friend joins, one
//   the first time it becomes the player's move. Clicking one focuses the tab.
//   No service worker: a page notification, which some phone browsers do not
//   offer, so the button is not shown there.

type TimerHandle = ReturnType<typeof setInterval>;

export type TabAlertDocument = Pick<
  Document,
  'hidden' | 'title' | 'addEventListener' | 'removeEventListener'
>;

export type TabAlertDeps = {
  doc: TabAlertDocument;
  setInterval: (fn: () => void, ms: number) => TimerHandle;
  clearInterval: (handle: TimerHandle) => void;
  // Shows a page notification when permission is granted; returns a closer.
  notify: (title: string, body: string, tag: string) => (() => void) | null;
};

export const TITLE_ALERT_INTERVAL_MS = 1000;

export type TitleAlert = {
  start(message: string): void;
  stop(): void;
  running(): boolean;
  dispose(): void;
};

/** Alternates the tab title with `message` while the document is hidden. */
export function createTitleAlert(deps: TabAlertDeps): TitleAlert {
  const { doc } = deps;
  let timer: TimerHandle | null = null;
  let base: string | null = null;
  let message = '';

  const tick = () => {
    if (!doc.hidden) {
      stop();
      return;
    }
    // The page may retitle itself meanwhile (a move, a clock): keep its latest.
    if (doc.title !== message) base = doc.title;
    doc.title = doc.title === message ? (base ?? '') : message;
  };

  function stop(): void {
    if (timer !== null) deps.clearInterval(timer);
    timer = null;
    if (base !== null && doc.title === message) doc.title = base;
    base = null;
  }

  const onVisibility = () => {
    if (!doc.hidden) stop();
  };
  doc.addEventListener('visibilitychange', onVisibility);

  return {
    start(next) {
      if (!doc.hidden) return;
      if (timer !== null && base !== null) {
        if (doc.title === message) doc.title = next;
        message = next;
        return;
      }
      message = next;
      base = doc.title;
      doc.title = message;
      timer = deps.setInterval(tick, TITLE_ALERT_INTERVAL_MS);
    },
    stop,
    running: () => timer !== null,
    dispose() {
      stop();
      doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

export type RoomAlertInput = {
  roomId: string;
  gameSpecId: string | null;
  friendLink: boolean;
  // A player's seat in a live (not correspondence) game.
  seated: boolean;
  opponentPresent: boolean;
  myTurn: boolean;
  finished: boolean;
};

export type RoomTabAlerts = {
  update(input: RoomAlertInput): void;
  dispose(): void;
};

export function createRoomTabAlerts(deps: TabAlertDeps): RoomTabAlerts {
  const title = createTitleAlert(deps);
  let roomId: string | null = null;
  let opponentSeen = false;
  let prevOpponent: boolean | null = null;
  let prevTurn: boolean | null = null;
  let turnNotified = false;
  let closeNotification: (() => void) | null = null;

  const closeLast = () => {
    closeNotification?.();
    closeNotification = null;
  };
  const onVisibility = () => {
    if (!deps.doc.hidden) closeLast();
  };
  deps.doc.addEventListener('visibilitychange', onVisibility);

  const notify = (input: RoomAlertInput, heading: string) => {
    if (!input.friendLink || !deps.doc.hidden) return;
    const game = input.gameSpecId ? variantDisplayLabel(input.gameSpecId) : 'Mistboard';
    closeLast();
    closeNotification = deps.notify(heading, game, `mistboard-room-${input.roomId}`);
  };

  return {
    update(input) {
      if (input.roomId !== roomId) {
        title.stop();
        roomId = input.roomId;
        opponentSeen = false;
        prevOpponent = null;
        prevTurn = null;
        turnNotified = false;
      }
      if (!input.seated || input.finished) {
        title.stop();
        prevOpponent = input.opponentPresent;
        prevTurn = false;
        return;
      }
      // Your move only counts once someone is there to have moved.
      const myTurn = input.myTurn && input.opponentPresent;
      const joined = prevOpponent === false && input.opponentPresent && !opponentSeen;
      const turnCame = prevTurn === false && myTurn;
      if (input.opponentPresent) opponentSeen = true;
      prevOpponent = input.opponentPresent;
      prevTurn = myTurn;

      if (joined) {
        const heading = input.friendLink
          ? t('live.tabAlertFriendJoined')
          : t('live.tabAlertOpponentJoined');
        title.start(heading);
        notify(input, heading);
        // Joined with the first move already yours: one notification, not two.
        if (myTurn) turnNotified = true;
        return;
      }
      if (turnCame) {
        title.start(t('live.statusYourMove'));
        if (!turnNotified) {
          turnNotified = true;
          notify(input, t('live.statusYourMove'));
        }
        return;
      }
      // The player moved: the alert has done its job.
      if (!myTurn && title.running()) title.stop();
    },
    dispose() {
      title.dispose();
      closeLast();
      deps.doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

/** True where a page notification can be shown without a service worker. */
export function pageNotificationsSupported(win: Window = window): boolean {
  if (!('Notification' in win)) return false;
  // Chrome on Android exposes Notification but throws on `new Notification`
  // (it needs a service worker), so the button would promise what never comes.
  return !/Android/i.test(win.navigator?.userAgent ?? '');
}

function browserNotify(title: string, body: string, tag: string): (() => void) | null {
  if (!pageNotificationsSupported() || Notification.permission !== 'granted') return null;
  try {
    const notification = new Notification(title, { body, tag });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
    return () => notification.close();
  } catch {
    return null;
  }
}

let shared: RoomTabAlerts | null = null;

/** The page's one controller, on the real document and timers. */
export function roomTabAlerts(): RoomTabAlerts {
  shared ??= createRoomTabAlerts({
    doc: document,
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (handle) => clearInterval(handle),
    notify: browserNotify,
  });
  return shared;
}
