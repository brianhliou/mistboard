#!/usr/bin/env bash
# Build the browser KataGo (apps/web/public/engine/katago/): KataGo's Eigen
# (CPU) backend compiled to WebAssembly, the Go 9x9 analysis engine.
#
#   bash scripts/engine-wasm/build-katago-wasm.sh [<out dir>]
#
# Needs a native emsdk checkout (default ~/projects/tools/emsdk, override with
# EMSDK=...; built and tested with emsdk 6.0.13). Never Docker under amd64
# emulation: far too slow on Apple silicon. Fetches the pinned KataGo and Eigen
# tarballs (sha256-checked) into a scratch dir under $TMPDIR, or takes
# unpacked trees from KATAGO_SRC=... and EIGEN_SRC=.... The KataGo tree gets
# katago-wasm.patch first (main.cpp only dispatches gtp, analysis, benchmark
# and version; the rest is not compiled).
#
# Writes two builds of the same sources and prints their sha256:
#   katago-simd.{js,wasm}  "-msimd128 -msse4.1": baseline wasm SIMD, every
#                          current browser (Safari included)
#   katago-fma.{js,wasm}   adds "-mfma -mrelaxed-simd": Eigen's FMA path
#                          through relaxed madd, about 1.5x on Apple silicon;
#                          needs relaxed SIMD (Chrome 114+), never Safari
# Copy them into apps/web/public/engine/katago/, update the README's
# provenance block and bump KATAGO_ENGINE_ASSET_VERSION in
# apps/web/src/engine-credits.ts.
#
# The net is not embedded or committed: scripts/fetch-katago-browser-net.mjs
# fetches it. Search runs on pthreads and main runs on a pthread
# (PROXY_TO_PTHREAD), so a page must be cross-origin isolated.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
HERE="$ROOT/scripts/engine-wasm"
WORK=${TMPDIR:-/tmp}/katago-wasm-build
OUT=$(mkdir -p "${1:-$WORK/out}" && cd "${1:-$WORK/out}" && pwd)
EMSDK=${EMSDK:-$HOME/projects/tools/emsdk}
JOBS=${JOBS:-8}

KATAGO_VERSION=1.18.2
KATAGO_URL=https://github.com/lightvector/KataGo/archive/refs/tags/v$KATAGO_VERSION.tar.gz
KATAGO_SHA256=fefd554bfaf0daa00d97ac3a767c7aef8d303545b135b0fbf8bd6837772f8bf9
EIGEN_VERSION=5.0.1
EIGEN_URL=https://gitlab.com/libeigen/eigen/-/archive/$EIGEN_VERSION/eigen-$EIGEN_VERSION.tar.gz
EIGEN_SHA256=e9c326dc8c05cd1e044c71f30f1b2e34a6161a3b6ecf445d56b53ff1669e3dec

fetch() { # <url> <sha256> <dir name>
  local tgz="$WORK/$3.tar.gz"
  if [ ! -d "$WORK/$3" ]; then
    mkdir -p "$WORK"
    curl -fsSL "$1" -o "$tgz"
    echo "$2  $tgz" | shasum -a 256 -c - >/dev/null
    tar -xzf "$tgz" -C "$WORK"
  fi
  echo "$WORK/$3"
}
KG=${KATAGO_SRC:-$(fetch "$KATAGO_URL" "$KATAGO_SHA256" "KataGo-$KATAGO_VERSION")}
EIGEN=${EIGEN_SRC:-$(fetch "$EIGEN_URL" "$EIGEN_SHA256" "eigen-$EIGEN_VERSION")}

# shellcheck disable=SC1091
EMSDK_QUIET=1 source "$EMSDK/emsdk_env.sh"

if ! grep -q KATAGO_WASM_MIN "$KG/cpp/main.cpp"; then
  patch -d "$KG" -p1 < "$HERE/katago-wasm.patch"
fi

