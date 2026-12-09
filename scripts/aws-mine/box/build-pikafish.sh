#!/usr/bin/env bash
# Build the corpus miner's Pikafish the way scripts/engine-assets.sh and the
# Modal launchers do, and refuse to hand it over unless it searches exactly the
# pinned bench signature. The box runs this before it claims any shard; the
# same script runs in a local Docker check (README § Bench signature).
#
#   build-pikafish.sh <pikafish.ref> <pikafish-cc0-net.patch> <out-dir>
#
# Writes <out-dir>/pikafish, <out-dir>/xiangqi-c07e94a5c7cb.nnue and
# <out-dir>/engine.json ({ binarySha256, benchNodes, ref, arch }). Exits 3 on a
# bench mismatch, so the box stops before mining with a different search.
set -euo pipefail
REF_FILE=$1
PATCH=$2
OUT=$3
ARCH=x86-64-sse41-popcnt
PATCH_SHA=790609318c020e3aeeb71a76ee7e987ee346d66005bb5eb26675544b2182d10b
NET=xiangqi-c07e94a5c7cb.nnue
NET_URL=https://raw.githubusercontent.com/fairy-stockfish/Fairy-Stockfish-NNUE/0f4dce21530775b1dc862b7c84aa707548183097/$NET
NET_SHA=c07e94a5c7cbeae443ed79a8fa412875d833a7f8e04333815e39729c59d52e11
BENCH_NODES=1650882

PIN=$(head -1 "$REF_FILE" | tr -d '[:space:]')
[ ${#PIN} -eq 40 ] || { echo "bad pin in $REF_FILE: $PIN" >&2; exit 2; }
echo "$PATCH_SHA  $PATCH" | sha256sum -c - >/dev/null || { echo "patch hash mismatch" >&2; exit 2; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -C "$work" init -q
git -C "$work" fetch -q --depth 1 https://github.com/official-pikafish/Pikafish.git "$PIN"
git -C "$work" checkout -q FETCH_HEAD
git -C "$work" apply "$PATCH"
make -C "$work/src" -j"$(nproc)" ARCH="$ARCH" EXTRALDFLAGS=-static build >/dev/null
mkdir -p "$OUT"
cp "$work/src/pikafish" "$OUT/pikafish"
curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$OUT/$NET" "$NET_URL"
echo "$NET_SHA  $OUT/$NET" | sha256sum -c - >/dev/null || { echo "net hash mismatch" >&2; exit 2; }

bench=$(cd "$OUT" && ./pikafish bench 16 1 13 default depth 2>&1)
nodes=$(printf '%s\n' "$bench" | sed -nE 's/^Nodes searched[[:space:]]*:[[:space:]]*([0-9]+).*/\1/p' | tail -1)
binary_sha=$(sha256sum "$OUT/pikafish" | cut -d' ' -f1)
printf '{"binarySha256":"%s","benchNodes":%s,"ref":"%s","arch":"%s","netSha256":"%s"}\n' \
  "$binary_sha" "${nodes:-0}" "$PIN" "$ARCH" "$NET_SHA" > "$OUT/engine.json"
cat "$OUT/engine.json"
if [ "${nodes:-0}" != "$BENCH_NODES" ]; then
  echo "BENCH MISMATCH: searched ${nodes:-none} nodes, the pinned signature is $BENCH_NODES; refusing to mine" >&2
  exit 3
fi
echo "bench signature ok: $nodes nodes"
