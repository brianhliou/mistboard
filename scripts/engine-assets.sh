#!/bin/sh
# Server engine binaries as release assets.
#
# One recipe, two consumers:
#   .github/workflows/build-engines.yml   build + verify + package on a GitHub
#                                         runner, publish as release
#                                         `engines-<recipe hash>`
#   railpack.json                         fetch + verify at image build time
#
# Until 2026-09-23 railpack compiled all six engines from source on EVERY
# deploy: 2.5 min of a 5.6 min deploy, because the build step runs after the
# source copy and its layers never cache. The engines move a few times a year;
# the app moves thirty times a day. Now a deploy downloads one tarball (a few
# seconds) and re-runs the same output gates the compile used to run.
#
# The recipe hash covers every input that decides the binaries (the pinned
# commits, the patches, the make flags via RECIPE_VERSION). Bump a pin and the
# hash moves; the workflow publishes the new release on push; a deploy that
# runs before it has published fails loudly with the tag it wanted. Nothing is
# resolved by "latest".
#
# Usage:
#   scripts/engine-assets.sh tag                      print engines-<hash>
#   scripts/engine-assets.sh notice                   print the release's SOURCE.md
#   scripts/engine-assets.sh build <bindir>           compile every engine into <bindir>
#   scripts/engine-assets.sh verify <bindir> <inidir> uci/perft/net gates against <bindir>
#   scripts/engine-assets.sh package <bindir> <out>   tarball + SHA256SUMS + MANIFEST + SOURCE.md
#   scripts/engine-assets.sh fetch <bindir>           download + checksum + extract the release
#   scripts/engine-assets.sh build-rapfi <bin> [source] [bundle]  isolated Rapfi build (offline with local inputs)
#   scripts/engine-assets.sh verify-rapfi <bin>        checksum native inputs, load net and search
set -eu

# Bump when the make flags, the packaged file set or the layout change; the
# pins and patches are hashed on their own.
RECIPE_VERSION=7
# The ISA every server engine targets. Do not swap in avx2 without confirming
# the container's CPU flags (stockfish.ref).
ARCH=x86-64-sse41-popcnt
# AB-JChess alone targets AVX2: its strength is its NNUE, which runs several
# times slower on sse41. Prod web's EPYC has avx2/bmi2/avx512 (checked
# 2026-09-30); the Build engines runner has avx2 too, so verify runs it there.
ABJ_ARCH=x86-64-avx2
# KataGo-AnimalChess and KataGo (Go) are CMake, not a Stockfish makefile: the Eigen CPU backend
# with AVX2/FMA (its net is its strength, like AB-JChess), linked static, and
# without libzip, which only selfplay uses (katago-jungle.ref, katago-go.ref).
KATA_CMAKE_FLAGS="-DUSE_BACKEND=EIGEN -DUSE_AVX2=1 -DCMAKE_BUILD_TYPE=Release -DNO_GIT_REVISION=1 -DZLIB_USE_STATIC_LIBS=ON -DLIBZIP_LIBRARY=OFF -DCMAKE_EXE_LINKER_FLAGS=-static"
# jqe is CMake too: -march=haswell (the build its 100-game match ran; prod web's
# EPYC has avx2/bmi2) instead of -march=native, linked static (jqe.ref).
JQE_CMAKE_FLAGS="-DCMAKE_BUILD_TYPE=Release -DJQE_NATIVE=OFF -DCMAKE_CXX_FLAGS=-march=haswell -DCMAKE_EXE_LINKER_FLAGS=-static"
# jqe's net, engine/nets/it014.jqn at the jqe.ref commit. MIT like the code, so
# unlike AB-JChess's and KataGo's it is packaged here, pinned by hash.
JQE_NET=it014.jqn
JQE_NET_SHA256=f90bd44e8ee244405eb08eb4f784e3f156900f0691f651b5124d50032f8ba160
# Native Rapfi, not the WASM build: keep the Gomocup command modules and enable
# the haswell ISA explicitly (CMake defaults them off). Prod EPYC supports
# AVX2/BMI2 as above; AVX512/VNNI stay off. Data pins/extraction: rapfi-assets.mjs.
RAPFI_CMAKE_FLAGS="-DCMAKE_BUILD_TYPE=Release -DUSE_SSE=ON -DUSE_AVX2=ON -DUSE_BMI2=ON -DUSE_AVX512=OFF -DUSE_VNNI=OFF -DNO_COMMAND_MODULES=OFF -DCMAKE_CXX_FLAGS=-march=haswell -DCMAKE_EXE_LINKER_FLAGS=-static"
ASSET="engines-$ARCH.tar.gz"
RELEASE_REPO=brianhliou/mistboard
# The patched Pikafish reads the same CC0 net as fetch-fsf-xiangqi-net.sh.
# Fetch from its public source, never rehost it in our engine release. The
# patch disables upstream's mutable master-net download during compilation.
PIKAFISH_NET=xiangqi-c07e94a5c7cb.nnue
PIKAFISH_NET_URL=https://raw.githubusercontent.com/fairy-stockfish/Fairy-Stockfish-NNUE/0f4dce21530775b1dc862b7c84aa707548183097/$PIKAFISH_NET
PIKAFISH_NET_SHA256=c07e94a5c7cbeae443ed79a8fa412875d833a7f8e04333815e39729c59d52e11
# Every file whose content decides the binaries. The workflow's push paths and
# the Railway watch patterns list the same files; scripts/engine-assets.test.mjs
# fails if they drift apart.
RECIPE_INPUTS="fairy-stockfish-xiangqi.ref fairy-stockfish-duck-xiangqi.ref fairy-stockfish-duck-xiangqi.patch fairy-stockfish-atomic-xiangqi.ref fairy-stockfish-atomic-xiangqi.patch stockfish.ref pikafish-jieqi.ref pikafish.ref pikafish-cc0-net.patch ab-jchess.ref katago-jungle.ref katago-jungle.patch katago-go.ref jqe.ref rapfi.ref scripts/rapfi-assets.mjs"
BINARIES="fairy-stockfish-xiangqi fairy-stockfish-duck-xiangqi fairy-stockfish-atomic-xiangqi stockfish pikafish-jieqi pikafish ab-jchess katago-jungle katago-go jqe rapfi"
# The release is public, so it is distribution: every archive carries the
# licence texts (GPL-3.0 sections 4 to 6, the MIT notice clause), our patches,
# and SOURCE.md naming each binary's exact upstream commit (source_notice).
# The build copies NOTICES beside the binaries; package refuses an archive that
# lacks one. Rapfi's licence files come from rapfi-assets.mjs. The
# katago-jungle-<lib> notices are the libraries KataGomo compiles in from
# cpp/external (and its core/sha2.cpp); nlohmann_json and sha2 ship no licence
# file, so theirs is the licence header of the source file (licence_header).
# katago-go-<lib> are the same six libraries at the versions KataGo 1.18.2 uses.
NOTICES="COPYING jieqi-net-LICENSE jqe-LICENSE katago-jungle-LICENSE katago-jungle-half-LICENSE.txt katago-jungle-filesystem-LICENSE katago-jungle-nlohmann-json-LICENSE katago-jungle-tclap-COPYING katago-jungle-httplib-LICENSE katago-jungle-sha2-LICENSE katago-go-LICENSE katago-go-half-LICENSE.txt katago-go-filesystem-LICENSE katago-go-nlohmann-json-LICENSE katago-go-tclap-COPYING katago-go-httplib-LICENSE katago-go-sha2-LICENSE ab-jchess-LICENSE-jqe-MIT.txt ab-jchess-THIRD_PARTY_NOTICES.md"
PATCHES="pikafish-cc0-net.patch fairy-stockfish-duck-xiangqi.patch fairy-stockfish-atomic-xiangqi.patch katago-jungle.patch"

