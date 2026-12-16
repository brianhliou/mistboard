// Ladder step split test (#1432): after a seated win over a ladder bot with a
// stronger rung above it, does making "Challenge <next bot>" the first, filled
// post-game button (Rematch moved under it as the outline) get more people to
// step up a level? Browsers split 50/50:
//   control  today's post-game panel;
//   test     the next-bot challenge leads and Rematch follows it
//            (postgame-panel.ts). Losses, draws, PvP and top-rung wins show no
//            next-bot button, so they are the same in both arms.
//
// The arm is drawn here, once per browser, and kept in localStorage. It does
// not wait on a PostHog flag (the SDK loads late and never for a Do Not Track
// browser), and it never flips: once a page knows its arm it keeps it, and with
// storage blocked the draw holds for the page. Every event carries it as the
// `ladder_step_arm` super property and the game lifecycle events carry it
// explicitly (analytics.ts).

export const LADDER_STEP_ARM_PROPERTY = 'ladder_step_arm';

export type LadderStepArm = 'control' | 'test';

const STORAGE_KEY = 'mistboard.ladderStepArm';

// The arm this page settled on; later reads never change it.
let pageArm: LadderStepArm | null = null;

// A test pin lives on globalThis so it survives vi.resetModules(), which gives a
// test a fresh copy of this module. Nothing sets it outside tests.
const TEST_PIN = Symbol.for('mistboard.ladderStepArmTestPin');
type PinHolder = { [TEST_PIN]?: LadderStepArm };

function isArm(value: unknown): value is LadderStepArm {
  return value === 'control' || value === 'test';
}

/** This browser's arm, drawn on first use: a `random()` under 0.5 is control,
 *  0.5 and up is test. `random` is injectable for tests. */
export function ladderStepArm(random: () => number = Math.random): LadderStepArm {
  if (pageArm) return pageArm;
  const pinned = (globalThis as PinHolder)[TEST_PIN];
  if (pinned) {
    pageArm = pinned;
    return pinned;
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (isArm(stored)) {
      pageArm = stored;
      return stored;
    }
  } catch {
    // Storage blocked: draw for this page only.
  }
  const arm: LadderStepArm = random() < 0.5 ? 'control' : 'test';
  pageArm = arm;
  try {
    window.localStorage.setItem(STORAGE_KEY, arm);
  } catch {
    // Storage blocked: the page keeps its draw.
  }
  return arm;
}

// Tests only: forget the page's arm and the stored one.
export function resetLadderStepArmForTests(): void {
  pageArm = null;
  delete (globalThis as PinHolder)[TEST_PIN];
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked.
  }
}

// Tests only: hold this page at `arm` without touching storage. The web test
// setup pins control before every test, so a panel test sees today's panel
// unless it asks for the test arm.
export function pinLadderStepArmForTests(arm: LadderStepArm): void {
  pageArm = arm;
  (globalThis as PinHolder)[TEST_PIN] = arm;
}
