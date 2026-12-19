# KataGo WebAssembly

KataGo by David J Wu ("lightvector") and contributors, the Go engine, compiled
to WebAssembly for 9x9 Go analysis in the browser. The site's Go bot runs the
same network natively for its top levels.

- Source: https://github.com/lightvector/KataGo
- Version: v1.18.2 (tag tarball sha256
  `fefd554bfaf0daa00d97ac3a767c7aef8d303545b135b0fbf8bd6837772f8bf9`), plus
  `scripts/engine-wasm/katago-wasm.patch` in the Mistboard repository (the
  WebAssembly `main` dispatches only `gtp`, `analysis`, `benchmark` and
  `version`, and prints uncaught exceptions)
- Backend: Eigen (CPU), Eigen 5.0.1 (sha256
  `e9c326dc8c05cd1e044c71f30f1b2e34a6161a3b6ecf445d56b53ff1669e3dec`),
  pthreads, wasm SIMD
- Toolchain: emsdk 6.0.13, native (not Docker)
- Recipe: `scripts/engine-wasm/build-katago-wasm.sh` in the Mistboard
  repository

Two builds of the same sources:

| Files | Flags | Runs on |
|---|---|---|
| `katago-simd.js`, `katago-simd.wasm` | `-msimd128 -msse4.1` | every browser with wasm SIMD, Safari included |
| `katago-fma.js`, `katago-fma.wasm` | adds `-mfma -mrelaxed-simd` | browsers with relaxed SIMD (Chrome, Edge); not Safari |

sha256:

```
7f06b0d686428e88614b7bd484777c0444e6595b73e4cfebfb7a085cdf4dcc77  katago-fma.js
0a436a1e994c54fa4557a64da1598be4b9da9ab19997ed7fec766736339e68e7  katago-fma.wasm
d5fd22fed6d57d95b55fb5648faf2823508c3b2b6fc493761ae979cc5815fa88  katago-simd.js
dacea3d39d8e92593e21fd9b349b0452d287550c80f83697971d6be4b0d187a4  katago-simd.wasm
```

The page picks the FMA build when the browser validates a relaxed SIMD
module, else the SIMD build, and uses MistyGo (the site's own search) when the
page is not cross-origin isolated or the browser lacks shared memory or wasm
SIMD (`apps/web/src/review/engine/katago-ceval.ts`).

## Network

`kata1-b10c128-s1141046784-d204142634`, the strongest 10-block network from
the kata1 distributed training run (https://katagotraining.org/networks/),
used under the KataGo Neural Network License (MIT terms, `LICENSE-network.txt`,
from https://katagotraining.org/network_license/), served beside the net.
It is not kept in the Mistboard repository: each build downloads the `.txt.gz`
release, checks its sha256, converts it to KataGo's binary model format and
checks that sha256 too (`net.json`, `scripts/fetch-katago-browser-net.mjs`).
The binary form loads in about a tenth of the time of the text form and holds
the same numbers.

## Licenses

- KataGo: MIT (`LICENSE-KataGo.txt`, the repository's LICENSE file, which also
  lists the third-party code the repository vendors; none of the GPU, CoreML,
  HTTP or JSON-over-HTTP parts are compiled into this build)
- Eigen: MPL 2.0 (`COPYING-Eigen-MPL2.txt`). Eigen's unmodified source is the
  5.0.1 tarball at https://gitlab.com/libeigen/eigen/-/releases/5.0.1
- zlib (emscripten's port, used to read compressed models): zlib license
- Network: KataGo Neural Network License (`LICENSE-network.txt`)

## Worker

`worker.js` runs one KataGo GTP process in a dedicated worker. It fetches the
network, writes it and a GTP config into the module filesystem, then starts
`katago gtp`. GTP commands arrive one line at a time through a shared-memory
ring that the engine's stdin blocks on. Emscripten starts each pthread from
the hosting worker's own script, so the page loads `worker.js?build=simd|fma`
and a pthread (`self.name === 'em-pthread'`) imports the module that name
picks.
The document must be cross-origin isolated (COOP `same-origin`, COEP
`require-corp`).
