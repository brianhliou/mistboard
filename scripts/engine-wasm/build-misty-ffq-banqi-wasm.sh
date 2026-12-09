#!/bin/sh
# Build the browser MistyFFQ (apps/web/public/engine/misty-ffq-banqi/) from the
# misty-ffq-banqi repo (MIT) at a pinned commit, crate `ffq-banqi-wasm`, and
# copy the wasm-bindgen output beside the hand-written worker.js.
#
#   sh scripts/engine-wasm/build-misty-ffq-banqi-wasm.sh [<local misty-ffq-banqi checkout>]
#
# The checkout (default ~/projects/misty-ffq-banqi) must hold COMMIT; the build
# runs on a `git archive` of that commit in a scratch tree, so local edits in the
# checkout never reach the vendored build. Needs cargo, the wasm32-unknown-unknown
# target and wasm-pack (`cargo install wasm-pack`). Prints the sha256 of each
# artifact. After a new COMMIT, update public/engine/misty-ffq-banqi/README.md
# and bump MISTY_ASSET_VERSION in apps/web/src/review/engine/misty-ceval.ts.
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
COMMIT=b6526c3910ceddb2cd1b79e10d374fb655d64e43
SRC=${1:-$HOME/projects/misty-ffq-banqi}
DEST=$ROOT/apps/web/public/engine/misty-ffq-banqi
WORK=${TMPDIR:-/tmp}/misty-ffq-banqi-wasm-build

git -C "$SRC" cat-file -e "$COMMIT^{commit}" || {
  echo "$SRC does not hold $COMMIT" >&2
  exit 1
}
rm -rf "$WORK"
mkdir -p "$WORK"
git -C "$SRC" archive "$COMMIT" | tar -x -C "$WORK"
(cd "$WORK" && wasm-pack build ffq-banqi-wasm --target web --release --out-dir pkg)

mkdir -p "$DEST"
for f in ffq_banqi_wasm.js ffq_banqi_wasm_bg.wasm ffq_banqi_wasm.d.ts ffq_banqi_wasm_bg.wasm.d.ts; do
  cp "$WORK/ffq-banqi-wasm/pkg/$f" "$DEST/$f"
  shasum -a 256 "$DEST/$f"
done
cp "$WORK/LICENSE" "$DEST/LICENSE.txt"
