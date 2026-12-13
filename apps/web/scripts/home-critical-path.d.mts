// Types for home-critical-path.mjs, so vite.config.ts and its test can import it.
import type { Plugin } from 'vite';

export type HomeChunk = {
  facadeModuleId?: string | null;
  imports?: string[];
  modules?: Record<string, number>;
};
export const HOME_FORBIDDEN_MODULES: RegExp[];
export const HOME_GAME_PACKAGE_BUDGET: number;
export function homeCriticalChunks(chunks: Record<string, HomeChunk>): {
  roots: string[];
  files: string[];
};
export function homeCriticalPathMisses(
  chunks: Record<string, HomeChunk>,
  options?: { forbidden?: RegExp[]; gameBudget?: number },
): string[];
export function homeCriticalPathGuard(): Plugin;
export function staticClosure(
  roots: string[],
  importedIds: (id: string) => readonly string[] | undefined,
): Set<string>;
export function packageChunkName(
  id: string,
  homeModules: Set<string>,
): 'packages-home' | 'packages' | null;
export function homePackageChunking(): {
  plugin: Plugin;
  codeSplitting: {
    groups: { name: string; priority: number; test: (id: string) => boolean }[];
  };
};
