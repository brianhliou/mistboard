# MistyDuck client engine (vendored wasm)

The in-browser Duck Xiangqi engine for the analysis board and the review page's
engine panel: single-threaded WebAssembly, no cross-origin isolation needed.
It plays on the engine's hand evaluation; no neural net is in the wasm or in
this directory. Driven from
`apps/web/src/review/engine/duck-xiangqi-ceval.ts` through `worker.js` (a
module worker).

## Files

- `duck_xiangqi_wasm.js`, `duck_xiangqi_wasm_bg.wasm` (+ `.d.ts`): the
  wasm-bindgen `--target web` output, generated (do not hand-edit).
- `worker.js`: hand-written module worker. Edit this by hand.
- `LICENSE.txt`: the engine's MIT license.

## Regenerating the wasm

Source is the **misty-duck-xiangqi** repo (MIT, see `LICENSE.txt`; local
checkout `~/projects/misty-duck-xiangqi`), crate `duck-xiangqi-wasm`, at the
commit pinned in `scripts/engine-wasm/build-misty-duck-xiangqi-wasm.sh`
(63b05967, branch `agent/duck-wasm`). The script builds a `git archive` of that
commit with wasm-pack and copies the four generated files and the license here:

```sh
sh scripts/engine-wasm/build-misty-duck-xiangqi-wasm.sh [~/projects/misty-duck-xiangqi]
```

Then bump `DUCK_ASSET_VERSION` in `duck-xiangqi-ceval.ts` to bust the edge
cache.

## Search

`DuckEngine.search(fen, moves, movetimeMs, maxNodes, maxDepth, onIteration)`
deepens one whole turn (a piece move and a duck placement) at a time and hands
every finished depth to the callback, so the panel fills in as it goes. The
clock is `performance.now()`. `cp` is from the side to move; `mate` counts that
side's own turns. The turns played from the FEN are part of the input because a
position repeated three times is a draw. One line per search. The hash table is
16 MB.

## A net

`DuckEngine.loadNet(bytes)` switches the search to a net file fetched at run
time. The site turns that on with one constant, `DUCK_NET_URL` in
`duck-xiangqi-ceval.ts`, which is null: anything served to a browser can be
downloaded. A net scores on its own win curve, so the constant picks that too.

`legalTurns(fen, moves)` lists every legal turn; the site's tests hold it
against `packages/game`'s kernel.
