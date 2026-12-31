import './play-host-dialog.css';
import { canonicalVariantOrderIndex, type GameSpecId } from '@mistboard/game/game-specs';
import { track } from './analytics.js';
import { loginHrefWithReferrer } from './auth-redirect.js';
import { renderFirstMoveOwed } from './correspondence-first-move.js';
import {
  buildHostPhoto,
  fetchHostInfo,
  type HostInfo,
  hostDeepLinkGame,
  hostFirstName,
  hostFullName,
  hostRefusalText,
  startHostGame,
} from './correspondence-host.js';
import { correspondenceSpecIdsFor, type SeekPreferredColor } from './correspondence-model.js';
import { firstMoverColorName, variantDisplayLabel } from './game-display.js';
import { rememberGameStartSource } from './game-start-source.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { openInlineSignIn } from './inline-sign-in.js';
import { withdrawLobbySeeks } from './lobby-seek-registry.js';
import {
  type FirstMove,
  type FirstMoveBoard,
  firstMoveBoardOffered,
  mountFirstMoveBoard,
} from './play/first-move-board.js';
import { playPageIsOn } from './play/play-switch.js';
import {
  clearPendingHostGame,
  type PendingHostGame,
  playFirstMove,
  readPendingHostGame,
  savePendingHostGame,
} from './play-host-pending.js';
import { noteInAppRoomEntry } from './room-entry.js';
import { buildSeekSidePicker } from './setup-dialog.js';
import { buildSetupRowSection, variantCardButton } from './setup-panel-parts.js';
import { webVariantOfferedInMenu } from './variant-tenant/registry.js';

// The Play Brian window (decided 2026-12-27): the one place a game with the
// site's author starts from, opened by the homepage button, the offers shown
// while a live search waits, the /correspondence tile, the setup dialog and the
// ?play=host link. Pick a game and a side; a guest makes the first move here,
// on the real opening, and signs in after it. Then the game is made and the
// move is played in it.
//
// It is a plain overlay, not a native modal: the inline sign-in opens above it.

export type PlayHostFrom =
  | 'home-button'
  | 'live-wait'
  | 'correspondence'
  | 'setup-dialog'
  | 'link'
  | 'resume';

export type PlayHostDialogOptions = {
  from: PlayHostFrom;
  /** The offer, when the caller has it; it is read again either way. */
  info?: HostInfo | null;
  /** A game to start on; ignored unless the host plays it. */
  gameSpecId?: string | null;
  locale?: Locale;
  /** Carry on with a game this tab already asked for. */
  resume?: PendingHostGame | null;
  /** Test seams: full navigations otherwise. */
  navigate?: (url: string) => void;
  reload?: () => void;
};

export type PlayHostDialogHandle = { el: HTMLElement; close(): void };

/** The games this build offers of those the host plays, in the order Play a
 *  game lists them. */
export function hostCardSpecIds(info: HostInfo): string[] {
  const offered = new Set(info.gameSpecIds);
  return correspondenceSpecIdsFor(webVariantOfferedInMenu)
    .filter((id) => offered.has(id))
    .sort(
      (a, b) =>
        canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
    );
}

/** Games that turn a face-down piece over with the first move. */
const REVEALS_ON_FIRST_MOVE: ReadonlySet<string> = new Set([
  'jieqi',
  'banqi',
  'three-kingdoms-banqi',
  'jungle-flip',
]);

/** The move stays on the board this long before the email step covers it. */
const MOVE_SEEN_MS = 450;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let active: PlayHostDialogHandle | null = null;

/** Whether a guest can make the first move of this game in the window. */
function guestMovesHere(gameSpecId: string, side: SeekPreferredColor): boolean {
  return (
    side === 'first' && firstMoveBoardOffered(gameSpecId) && playPageIsOn(gameSpecId as GameSpecId)
  );
}

