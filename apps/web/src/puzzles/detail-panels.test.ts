import {
  applyStandardXiangqiMove,
  parseStandardXiangqiFen,
  standardXiangqiEngineFen,
  XIANGQI_PUZZLES,
  type XiangqiColor,
  type XiangqiGameState,
  type XiangqiMove,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { track } from '../analytics.js';
import { parsePracticePositionParams } from '../practice-position-params.js';
import type { PuzzleSession } from './adapter.js';
import {
  feedbackPanel,
  puzzlePlayPosition,
  puzzleReportSlot,
  REPORT_THANKS_MS,
} from './detail-panels.js';
import { moveListPanel } from './move-list.js';

vi.mock('../analytics.js', () => ({ track: vi.fn() }));

function position(fen: string): XiangqiGameState {
  const parsed = parseStandardXiangqiFen(fen, 'play-position-test');
  if (!parsed.ok) throw new Error('invalid test position');
  return parsed.state;
}

function play(state: XiangqiGameState, move: XiangqiMove): XiangqiGameState {
  return applyStandardXiangqiMove(state, move);
}

function materialSession(side: XiangqiColor = 'red'): PuzzleSession {
  const initial = position(`r3k4/9/9/9/4p4/4P4/9/9/9/R3K4 ${side === 'red' ? 'w' : 'b'} - - 0 1`);
  const move: XiangqiMove = side === 'red' ? { from: 'a1', to: 'a10' } : { from: 'a10', to: 'a1' };
  return {
    puzzle: {
      id: `material-${side}`,
      variant: 'xiangqi',
      initial,
      sideToMove: side,
      title: 'Win a chariot',
      goal: { type: 'winning-advantage', winner: side },
      themes: [],
      motifs: [],
      solutionPlyCount: 1,
      rating: 1500,
      ratingProvisional: true,
    },
    state: play(initial, move),
    playedMoves: [move],
    solverMoves: [move],
    viewPly: 1,
    solved: true,
    failed: false,
    revealed: false,
    submitting: false,
    feedback: { kind: 'good', text: '' },
    qualitySessionId: 'play-position-test',
    selectedSquare: null,
    selectedDrop: null,
    draggingFrom: null,
    focusNext: false,
    vote: null,
    setupIntro: null,
  };
}

function panel(session: PuzzleSession): HTMLElement {
  const host = document.createElement('div');
  host.append(
    feedbackPanel(
      session,
      {
        index: 0,
        total: 2,
        hasPrevious: false,
        hasNext: true,
        goPrevious: vi.fn(),
        goNext: vi.fn(),
      },
      vi.fn(),
      { onHint: vi.fn(), onReveal: vi.fn(), onVote: vi.fn() },
      session.viewPly === 0 ? session.puzzle.initial : session.state,
    ),
  );
  const menu = document.createElement('div');
  menu.className = 'puzzle-phone-menu';
  const play = puzzlePlayPosition(
    session,
    session.viewPly === 0 ? session.puzzle.initial : session.state,
  );
  if (play) menu.append(play);
  host.append(menu);
  return host;
}

function playLink(el: HTMLElement): HTMLAnchorElement | null {
  return el.querySelector('[data-puzzle-play-position]');
}

afterEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('puzzle panel review', () => {
  it('opens reporting above the clipped trainer and returns focus on cancel', () => {
    const session = materialSession();
    const el = panel(session);
    document.body.append(el);
    const trigger = el.querySelector<HTMLButtonElement>('.puzzle-report-link')!;
    trigger.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.open).toBe(true);
    expect(
      [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => r.value),
    ).toEqual(['wrong-solution', 'second-winning-move', 'wrong-theme', 'other']);
    // Autoplay or a vote may rebuild the trainer while the report is open.
    const replacement = panel(session);
    el.replaceWith(replacement);
    expect(dialog.open).toBe(true);
    expect(dialog.isConnected).toBe(true);
    const cancel = [...dialog.querySelectorAll('button')].find(
      (button) => button.textContent === 'Cancel',
    )!;
    cancel.click();
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(replacement.querySelector('.puzzle-report-link'));
    replacement.remove();
  });

  it('sends the chosen reason and note, thanks in place, then closes itself', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ reported: true }), { status: 201 });
      }),
    );
    const session = materialSession();
    const el = panel(session);
    document.body.append(el);
    const trigger = el.querySelector<HTMLButtonElement>('.puzzle-report-link')!;
    trigger.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    const radios = [...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.filter((r) => r.checked).map((r) => r.value)).toEqual(['wrong-solution']);
    // The whole card is the target: a tap on its hint picks the reason.
    radios[2]!.closest('label')!.querySelector<HTMLElement>('.puzzle-report-choice-hint')!.click();
    expect(radios[2]!.checked).toBe(true);
    const note = dialog.querySelector('textarea')!;
    note.value = '  The cannon check fits better  ';
    note.dispatchEvent(new Event('input'));
    vi.useFakeTimers();
    try {
      dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.waitFor(() =>
        expect(dialog.querySelector<HTMLFormElement>('.puzzle-report-form')!.hidden).toBe(true),
      );
      expect(sent).toEqual([
        {
          reason: 'wrong-theme',
          deviceId: expect.any(String),
          moves: [{ from: 'a1', to: 'a10' }],
          note: 'The cannon check fits better',
        },
      ]);
      const done = dialog.querySelector<HTMLElement>('.puzzle-report-done')!;
      expect(done.hidden).toBe(false);
      expect(done.textContent).toBe("Thanks, we'll take a look.");
      expect(trigger.disabled).toBe(true);
      expect(dialog.open).toBe(true);
      vi.advanceTimersByTime(REPORT_THANKS_MS);
      expect(dialog.open).toBe(false);
      expect(dialog.isConnected).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      el.remove();
    }
  });

  it('leaves a blank note out of the report', async () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ reported: true }), { status: 201 });
      }),
    );
    const el = panel(materialSession());
    document.body.append(el);
    el.querySelector<HTMLButtonElement>('.puzzle-report-link')!.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    const note = dialog.querySelector('textarea')!;
    note.value = '   ';
    note.dispatchEvent(new Event('input'));
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).not.toHaveProperty('note');
    expect(sent[0]!.reason).toBe('wrong-solution');
    dialog.close();
    vi.unstubAllGlobals();
    el.remove();
  });
  it.each(['red', 'black'] as const)('groups failed %s tries as numbered variations', (side) => {
    const session = materialSession(side);
    const from = side === 'red' ? 'a1' : 'a10';
    session.wrongTries = [
      { ply: 0, move: { from, to: 'a2' } },
      { ply: 0, move: { from, to: 'a3' } },
      { ply: 0, move: { from, to: 'a2' } },
    ];
    const list = moveListPanel(session);
    const groups = list.querySelectorAll('.puzzle-move-variations');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.children).toHaveLength(2);
    expect(
      [...groups[0]!.querySelectorAll('.puzzle-move-variation-number')].map((e) => e.textContent),
    ).toEqual([side === 'black' ? '1…' : '1.', side === 'black' ? '1…' : '1.']);
    expect(groups[0]!.querySelectorAll('.puzzle-move-cell--wrong')).toHaveLength(2);
    expect(groups[0]!.querySelector('.puzzle-move-number')).toBeNull();
  });
});