# CMakeLists.txt add_executable(katago ...) minus the commands, tests and
# distributed client that the patch compiles out of main.cpp.
srcs=(
  core/global.cpp core/base64.cpp core/bsearch.cpp core/commandloop.cpp
  core/config_parser.cpp core/datetime.cpp core/elo.cpp core/fancymath.cpp
  core/fileutils.cpp core/hash.cpp core/logger.cpp core/mainargs.cpp
  core/makedir.cpp core/md5.cpp core/multithread.cpp core/parallel.cpp
  core/rand.cpp core/rand_helpers.cpp core/sha2.cpp core/test.cpp
  core/threadsafecounter.cpp core/threadsafequeue.cpp core/timer.cpp
  game/board.cpp game/rules.cpp game/boardhistory.cpp game/graphhash.cpp
  dataio/sgf.cpp dataio/numpywrite.cpp dataio/poswriter.cpp
  dataio/trainingwrite.cpp dataio/loadmodel.cpp dataio/homedata.cpp
  dataio/files.cpp
  neuralnet/nninputs.cpp neuralnet/sgfmetadata.cpp neuralnet/modelversion.cpp
  neuralnet/nneval.cpp neuralnet/desc.cpp neuralnet/debugprint.cpp
  neuralnet/eigenbackend.cpp
  book/book.cpp book/bookcssjs.cpp
  search/timecontrols.cpp search/searchparams.cpp search/mutexpool.cpp
  search/search.cpp search/searchnode.cpp search/searchresults.cpp
  search/searchhelpers.cpp search/searchexplorehelpers.cpp
  search/searchmirror.cpp search/searchmultithreadhelpers.cpp
  search/searchnnhelpers.cpp search/searchtimehelpers.cpp
  search/searchupdatehelpers.cpp search/asyncbot.cpp
  search/distributiontable.cpp search/localpattern.cpp
  search/searchnodetable.cpp search/subtreevaluebiastable.cpp
  search/evalcache.cpp search/patternbonustable.cpp search/analysisdata.cpp
  search/reportedsearchvalues.cpp
  program/gtpconfig.cpp program/setup.cpp program/playutils.cpp
  program/playsettings.cpp program/play.cpp program/selfplaymanager.cpp
  tests/testcommon.cpp
  command/commandline.cpp command/analysis.cpp command/benchmark.cpp
  command/gtp.cpp
  main.cpp
)

build() { # <name> <simd flags>
  local name=$1 simd=$2
  # Eigen has no wasm arch of its own, so it takes its SSE packet path through
  # emscripten's SSE-on-SIMD128 headers (-msimd128 -msseN).
  # -fwasm-exceptions: KataGo throws on bad input and config; native wasm EH.
  CXXFLAGS="-std=c++17 -O3 -DNDEBUG -isystem $EIGEN -I$KG/cpp/external \
    -isystem $KG/cpp/external/tclap-1.2.5/include \
    -isystem $KG/cpp/external/filesystem-1.5.8/include \
    -DUSE_EIGEN_BACKEND -DNO_LIBZIP -include endian.h -DNO_GIT_REVISION -DKATAGO_WASM_MIN \
    $simd -pthread -fwasm-exceptions -sUSE_ZLIB=1 \
    -Wno-deprecated-declarations -Wno-deprecated-literal-operator"
  OBJ="$WORK/obj-$name"
  mkdir -p "$OBJ"
  export CXXFLAGS OBJ KG
  printf '%s\n' "${srcs[@]}" | xargs -P "$JOBS" -n 1 sh -c '
    o="$OBJ/$(echo "$1" | tr / _).o"
    if [ ! -f "$o" ] || [ "$KG/cpp/$1" -nt "$o" ]; then
      em++ $CXXFLAGS -c "$KG/cpp/$1" -o "$o" || exit 255
    fi' _
  # shellcheck disable=SC2086
  em++ "$OBJ"/*.o \
    -O3 $simd -pthread -fwasm-exceptions -sUSE_ZLIB=1 \
    -sMODULARIZE=1 -sEXPORT_NAME=KataGo -sENVIRONMENT=web,worker,node \
    -sINVOKE_RUN=0 -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 \
    -sEXPORTED_RUNTIME_METHODS=callMain,FS \
    -sINITIAL_MEMORY=256MB -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB \
    -sSTACK_SIZE=8MB -sDEFAULT_PTHREAD_STACK_SIZE=8MB \
    -sPTHREAD_POOL_SIZE=16 -sFILESYSTEM=1 \
    -o "$OUT/katago-$name.js"
}

build simd "-msimd128 -msse4.1"
build fma "-msimd128 -msse4.1 -mfma -mrelaxed-simd"
em++ --version | head -1
shasum -a 256 "$OUT"/katago-*.js "$OUT"/katago-*.wasm
echo "artifacts in $OUT"
