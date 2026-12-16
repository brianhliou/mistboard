export type ChaseStudyChapter = {
  id: string;
  name: string;
  event: string;
  fen: string;
  lead?: string[];
  cycle: string[];
  result: string;
  notes: Record<number, string>;
};
export const CHAPTERS: readonly ChaseStudyChapter[];
export function chapterMoves(c: ChaseStudyChapter): string[];
export function chaseRulesStudyPlan(opts?: { releaseAt?: string }): {
  create: Record<string, unknown>;
  ops: { op: string; ref?: string; name?: string; tree?: unknown; i18n?: unknown }[];
};
