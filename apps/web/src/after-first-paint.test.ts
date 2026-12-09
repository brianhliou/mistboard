import { afterEach, describe, expect, it, vi } from 'vitest';
import { afterFirstPaint, whenNearViewport } from './after-first-paint.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('afterFirstPaint', () => {
  it('waits for the browser to go idle, with a deadline', () => {
    let idle: (() => void) | undefined;
    const requestIdleCallback = vi.fn((callback: () => void) => {
      idle = callback;
      return 1;
    });
    vi.stubGlobal('requestIdleCallback', requestIdleCallback);
    const task = vi.fn();
    afterFirstPaint(task);
    expect(task).not.toHaveBeenCalled();
    expect(requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: 2_000 });
    idle?.();
    expect(task).toHaveBeenCalledOnce();
  });

  it('runs after the next frame where there is no idle callback', async () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    let frame: (() => void) | undefined;
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      frame = callback;
      return 1;
    });
    const task = vi.fn();
    afterFirstPaint(task);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(task).not.toHaveBeenCalled();
    frame?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(task).toHaveBeenCalledOnce();
  });
});

describe('whenNearViewport', () => {
  it('starts nothing until the element nears the viewport', () => {
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      callback();
      return 1;
    });
    let fire: ((entries: Partial<IntersectionObserverEntry>[]) => void) | undefined;
    let margin: string | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(
          callback: (entries: Partial<IntersectionObserverEntry>[]) => void,
          options: IntersectionObserverInit,
        ) {
          fire = callback;
          margin = options.rootMargin;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const task = vi.fn();
    whenNearViewport(document.createElement('div'), task);
    expect(margin).toBe('600px');
    fire?.([{ isIntersecting: false }]);
    expect(task).not.toHaveBeenCalled();
    fire?.([{ isIntersecting: true }]);
    expect(task).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('falls back to after the first paint without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    let idle: (() => void) | undefined;
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      idle = callback;
      return 1;
    });
    const task = vi.fn();
    whenNearViewport(document.createElement('div'), task);
    expect(task).not.toHaveBeenCalled();
    idle?.();
    expect(task).toHaveBeenCalledOnce();
  });
});
