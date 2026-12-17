import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindBotPlayControl } from './bot-play.js';

// Back from the game a start button opened, the browser can restore the page
// from its back/forward cache exactly as it was left, mid-start.
function pageShow(persisted: boolean): Event {
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: persisted });
  return event;
}

function startButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.textContent = 'Play';
  document.body.append(button);
  bindBotPlayControl(button, () => ({ gameSpecId: 'jieqi', engineId: 'pikafish-jieqi-level-3' }), {
    pendingLabel: 'Starting',
  });
  return button;
}

beforeEach(() => {
  // The room request never answers, as when the page leaves mid-start.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('bot start button after Back', () => {
  it('is ready again when the page comes back from the back/forward cache', () => {
    const button = startButton();
    button.click();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Starting');

    window.dispatchEvent(pageShow(true));
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Play');
    expect(button.classList).not.toContain('bot-play-pending');
  });

  it('keeps a start under way on an ordinary page show', () => {
    const button = startButton();
    button.click();
    window.dispatchEvent(pageShow(false));
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Starting');
  });
});
