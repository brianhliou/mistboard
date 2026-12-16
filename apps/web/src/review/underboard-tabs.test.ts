import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  actionRow,
  downloadRow,
  embedRow,
  shareRow,
  UNDERBOARD_PANEL_CAP,
  underboardPanel,
} from './underboard-tabs.js';

// The Share row hands out the review link with the share campaign tags (#1223).
const reviewTagged = (url: string): string =>
  `${url}${url.includes('?') ? '&' : '?'}utm_source=share&utm_medium=referral&utm_campaign=review`;

function shareInputs(): { fen: HTMLInputElement; moves: HTMLTextAreaElement } {
  return {
    fen: document.createElement('input'),
    moves: document.createElement('textarea'),
  };
}

describe('underboard native URL sharing', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();

  beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { languages: ['en'], clipboard: { writeText } });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function urlRow(): { field: HTMLInputElement; button: HTMLButtonElement } {
    const field = document.createElement('input');
    const panel = underboardPanel(document.createElement('div'), {
      shareMovesInput: document.createElement('textarea'),
      shareUrlInput: field,
      gameUrl: 'https://mistboard.com/review/r1',
    });
    document.body.append(panel);
    const row = [...panel.querySelectorAll('.review-share__row')].find(
      (row) => row.querySelector('.review-share__label')?.textContent === 'Share',
    )!;
    return { field, button: row.querySelector('button')! };
  }

  it('shares the current position URL from the click without copying it', async () => {
    const share = vi.fn<(data?: ShareData) => Promise<void>>().mockResolvedValue(undefined);
    Object.assign(navigator, { share });
    const { field, button } = urlRow();
    field.value = 'https://mistboard.com/review/r1?ply=8';

    expect(button.textContent).toBe('Share');
    button.click();
    // Native share needs the user activation from this click, before any await.
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: reviewTagged(field.value) });
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).not.toHaveBeenCalled();
    expect(button.textContent).toBe('Share');
  });

  it('copies the current URL when native sharing is unavailable', async () => {
    const { field, button } = urlRow();
    field.value = 'https://mistboard.com/review/r1?ply=12';
    expect(button.textContent).toBe('Copy');
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reviewTagged(field.value));
    expect(button.textContent).toBe('Copied');
    await vi.advanceTimersByTimeAsync(1200);
    expect(button.textContent).toBe('Copy');
  });

  it('falls back to copying when native sharing is refused', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    Object.assign(navigator, { share });
    const { field, button } = urlRow();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: reviewTagged(field.value) });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reviewTagged(field.value));
    expect(button.textContent).toBe('Copied');
    await vi.advanceTimersByTimeAsync(1200);
    expect(button.textContent).toBe('Share');
  });

  it('falls back to copying if native sharing throws synchronously', async () => {
    const share = vi.fn(() => {
      throw new TypeError('Sharing is unavailable');
    });
    Object.assign(navigator, { share });
    const { field, button } = urlRow();
    button.click();
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: reviewTagged(field.value) });
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reviewTagged(field.value));
    expect(button.textContent).toBe('Copied');
  });

  it('copies the requested URL if the position changes while native sharing is pending', async () => {
    let rejectShare!: (error: Error) => void;
    const share = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectShare = reject;
        }),
    );
    Object.assign(navigator, { share });
    const { field, button } = urlRow();
    const requestedUrl = 'https://mistboard.com/review/r1?ply=8';
    field.value = requestedUrl;
    button.click();
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: reviewTagged(requestedUrl) });
    field.value = 'https://mistboard.com/review/r1?ply=12';
    rejectShare(new Error('Share failed'));
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(reviewTagged(requestedUrl));
    expect(button.textContent).toBe('Copied');
  });

  it('leaves the clipboard alone when the share sheet is cancelled', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    Object.assign(navigator, { share });
    const { field, button } = urlRow();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(share).toHaveBeenCalledExactlyOnceWith({ url: reviewTagged(field.value) });
    expect(writeText).not.toHaveBeenCalled();
    expect(button.textContent).toBe('Share');
    expect(document.activeElement).not.toBe(field);
  });

  it.each(['missing', 'denied'] as const)(
    'selects the URL for manual copying when the clipboard is %s',
    async (failure) => {
      if (failure === 'missing') Object.assign(navigator, { clipboard: undefined });
      else writeText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
      const { field, button } = urlRow();
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(button.textContent).toBe('Copy');
      expect(document.activeElement).toBe(field);
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(field.value.length);
    },
  );

  it('selects the URL when both native sharing and clipboard copying fail', async () => {
    Object.assign(navigator, { share: vi.fn().mockRejectedValue(new Error('Share failed')) });
    writeText.mockRejectedValue(new Error('Copy failed'));
    const { field, button } = urlRow();
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.textContent).toBe('Share');
    expect(document.activeElement).toBe(field);
    expect(field.selectionEnd).toBe(field.value.length);
  });

  it.each(['FEN', 'Moves', 'Embed'])(
    'keeps the %s row copy-only even when native sharing is available',
    async (label) => {
      const share = vi.fn();
      Object.assign(navigator, { share });
      const field = document.createElement('textarea');
      field.value = 'Exported content';
      const row = shareRow(label, field);
      const button = row.querySelector('button')!;
      expect(button.textContent).toBe('Copy');
      button.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(field.value);
      expect(share).not.toHaveBeenCalled();
    },
  );
});

