// The browser engine behind a practice exercise: loading it, saying how far the
// download is, and giving up on it when it goes quiet.
//
// The net is ~11 MB. On a slow connection that is minutes, and a load or a
// search that never settles is not an error by itself, so without the watch
// below a learner waits on a board that will never answer. Quiet is measured
// from the last sign of life (a download chunk, a search update), never from the
// start: a slow download that is still moving is left alone.

import type { XiangqiGameState } from '@mistboard/game';
import { track } from '../analytics.js';
import { createCeval } from './engine/ceval.js';
import type { CevalHandle, CevalLoadProgress } from './engine/ceval-types.js';
import type { PracticeEval } from './practice-play.js';
import { evaluateXiangqiForPractice } from './xiangqi-practice.js';

/** No download chunk and no search update for this long means it has stopped. */
export const PRACTICE_ENGINE_QUIET_MS = 45_000;

export interface XiangqiPracticeEngine {
  evaluate(truth: XiangqiGameState): Promise<PracticeEval>;
  /** Throw the engine away after a failure; the next evaluate loads a new one. */
  restart(): void;
  /** Download progress while the net is coming over the network, null once the
   *  engine is up. Never called when the net was already cached. */
  onLoadProgress(listener: (progress: CevalLoadProgress | null) => void): void;
}

export function createXiangqiPracticeEngine(
  /** Sent with the engine events, so they join the exercise's own. */
  props: Record<string, string | undefined> = {},
  create: () => CevalHandle = () => createCeval('xiangqi'),
  evaluatePosition: typeof evaluateXiangqiForPractice = evaluateXiangqiForPractice,
): XiangqiPracticeEngine {
  let ceval = create();
  let loaded = false;
  let listener: ((progress: CevalLoadProgress | null) => void) | null = null;

  async function load(): Promise<void> {
    if (loaded) return;
    const handle = ceval;
    const startedAt = Date.now();
    let last: CevalLoadProgress | null = null;
    try {
      await untilQuiet('load', (alive) =>
        handle.preload((progress) => {
          alive();
          if (handle !== ceval) return;
          last = progress;
          listener?.(progress);
        }),
      );
    } catch (error) {
      report('load', startedAt, last);
      throw error;
    } finally {
      if (handle === ceval) listener?.(null);
    }
    if (handle !== ceval) return;
    loaded = true;
    track('practice_engine_ready', {
      ...props,
      ms: Date.now() - startedAt,
      downloaded: last !== null,
    });
  }

  function report(stage: string, startedAt: number, last: CevalLoadProgress | null): void {
    track('practice_engine_failed', {
      ...props,
      stage,
      ms: Date.now() - startedAt,
      ...(last === null ? {} : { loadedBytes: last.loaded, totalBytes: last.total }),
    });
  }

  return {
    async evaluate(truth) {
      // A finished position needs no search, so a mate counts without an engine.
      if (truth.status.type === 'playing') await load();
      const startedAt = Date.now();
      try {
        return await untilQuiet('search', (alive) =>
          evaluatePosition(ceval, truth, undefined, alive),
        );
      } catch (error) {
        report('search', startedAt, null);
        throw error;
      }
    },
    restart() {
      ceval.dispose();
      ceval = create();
      loaded = false;
      listener?.(null);
    },
    onLoadProgress(next) {
      listener = next;
    },
  };
}

/** Settle with `work`, or reject once it has shown no sign of life for a while. */
function untilQuiet<T>(stage: string, work: (alive: () => void) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const alive = (): void => {
      clearTimeout(timer);
      timer = setTimeout(
        () => reject(new Error(`practice engine: ${stage} went quiet`)),
        PRACTICE_ENGINE_QUIET_MS,
      );
    };
    alive();
    work(alive).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
