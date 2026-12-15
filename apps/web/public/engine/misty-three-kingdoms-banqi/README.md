# MistyThreeKingdomsBanqi client engine (vendored wasm)

The in-browser Three Kingdoms Banqi engine for the analysis board and the
study board's engine panel: single-threaded WebAssembly, no cross-origin
isolation needed. Driven from `apps/web/src/review/engine/misty-ceval.ts`
through `worker.js` (a module worker), on the same protocol as
`../misty-ffq-banqi/`.

## Files

- `three_kingdoms_banqi_wasm.js`, `three_kingdoms_banqi_wasm_bg.wasm` (+
  `.d.ts`): the wasm-bindgen `--target web` output, generated (do not
  hand-edit).
- `worker.js`: hand-written module worker. Edit this by hand.
- `LICENSE.txt`: the engine's MIT license.

## Regenerating the wasm

Source is the public **misty-three-kingdoms-banqi** repo
(https://github.com/brianhliou/misty-three-kingdoms-banqi, MIT, see
`LICENSE.txt`; local checkout `~/projects/misty-three-kingdoms-banqi`), crate
`three-kingdoms-banqi-wasm`, at the commit pinned in
`scripts/engine-wasm/build-misty-three-kingdoms-banqi-wasm.sh`
(ddd5412a, branch `agent/wasm`, on top of the 0.3.1 release the server runs).
The script builds a `git archive` of that commit with wasm-pack and copies the
four generated files and the license here:

```sh
sh scripts/engine-wasm/build-misty-three-kingdoms-banqi-wasm.sh [~/projects/misty-three-kingdoms-banqi]
```

Then bump `MISTY_ASSET_VERSION` in `misty-ceval.ts` to bust the edge cache.

## Search

The search the server's level 7 plays: the engine's level configuration,
ChanceMix on (flips scored as a mix over the covered pool), the classical
evaluation, by node budget only: `wasm32-unknown-unknown` has no clock, so
there is no movetime cap. `analyze(fen, nodes)` searches once.
`AnalysisSession.step(nodes)` is continuous analysis: the search keeps no state
between calls, so each step searches afresh with twice the previous budget,
and the JSON says `done` once a search ends under its budget or the budget
reaches 32M nodes. One line per search. `cp` is the search value times 1000
from the seat to move's point of view (a won game is 1000), the scale of the
server's analysis.

The browser is given one position, so repetition and chase history starts at
that position; the server also sends the recent quiet moves.

## Network (level 8)

The wasm can load a TKNN network (`set_net(bytes)`, `clear_net()`,
`has_net()`); none is served. Level 8 in the browser is the network file
published beside this README and its URL set as `netUrl` in the
`three-kingdoms-banqi` entry of `misty-ceval.ts`: the worker fetches it at
init, and no rebuild is needed. `misty-banqi-no-net.test.ts` holds the
directory free of `.tknn` files until then.

## Redaction

The engine is fed the public engine FEN
(`threeKingdomsBanqiStateToEngineFen` in `@mistboard/game`): face-down tiles
as `X`, the covered pool as counts worked out from the face-up pieces and
the captures, and the last move. Never the dealt FEN's sixth field. It is the
FEN the server engine reads.
