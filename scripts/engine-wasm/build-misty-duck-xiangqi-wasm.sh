#!/bin/sh
# Build the browser MistyDuck (apps/web/public/engine/misty-duck-xiangqi/) from
# the misty-duck-xiangqi repo (MIT) at a pinned commit, crate
# `duck-xiangqi-wasm`, and copy the wasm-bindgen output beside the hand-written
# worker.js. No net is in the wasm or copied here: the build plays on the
# engine's hand evaluation.
#
#   sh scripts/engine-wasm/build-misty-duck-xiangqi-wasm.sh [<local misty-duck-xiangqi checkout>]
#
# The checkout (default ~/projects/misty-duck-xiangqi) must hold COMMIT; the
# build runs on a `git archive` of that commit in a fresh scratch tree, so local
# edits in the checkout never reach the vendored build. Needs cargo, the
# wasm32-unknown-unknown target and wasm-pack (`cargo install wasm-pack`).
# Prints the sha256 of each artifact. After a new COMMIT, update
# public/engine/misty-duck-xiangqi/README.md and bump DUCK_ASSET_VERSION in
# apps/web/src/review/engine/duck-xiangqi-ceval.ts.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMMIT=63b059678977c5e4ce27e690c90a0f902863e16e
SRC=${1:-$HOME/projects/misty-duck-xiangqi}
DEST=$ROOT/apps/web/public/engine/misty-duck-xiangqi

git -C "$SRC" cat-file -e "$COMMIT^{commit}" || {
  echo "$SRC does not hold $COMMIT" >&2
  exit 1
}
WORK=$(mktemp -d "${TMPDIR:-/tmp}/misty-duck-xiangqi-wasm.XXXXXX")
git -C "$SRC" archive "$COMMIT" | tar -x -C "$WORK"
(cd "$WORK" && wasm-pack build duck-xiangqi-wasm --target web --release --out-dir pkg)

mkdir -p "$DEST"
for f in duck_xiangqi_wasm.js duck_xiangqi_wasm_bg.wasm duck_xiangqi_wasm.d.ts duck_xiangqi_wasm_bg.wasm.d.ts; do
  cp "$WORK/duck-xiangqi-wasm/pkg/$f" "$DEST/$f"
  shasum -a 256 "$DEST/$f"
done
cp "$WORK/LICENSE" "$DEST/LICENSE.txt"
