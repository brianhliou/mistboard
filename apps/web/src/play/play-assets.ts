import type { PlayPage } from '@mistboard/game/play-pages';
import type { PlayOpening } from './opening-frame.js';
import type { PlayPageCopy } from './play-copy.js';

// Each page loads its own words and its own opening, never the other games'.

const COPY = import.meta.glob<{ default: PlayPageCopy }>('./copy/*.ts');
const OPENINGS = import.meta.glob<{ default: PlayOpening }>('./openings/*.json');

export async function loadPlayCopy(page: PlayPage): Promise<PlayPageCopy> {
  const load = COPY[`./copy/${page.slug}.ts`];
  if (!load) throw new Error(`No copy for the play page ${page.slug}`);
  return (await load()).default;
}

/** The position the page opens on: see PlayPage.start. */
export async function loadPlayOpening(page: PlayPage): Promise<PlayOpening> {
  const load = OPENINGS[`./openings/${page.gameSpecId}.json`];
  if (!load) throw new Error(`No opening for the play page ${page.slug}`);
  return (await load()).default;
}