// #1464: a thumbs down offers the report reasons in place, one tap each.
describe('puzzle report after a thumbs down', () => {
  // A trainer that re-renders on a vote, as the page does.
  function liveTrainer(session: PuzzleSession) {
    const host = document.createElement('div');
    const onVote = vi.fn();
    const render = () => {
      host.replaceChildren(
        feedbackPanel(
          session,
          {
            index: 0,
            total: 2,
            hasPrevious: false,
            hasNext: true,
            goPrevious: vi.fn(),
            goNext: vi.fn(),
          },
          render,
          { onHint: vi.fn(), onReveal: vi.fn(), onVote },
          session.state,
        ),
      );
    };
    render();
    document.body.append(host);
    return { host, onVote };
  }
  const vote = (host: HTMLElement, kind: 'up' | 'down') =>
    host.querySelector<HTMLButtonElement>(`.puzzle-vote-button--${kind}`)!.click();
  const reasons = (host: HTMLElement) =>
    [...host.querySelectorAll<HTMLButtonElement>('.puzzle-report-quick-reason')].map(
      (button) => button.textContent,
    );
  const opened = () =>
    vi.mocked(track).mock.calls.filter(([name]) => name === 'puzzle_report_opened');
  const reportFetch = (status = 201) => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return new Response('{}', { status });
      }),
    );
    return sent;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('shows the reasons after a thumbs down, in place of the Report link', () => {
    const { host, onVote } = liveTrainer(materialSession());
    expect(reasons(host)).toEqual([]);
    vote(host, 'down');
    expect(onVote).toHaveBeenCalledWith('down');
    const slot = host.querySelector('.puzzle-solved-panel > .puzzle-report')!;
    expect(reasons(host)).toEqual([
      'Wrong solution',
      'A second winning move',
      'Wrong theme',
      'Other',
    ]);
    expect(slot.querySelector('.puzzle-report-link')).toBeNull();
    expect(host.querySelector('.puzzle-vote-prompt')?.textContent).toBe(
      'What is wrong with this puzzle?',
    );
    // Taking the thumb back puts the link back.
    vote(host, 'down');
    expect(reasons(host)).toEqual([]);
    expect(host.querySelector('.puzzle-report-link')?.textContent).toBe('Report a problem');
  });

  it('shows nothing new after a thumbs up', () => {
    const { host, onVote } = liveTrainer(materialSession());
    vote(host, 'up');
    expect(onVote).toHaveBeenCalledWith('up');
    expect(reasons(host)).toEqual([]);
    expect(host.querySelector('.puzzle-report-link')?.textContent).toBe('Report a problem');
    expect(host.querySelector('.puzzle-vote-prompt')?.textContent).toBe('Thanks for the feedback!');
    expect(opened()).toEqual([]);
  });

  it('sends one tap through the report route and says it was sent', async () => {
    const sent = reportFetch();
    const session = materialSession();
    const { host } = liveTrainer(session);
    vote(host, 'down');
    host
      .querySelector<HTMLButtonElement>(
        '.puzzle-report-quick-reason[data-report-reason="wrong-theme"]',
      )!
      .click();
    await vi.waitFor(() =>
      expect(host.querySelector('.puzzle-report-link')?.textContent).toBe(
        'Report sent. Thank you.',
      ),
    );
    // The same request the dialog sends: reason, device and moves, no note.
    expect(sent).toEqual([
      {
        url: `/api/puzzles/${session.puzzle.id}/report`,
        body: {
          reason: 'wrong-theme',
          deviceId: expect.any(String),
          moves: [{ from: 'a1', to: 'a10' }],
        },
      },
    ]);
    const link = host.querySelector<HTMLButtonElement>('.puzzle-report-link')!;
    expect(link.disabled).toBe(true);
    expect(link.getAttribute('role')).toBe('status');
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(host.querySelector('.puzzle-vote-prompt')?.textContent).toBe('Thanks for the feedback!');
    // Still a vote: the thumb stays down, and a re-render keeps it sent.
    expect(session.vote).toBe('down');
    vote(host, 'up');
    vote(host, 'down');
    expect(reasons(host)).toEqual([]);
    expect(host.querySelector('.puzzle-report-link')?.textContent).toBe('Report sent. Thank you.');
  });

  it('falls back to the dialog with the error when a one-tap send fails', async () => {
    const sent = reportFetch(500);
    const { host } = liveTrainer(materialSession());
    vote(host, 'down');
    host
      .querySelector<HTMLButtonElement>('.puzzle-report-quick-reason[data-report-reason="other"]')!
      .click();
    await vi.waitFor(() => expect(document.querySelector('dialog[open]')).not.toBeNull());
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
    expect(sent).toHaveLength(1);
    expect(dialog.querySelector('.puzzle-report-error')?.textContent).toBe(
      'Could not send the report. Please try again.',
    );
    expect(dialog.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value).toBe(
      'other',
    );
    dialog.close();
  });

  it('counts each showing of the reasons once, by where it came from', () => {
    const session = materialSession();
    const { host } = liveTrainer(session);
    host.querySelector<HTMLButtonElement>('.puzzle-report-link')!.click();
    expect(opened()).toEqual([
      ['puzzle_report_opened', { puzzle_id: session.puzzle.id, source: 'control' }],
    ]);
    document.querySelector<HTMLDialogElement>('dialog[open]')!.close();

    const phone = puzzleReportSlot(session, 'phone');
    host.append(phone);
    phone.querySelector<HTMLButtonElement>('.puzzle-report-link')!.click();
    expect(opened().at(-1)).toEqual([
      'puzzle_report_opened',
      { puzzle_id: session.puzzle.id, source: 'phone_panel' },
    ]);
    document.querySelector<HTMLDialogElement>('dialog[open]')!.close();

    vote(host, 'down');
    expect(opened().at(-1)).toEqual([
      'puzzle_report_opened',
      { puzzle_id: session.puzzle.id, source: 'thumbs_down' },
    ]);
    // Re-renders while the reasons stay up are the same showing.
    expect(opened()).toHaveLength(3);
    vote(host, 'up');
    expect(opened()).toHaveLength(3);
  });

  it('offers the reasons in the phone row too, once the thumb is down', () => {
    const session = materialSession();
    const { host } = liveTrainer(session);
    vote(host, 'down');
    const phone = puzzleReportSlot(session, 'phone');
    expect(phone.dataset.reportPlacement).toBe('phone');
    expect(phone.querySelectorAll('.puzzle-report-quick-reason')).toHaveLength(4);
    expect(host.querySelectorAll('.puzzle-report-quick-reason')).toHaveLength(4);
  });
});

