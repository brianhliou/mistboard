export function jungleDrawStudyPlan(games: readonly unknown[]): {
  create: Record<string, unknown>;
  ops: { op: 'add' | 'study'; ref?: string; name?: string }[];
};