ROOT=$(cd "$(dirname "$0")/.." && pwd)
JOBS=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)

log() { echo "engine-assets: $*"; }
die() { echo "engine-assets: $*" >&2; exit 1; }

# licence_header <source file> <dest>: the file's first /* ... */ comment, for a
# bundled library whose licence lives only in its source. Refuses a block with
# no copyright line, so a moved header cannot ship an empty notice.
licence_header() {
  awk '/^[[:space:]]*\/\*/ { f = 1 } f { print } f && /\*\// { exit }' "$1" > "$2"
  grep -q 'Copyright' "$2" || die "$1: no licence header with a copyright line"
}

# First line of a .ref file, whitespace stripped (the rest of the file is comment).
pin() { head -1 "$ROOT/$1" | tr -d '[:space:]'; }

# GNU coreutils on the runner and in the image; macOS (the tooling test) has shasum.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}

recipe_hash() {
  {
    echo "recipe-version=$RECIPE_VERSION"
    echo "arch=$ARCH"
    echo "abj-arch=$ABJ_ARCH"
    echo "kata-cmake=$KATA_CMAKE_FLAGS"
    echo "pikafish-net-file=$PIKAFISH_NET"
    echo "pikafish-net-url=$PIKAFISH_NET_URL"
    echo "pikafish-net=$PIKAFISH_NET_SHA256"
    echo "jqe-cmake=$JQE_CMAKE_FLAGS"
    echo "jqe-net=$JQE_NET_SHA256"
    echo "rapfi-cmake=$RAPFI_CMAKE_FLAGS"
    for input in $RECIPE_INPUTS; do
      case "$input" in
        *.ref) echo "$input=$(pin "$input")" ;;
        *) echo "$input=$(sha256 "$ROOT/$input" | cut -c1-64)" ;;
      esac
    done
  } | sha256 | cut -c1-12
}

tag() { echo "engines-$(recipe_hash)"; }

# fork <repo> <ref file>: our copy of an upstream engine, tagged
# mistboard-<first 12 of the pin> at the exact commit the build fetches. The
# build still clones upstream; a pin bump needs that tag pushed to the fork
# first (scripts/engine-source-offers.test.mjs pins the tags that exist).
fork() { echo "https://github.com/brianhliou/$1/tree/mistboard-$(pin "$2" | cut -c1-12)"; }

