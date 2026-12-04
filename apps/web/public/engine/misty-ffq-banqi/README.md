# MistyFFQ client engine (vendored wasm)

The in-browser Fanfanqi engine for the analysis board and the review page's
engine panel: single-threaded WebAssembly, no cross-origin isolation needed.
Driven from `apps/web/src/review/engine/misty-ceval.ts` through `worker.js` (a
module worker), on the same protocol as `../misty-banqi/`.

## Files

- `ffq_banqi_wasm.js`, `ffq_banqi_wasm_bg.wasm` (+ `.d.ts`): the wasm-bindgen
  `--target web` output, generated (do not hand-edit).
- `worker.js`: hand-written module worker. Edit this by hand.
- `LICENSE.txt`: the engine's MIT license.

## Regenerating the wasm

Source is the public **misty-ffq-banqi** repo
(https://github.com/brianhliou/misty-ffq-banqi, MIT, see `LICENSE.txt`; local
checkout `~/projects/misty-ffq-banqi`), crate `ffq-banqi-wasm`, at the commit
pinned in `scripts/engine-wasm/build-misty-ffq-banqi-wasm.sh`
(b6526c39, branch `agent/wasm`). The script builds a `git archive` of that
commit with wasm-pack and copies the four generated files and the license here:

```sh
sh scripts/engine-wasm/build-misty-ffq-banqi-wasm.sh [~/projects/misty-ffq-banqi]
```

Then bump `MISTY_ASSET_VERSION` in `misty-ceval.ts` to bust the edge cache.

## Search

The same search as the server's `ffq-banqi-engine` (MistyFFQ 0.1.0), by node
budget only: `wasm32-unknown-unknown` has no clock. `analyze(fen, nodes)`
searches once. `AnalysisSession.step(nodes)` is continuous analysis: the
search keeps no state between calls, so each step searches afresh with twice
the previous budget, and the JSON says `done` once a search ends under its
budget or the budget reaches 32M nodes. One line per search: the engine's
root keeps exact values only for its best move. `cp` is the rounded search
value from the side to move's point of view, the scale the server's analysis
stores (a won game is 10000).

## Redaction

The engine is fed the public Fanfanqi FEN (`ffqBanqiStateToFen` in
`@mistboard/game`), built from the observer view: face-down pieces as `X`, the
covered pool as public counts, and the public pool of covered captures. Never
the dealt FEN's twelfth field. It is the FEN the server engine reads.
