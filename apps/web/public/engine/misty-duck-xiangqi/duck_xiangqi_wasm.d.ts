/* tslint:disable */
/* eslint-disable */

export class DuckEngine {
    free(): void;
    [Symbol.dispose](): void;
    loadNet(bytes: Uint8Array | number[]): void;
    constructor(hash_mb: number);
    /**
     * Search `fen` after `moves` for `movetime_ms`, `max_nodes` or `max_depth`
     * whole turns, whichever ends first; 0 leaves a limit off, and all three
     * off searches until the worker is ended.
     */
    search(fen: string, moves: string, movetime_ms: number, max_nodes: number, max_depth: number, on_iteration: (json: string) => void): string;
}

/**
 * Every legal turn, space separated, in the notation the search reports.
 * Empty once the game is over. For checking the rules against another kernel.
 */
export function legalTurns(fen: string, moves: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_duckengine_free: (a: number, b: number) => void;
    readonly duckengine_loadNet: (a: number, b: number, c: number) => [number, number];
    readonly duckengine_new: (a: number) => number;
    readonly duckengine_search: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: any) => [number, number, number, number];
    readonly legalTurns: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
