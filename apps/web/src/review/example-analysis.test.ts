// The signed-out example analysis: a fixed game's figures above the sign-in
// link, only where a viewer has to sign in and no analysis exists yet.
import type { XiangqiMove } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { track } from '../analytics.js';
import { setInlineSignInFormLoaderForTest } from '../inline-sign-in.js';
import type { AuthUser } from '../site-shell.js';
import { createExampleAnalysis } from './example-analysis.js';
import { EXAMPLE_CENTIPAWNS, EXAMPLE_MOVES } from './example-analysis-data.js';
import { computeGameAnalysis } from './game-analysis.js';
import { mountXiangqiReview } from './xiangqi-review.js';

vi.mock('../analytics.js', async (original) => ({
  ...(await original<typeof import('../analytics.js')>()),
  track: vi.fn(),
}));

const MOVES = [
  { from: 'h3', to: 'e3' },
  { from: 'h10', to: 'g8' },
] as XiangqiMove[];

const saved = computeGameAnalysis({
  engineId: 'test',
  depth: 9,
  plies: [0, 1, 2].map((ply) => ({ ply, cp: 20, mate: null, best: null })),
});

type Analysis = NonNullable<Parameters<typeof mountXiangqiReview>[1]['analysis']>;

function mount(analysis: Partial<Analysis>): HTMLElement {
  const root = document.createElement('div');
  document.body.append(root);
  mountXiangqiReview(root, {
    ariaLabel: 'Review',
    title: 'Review',
    summary: '',
    moves: MOVES,
    analysis: { requestLabel: 'Sign in to request analysis', run: async () => saved, ...analysis },
  });
  return root;
}

const GUEST = { requestHref: '/account?tab=login&source=post-game' };
const example = (root: HTMLElement) => root.querySelector('.review-example-analysis');
const link = (root: HTMLElement) =>
  root.querySelector<HTMLAnchorElement>('a.xiangqi-review__analyse');
const events = () =>
  vi
    .mocked(track)
    .mock.calls.filter(([name]) => name.startsWith('signin_prompt'))
    .map(([name, props]) => [name, props]);

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => vi.mocked(track).mockClear());
afterEach(() => {
  setInlineSignInFormLoaderForTest(null);
  document.body.replaceChildren();
});

describe('example analysis', () => {
  it('shows the figures of the committed game', () => {
    const root = createExampleAnalysis();
    expect(EXAMPLE_CENTIPAWNS).toHaveLength(66);
    expect(EXAMPLE_MOVES.split(' ')).toHaveLength(43);
    expect(root.querySelector('.review-example-analysis__title')?.textContent).toBe(
      'Example from another game',
    );
    expect(root.querySelector('.review-example-analysis__note')?.textContent).toBe(
      '22 Hb5?? +1.1 Blunder. c7-e8 was best.',
    );
    const rows = [...root.querySelectorAll('tr')].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    expect(rows).toEqual([
      ['', 'Accuracy', 'Inaccuracies', 'Mistakes', 'Blunders'],
      ['Red', '93%', '1', '0', '1'],
      ['Black', '89%', '4', '2', '0'],
    ]);
    const chart = root.querySelector('[role="img"]');
    expect(chart?.querySelector('.advantage-chart__svg')).not.toBeNull();
    expect(chart?.getAttribute('aria-label')).toMatch(/^Advantage chart/);
  });
});

describe('example analysis in a finished game', () => {
  it('shows a guest the example and one sign-in link', async () => {
    const root = mount({ ...GUEST, fetchCached: async () => null });
    await vi.waitFor(() => expect(link(root)).not.toBeNull());
    expect(example(root)).not.toBeNull();
    expect(link(root)?.textContent).toBe('Sign in to see this for your game');
    expect(link(root)?.getAttribute('href')).toBe(GUEST.requestHref);
    expect(root.querySelectorAll('.xiangqi-review__analyse')).toHaveLength(1);
    // The example is not announced as a status.
    expect(example(root)?.closest('[role="status"]')).toBeNull();
    expect(events()).toEqual([['signin_prompt_shown', { prompt: 'example-analysis' }]]);
  });

  it('leaves a signed-in viewer the request button alone', async () => {
    const root = mount({
      requestLabel: 'Request computer analysis',
      fetchCached: async () => null,
    });
    await settle();
    expect(root.querySelector('button.xiangqi-review__analyse')?.textContent).toBe(
      'Request computer analysis',
    );
    expect(example(root)).toBeNull();
    expect(events()).toEqual([]);
  });

  it('shows a guest the saved analysis instead', async () => {
    const root = mount({ ...GUEST, fetchCached: async () => saved });
    await vi.waitFor(() => expect(root.querySelector('.advantage-chart')).not.toBeNull());
    await settle();
    expect(example(root)).toBeNull();
    expect(link(root)).toBeNull();
    expect(events()).toEqual([]);
  });

  it('keeps the plain link when saved work could not be read', async () => {
    const root = mount({
      ...GUEST,
      fetchCached: async () => {
        throw new Error('offline');
      },
    });
    await vi.waitFor(() => expect(link(root)).not.toBeNull());
    await settle();
    expect(link(root)?.textContent).toBe('Sign in to request analysis');
    expect(example(root)).toBeNull();
  });

  it('turns into the request button in place after sign-in', async () => {
    let finish: (() => void) | null = null;
    setInlineSignInFormLoaderForTest(async () => ({
      buildInlineLoginForm: (_source, onAuth) => {
        finish = () => onAuth({ id: 'user-inline' } as AuthUser);
        return document.createElement('div');
      },
    }));
    const root = mount(GUEST);
    await vi.waitFor(() => expect(link(root)).not.toBeNull());
    link(root)!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }),
    );
    expect(events().at(-1)).toEqual(['signin_prompt_clicked', { prompt: 'example-analysis' }]);
    await vi.waitFor(() => expect(finish).not.toBeNull());
    finish!();
    await settle();
    expect(link(root)).toBeNull();
    expect(example(root)).toBeNull();
    expect(root.querySelector('button.xiangqi-review__analyse')?.textContent).toBe(
      'Request computer analysis',
    );
    expect(events().filter(([name]) => name === 'signin_prompt_shown')).toHaveLength(1);
  });
});
