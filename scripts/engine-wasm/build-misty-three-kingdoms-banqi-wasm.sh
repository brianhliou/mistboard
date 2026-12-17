#!/bin/sh
# Build the browser MistyThreeKingdomsBanqi
# (apps/web/public/engine/misty-three-kingdoms-banqi/) from the
# misty-three-kingdoms-banqi repo (MIT) at a pinned commit, crate
# `three-kingdoms-banqi-wasm`, and copy the wasm-bindgen output beside the
# hand-written worker.js.
#
#   sh scripts/engine-wasm/build-misty-three-kingdoms-banqi-wasm.sh [<local misty-three-kingdoms-banqi checkout>]
#
# The checkout (default ~/projects/misty-three-kingdoms-banqi) must hold COMMIT;
# the build runs on a `git archive` of that commit in a scratch tree, so local
# edits in the checkout never reach the vendored build. Needs cargo, the
# wasm32-unknown-unknown target and wasm-pack (`cargo install wasm-pack`). Prints
# the sha256 of each artifact. After a new COMMIT, update
# public/engine/misty-three-kingdoms-banqi/README.md and bump MISTY_ASSET_VERSION
# in apps/web/src/review/engine/misty-ceval.ts.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMMIT=ddd5412a020ba35ef8e2f722ec610691bccc43a9
SRC=${1:-$HOME/projects/misty-three-kingdoms-banqi}
DEST=$ROOT/apps/web/public/engine/misty-three-kingdoms-banqi
WORK=${TMPDIR:-/tmp}/misty-three-kingdoms-banqi-wasm-build

git -C "$SRC" cat-file -e "$COMMIT^{commit}" || {
  echo "$SRC does not hold $COMMIT" >&2
  exit 1
}
rm -rf "$WORK"
mkdir -p "$WORK"
git -C "$SRC" archive "$COMMIT" | tar -x -C "$WORK"
(cd "$WORK" && wasm-pack build three-kingdoms-banqi-wasm --target web --release --out-dir pkg)

mkdir -p "$DEST"
for f in three_kingdoms_banqi_wasm.js three_kingdoms_banqi_wasm_bg.wasm three_kingdoms_banqi_wasm.d.ts three_kingdoms_banqi_wasm_bg.wasm.d.ts; do
  cp "$WORK/three-kingdoms-banqi-wasm/pkg/$f" "$DEST/$f"
  shasum -a 256 "$DEST/$f"
done
cp "$WORK/LICENSE" "$DEST/LICENSE.txt"
