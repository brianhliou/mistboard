// The "Learn from your mistakes" box (lichess retroView): a title strip with the
// n / N counter and a close button, then one feedback card per state. Pure
// rendering over a RetroController; the host re-calls update() whenever the
// retro state or the position changes.
import './retro.css';
import { type I18nKey, t } from '../i18n/catalog.js';
import { seatDiscEl } from '../seat-disc.js';
import type { RetroController, RetroSide } from './retro.js';
import type { ReviewInk } from './review-seat-colors.js';

export interface RetroPanelOptions<Node> {
  /** "21… h8-e8" for the fault / solution move. */
  labelFor(node: Node): string;
  onClose(): void;
  /** Review the other side's mistakes. Only available on the analysis board. */
  onFlip?: () => void;
  /**
   * The ink this side's disc paints. `ctrl.side` is a move-order SLOT named
   * 'red'/'black', so using it directly gave a chess player a red disc; the host
   * resolves the real ink through reviewColorForSeat and passes it here.
   */
  discInk?: ReviewInk;
  /** What the prompts call this side and the other one. Usually the disc's ink;
   *  the Jungle family's second side has a disc slot named 'black' and is
   *  called Blue. Omitted, the slot names (xiangqi's own colours). */
  sideInk?: ReviewInk;
  otherInk?: ReviewInk;
}

export interface RetroPanel {
  el: HTMLElement;
  update(): void;
}

type InkKeys = Record<ReviewInk, I18nKey>;

// Whole sentences per colour, never a colour interpolated into one.
const FIND_BETTER: InkKeys = {
  red: 'review.retroFindBetterRed',
  black: 'review.retroFindBetterBlack',
  white: 'review.retroFindBetterWhite',
  blue: 'review.retroFindBetterBlue',
};
const TRY_ANOTHER: InkKeys = {
  red: 'review.retroTryAnotherRed',
  black: 'review.retroTryAnotherBlack',
  white: 'review.retroTryAnotherWhite',
  blue: 'review.retroTryAnotherBlue',
};
const NONE_FOUND: InkKeys = {
  red: 'review.retroNoneRed',
  black: 'review.retroNoneBlack',
  white: 'review.retroNoneWhite',
  blue: 'review.retroNoneBlue',
};
const DONE: InkKeys = {
  red: 'review.retroDoneRed',
  black: 'review.retroDoneBlack',
  white: 'review.retroDoneWhite',
  blue: 'review.retroDoneBlue',
};
const REVIEW_SIDE: InkKeys = {
  red: 'review.retroReviewRed',
  black: 'review.retroReviewBlack',
  white: 'review.retroReviewWhite',
  blue: 'review.retroReviewBlue',
};

/** "Review Red's mistakes", for the side of that colour. */
export function retroReviewLabel(ink: ReviewInk): string {
  return t(REVIEW_SIDE[ink]);
}

