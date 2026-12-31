import { beforeEach } from 'vitest';
import { ANALYSIS_ENGINE_PREF_KEY } from './review/engine/analysis-engine-pref.js';

// happy-dom 21 rejects Animation.finished on cancel but misses the spec's
// PromiseIsHandled step. Browsers handle that base promise internally; only
// an unhandled derived promise (e.g. finished.then(...)) should report an error.
// https://w3c.github.io/web-animations/#canceling-an-animation
// Keep real animations and cancellation, including rejected finished promises.
if (typeof Animation !== 'undefined') {
  const cancelAnimation = Animation.prototype.cancel;
  Animation.prototype.cancel = function (): void {
    void this.finished.catch((error: unknown) => {
      if (!(error instanceof DOMException) || error.name !== 'AbortError') throw error;
    });
    cancelAnimation.call(this);
  };
}

// The analysis boards remember whether the engine was on
// (analysis-engine-pref.ts). Where a test file's storage lasts across its tests
// (Node 22 in CI), one test switching the engine on made the next board mount
// with it on, so that test's click turned it off. Every test starts from a
// first visit: the engine off. Go and Gomoku reviews each keep their own choice
// (go-review.ts, gomoku-review.ts), so theirs go by the shape of the key.
const REVIEW_ENGINE_CHOICE = /^mistboard\.review\..+\.localEngine$/;
beforeEach(() => {
  try {
    const storage = window.localStorage;
    storage.removeItem(ANALYSIS_ENGINE_PREF_KEY);
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) if (key && REVIEW_ENGINE_CHOICE.test(key)) storage.removeItem(key);
  } catch {
    // No storage in this environment: nothing is remembered either.
  }
});
