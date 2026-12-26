import { endgameEntryState, XIANGQI_ENDGAME_CORPUS, type XiangqiGameState } from '@mistboard/game';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CevalLoadProgress } from './engine/ceval-types.js';
import {
  createXiangqiPracticeEngine,
  PRACTICE_ENGINE_QUIET_MS,
} from './xiangqi-practice-engine.js';

const start = endgameEntryState(XIANGQI_ENDGAME_CORPUS[0]!);
const answer = { cp: 100, mate: null, bestUci: 'a0a1' };

type Handle = ReturnType<NonNullable<Parameters<typeof createXiangqiPracticeEngine>[1]>>;
type Progress = (progress: CevalLoadProgress) => void;

function fakeHandle(preload: (onProgress?: Progress) => Promise<void>) {
  const dispose = vi.fn();
  return { handle: { preload, dispose } as unknown as Handle, dispose };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('a download that goes silent is given up on', async () => {
  const { handle } = fakeHandle(() => new Promise(() => {}));
  const engine = createXiangqiPracticeEngine(
    {},
    () => handle,
    async () => answer,
  );
  const failed = expect(engine.evaluate(start)).rejects.toThrow('load went quiet');
  await vi.advanceTimersByTimeAsync(PRACTICE_ENGINE_QUIET_MS + 1);
  await failed;
});

test('a slow download that keeps moving is left alone', async () => {
  let onProgress: Progress = () => {};
  let finish = (): void => {};
  const { handle } = fakeHandle((listener) => {
    onProgress = listener ?? onProgress;
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  });
  const engine = createXiangqiPracticeEngine(
    {},
    () => handle,
    async () => answer,
  );
  const seen: (number | null)[] = [];
  engine.onLoadProgress((progress) => seen.push(progress?.loaded ?? null));
  const pending = engine.evaluate(start);
  for (let chunk = 1; chunk <= 6; chunk += 1) {
    await vi.advanceTimersByTimeAsync(PRACTICE_ENGINE_QUIET_MS - 1_000);
    onProgress({ loaded: chunk, total: 6 } as CevalLoadProgress);
  }
  finish();
  await expect(pending).resolves.toEqual(answer);
  expect(seen).toEqual([1, 2, 3, 4, 5, 6, null]);
});

test('a search that goes silent is given up on too', async () => {
  const { handle } = fakeHandle(async () => {});
  const engine = createXiangqiPracticeEngine(
    {},
    () => handle,
    () => new Promise(() => {}),
  );
  const failed = expect(engine.evaluate(start)).rejects.toThrow('search went quiet');
  await vi.advanceTimersByTimeAsync(PRACTICE_ENGINE_QUIET_MS + 1);
  await failed;
});

test('restart throws the failed engine away and loads a new one', async () => {
  const broken = fakeHandle(async () => {
    throw new Error('offline');
  });
  const working = fakeHandle(async () => {});
  const handles = [broken.handle, working.handle];
  const engine = createXiangqiPracticeEngine(
    {},
    () => handles.shift()!,
    async () => answer,
  );
  await expect(engine.evaluate(start)).rejects.toThrow('offline');
  engine.restart();
  expect(broken.dispose).toHaveBeenCalledOnce();
  await expect(engine.evaluate(start)).resolves.toEqual(answer);
});

test('a finished position needs no engine download', async () => {
  const preload = vi.fn(() => new Promise<void>(() => {}));
  const { handle } = fakeHandle(preload);
  const engine = createXiangqiPracticeEngine(
    {},
    () => handle,
    async () => answer,
  );
  const finished = { ...start, status: { type: 'checkmate' } } as unknown as XiangqiGameState;
  await expect(engine.evaluate(finished)).resolves.toEqual(answer);
  expect(preload).not.toHaveBeenCalled();
});
