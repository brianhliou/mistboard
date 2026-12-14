// Types for en-catalog-split.mjs, so vite.config.ts and its test can import it.
import type { Plugin } from 'vite';

export type KeyPattern = { source: string; matches: string[]; broad: boolean };
export type DynamicKeysManifest = {
  templates?: { file: string; pattern: string; keys?: string[]; reason: string }[];
  casts?: { file: string; expression: string; rule: string; reason: string }[];
};
export const EN_GLOBAL: string;
export const PATTERN_MATCH_LIMIT: number;
export const EN_MODULE: string;
export const DYNAMIC_KEYS_MANIFEST: string;
export function repoPath(id: string): string;
export function loadEnglish(): Promise<Record<string, string>>;
export function readManifest(path?: string): DynamicKeysManifest;
export function patternSource(parts: (string | null)[]): string;
export function patternMatches(parts: (string | null)[], keyList: string[]): string[];
export function collectKeyUses(
  code: string,
  keySet: Set<string>,
  keyList: string[],
  options?: { lang?: 'js' | 'ts'; limit?: number },
): { literals: Set<string>; patterns: KeyPattern[] };
export function chunksRunBefore(
  chunks: Record<string, { imports?: string[] }>,
): Record<string, string[]>;
export function planPayloads(
  chunks: Record<string, { imports?: string[]; keys: Iterable<string> }>,
): Record<string, string[]>;
export function payloadMisses(
  chunks: Record<string, { imports?: string[]; used: Iterable<string>; payload: Iterable<string> }>,
): string[];
export function payloadCode(keys: string[], english: Record<string, string>): string;
export function extractPayloadKeys(code: string): Set<string>;
export function resolveTemplateEntries(
  sites: { file: string; source: string; matches: string[] }[],
  manifest: DynamicKeysManifest,
  keySet: Set<string>,
): { keysByFile: Map<string, Set<string>>; problems: string[] };
export function keyCastSites(source: string, file: string): { file: string; expression: string }[];
export function castManifestProblems(
  sites: { file: string; expression: string }[],
  manifest: DynamicKeysManifest,
): string[];
export function enCatalogSplit(options?: { plantMissingKey?: string }): Plugin;
export function unanchoredKeyArguments(
  source: string,
  file: string,
): { file: string; pattern: string }[];
export function unanchoredManifestProblems(
  sites: { file: string; pattern: string }[],
  manifest: DynamicKeysManifest,
): string[];