describe('play the displayed puzzle position', () => {
  it.each(['red', 'black'] as const)(
    'hands the final material position to practice as %s',
    (side) => {
      const session = materialSession(side);
      const el = panel(session);
      const link = playLink(el);
      expect(link).not.toBeNull();
      const url = new URL(link!.href);
      expect(url.pathname).toBe('/practice/position');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        fen:
          side === 'red'
            ? 'R3k4/9/9/9/4p4/4P4/9/9/9/4K4 b - - 0 1'
            : '4k4/9/9/9/4p4/4P4/9/9/9/r3K4 w - - 0 2',
        side,
        goal: 'mate',
      });
      expect(parsePracticePositionParams(url.searchParams).ok).toBe(true);
      expect(link!.closest('.puzzle-solved-panel')).toBeNull();
      expect(link!.closest('.puzzle-phone-menu')).not.toBeNull();
      // A quiet link under Next puzzle, never in the vote row.
      expect(link!.closest('.puzzle-vote-actions')).toBeNull();
      expect(el.querySelector('.puzzle-continue-button')).not.toBeNull();
      expect(el.querySelectorAll('.puzzle-vote-actions button')).toHaveLength(2);
      expect(link!.querySelector('.ui-icon-play-engine')).not.toBeNull();
      expect(link!.textContent).toBe('Play the computer');
      expect(link!.getAttribute('style')).toBeNull();
      expect(link!.target).toBe('_blank');
      expect(link!.rel).toBe('noopener');
    },
  );

  it.each([false, true])('follows a replay step back after solve/reveal (%s)', (revealed) => {
    const session = materialSession();
    session.revealed = revealed;
    const finalHref = playLink(panel(session))!.href;
    session.viewPly -= 1;
    const link = playLink(panel(session));
    expect(link).not.toBeNull();
    expect(link!.href).not.toBe(finalHref);
    expect(new URL(link!.href).searchParams.get('fen')).toBe(
      standardXiangqiEngineFen(session.puzzle.initial as XiangqiGameState),
    );
    expect(link!.closest('.puzzle-vote-actions')).toBeNull();
    expect(link!.target).toBe('_blank');
    link!.addEventListener('click', (event) => event.preventDefault());
    link!.click();
    expect(track).toHaveBeenCalledExactlyOnceWith('puzzle_play_position', {
      puzzle_id: session.puzzle.id,
      outcome: revealed ? 'revealed' : 'solved',
      ply: 0,
    });
  });

  it.each(['solved', 'failed', 'revealed'] as const)(
    'tracks one click with outcome %s',
    (outcome) => {
      const session = materialSession();
      session.failed = outcome !== 'solved';
      session.solved = outcome !== 'revealed';
      session.revealed = outcome === 'revealed';
      const el = panel(session);
      expect(track).not.toHaveBeenCalled();
      const link = playLink(el);
      expect(link).not.toBeNull();
      // Prevent navigation while exercising the real click listener.
      link!.addEventListener('click', (event) => event.preventDefault());
      link!.click();
      expect(track).toHaveBeenCalledExactlyOnceWith('puzzle_play_position', {
        puzzle_id: session.puzzle.id,
        outcome,
        ply: 1,
      });
    },
  );

  it.each([false, true])('omits a finished mate after solve/reveal (%s)', (revealed) => {
    const puzzle = XIANGQI_PUZZLES.find((entry) => entry.goal.type === 'checkmate')!;
    const session = materialSession();
    session.state = puzzle.solution.reduce(play, puzzle.initial);
    session.puzzle.initial = puzzle.initial;
    expect(session.state.status.type).toBe('finished');
    session.revealed = revealed;
    expect(playLink(panel(session))).toBeNull();
    // A finished live state must not hide a playable earlier board position.
    session.viewPly = 0;
    expect(playLink(panel(session))).not.toBeNull();
  });

  it('also omits a no-move position whose parsed status still says playing', () => {
    const session = materialSession();
    session.puzzle.initial = position('3k5/3R5/3R5/9/9/9/9/9/9/4K4 b - - 0 1');
    session.viewPly = 0;
    expect(session.puzzle.initial.status.type).toBe('playing');
    expect(playLink(panel(session))).toBeNull();
  });

  it('does not offer practice during an unfinished failed attempt', () => {
    const session = materialSession();
    session.solved = false;
    session.failed = true;
    expect(playLink(panel(session))).toBeNull();
  });

  it('does not send another variant to the xiangqi practice route', () => {
    const session = materialSession();
    session.puzzle.variant = 'jungle';
    expect(playLink(panel(session))).toBeNull();
  });

  it.each([
    ['en', 'Play the computer'],
    ['zh-Hans', '与电脑对弈'],
    ['zh-Hant', '與電腦對弈'],
  ])('localizes the action for %s', (locale, label) => {
    window.history.replaceState(
      null,
      '',
      locale === 'en' ? '/puzzles' : `/${locale.toLowerCase()}/puzzles`,
    );
    const link = playLink(panel(materialSession()));
    expect(link?.title).toBe(label);
    expect(link?.getAttribute('aria-label')).toBe(label);
    expect(link?.textContent).toBe(label);
    expect(new URL(link!.href).pathname).toBe('/practice/position');
  });
});