export function openPlayHostDialog(options: PlayHostDialogOptions): PlayHostDialogHandle {
  // A game being made is never dropped for a second window.
  active?.close();
  if (active) return active;
  const locale = options.locale ?? currentLocale();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const navigate =
    options.navigate ??
    ((url: string) => {
      window.location.assign(url);
    });
  const reload = options.reload ?? (() => window.location.reload());

  let info: HostInfo | null = options.info ?? null;
  let gameSpecId: string | null = options.resume?.gameSpecId ?? options.gameSpecId ?? null;
  let side: SeekPreferredColor = options.resume?.side ?? 'first';
  let move: FirstMove | null = options.resume?.move ?? null;
  let step: 'loading' | 'pick' | 'move' | 'email' | 'busy' | 'refused' = 'loading';
  let closed = false;
  // The page under the window still shows a guest until it is loaded again.
  let signedInHere = false;
  let board: FirstMoveBoard | null = null;
  // Bumped by every step, so a late answer never paints over a newer one.
  let turn = 0;

  const overlay = document.createElement('div');
  overlay.className = 'play-host-overlay';
  const dialog = document.createElement('div');
  // The Play a game panel's classes: its palette, tiles, tracks and button
  // (landing-play.css) dress this window too, so the two cannot drift apart.
  dialog.className = 'play-host-dialog landing-setup-dialog landing-setup-dialog--open';
  dialog.tabIndex = -1;
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'play-host-title');
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'play-host-close landing-setup-close';
  closeButton.setAttribute('aria-label', t('correspondence.dialogClose', {}, locale));
  closeButton.textContent = '×';
  const body = document.createElement('div');
  body.className = 'play-host-body';
  dialog.append(closeButton, body);
  overlay.append(dialog);

  const name = (): string => hostFirstName(info);
  const show = (next: typeof step, nodes: Node[]): number => {
    board?.dispose();
    board = null;
    step = next;
    turn += 1;
    dialog.dataset.step = next;
    closeButton.disabled = next === 'busy';
    body.setAttribute('aria-busy', next === 'busy' || next === 'loading' ? 'true' : 'false');
    body.replaceChildren(...nodes);
    // The window itself, as the Play a game panel does: Tab starts inside it, and
    // no control wears a focus ring nobody asked for.
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
    return turn;
  };

  const heading = (text: string): HTMLElement => {
    const el = document.createElement('h2');
    el.id = 'play-host-title';
    el.className = 'play-host-title';
    el.textContent = text;
    return el;
  };
  const paragraph = (className: string, text: string): HTMLElement => {
    const el = document.createElement('p');
    el.className = className;
    el.textContent = text;
    return el;
  };
  const action = (
    kind: 'primary' | 'secondary' | 'quiet',
    text: string,
    onClick: () => void,
  ): HTMLButtonElement => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `play-host-action is-${kind}${kind === 'primary' ? ' landing-setup-start' : ''}`;
    el.textContent = text;
    el.addEventListener('click', onClick);
    return el;
  };
  const linkAction = (text: string, href: string): HTMLAnchorElement => {
    const el = document.createElement('a');
    el.className = 'play-host-action is-secondary';
    el.href = localizedHref(href, locale);
    el.textContent = text;
    // Leaving is an answer: the next page does not ask for the game again.
    el.addEventListener('click', clearPendingHostGame);
    return el;
  };
  /** The buttons, and any line said over them, at the foot of the window. */
  const footer = (...nodes: Node[]): HTMLElement => {
    const el = document.createElement('div');
    el.className = 'landing-setup-actions play-host-actions';
    el.append(...nodes);
    return el;
  };
  const intro = (title: string, text: string): HTMLElement => {
    const head = document.createElement('div');
    head.className = 'play-host-intro';
    const words = document.createElement('div');
    words.append(heading(title));
    if (text) words.append(paragraph('play-host-text', text));
    head.append(buildHostPhoto(84, 'play-host-photo'), words);
    return head;
  };
  const pace = (): string => {
    const days = info?.daysPerMove ?? 0;
    return days === 1
      ? t('games.oneDayPerMove', {}, locale)
      : t('games.daysPerMove', { count: days }, locale);
  };
  const title = (): string => t('correspondence.hostPlay', { name: hostFullName(info) }, locale);

  /** What a player takes on, said before the game is picked: days between
   *  moves, coming back for each one, and an account if they have none. */
  const facts = (signedIn: boolean): HTMLElement => {
    const list = document.createElement('ul');
    list.className = 'play-host-facts';
    const rows = [
      [pace(), t('play.hostFactPace', {}, locale)],
      [t('play.hostFactReturnTitle', {}, locale), t('play.hostFactReturn', {}, locale)],
    ];
    if (!signedIn) {
      rows.push([
        t('play.hostFactAccountTitle', {}, locale),
        t('play.hostFactAccount', {}, locale),
      ]);
    }
    for (const [head, text] of rows) {
      const row = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = head!;
      row.append(strong, ' ', text!);
      list.append(row);
    }
    return list;
  };

  const showLoading = (): void => {
    show('loading', [intro(title(), t('play.hostIntro', {}, locale))]);
  };

  // ── Pick a game and a side ────────────────────────────────────────────────
  const showPick = (note?: string): void => {
    const offer = info;
    if (!offer) {
      showRefused(t('play.hostUnavailable', { name: name() }, locale));
      return;
    }
    const specIds = hostCardSpecIds(offer);
    const taken = new Set(offer.activeSpecsWithYou ?? []);
    const free = specIds.filter((id) => !taken.has(id));
    const listed = free.length > 0 ? free : specIds;
    const picked = hostDeepLinkGame(gameSpecId, listed) ?? listed[0] ?? null;
    if (!picked) {
      showRefused(t('play.hostUnavailable', { name: name() }, locale));
      return;
    }
    gameSpecId = picked;
    const refusal = offer.isHost
      ? t('correspondence.hostIsYou', {}, locale)
      : offer.canPlay === false || free.length === 0
        ? hostRefusalText(
            offer.reason ?? (free.length === 0 ? 'host_spec_active' : undefined),
            offer,
            undefined,
            locale,
          )
        : null;

    const grid = document.createElement('div');
    grid.className = 'landing-variant-grid play-host-games';
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', t('play.hostGame', {}, locale));
    const cells = new Map<string, HTMLButtonElement>();
    for (const id of listed) {
      const cell = variantCardButton(id as GameSpecId, variantDisplayLabel(id, locale), locale);
      cell.classList.add('play-host-game');
      cell.addEventListener('click', () => {
        gameSpecId = id;
        sync();
        sides.relabel();
      });
      cells.set(id, cell);
      grid.append(cell);
    }
    const sides = buildSeekSidePicker(side, () => gameSpecId ?? picked);
    sides.root.classList.add('play-host-sides');
    sides.root.addEventListener('click', () => {
      side = sides.value();
      sync();
    });
    const go = action('primary', '', () => void begin());
    const status = paragraph('play-host-status', refusal ?? note ?? '');
    status.setAttribute('role', 'status');
    status.hidden = !(refusal ?? note);
    const sync = (): void => {
      const id = gameSpecId ?? picked;
      for (const [cellId, cell] of cells) {
        const on = cellId === id;
        cell.classList.toggle('selected', on);
        cell.setAttribute('aria-checked', on ? 'true' : 'false');
      }
      const movesHere = !offer.signedIn && guestMovesHere(id, side);
      go.textContent = movesHere
        ? t('play.hostMakeFirstMove', {}, locale)
        : t('play.hostStart', {}, locale);
    };
    go.disabled = refusal !== null;
    sync();
    const row = (id: string, label: string, content: HTMLElement): HTMLElement =>
      buildSetupRowSection(id, label, content, () => '').wrapper;
    const foot = footer(status, go);
    if (refusal !== null && !offer.isHost) {
      go.before(linkAction(t('play.hostYourGames', {}, locale), '/correspondence'));
    }
    show('pick', [
      intro(title(), t('play.hostIntro', {}, locale)),
      facts(offer.signedIn),
      row('variant', t('play.hostGame', {}, locale), grid),
      row('side', t('setup.youPlay', {}, locale), sides.root),
      foot,
    ]);
  };

  // The search for a live opponent runs on while the window is only being read.
  // From here on a match would take the player away from the game they asked
  // for, so it is withdrawn first.
  const begin = async (): Promise<void> => {
    const offer = info;
    if (!offer || !gameSpecId) return;
    const at = turn;
    await withdrawLobbySeeks();
    if (closed || turn !== at) return;
    move = null;
    if (offer.signedIn) {
      await start();
      return;
    }
    // The player learns which side they got before being asked for anything.
    if (side === 'random') side = Math.random() < 0.5 ? 'first' : 'second';
    if (guestMovesHere(gameSpecId, side)) {
      showMove();
      return;
    }
    savePendingHostGame({ gameSpecId, side, move: null });
    showEmail();
    askEmail();
  };

  // ── The first move, on the opening ────────────────────────────────────────
  const moveHeader = (text: string): Node[] => {
    const id = gameSpecId!;
    const back = action('quiet', `‹ ${t('play.hostBack', {}, locale)}`, () => {
      clearPendingHostGame();
      move = null;
      showPick();
    });
    back.classList.add('play-host-back');
    return [
      back,
      heading(t('play.hostFirstMoveTitle', { game: variantDisplayLabel(id, locale) }, locale)),
      paragraph('play-host-text', text),
    ];
  };

  const drawBoard = (host: HTMLElement, at: number, played: FirstMove | null): void => {
    host.setAttribute('aria-busy', 'true');
    void mountFirstMoveBoard({
      host,
      gameSpecId: gameSpecId!,
      played,
      onMove: (made) => {
        move = made;
        savePendingHostGame({ gameSpecId: gameSpecId!, side, move });
        track('play_host_first_move', { gameSpecId, from: options.from });
        window.setTimeout(() => {
          if (closed || turn !== at) return;
          showEmail();
          askEmail();
        }, MOVE_SEEN_MS);
      },
    }).then(
      (mounted) => {
        if (closed || turn !== at) {
          mounted?.dispose();
          return;
        }
        host.removeAttribute('aria-busy');
        board = mounted;
        if (!mounted) boardFailed();
      },
      () => {
        if (!closed && turn === at) boardFailed();
      },
    );
  };
  // No board to move on (it could not load): the move is made in the game.
  const boardFailed = (): void => {
    if (step !== 'move') return;
    savePendingHostGame({ gameSpecId: gameSpecId!, side, move: null });
    showEmail();
    askEmail();
  };

  const moveHint = (): string => {
    const id = gameSpecId!;
    const flips = firstMoverColorName(id) === t('setup.first', {}, locale);
    const seat = flips
      ? t('play.hostYouMoveFirst', {}, locale)
      : t('play.hostYouPlaySide', { side: firstMoverColorName(id) }, locale);
    const extra = REVEALS_ON_FIRST_MOVE.has(id)
      ? t('play.hostRevealNote', {}, locale)
      : id === 'duck-xiangqi'
        ? t('play.hostDuckNote', {}, locale)
        : '';
    return extra ? `${seat}${locale === 'en' ? ' ' : ''}${extra}` : seat;
  };

  const showMove = (): void => {
    const host = document.createElement('div');
    host.className = 'play-host-board';
    const at = show('move', [...moveHeader(moveHint()), host]);
    drawBoard(host, at, null);
  };

  // ── The email step: what waits under the sign-in, and what a closed sign-in
  // or a reload comes back to ───────────────────────────────────────────────
  const showEmail = (note?: string): void => {
    const nodes: Node[] = moveHeader(
      note ??
        t(
          move
            ? 'play.hostMoveReady'
            : side === 'second'
              ? 'play.hostHostMovesFirst'
              : 'play.hostMoveAfterSignIn',
          { name: name() },
          locale,
        ),
    );
    if (!move) {
      nodes[1] = heading(variantDisplayLabel(gameSpecId!, locale));
    }
    const signIn = action(
      'primary',
      t(move ? 'play.hostSendMove' : 'play.hostSignInStart', {}, locale),
      askEmail,
    );
    const host = document.createElement('div');
    if (move) {
      host.className = 'play-host-board';
      nodes.push(host);
    }
    const foot = footer(signIn);
    nodes.push(foot);
    if (move) {
      foot.append(
        action('quiet', t('play.hostChangeMove', {}, locale), () => {
          clearPendingHostGame();
          move = null;
          showMove();
        }),
      );
    }
    const at = show('email', nodes);
    if (move) drawBoard(host, at, move);
  };

  const askEmail = (): void => {
    openInlineSignIn({
      source: 'play-host',
      locale,
      // Only followed when the form cannot load: the pending game is resumed
      // on /correspondence after the full-page sign-in.
      fallbackHref: loginHrefWithReferrer(
        localizedHref('/correspondence', locale),
        locale,
        'play-host',
      ),
      onSignedIn: () => {
        signedInHere = true;
        if (info) info = { ...info, signedIn: true };
        if (!closed) void start();
      },
    });
  };

  // ── Make the game, then play the move in it ───────────────────────────────
  const showBusy = (text: string): number =>
    show('busy', [intro(title(), ''), paragraph('play-host-progress', text)]);

  const openRoom = (url: string): void => {
    clearPendingHostGame();
    rememberGameStartSource('play-host');
    noteInAppRoomEntry(url);
    // Back from the room can bring this page back as it was left: put the
    // window away then, or it would say the game is starting for good.
    window.addEventListener('pageshow', (event) => {
      if (!event.persisted) return;
      step = 'loading';
      close();
    });
    navigate(url);
  };

  const finish = async (game: { roomId: string; url: string } | null, url: string) => {
    if (!game || !move) {
      openRoom(url);
      return;
    }
    savePendingHostGame({ gameSpecId: gameSpecId!, side, move, game });
    showBusy(t('play.hostSending', {}, locale));
    const outcome = await playFirstMove(game.roomId, move, { gameSpecId: gameSpecId! });
    track('play_host_move_sent', { gameSpecId, outcome });
    // Not played: the room opens on the player's turn, with the board to move on.
    openRoom(url);
  };

  const start = async (): Promise<void> => {
    if (!gameSpecId) return;
    const at = showBusy(t('play.hostStarting', {}, locale));
    if (!info) info = await fetchHostInfo();
    if (closed || turn !== at) return;
    if (!info) {
      showRefused(t('correspondence.hostCouldNotStart', {}, locale), { retry: true });
      return;
    }
    const outcome = await startHostGame(info, { gameSpecId, side }, locale);
    if (closed || turn !== at) return;
    switch (outcome.kind) {
      case 'started':
        track('play_host_started', {
          gameSpecId,
          side,
          from: options.from,
          signed_in_here: signedInHere,
          with_move: move !== null,
        });
        await finish(
          outcome.roomId ? { roomId: outcome.roomId, url: outcome.url } : null,
          outcome.url,
        );
        return;
      case 'sign-in':
        // The session ended since the page loaded, or the sign-in did not hold.
        info = { ...info, signedIn: false };
        savePendingHostGame({ gameSpecId, side, move });
        showEmail(t('play.hostSignInAgain', {}, locale));
        return;
      case 'first-move-owed': {
        track('play_host_refused', { gameSpecId, code: 'first_move_owed' });
        clearPendingHostGame();
        const status = paragraph('play-host-status', '');
        renderFirstMoveOwed(status, outcome.failure, locale);
        showRefused(status);
        return;
      }
      case 'refused': {
        track('play_host_refused', { gameSpecId, code: outcome.error ?? 'failed' });
        const taken = outcome.error === 'host_spec_active';
        const final = taken || outcome.capped || outcome.error === 'cannot_challenge_self';
        // A refusal that will not change on a retry drops the asked-for game, so
        // the next page does not ask for it again.
        if (final) clearPendingHostGame();
        if (taken) {
          info = {
            ...info,
            activeSpecsWithYou: [
              ...new Set([...(info.activeSpecsWithYou ?? []), outcome.gameSpecId ?? gameSpecId]),
            ],
          };
        }
        showRefused(outcome.message, { retry: !final, another: taken });
      }
    }
  };

  // ── A refusal, with somewhere to go ───────────────────────────────────────
  const showRefused = (
    message: string | HTMLElement,
    ways: { retry?: boolean; another?: boolean } = {},
  ): void => {
    const status = typeof message === 'string' ? paragraph('play-host-status', message) : message;
    status.classList.add('is-refusal');
    status.setAttribute('role', 'alert');
    const foot = footer();
    if (ways.retry)
      foot.append(action('primary', t('setup.tryAgain', {}, locale), () => void start()));
    const free = info
      ? hostCardSpecIds(info).filter((id) => !(info?.activeSpecsWithYou ?? []).includes(id))
      : [];
    if (ways.another && free.length > 0) {
      foot.append(
        action('primary', t('play.hostPickAnother', {}, locale), () => {
          move = null;
          showPick();
        }),
      );
    }
    if (info?.signedIn) {
      foot.append(linkAction(t('play.hostYourGames', {}, locale), '/correspondence'));
    }
    foot.append(
      linkAction(
        t('lobby.panelTabComputer', {}, locale),
        gameSpecId ? `/?play=computer&gameSpecId=${encodeURIComponent(gameSpecId)}` : '/',
      ),
    );
    show('refused', [intro(title(), ''), status, foot]);
  };

  // ── Window behaviour ──────────────────────────────────────────────────────
  const close = (): void => {
    if (closed || step === 'busy') return;
    closed = true;
    clearPendingHostGame();
    board?.dispose();
    window.removeEventListener('keydown', onKeyDown);
    document.documentElement.classList.remove('play-host-open');
    overlay.remove();
    if (active === handle) active = null;
    if (signedInHere) {
      reload();
      return;
    }
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => !el.closest('[hidden]'),
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    const current = document.activeElement;
    if (event.shiftKey && (current === first || current === dialog || !dialog.contains(current))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (current === last || !dialog.contains(current))) {
      event.preventDefault();
      first.focus();
    }
  };
  const handle: PlayHostDialogHandle = { el: overlay, close };
  active = handle;
  closeButton.addEventListener('click', close);
  overlay.addEventListener('click', (event) => {
    // A stray click beside the window must not throw away a move already made.
    if (event.target === overlay && step !== 'move' && step !== 'email') close();
  });
  window.addEventListener('keydown', onKeyDown);
  document.documentElement.classList.add('play-host-open');
  document.body.append(overlay);
  track('play_host_opened', { from: options.from });

  const resume = options.resume ?? null;
  if (resume?.game) {
    void finish(resume.game, resume.game.url);
    return handle;
  }
  if (info && !resume) showPick();
  else showLoading();
  const at = turn;
  void fetchHostInfo().then((fresh) => {
    if (closed) return;
    if (resume && turn === at) {
      info = fresh;
      if (!fresh) showRefused(t('play.hostUnavailable', { name: name() }, locale));
      else if (fresh.signedIn) {
        // Signed in on the way here (a reload at the username step).
        signedInHere = true;
        void start();
      } else showEmail();
      return;
    }
    // The offer the caller had can be minutes old. Only the first step reads
    // it, and only a change repaints it.
    if (step === 'loading' || (step === 'pick' && turn === at)) {
      if (step === 'pick' && (!fresh || JSON.stringify(fresh) === JSON.stringify(info))) return;
      info = fresh;
      showPick();
    }
  });
  return handle;
}

/** Reopen the window on a game this tab asked for and did not finish: the page
 *  was reloaded, or came back from signing in. */
export function resumePlayHostGame(
  options: Pick<PlayHostDialogOptions, 'locale' | 'navigate' | 'reload'> = {},
): PlayHostDialogHandle | null {
  const pending = readPendingHostGame();
  if (!pending) return null;
  return openPlayHostDialog({ ...options, from: 'resume', resume: pending });
}
