/* tslint:disable */
/* eslint-disable */

/**
 * Continuous analysis. The search keeps no state between calls, so each
 * `step` searches afresh with twice the previous budget (the first with
 * `nodes`), and reports `done` once a search ends before its budget (it
 * reached a result) or the budget reaches `SESSION_MAX_NODES`.
 */
export class AnalysisSession {
    free(): void;
    [Symbol.dispose](): void;
    constructor(fen: string, _multipv: number);
    step(nodes: number): string;
    readonly done: boolean;
}

/**
 * One search of a public engine FEN with `nodes` nodes. Returns the JSON
 * above, `{"error":"bad_fen"}` for a FEN the engine rejects, or no lines for a
 * finished game. `multipv` is accepted for the worker protocol and ignored.
 */
export function analyze(fen: string, nodes: number, _multipv: number): string;

/**
 * Back to the classical evaluation.
 */
export function clear_net(): void;

/**
 * True while a network is loaded.
 */
export function has_net(): boolean;

/**
 * Load a TKNN v1 network from its bytes; later searches evaluate with it.
 * A file the engine rejects leaves the browser on the classical evaluation
 * (never a previous net) and throws the reason.
 */
export function set_net(bytes: Uint8Array | number[]): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_analysissession_free: (a: number, b: number) => void;
    readonly analysissession_done: (a: number) => number;
    readonly analysissession_new: (a: number, b: number, c: number) => [number, number, number];
    readonly analysissession_step: (a: number, b: number) => [number, number];
    readonly analyze: (a: number, b: number, c: number, d: number) => [number, number];
    readonly clear_net: () => void;
    readonly has_net: () => number;
    readonly set_net: (a: number, b: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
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
