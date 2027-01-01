import { afterFirstPaint } from './after-first-paint.js';
import { buildHostPhoto, type HostInfo, hostFullName } from './correspondence-host.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import { forgetHostOffer, loadHostOffer } from './play-host-offer.js';
import { openPlayHost } from './play-host-open.js';
import { isSignedIn, signedInResolvedEvent } from './signed-in-state.js';
import './play-host-button.css';

// The homepage's Play Brian button (decided 2026-12-27), under Play a game in
// the right column and on phones. The offer is the server's (GET
// /api/correspondence/host): off, there is no button. Read by the host
// themselves, it is there but greyed out (decided 2026-12-30), so the page he
// sees is the page visitors see.

const CACHE_KEY = 'mistboard.hostOffer.v2';

type Shown = { name: string; own: boolean };

/** What the button last showed on this device, null when there was no
 *  button, undefined when this device has never asked. */
function readCached(): Shown | null | undefined {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw === null) return undefined;
    const parsed = JSON.parse(raw) as { name?: unknown; own?: unknown } | null;
    return typeof parsed?.name === 'string' && parsed.name
      ? { name: parsed.name, own: parsed.own === true }
      : null;
  } catch {
    return undefined;
  }
}

function writeCached(shown: Shown | null): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(shown));
  } catch {
    // Storage blocked: the button waits for the answer on every visit.
  }
}

/** The button's place on the page. It holds the button's room from the first
 *  paint, prerender included, and gives it up only when there is no offer. */
export function buildPlayHostSlot(
  options: { locale?: Locale; hydrate?: boolean } = {},
): HTMLElement {
  const locale = options.locale ?? currentLocale();
  const slot = document.createElement('div');
  slot.className = 'play-host-slot';
  let info: HostInfo | null = null;

  const draw = (shown: Shown | null): void => {
    slot.hidden = shown === null;
    if (shown === null) {
      slot.replaceChildren();
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'play-host-button';
    button.disabled = shown.own;
    const text = document.createElement('span');
    text.className = 'play-host-button-text';
    const title = document.createElement('span');
    title.className = 'play-host-button-title';
    title.textContent = t('correspondence.hostPlay', { name: shown.name }, locale);
    const sub = document.createElement('span');
    sub.className = 'play-host-button-sub';
    sub.textContent = t(shown.own ? 'play.hostButtonOwn' : 'play.hostButtonSub', {}, locale);
    text.append(title, sub);
    button.append(buildHostPhoto(44, 'play-host-button-photo'), text);
    button.addEventListener(
      'click',
      () => void openPlayHost({ from: 'home-button', locale, ...(info ? { info } : {}) }),
    );
    slot.replaceChildren(button);
  };

  if (options.hydrate === false) return slot;

  let drawn = readCached();
  if (drawn !== undefined) draw(drawn);
  const refresh = (): void => {
    void loadHostOffer().then((next) => {
      info = next;
      const shown = next ? { name: hostFullName(next), own: next.isHost === true } : null;
      const changed = shown?.name !== drawn?.name || shown?.own !== drawn?.own;
      if (changed || (shown === null) !== slot.hidden || (shown && !slot.firstChild)) draw(shown);
      drawn = shown;
      writeCached(shown);
    });
  };
  afterFirstPaint(refresh);

  // Signing in on the page can show that the viewer is the host, or that they
  // already have their games with them.
  let signedIn: boolean | null = null;
  const onResolved = (): void => {
    if (!slot.isConnected && signedIn !== null) {
      window.removeEventListener(signedInResolvedEvent, onResolved);
      return;
    }
    const now = isSignedIn();
    if (signedIn !== null && signedIn !== now) {
      forgetHostOffer();
      refresh();
    }
    signedIn = now;
  };
  window.addEventListener(signedInResolvedEvent, onResolved);
  return slot;
}