describe('underboard Share & export controls', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();

  beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { languages: ['en'], clipboard: { writeText } });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('joins each field and its copy button into one control', () => {
    const field = document.createElement('input');
    const row = shareRow('FEN', field);
    const control = row.querySelector('.review-share__control');
    expect(control?.firstElementChild).toBe(field);
    expect(control?.lastElementChild?.classList).toContain('review-share__copy');
  });

  it('copies the embed code from one action, with the code behind Show code', async () => {
    const code = document.createElement('textarea');
    code.value = '<iframe src="https://mistboard.com/embed/game/r1"></iframe>';
    const row = embedRow(code);
    const [action, reveal] = [...row.querySelectorAll<HTMLButtonElement>('button')];
    const box = row.querySelector<HTMLElement>('.review-share__embed-code')!;
    expect(action?.textContent).toBe('Embed in your website');
    expect(box.hidden).toBe(true);
    expect(box.contains(code)).toBe(true);

    action!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(code.value);
    expect(action?.textContent).toBe('Copied');
    await vi.advanceTimersByTimeAsync(1200);
    expect(action?.textContent).toBe('Embed in your website');

    expect(reveal?.textContent).toBe('Show code');
    reveal!.click();
    expect(box.hidden).toBe(false);
    expect(reveal?.textContent).toBe('Hide code');
    expect(reveal?.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows the embed code selected when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    const code = document.createElement('textarea');
    code.value = '<iframe></iframe>';
    const row = embedRow(code);
    document.body.append(row);
    row.querySelector<HTMLButtonElement>('button')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(row.querySelector<HTMLElement>('.review-share__embed-code')?.hidden).toBe(false);
    expect(document.activeElement).toBe(code);
  });
});

describe('underboard Share & export downloads', () => {
  it('renders one download link per format, dressed like the copy buttons', () => {
    const row = downloadRow([
      { text: 'PGN', href: '/api/games/r1/export.pgn', filename: 'mistboard-r1.pgn' },
      { text: 'JSON', href: '/api/games/r1/export.json', filename: 'mistboard-r1.json' },
    ]);
    const anchors = [...row.querySelectorAll('a')];
    expect(row.querySelector('.review-share__label')?.textContent).toBe('Download');
    expect(anchors.map((a) => a.textContent)).toEqual(['PGN', 'JSON']);
    expect(anchors.map((a) => a.getAttribute('href'))).toEqual([
      '/api/games/r1/export.pgn',
      '/api/games/r1/export.json',
    ]);
    expect(anchors.map((a) => a.getAttribute('download'))).toEqual([
      'mistboard-r1.pgn',
      'mistboard-r1.json',
    ]);
    // Files, never pages: no crawler follows them (#1348).
    expect(anchors.map((a) => a.getAttribute('rel'))).toEqual(['nofollow', 'nofollow']);
    for (const anchor of anchors)
      expect(anchor.classList.contains('review-share__copy')).toBe(true);
  });

  it('puts shareExtra rows between Share and the long Moves block, which goes last', () => {
    const { fen, moves } = shareInputs();
    const panel = underboardPanel(document.createElement('div'), {
      hasAnalysis: false,
      shareFenInput: fen,
      shareMovesInput: moves,
      gameUrl: 'https://mistboard.com/game/r1',
      shareExtra: [
        downloadRow([{ text: 'PGN', href: '/api/games/r1/export.pgn', filename: 'r1.pgn' }]),
      ],
    });
    const tabs = [...panel.querySelectorAll('.review-underboard-tab')].map((b) => b.textContent);
    expect(tabs).toEqual(['Share & export']);
    const labels = [...panel.querySelectorAll('.review-share__label')].map((el) => el.textContent);
    expect(labels).toEqual(['FEN', 'Share', 'Download', 'Moves']);
  });
});

describe('underboard Share & export without an engine FEN', () => {
  it('omits the FEN row instead of rendering it empty', () => {
    const panel = underboardPanel(document.createElement('div'), {
      hasAnalysis: false,
      shareMovesInput: document.createElement('textarea'),
      gameUrl: 'https://mistboard.com/game/r1',
    });
    const labels = [...panel.querySelectorAll('.review-share__label')].map((el) => el.textContent);
    expect(labels).toEqual(['Share', 'Moves']);
  });
});

