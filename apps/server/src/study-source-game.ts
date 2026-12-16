// The stored analysis of the finished site game a study chapter was made from,
// for study:analyse to copy into the chapter (study-analysis.ts, 'game' plans).
//
// The game is read through the same writer that makes a chapter from it
// (buildStudyFromGame): it refuses any game that is not finished, public and
// dealt by the site, so nothing here can reach a live game's deal or a
// private one. Only then are the game's cached analysis rows read, and only
// the cache: this never starts an engine run.

import { BANQI_SPEC_ID } from '@mistboard/game';
import {
  BANQI_ANALYSIS_DEPTH,
  BANQI_ANALYSIS_ENGINE_ID,
  BANQI_DECISIONS_ENGINE_ID,
  type BanqiDecision,
} from './banqi-analysis.js';
import {
  getGameAnalysis,
  getGameAnalysisBlob,
  type StoredPlyEval,
} from './persistence-game-analysis.js';
import type { SourceGameAnalysis } from './study-analysis.js';
import type { StudyBanqiDecision } from './study-chapter-decisions.js';
import { buildStudyFromGame, type StudyFromGameResult } from './study-from-game.js';

export type SourceGameReads = {
  build(variant: string, roomId: string): Promise<StudyFromGameResult>;
  analysis(roomId: string, engineId: string, depth: number): Promise<StoredPlyEval[] | null>;
  decisions(roomId: string, engineId: string, depth: number): Promise<BanqiDecision[] | null>;
};

const liveReads: SourceGameReads = {
  build: buildStudyFromGame,
  analysis: getGameAnalysis,
  decisions: (roomId, engineId, depth) =>
    getGameAnalysisBlob<BanqiDecision[]>(roomId, engineId, depth),
};

/** The engine id a copied chapter analysis carries, per variant. */
export const SOURCE_GAME_ENGINE_IDS: Readonly<Record<string, string>> = {
  [BANQI_SPEC_ID]: BANQI_ANALYSIS_ENGINE_ID,
};

/** A finished Banqi game's stored analysis and flip decisions, with its line
 *  spelled as a chapter made from it spells it; null when the game is missing,
 *  unfinished, private or imported, or has no stored analysis. */
export async function studySourceGameAnalysis(
  variant: string,
  roomId: string,
  reads: SourceGameReads = liveReads,
): Promise<SourceGameAnalysis | null> {
  if (variant !== BANQI_SPEC_ID) return null;
  const built = await reads.build(variant, roomId);
  if (!built.ok) return null;
  const plies = await reads.analysis(roomId, BANQI_ANALYSIS_ENGINE_ID, BANQI_ANALYSIS_DEPTH);
  if (!plies || plies.length === 0) return null;
  const moves: string[] = [];
  let node = built.tree.root.children[0];
  while (node) {
    moves.push(node.uci);
    node = node.children[0];
  }
  const decisions = await reads.decisions(roomId, BANQI_DECISIONS_ENGINE_ID, BANQI_ANALYSIS_DEPTH);
  // Rows cached before candidates were recorded cannot be stored on a chapter
  // (the study reader needs the preferred move), so they are left out.
  const rows = (decisions ?? []).filter(
    (row): row is StudyBanqiDecision => Array.isArray(row.candidates) && row.candidates.length > 0,
  );
  return {
    rootFen: built.tree.rootFen ?? null,
    moves,
    engineId: BANQI_ANALYSIS_ENGINE_ID,
    depth: BANQI_ANALYSIS_DEPTH,
    plies,
    decisions: rows.length > 0 ? { engineId: BANQI_DECISIONS_ENGINE_ID, rows } : null,
  };
}
