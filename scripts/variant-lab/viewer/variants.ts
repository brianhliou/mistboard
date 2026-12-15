// One entry per lab variant the viewer can replay. An entry turns a lab
// result file into boards through the variant's own rule kernel, so a record
// that does not replay fails loudly here as it would in a test.
import type { GameSetBoard } from '../../../apps/web/src/article-game-set.js';
import { replayHordeXiangqiRecord } from '../../../apps/web/src/horde-xiangqi-replay.js';

export type LabGame = {
  nodes?: number;
  plies: number;
  winner: string | null;
  reason: string;
  moves: string[];
};

export type LabFile = {
  variant: string;
  rules: Record<string, string | number | boolean>;
  /** The start array as a FEN placement. */
  start?: string;
  tally?: Record<string, number>;
  games: LabGame[];
};

export type LabViewVariant = {
  /** What the two sides are called in a result line. */
  sides: { red: string; black: string };
  /** Crossed-soldier art from the first rank. */
  veteran?: (file: LabFile) => boolean;
  replay: (file: LabFile, game: LabGame) => GameSetBoard[];
};

export const LAB_VIEW_VARIANTS: Record<string, LabViewVariant> = {
  'horde-xiangqi': {
    sides: { red: 'Horde', black: 'Army' },
    veteran: (file) => file.rules.soldiers === 'veteran',
    replay: (file, game) =>
      replayHordeXiangqiRecord({
        // The engine's letter for a veteran soldier is V; the kernel reads P.
        placement: (file.start ?? '').replace(/V/g, 'P'),
        moves: game.moves.join(' '),
        veteran: file.rules.soldiers === 'veteran',
        general: file.rules.general !== undefined && file.rules.general !== 'none',
        progressClock: Number(file.rules.progressClock ?? 120),
        red: '',
        black: '',
        event: '',
        resultText: '',
      }).states.map((state) => state.board),
  },
};
