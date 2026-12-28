import type { PlayHostDialogOptions } from './play-host-dialog.js';

// Opens the Play Brian window (play-host-dialog.ts), which loads on the first
// press: the homepage only draws its button.

/** Where a press goes when the window's chunk cannot load. */
const FALLBACK_PATH = '/correspondence?play=host';

export async function openPlayHost(options: PlayHostDialogOptions): Promise<void> {
  try {
    const module = await import('./play-host-dialog.js');
    module.openPlayHostDialog(options);
  } catch (err) {
    console.warn(err);
    const game = options.gameSpecId ? `&game=${encodeURIComponent(options.gameSpecId)}` : '';
    window.location.assign(`${FALLBACK_PATH}${game}`);
  }
}