describe('underboard Crosstable tab', () => {
  it('loads the head-to-head body once, on the first open', async () => {
    let loads = 0;
    const loaded = document.createElement('div');
    loaded.className = 'loaded-record';
    const panel = underboardPanel(document.createElement('div'), {
      hasAnalysis: true,
      players: { red: 'a', black: 'b' },
      crosstable: {
        load: async () => {
          loads += 1;
          return loaded;
        },
      },
      shareMovesInput: document.createElement('textarea'),
      gameUrl: 'https://mistboard.com/game/r1',
    });
    const button = [...panel.querySelectorAll<HTMLButtonElement>('.review-underboard-tab')].find(
      (b) => b.textContent === 'Crosstable',
    );
    expect(button).toBeDefined();
    expect(loads).toBe(0);
    expect(panel.textContent).toContain('Loading the head-to-head record');
    button?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(loads).toBe(1);
    expect(panel.querySelector('.loaded-record')).not.toBeNull();
    button?.click();
    await Promise.resolve();
    expect(loads).toBe(1);
  });
});

describe('underboard initialTabId', () => {
  function panelWithTools(initialTabId?: string, preferredTabId?: string): HTMLElement {
    const lesson = document.createElement('div');
    return underboardPanel(document.createElement('div'), {
      hasAnalysis: false,
      shareMovesInput: document.createElement('textarea'),
      gameUrl: 'https://mistboard.com/game/r1',
      tools: [
        { id: 'comment', label: 'Comment', body: document.createElement('div') },
        { id: 'lesson', label: 'Lesson', body: lesson },
      ],
      ...(initialTabId ? { initialTabId } : {}),
      ...(preferredTabId ? { preferredTabId } : {}),
    });
  }
  function activeTab(panel: HTMLElement): string | null | undefined {
    return panel.querySelector('.review-underboard-tab--active')?.textContent;
  }

  it('opens on the named tab, so a practice chapter lands on Lesson', () => {
    const panel = panelWithTools('lesson');
    expect(activeTab(panel)).toBe('Lesson');
    const bodies = [...panel.querySelectorAll('.review-underboard-bodies > *')] as HTMLElement[];
    const hidden = bodies.map((b) => b.hidden);
    // Exactly one body is showing, and it is the second (Lesson) one.
    expect(hidden.filter((h) => !h).length).toBe(1);
    expect(hidden[1]).toBe(false);
  });

  it('opens on the tab the reader last chose, ahead of the chapter default', () => {
    expect(activeTab(panelWithTools('lesson', 'comment'))).toBe('Comment');
    expect(activeTab(panelWithTools(undefined, 'lesson'))).toBe('Lesson');
  });

  it('ignores a remembered tab this panel does not have', () => {
    expect(activeTab(panelWithTools('lesson', 'crosstable'))).toBe('Lesson');
    expect(activeTab(panelWithTools(undefined, 'crosstable'))).toBe('Comment');
  });

  it('falls back to the first tab when the id is absent or unknown', () => {
    expect(activeTab(panelWithTools())).toBe('Comment');
    expect(activeTab(panelWithTools('no-such-tab'))).toBe('Comment');
  });
});

describe('actionRow', () => {
  it('runs its action from a labelled button', () => {
    const onClick = vi.fn();
    const row = actionRow('Study', 'Add to study', onClick);
    expect(row.querySelector('.review-share__label')?.textContent).toBe('Study');
    const button = row.querySelector('button')!;
    expect(button.textContent).toBe('Add to study');
    button.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});

// Decided 2026-12-16: every review holds the panel to UNDERBOARD_PANEL_CAP so
// board and eval graph fit one screen; a taller tab, a study's About included,
// scrolls inside it.
describe('underboard panel height cap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const floorAfterMount = (opts: Parameters<typeof underboardPanel>[1]): string => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(300);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const panel = underboardPanel(document.createElement('div'), opts);
    for (const cb of frames.splice(0)) cb(0);
    const bodies = panel.querySelector<HTMLElement>('.review-underboard-bodies');
    return bodies?.style.getPropertyValue('--underboard-floor') ?? '';
  };

  it('caps a game review panel', () => {
    const { moves } = shareInputs();
    expect(
      floorAfterMount({
        hasAnalysis: true,
        shareMovesInput: moves,
        gameUrl: 'https://mistboard.com/g',
      }),
    ).toBe(`${UNDERBOARD_PANEL_CAP}px`);
  });

  it('caps a study panel with a long About tab too', () => {
    const { moves } = shareInputs();
    expect(
      floorAfterMount({
        hasAnalysis: true,
        about: { label: 'About', body: document.createElement('div') },
        shareMovesInput: moves,
        gameUrl: 'https://mistboard.com/g',
      }),
    ).toBe(`${UNDERBOARD_PANEL_CAP}px`);
  });
});
