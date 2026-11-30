import { stripLocalePrefix } from './i18n/locale.js';

// The Play menu's "Create a game" item (nav-items.ts) links to /?play=lobby,
// which opens the setup dialog once the homepage loads. Followed on the
// homepage itself, that link reloads the page to open a dialog the page could
// open in place. So the landing registers its opener here while it is mounted,
// and the nav item calls it on a plain click at /. The link keeps its href:
// middle-click, a modified click and open-in-new-tab still go to the URL, and
// every other page still navigates there. This module stays tiny and free of
// landing imports because site-shell, which every page loads, imports it.

/** Opens the dialog; false when the homepage that registered it is gone. */
export type CreateGameOpener = () => boolean;

let opener: CreateGameOpener | null = null;

/** Registers the homepage's opener; the returned function unregisters it. */
export function setCreateGameOpener(next: CreateGameOpener): () => void {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

function isHomePath(pathname: string): boolean {
  return (stripLocalePrefix(pathname).replace(/\/+$/, '') || '/') === '/';
}

/**
 * Handles a click on the Create a game item in place when it can: a plain
 * primary click (Enter on a focused link fires the same click) on the homepage
 * with its opener registered. `beforeOpen` runs first, so a menu can close
 * before the dialog takes focus. Returns whether the click was handled; when it
 * was, the default navigation is prevented.
 */
export function openCreateGameInPlace(event: MouseEvent, beforeOpen?: () => void): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (!opener || !isHomePath(window.location.pathname)) return false;
  beforeOpen?.();
  if (!opener()) {
    opener = null;
    return false;
  }
  event.preventDefault();
  return true;
}