# source_notice: SOURCE.md for this release, from the same pins the build reads.
# The workflow tags the release at the commit it built, so links under
# blob/<tag>/ are that commit's recipe and patches. A repo URL here must match
# the build's fetch_source URL (scripts/engine-assets.test.mjs).
source_notice() {
  t=$(tag)
  repo="https://github.com/$RELEASE_REPO/blob/$t"
  fsf=https://github.com/fairy-stockfish/Fairy-Stockfish
  cat <<EOF
# Source for the engines in $t

This archive is distributed as part of Mistboard (https://mistboard.com). Each
program below is free software under the licence named for it, and comes with
no warranty. Its Corresponding Source is the commit named here, plus our patch
where one is listed, built by the recipe at this release's tag. For
Fairy-Stockfish, Pikafish and Rapfi that commit is in our tagged copy of the
upstream repository, with the upstream project named beside it. The recipe:
$repo/scripts/engine-assets.sh

Licence texts in this archive: \`COPYING\` (GNU GPL version 3, for every GPL
program below), \`jieqi-net-LICENSE\`, \`jqe-LICENSE\`, \`katago-jungle-LICENSE\`
and the \`katago-jungle-<library>\` notices listed under it,
\`katago-go-LICENSE\` and its \`katago-go-<library>\` notices,
\`ab-jchess-LICENSE-jqe-MIT.txt\`, \`ab-jchess-THIRD_PARTY_NOTICES.md\`,
\`rapfi-GPL-3.0.txt\` and
\`rapfi-NETWORKS-CC0.txt\`. Our patches are in this archive too, and at the
root of the repository at this release's tag:
https://github.com/$RELEASE_REPO/tree/$t

## Programs

- \`fairy-stockfish-xiangqi\`: Fairy-Stockfish, GPL-3.0.
  Source: $(fork Fairy-Stockfish fairy-stockfish-xiangqi.ref) (unmodified).
  Upstream: $fsf/tree/$(pin fairy-stockfish-xiangqi.ref)
- \`fairy-stockfish-duck-xiangqi\`: Fairy-Stockfish, GPL-3.0.
  Source: $(fork Fairy-Stockfish fairy-stockfish-duck-xiangqi.ref)
  plus \`fairy-stockfish-duck-xiangqi.patch\`.
  Upstream: $fsf/tree/$(pin fairy-stockfish-duck-xiangqi.ref)
- \`fairy-stockfish-atomic-xiangqi\`: Fairy-Stockfish, GPL-3.0.
  Source: $(fork Fairy-Stockfish fairy-stockfish-atomic-xiangqi.ref)
  plus \`fairy-stockfish-atomic-xiangqi.patch\`.
  Upstream: $fsf/tree/$(pin fairy-stockfish-atomic-xiangqi.ref)
- \`stockfish\`: Stockfish, GPL-3.0.
  Source: https://github.com/official-stockfish/Stockfish/tree/$(pin stockfish.ref) (unmodified;
  its makefile embeds the default network that commit names).
- \`pikafish\`: Pikafish, GPL-3.0-or-later.
  Source: $(fork pikafish-jieqi-wasm pikafish.ref)
  plus \`pikafish-cc0-net.patch\`.
  Upstream: https://github.com/official-pikafish/Pikafish/tree/$(pin pikafish.ref)
  Its network is not in this archive: \`$PIKAFISH_NET\`, CC0 1.0, from
  $PIKAFISH_NET_URL
  (CC0 statement: https://github.com/official-pikafish/Networks/blob/a238f8da2df269c28fec0e2bd2ca0ffd241f83fe/README.md).
- \`pikafish-jieqi\`: Pikafish's jieqi branch, GPL-3.0-or-later, with an
  embedded network under MIT (\`jieqi-net-LICENSE\`).
  Source: https://github.com/brianhliou/pikafish-jieqi-wasm/tree/$(pin pikafish-jieqi.ref)
  (source archives also at https://mistboard.com/engine/pikafish-jieqi/README.md).
- \`ab-jchess\`: AB-JChess, GPL-3.0; it carries code from jqe under the MIT
  licence (\`ab-jchess-LICENSE-jqe-MIT.txt\`), and its other third-party
  notices are in \`ab-jchess-THIRD_PARTY_NOTICES.md\`.
  Source: https://github.com/lxsgx23/AB-JChess/tree/$(pin ab-jchess.ref) (unmodified).
  Its network is not in this archive.
- \`katago-jungle\`: KataGomo (AnimalChess2025), built on KataGo, MIT
  (\`katago-jungle-LICENSE\`).
  Source: https://github.com/hzyhhzy/KataGomo/tree/$(pin katago-jungle.ref)
  plus \`katago-jungle.patch\` (a third-repetition draw rule for its search).
  It compiles in these libraries, each under its own notice, from that commit:
  half 2.1.0, MIT (\`katago-jungle-half-LICENSE.txt\`); filesystem 1.5.8, MIT
  (\`katago-jungle-filesystem-LICENSE\`); nlohmann json 3.8.0, MIT
  (\`katago-jungle-nlohmann-json-LICENSE\`, the licence header of
  \`cpp/external/nlohmann_json/json.hpp\`, which has no licence file); TCLAP
  1.2.2, MIT (\`katago-jungle-tclap-COPYING\`); cpp-httplib, MIT
  (\`katago-jungle-httplib-LICENSE\`; linked only in distributed-training
  builds, not this one); and Aaron D. Gifford's SHA-2, BSD-3-Clause
  (\`katago-jungle-sha2-LICENSE\`, the licence header of \`cpp/core/sha2.cpp\`,
  which has no licence file).
  Its network is not in this archive.
- \`katago-go\`: KataGo, MIT (\`katago-go-LICENSE\`).
  Source: https://github.com/lightvector/KataGo/tree/$(pin katago-go.ref) (unmodified).
  It compiles in these libraries, each under its own notice, from that commit:
  half 2.2.0, MIT (\`katago-go-half-LICENSE.txt\`); filesystem 1.5.8, MIT
  (\`katago-go-filesystem-LICENSE\`); nlohmann json 3.8.0, MIT
  (\`katago-go-nlohmann-json-LICENSE\`); TCLAP 1.2.5, MIT
  (\`katago-go-tclap-COPYING\`); cpp-httplib, MIT (\`katago-go-httplib-LICENSE\`;
  linked only in distributed-training builds, not this one); and Aaron D.
  Gifford's SHA-2, BSD-3-Clause (\`katago-go-sha2-LICENSE\`).
  Its networks are not in this archive.
- \`jqe\` and \`$JQE_NET\`: jqe, MIT (\`jqe-LICENSE\`).
  Source: https://github.com/devinokeefe/jieqi/tree/$(pin jqe.ref) (unmodified;
  the network is \`engine/nets/$JQE_NET\` at that commit).
- \`rapfi\` and its networks: Rapfi, GPL-3.0 (\`rapfi-GPL-3.0.txt\`); networks
  CC0 1.0 (\`rapfi-NETWORKS-CC0.txt\`).
  Source: $(fork rapfi rapfi.ref) (unmodified).
  Upstream: https://github.com/dotb1ue/rapfi/tree/$(pin rapfi.ref)
EOF
}

# fetch_source <dir> <repo url> <commit>: a depth-1 checkout of one commit.
fetch_source() {
  mkdir -p "$1"
  git -C "$1" init -q
  git -C "$1" fetch -q --depth 1 "$2" "$3"
  git -C "$1" checkout -q FETCH_HEAD
}

# Static linking so the binary does not depend on the builder's glibc or
# libstdc++ matching the runtime image's.
sf_make() {
  dir=$1
  shift
  make -C "$dir" -j"$JOBS" ARCH="$ARCH" EXTRALDFLAGS=-static "$@" build >/dev/null
}

# Local source builds use the exact pinned Git tree, ignoring any working-tree
# modifications. Never configure/build inside the shared source checkout.
# The production archive needs only Rapfi/, not its Networks submodule: native
# files come from the separately checksummed web bundle, extracted below.
build_rapfi() (
  bin=$1
  source=${2:-}
  bundle=${3:-}
  mkdir -p "$bin"
  bin=$(cd "$bin" && pwd)
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT HUP INT TERM
  ref=$(pin rapfi.ref)
  log "rapfi @ $ref (dhbloo/rapfi, haswell, static)"
  mkdir -p "$work/source"
  if [ -n "$source" ]; then
    got=$(cd "$source" && git rev-parse HEAD)
    [ "$got" = "$ref" ] || die "Rapfi source is $got, not pinned $ref"
    (cd "$source" && git archive --output="$work/source.tar" "$ref" Rapfi)
    tar -xf "$work/source.tar" -C "$work/source"
  else
    curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$work/rapfi.tar.gz" "https://github.com/dhbloo/rapfi/archive/$ref.tar.gz"
    tar -xzf "$work/rapfi.tar.gz" -C "$work/source" --strip-components=1
  fi
  # shellcheck disable=SC2086
  cmake -S "$work/source/Rapfi" -B "$work/build" $RAPFI_CMAKE_FLAGS >/dev/null
  cmake --build "$work/build" -j"$JOBS" --target rapfi >/dev/null
  strip -o "$bin/rapfi" "$work/build/pbrain-rapfi"
  chmod +x "$bin/rapfi"
  if [ -n "$bundle" ]; then
    node "$ROOT/scripts/rapfi-assets.mjs" stage "$bin" "$bundle"
  else
    node "$ROOT/scripts/rapfi-assets.mjs" stage "$bin"
  fi
)

build() {
  bin=$1
  mkdir -p "$bin"
  work=$(mktemp -d)
  fsf=https://github.com/fairy-stockfish/Fairy-Stockfish.git

  ref=$(pin fairy-stockfish-xiangqi.ref)
  log "fairy-stockfish-xiangqi @ $ref"
  fetch_source "$work/fsf-xiangqi" "$fsf" "$ref"
  sf_make "$work/fsf-xiangqi/src" largeboards=yes nnue=yes
  cp "$work/fsf-xiangqi/src/stockfish" "$bin/fairy-stockfish-xiangqi"

  ref=$(pin fairy-stockfish-duck-xiangqi.ref)
  log "fairy-stockfish-duck-xiangqi @ $ref + fairy-stockfish-duck-xiangqi.patch"
  fetch_source "$work/fsf-duck" "$fsf" "$ref"
  git -C "$work/fsf-duck" apply "$ROOT/fairy-stockfish-duck-xiangqi.patch"
  sf_make "$work/fsf-duck/src" largeboards=yes nnue=yes
  cp "$work/fsf-duck/src/stockfish" "$bin/fairy-stockfish-duck-xiangqi"

  ref=$(pin fairy-stockfish-atomic-xiangqi.ref)
  log "fairy-stockfish-atomic-xiangqi @ $ref + fairy-stockfish-atomic-xiangqi.patch"
  fetch_source "$work/fsf-atomic" "$fsf" "$ref"
  git -C "$work/fsf-atomic" apply "$ROOT/fairy-stockfish-atomic-xiangqi.patch"
  sf_make "$work/fsf-atomic/src" largeboards=yes nnue=yes
  cp "$work/fsf-atomic/src/stockfish" "$bin/fairy-stockfish-atomic-xiangqi"

  ref=$(pin stockfish.ref)
  log "stockfish @ $ref"
  fetch_source "$work/stockfish" https://github.com/official-stockfish/Stockfish.git "$ref"
  sf_make "$work/stockfish/src"
  cp "$work/stockfish/src/stockfish" "$bin/stockfish"

  ref=$(pin pikafish-jieqi.ref)
  log "pikafish-jieqi @ $ref (brianhliou/pikafish-jieqi-wasm)"
  fetch_source "$work/pikafish-jieqi" https://github.com/brianhliou/pikafish-jieqi-wasm.git "$ref"
  sf_make "$work/pikafish-jieqi/src"
  cp "$work/pikafish-jieqi/src/pikafish" "$bin/pikafish-jieqi"
  cp "$work/pikafish-jieqi/src/jieqi-net-LICENSE" "$bin/jieqi-net-LICENSE"

  ref=$(pin pikafish.ref)
  log "pikafish @ $ref + pikafish-cc0-net.patch"
  fetch_source "$work/pikafish" https://github.com/official-pikafish/Pikafish.git "$ref"
  git -C "$work/pikafish" apply "$ROOT/pikafish-cc0-net.patch" || die "pikafish-cc0-net.patch does not apply to $ref"
  sf_make "$work/pikafish/src"
  cp "$work/pikafish/src/pikafish" "$bin/pikafish"
  # Upstream ships its GPL text as Copying.txt; the tarball carries it as COPYING.
  cp "$work/pikafish/Copying.txt" "$bin/COPYING"
  pikafish_net "$bin"

  # The binary only: its net is fetched from the author's release by
  # railpack.json and never packaged here (ab-jchess.ref says why).
  ref=$(pin ab-jchess.ref)
  # From AB-JChess-20261031 the source builds with its own per-ISA script (bash,
  # g++, static, LTO), not a Stockfish makefile; it writes out/abjchess-<tier>.
  log "ab-jchess @ $ref (lxsgx23/AB-JChess, $ABJ_ARCH, g++ build_tier.sh)"
  fetch_source "$work/ab-jchess" https://github.com/lxsgx23/AB-JChess.git "$ref"
  (cd "$work/ab-jchess/abjchess" && CXX=g++ JOBS="$JOBS" bash src/isa/build_tier.sh "$ABJ_ARCH" "$work/ab-jchess/out") >/dev/null
  strip -o "$bin/ab-jchess" "$work/ab-jchess/out/abjchess-$ABJ_ARCH"
  # GPL-3.0 like the other GPL engines (COPYING), but it carries jqe code whose
  # MIT notice must travel with the binary.
  cp "$work/ab-jchess/abjchess/LICENSE-jqe-MIT.txt" "$bin/ab-jchess-LICENSE-jqe-MIT.txt"
  # Upstream's own notice file: the jqe, glibc and musl credits for the code it
  # compiles in.
  cp "$work/ab-jchess/THIRD_PARTY_NOTICES.md" "$bin/ab-jchess-THIRD_PARTY_NOTICES.md"

  # The binary only, stripped (74 MB of debug info otherwise): its net is fetched
  # from Kouza's Dandelion release by railpack.json and never packaged here
  # (katago-jungle.ref says why). Needs cmake, libeigen3-dev and zlib1g-dev.
  ref=$(pin katago-jungle.ref)
  log "katago-jungle @ $ref + katago-jungle.patch (hzyhhzy/KataGomo AnimalChess2025, Eigen, avx2)"
  fetch_source "$work/katago-jungle" https://github.com/hzyhhzy/KataGomo.git "$ref"
  # The rule `repetitiondraw N` (kata-set-rule): search scores the Nth
  # occurrence of a position as a draw. Net inputs are unchanged.
  git -C "$work/katago-jungle" apply "$ROOT/katago-jungle.patch" || die "katago-jungle.patch does not apply to $ref"
  # shellcheck disable=SC2086
  cmake -S "$work/katago-jungle/cpp" -B "$work/katago-jungle/build" $KATA_CMAKE_FLAGS >/dev/null
  cmake --build "$work/katago-jungle/build" -j"$JOBS" >/dev/null
  strip -o "$bin/katago-jungle" "$work/katago-jungle/build/katago"
  cp "$work/katago-jungle/LICENSE" "$bin/katago-jungle-LICENSE"
  # The libraries it compiles in, each with its own notice (MIT, and BSD-3 for
  # sha2). httplib is only linked with BUILD_DISTRIBUTED, which these flags
  # leave off; its notice ships anyway so turning that on cannot drop it.
  kx="$work/katago-jungle/cpp/external"
  cp "$kx/half-2.1.0/LICENSE.txt" "$bin/katago-jungle-half-LICENSE.txt"
  cp "$kx/filesystem-1.5.8/LICENSE" "$bin/katago-jungle-filesystem-LICENSE"
  licence_header "$kx/nlohmann_json/json.hpp" "$bin/katago-jungle-nlohmann-json-LICENSE"
  cp "$kx/tclap-1.2.2/COPYING" "$bin/katago-jungle-tclap-COPYING"
  cp "$kx/httplib/LICENSE" "$bin/katago-jungle-httplib-LICENSE"
  licence_header "$work/katago-jungle/cpp/core/sha2.cpp" "$bin/katago-jungle-sha2-LICENSE"

  # lightvector's KataGo, for Go 9x9: the same build as katago-jungle. Its nets
  # are fetched by railpack.json and never packaged here (katago-go.ref).
  ref=$(pin katago-go.ref)
  log "katago-go @ $ref (lightvector/KataGo, Eigen, avx2)"
  fetch_source "$work/katago-go" https://github.com/lightvector/KataGo.git "$ref"
  # shellcheck disable=SC2086
  cmake -S "$work/katago-go/cpp" -B "$work/katago-go/build" $KATA_CMAKE_FLAGS >/dev/null
  cmake --build "$work/katago-go/build" -j"$JOBS" >/dev/null
  strip -o "$bin/katago-go" "$work/katago-go/build/katago"
  cp "$work/katago-go/LICENSE" "$bin/katago-go-LICENSE"
  gx="$work/katago-go/cpp/external"
  cp "$gx/half-2.2.0/LICENSE.txt" "$bin/katago-go-half-LICENSE.txt"
  cp "$gx/filesystem-1.5.8/LICENSE" "$bin/katago-go-filesystem-LICENSE"
  licence_header "$gx/nlohmann_json/json.hpp" "$bin/katago-go-nlohmann-json-LICENSE"
  cp "$gx/tclap-1.2.5/COPYING" "$bin/katago-go-tclap-COPYING"
  cp "$gx/httplib/LICENSE" "$bin/katago-go-httplib-LICENSE"
  licence_header "$work/katago-go/cpp/core/sha2.cpp" "$bin/katago-go-sha2-LICENSE"

  # The binary and its net (MIT, packaged; jqe.ref). x86-64 only.
  ref=$(pin jqe.ref)
  log "jqe @ $ref (devinokeefe/jieqi, haswell)"
  fetch_source "$work/jqe" https://github.com/devinokeefe/jieqi.git "$ref"
  # shellcheck disable=SC2086
  cmake -S "$work/jqe/engine" -B "$work/jqe/engine/build" $JQE_CMAKE_FLAGS >/dev/null
  cmake --build "$work/jqe/engine/build" -j"$JOBS" --target jqe >/dev/null
  strip -o "$bin/jqe" "$work/jqe/engine/build/jqe"
  cp "$work/jqe/engine/nets/$JQE_NET" "$bin/$JQE_NET"
  jqe_net_pinned "$bin/$JQE_NET"
  cp "$work/jqe/LICENSE" "$bin/jqe-LICENSE"

  build_rapfi "$bin"

  chmod +x "$bin"/*
  rm -rf "$work"
  for name in $BINARIES; do
    log "$name: $(ldd "$bin/$name" 2>&1 | head -1 | tr -s ' ')"
  done
}

rapfi_search_ok() {
  node "$ROOT/scripts/rapfi-assets.mjs" search "$1"
}

# uci_ok <binary> <label> <pattern>: the binary answers `uci` with <pattern>.
uci_ok() {
  echo uci | "$1" | grep -q "$3" && log "$2 ok" || die "$2: no '$3' in the uci reply"
}

# net_pinned <net>: the file is the net PIKAFISH_NET_SHA256 names.
net_pinned() {
  got=$(sha256 "$1" | cut -c1-64)
  [ "$got" = "$PIKAFISH_NET_SHA256" ] || die "$PIKAFISH_NET is $got, not the pinned $PIKAFISH_NET_SHA256"
}

# The net is omitted from the public archive, so image verification fetches it
# too. Reuse an existing file only after checking its pinned content.
pikafish_net() {
  bin=$1
  if [ ! -f "$bin/$PIKAFISH_NET" ]; then
    curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$bin/$PIKAFISH_NET" "$PIKAFISH_NET_URL" || die "download failed: $PIKAFISH_NET_URL"
  fi
  net_pinned "$bin/$PIKAFISH_NET"
}

# jqe_net_pinned <net>: the file is the net JQE_NET_SHA256 names.
jqe_net_pinned() {
  got=$(sha256 "$1" | cut -c1-64)
  [ "$got" = "$JQE_NET_SHA256" ] || die "$JQE_NET is $got, not the pinned $JQE_NET_SHA256"
}

# jqe_search_ok <binary> <net>: jqe loads its net and searches the jieqi deal
# position. Without a net it falls back to a classical eval and still answers,
# so the gate wants its own "EvalFile loaded" line as well as a bestmove.
jqe_search_ok() {
  out=$(mktemp)
  {
    printf 'uci\nsetoption name EvalFile value %s\nisready\nposition fen xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w A2B2N2R2C2P5a2b2n2r2c2p5 0 1\ngo nodes 20000\n' "$2"
    i=0
    until grep -q '^bestmove' "$out" || [ "$i" -ge 300 ]; do sleep 0.1; i=$((i + 1)); done
    echo quit
  } | "$1" > "$out" 2>&1 || true
  best=$(grep '^bestmove' "$out" | tail -1 || true)
  loaded=$(grep 'EvalFile loaded' "$out" | head -1 || true)
  err=$(grep 'EvalFile load failed' "$out" | head -1 || true)
  rm -f "$out"
  [ -n "$loaded" ] || die "jqe-search: the net did not load: ${err:-no EvalFile line}"
  [ -n "$best" ] && log "jqe-search ok (net loads, $best)" || die "jqe-search: no bestmove with its net"
}

# net_search_ok <binary> <net> <label>: the binary loads <net> and searches.
# `uci` alone never touches the net; Pikafish loads it on `isready` and exits 1
# on a net it cannot read, which is how a bad net passed this gate on 10-02.
net_search_ok() {
  out=$(mktemp)
  {
    printf 'uci\nsetoption name EvalFile value %s\nisready\nposition startpos\ngo nodes 20000\n' "$2"
    i=0
    until grep -q '^bestmove' "$out" || [ "$i" -ge 300 ]; do sleep 0.1; i=$((i + 1)); done
    echo quit
  } | "$1" > "$out" 2>&1 || true
  best=$(grep '^bestmove' "$out" | tail -1 || true)
  loaded=$(grep -F 'NNUE evaluation using' "$out" | grep -F "$2" | head -1 || true)
  err=$(grep 'ERROR' "$out" | head -1 || true)
  rm -f "$out"
  [ -n "$loaded" ] || die "$3: no NNUE info line for $2: ${err:-no output}"
  [ -n "$best" ] && log "$3 ok (net loads, $best)" || die "$3: no bestmove with its net: ${err:-no output}"
}

# Run the fixed single-thread bench with the default CC0 filename beside the
# binary. Keep the expected signature even if a Linux rebuild disagrees: the
# measured count in this error is evidence to investigate, not a new baseline.
pikafish_bench_ok() {
  out=$(mktemp)
  (cd "$1" && ./pikafish bench 16 1 13 default depth) > "$out" 2>&1 || {
    tail -5 "$out" >&2
    rm -f "$out"
    die "pikafish: bench failed"
  }
  nodes=$(sed -n 's/^Nodes searched[[:space:]]*:[[:space:]]*\([0-9][0-9]*\)[[:space:]]*$/\1/p' "$out")
  rm -f "$out"
  [ "$nodes" = 1650882 ] || die "pikafish: bench 16 1 13 default depth = ${nodes:-missing} nodes, expected 1650882 (record this count; do not change the expectation)"
  log "pikafish-bench ok (1650882 nodes)"
}

# perft_ok <binary> <ini> <variant> <position> <nodes> <label>: FSF agrees with
# the kernel's own legal-move count. A binary that plays a different game does
# not crash, it just plays a different game (see the .ref files for why each
# count discriminates).
perft_ok() {
  printf 'uci\nsetoption name VariantPath value %s\nsetoption name UCI_Variant value %s\nucinewgame\nposition %s\nisready\ngo perft 1\n' \
    "$2" "$3" "$4" | "$1" | grep -q "Nodes searched: $5" && log "$6 ok (perft 1 = $5)" ||
    die "$6: perft(1) is not $5 for '$4'"
}

# search_ok <binary> <ini> <variant> <fen> <move> <other move> <depth> <score> <label>:
# searched to <depth> against one alternative, <move> still scores <score> at the
# last depth. Perft proves the move generator; this proves the search keeps what
# the generator gave it. Stdin stays open until `bestmove`, because EOF stops
# the search.
search_ok() {
  out=$(mktemp)
  {
    printf 'uci\nsetoption name VariantPath value %s\nsetoption name UCI_Variant value %s\nsetoption name MultiPV value 2\nucinewgame\nposition fen %s\ngo depth %s searchmoves %s %s\n' \
      "$2" "$3" "$4" "$7" "$5" "$6"
    i=0
    until grep -q '^bestmove' "$out" || [ "$i" -ge 600 ]; do sleep 0.1; i=$((i + 1)); done
    echo quit
  } | "$1" > "$out"
  last=$(grep "^info depth $7 .* pv $5" "$out" | tail -1 || true)
  rm -f "$out"
  echo "$last" | grep -q "score $8 " && log "$9 ok ($5 scores $8 at depth $7)" ||
    die "$9: $5 does not score '$8' at depth $7: ${last:-no depth $7 line}"
}

verify() {
  bin=$(cd "$1" && pwd)
  ini=$2
  for name in $BINARIES; do
    test -x "$bin/$name" || die "$bin/$name is missing or not executable"
  done
  uci_ok "$bin/fairy-stockfish-xiangqi" fairy-stockfish-xiangqi 'var xiangqi'
  perft_ok "$bin/fairy-stockfish-duck-xiangqi" "$ini/duck-xiangqi.ini" duckxiangqi startpos 2554 duck-xiangqi-opening
  perft_ok "$bin/fairy-stockfish-duck-xiangqi" "$ini/duck-xiangqi.ini" duckxiangqi 'fen 9/4k4/9/9/9/4*4/P8/9/4K4/9 w - - 0 1' 430 duck-xiangqi-facing
  perft_ok "$bin/fairy-stockfish-duck-xiangqi" "$ini/duck-xiangqi.ini" duckxiangqi 'fen 9/4k4/9/9/9/9/P8/9/4K4/*8 w - - 0 1' 431 duck-xiangqi-flight
  # #468: lifting the duck off the file loses the general to the flying capture.
  # The pre-fix binary scores it +3.6 from depth 6 up (pseudo_legal dropped the
  # capture from the TT); perft passes on both.
  search_ok "$bin/fairy-stockfish-duck-xiangqi" "$ini/duck-xiangqi.ini" duckxiangqi \
    '5c3/3k5/9/2P6/9/2n6/3*5/9/9/3K5 b - - 0 1' f10a10,a10e1 d9e9,e9d2 10 'mate -1' duck-xiangqi-flying-search
  perft_ok "$bin/fairy-stockfish-atomic-xiangqi" "$ini/atomic-xiangqi.ini" atomicxiangqi startpos 44 atomic-xiangqi-opening
  perft_ok "$bin/fairy-stockfish-atomic-xiangqi" "$ini/atomic-xiangqi.ini" atomicxiangqi 'fen 3ak4/3r5/9/9/9/9/9/3C5/9/4K4 w - - 0 1' 3 atomic-xiangqi-shot
  perft_ok "$bin/fairy-stockfish-atomic-xiangqi" "$ini/atomic-xiangqi.ini" atomicxiangqi 'fen 3ak4/9/9/9/9/9/9/3R5/9/4K4 w - - 0 1' 4 atomic-xiangqi-blast
  uci_ok "$bin/stockfish" stockfish 'id name Stockfish'
  uci_ok "$bin/pikafish-jieqi" pikafish-jieqi uciok
  pikafish_net "$bin"
  uci_ok "$bin/pikafish" pikafish uciok
  net_search_ok "$bin/pikafish" "$bin/$PIKAFISH_NET" pikafish-search
  pikafish_bench_ok "$bin"
  uci_ok "$bin/ab-jchess" ab-jchess 'id name AB JChess'
  # GTP, not UCI, and nothing to search without its net (the railpack net step
  # loads it and plays a move); here the build must be the Eigen one with AVX2,
  # carrying katago-jungle.patch (the driver sends `kata-set-rule repetitiondraw`).
  "$bin/katago-jungle" version | grep -q 'Using Eigen(CPU) backend' &&
    "$bin/katago-jungle" version | grep -q 'Compiled with AVX2' &&
    grep -q repetitiondraw "$bin/katago-jungle" &&
    log "katago-jungle ok" || die "katago-jungle: not an Eigen AVX2 build of KataGo with katago-jungle.patch"
  "$bin/katago-go" version | grep -q 'KataGo v1.18.2' &&
    "$bin/katago-go" version | grep -q 'Using Eigen(CPU) backend' &&
    "$bin/katago-go" version | grep -q 'Compiled with AVX2' &&
    log "katago-go ok" || die "katago-go: not an Eigen AVX2 build of KataGo v1.18.2"
  uci_ok "$bin/jqe" jqe 'id name jqe'
  test -s "$bin/$JQE_NET" || die "$JQE_NET is missing or empty"
  jqe_net_pinned "$bin/$JQE_NET"
  jqe_search_ok "$bin/jqe" "$bin/$JQE_NET"
  rapfi_search_ok "$bin"
  log "verified $(tag) in $bin"
}

package() {
  bin=$1
  out=$2
  mkdir -p "$out"
  node "$ROOT/scripts/rapfi-assets.mjs" check "$bin"
  rapfi_files=$(node "$ROOT/scripts/rapfi-assets.mjs" files)
  {
    echo "tag=$(tag)"
    echo "arch=$ARCH"
    echo "abj-arch=$ABJ_ARCH"
    echo "recipe-version=$RECIPE_VERSION"
    echo "pikafish-net-file=$PIKAFISH_NET"
    echo "pikafish-net-url=$PIKAFISH_NET_URL"
    echo "pikafish-net=sha256:$PIKAFISH_NET_SHA256"
    echo "jqe-cmake=$JQE_CMAKE_FLAGS"
    echo "jqe-net=sha256:$JQE_NET_SHA256"
    echo "rapfi-cmake=$RAPFI_CMAKE_FLAGS"
    node "$ROOT/scripts/rapfi-assets.mjs" manifest
    for input in $RECIPE_INPUTS; do
      case "$input" in
        *.ref) echo "$input=$(pin "$input")" ;;
        *) echo "$input=sha256:$(sha256 "$ROOT/$input" | cut -c1-64)" ;;
      esac
    done
  } > "$out/MANIFEST"
  for notice in $NOTICES; do
    test -s "$bin/$notice" || die "$bin/$notice is missing or empty: a public release ships every licence notice"
  done
  # In the archive and beside it, so the release page names the source without
  # a 200 MB download.
  source_notice > "$out/SOURCE.md"
  # shellcheck disable=SC2086
  tar -C "$bin" -czf "$out/$ASSET" $BINARIES "$JQE_NET" $rapfi_files $NOTICES -C "$ROOT" $PATCHES -C "$out" SOURCE.md
  # Ship the source pin and provenance beside the licence texts.
  cp "$ROOT/rapfi.ref" "$out/rapfi.ref"
  (cd "$out" && sha256 "$ASSET" > SHA256SUMS)
  log "packaged $out/$ASSET ($(du -h "$out/$ASSET" | cut -f1))"
}

fetch() {
  bin=$1
  release=$(tag)
  base="https://github.com/$RELEASE_REPO/releases/download/$release"
  tmp=$(mktemp -d)
  if ! curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$tmp/$ASSET" "$base/$ASSET"; then
    die "no published release '$release' for this engine recipe. A .ref, .patch or this script changed: the 'Build engines' workflow (.github/workflows/build-engines.yml) publishes it on push to main, or dispatch it by hand, then redeploy."
  fi
  curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$tmp/SHA256SUMS" "$base/SHA256SUMS"
  (cd "$tmp" && sha256 -c SHA256SUMS >/dev/null) || die "$ASSET does not match $release/SHA256SUMS"
  mkdir -p "$bin"
  tar -xzf "$tmp/$ASSET" -C "$bin"
  for name in $BINARIES; do chmod +x "$bin/$name"; done
  rm -rf "$tmp"
  log "installed $release into $bin"
}

case "${1:-}" in
  tag) tag ;;
  notice) source_notice ;;
  hash) recipe_hash ;;
  build) build "${2:?bindir}" ;;
  build-rapfi) build_rapfi "${2:?bindir}" "${3:-}" "${4:-}" ;;
  verify-rapfi) rapfi_search_ok "${2:?bindir}" ;;
  verify) verify "${2:?bindir}" "${3:?inidir}" ;;
  package) package "${2:?bindir}" "${3:?outdir}" ;;
  fetch) fetch "${2:?bindir}" ;;
  *) sed -n '/^# Usage:/,/^set -eu/p' "$0" | sed '$d;s/^# \{0,1\}//'; exit 2 ;;
esac
