// #1321: a signed-out viewer of a finished game signs in over the review to
// request computer analysis. A success turns the sign-in link into the request
// button in place (same game, same move, no navigation); a cancel leaves the
// link as it was.
import type { XiangqiMove } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setInlineSignInFormLoaderForTest } from '../inline-sign-in.js';
import type { AuthUser } from '../site-shell.js';
import { computeGameAnalysis } from './game-analysis.js';
import { mountXiangqiReview } from './xiangqi-review.js';

const MOVES = [
  { from: 'h3', to: 'e3' },
  { from: 'h10', to: 'g8' },
] as XiangqiMove[];

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('analysis request sign-in on a finished game (#1321)', () => {
  afterEach(() => {
    setInlineSignInFormLoaderForTest(null);
    document.body.replaceChildren();
  });

  it('signs in over the review and offers the request button in place', async () => {
    window.history.replaceState(null, '', '/game/xiangqi/room-1/review');
    let finish: (() => void) | null = null;
    setInlineSignInFormLoaderForTest(async () => ({
      buildInlineLoginForm: (_source, onAuth) => {
        finish = () => onAuth({ id: 'user-inline' } as AuthUser);
        return document.createElement('div');
      },
    }));
    const analysis = computeGameAnalysis({
      engineId: 'test',
      depth: 9,
      plies: [0, 1, 2].map((ply) => ({ ply, cp: 20, mate: null, best: null })),
    });
    const run = vi.fn(async () => analysis);
    const root = document.createElement('div');
    document.body.append(root);
    mountXiangqiReview(root, {
      ariaLabel: 'Review',
      title: 'Review',
      summary: '',
      moves: MOVES,
      analysis: {
        requestLabel: 'Sign in to request analysis',
        requestHref: '/account?tab=login&source=post-game',
        run,
      },
    });
    await settle();
    const link = () => root.querySelector<HTMLAnchorElement>('a.xiangqi-review__analyse');
    await vi.waitFor(() => expect(link()).not.toBeNull());
    expect(link()?.textContent).toBe('Sign in to see this for your game');

    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link()!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(document.querySelector('.inline-sign-in-dialog')?.getAttribute('data-source')).toBe(
      'post-game',
    );
    await vi.waitFor(() => expect(finish).not.toBeNull());
    document.querySelector<HTMLButtonElement>('.inline-sign-in-close')!.click();
    expect(link()).not.toBeNull();

    finish = null;
    link()!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    await vi.waitFor(() => expect(finish).not.toBeNull());
    finish!();
    expect(document.querySelector('.inline-sign-in-overlay')).toBeNull();
    expect(link()).toBeNull();
    const request = root.querySelector<HTMLButtonElement>('button.xiangqi-review__analyse');
    expect(request?.textContent).toBe('Request computer analysis');
    expect(run).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/game/xiangqi/room-1/review');

    request!.click();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