export function createRetroPanel<Node>(
  ctrl: RetroController<Node>,
  opts: RetroPanelOptions<Node>,
): RetroPanel {
  const el = document.createElement('section');
  el.className = 'retro-box';
  el.setAttribute('aria-label', t('review.retroTitle'));

  const title = document.createElement('div');
  title.className = 'retro-box__title';
  const titleText = document.createElement('span');
  titleText.textContent = t('review.retroTitle');
  const counter = document.createElement('span');
  counter.className = 'retro-box__counter';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'retro-box__close';
  close.setAttribute('aria-label', t('review.retroClose'));
  close.innerHTML =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  close.addEventListener('click', opts.onClose);
  title.append(titleText, counter, close);

  const body = document.createElement('div');
  body.className = 'retro-box__feedback';
  body.setAttribute('aria-live', 'polite');
  el.append(title, body);

  const sideInk: ReviewInk = opts.sideInk ?? ctrl.side;
  const otherInk: ReviewInk = opts.otherInk ?? (ctrl.side === 'red' ? 'black' : 'red');

  function link(label: string, onClick: () => void, className = 'retro-box__choice'): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function choices(...items: HTMLElement[]): HTMLElement {
    const row = document.createElement('div');
    row.className = 'retro-box__choices';
    row.append(...items);
    return row;
  }

  function skipOrView(): HTMLElement {
    return choices(
      link(t('review.retroViewSolution'), () => ctrl.viewSolution()),
      link(t('review.retroSkip'), () => ctrl.skip()),
    );
  }

  function card(icon: HTMLElement | null, ...lines: HTMLElement[]): HTMLElement {
    const player = document.createElement('div');
    player.className = 'retro-box__player';
    if (icon) player.append(icon);
    const instruction = document.createElement('div');
    instruction.className = 'retro-box__instruction';
    instruction.append(...lines);
    player.append(instruction);
    return player;
  }

  function sideDisc(): HTMLElement {
    return seatDiscEl(opts.discInk ?? ctrl.side, 'retro-box__disc');
  }

  function mark(text: string, tone: 'win' | 'fail' | 'off'): HTMLElement {
    const icon = document.createElement('span');
    icon.className = `retro-box__icon retro-box__icon--${tone}`;
    icon.textContent = text;
    return icon;
  }

  function strong(text: string): HTMLElement {
    const node = document.createElement('strong');
    node.textContent = text;
    return node;
  }

  function em(text: string): HTMLElement {
    const node = document.createElement('em');
    node.textContent = text;
    return node;
  }

  function nextButton(): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'retro-box__continue';
    button.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
    const label = document.createElement('span');
    label.textContent = t('review.retroNext');
    button.append(label);
    button.addEventListener('click', () => ctrl.jumpToNext());
    return button;
  }

  function progressBar(): HTMLElement {
    const progress = document.createElement('div');
    progress.className = 'retro-box__progress';
    return progress;
  }

  function renderEnd(): HTMLElement[] {
    const [, total] = ctrl.completion();
    const nothing = total === 0;
    const message = nothing ? t(NONE_FOUND[sideInk]) : t(DONE[sideInk]);
    const links: HTMLElement[] = [];
    if (!nothing) links.push(link(t('review.retroDoItAgain'), () => ctrl.reset()));
    if (opts.onFlip) {
      links.push(link(retroReviewLabel(otherInk), opts.onFlip));
    }
    const lines = [em(message)];
    // The summary still counts these, so say where they went.
    const leftOut = ctrl.leftOut();
    if (leftOut > 0) lines.push(em(t('review.retroLeftOut', { count: leftOut })));
    return [card(sideDisc(), ...lines, choices(...links))];
  }

  function render(): HTMLElement[] {
    const current = ctrl.current();
    const fb = ctrl.feedback();
    if (!current) return renderEnd();
    switch (fb) {
      case 'find':
        return [
          card(
            sideDisc(),
            strong(t('review.retroWasPlayed', { move: opts.labelFor(current.fault.node) })),
            em(t(FIND_BETTER[sideInk])),
            skipOrView(),
          ),
        ];
      case 'offTrack':
        return [
          card(
            mark('!', 'off'),
            strong(t('review.retroBrowsedAway')),
            choices(link(t('review.retroResume'), () => ctrl.jumpToNext())),
          ),
        ];
      case 'fail':
        return [
          card(
            mark('✗', 'fail'),
            strong(t('review.retroYouCanDoBetter')),
            em(t(TRY_ANOTHER[sideInk])),
            skipOrView(),
          ),
        ];
      case 'win':
        return [card(mark('✓', 'win'), strong(t('review.retroGoodMove'))), nextButton()];
      case 'view':
        return [
          card(
            mark('✓', 'win'),
            strong(t('review.retroSolution')),
            em(
              t(ctrl.solutionIsBest() ? 'review.retroBestWas' : 'review.retroBetterWas', {
                move: opts.labelFor(current.solution.node),
              }),
            ),
          ),
          nextButton(),
        ];
      case 'check':
        return [card(null, strong(t('review.retroChecking')), progressBar())];
      case 'eval': {
        // No local engine (Safari): the grader can never answer, so say so and
        // leave the two ways out on screen instead of a spinner forever.
        if (ctrl.engineUnavailable()) {
          return [card(mark('!', 'off'), strong(t('review.retroEngineUnavailable')), skipOrView())];
        }
        return [card(null, strong(t('review.retroEvaluating')), progressBar())];
      }
    }
  }

  function update(): void {
    const [solved, total] = ctrl.completion();
    counter.textContent = `${Math.min(solved + 1, total)} / ${total}`;
    const fb = ctrl.current() ? ctrl.feedback() : 'end';
    body.className = `retro-box__feedback retro-box__feedback--${fb}`;
    body.replaceChildren(...render());
  }

  update();
  return { el, update };
}

export type { RetroSide };
