#!/usr/bin/env bash
# Second stage of a box's boot, run by the user-data from the unpacked bundle
# at /opt/work. Installs Node and the miner's runtime packages, builds
# Pikafish and refuses to go on unless its bench signature matches, fetches
# the run's inputs, then runs box/run.mjs. The user-data's exit trap uploads
# the log and powers the box off whatever happens here.
#
# Env from the user-data: BUCKET REGION RUN_ID IID AZ INSTANCE_TYPE BUNDLE_SHA256
set -euo pipefail
export WORK=/opt/work DATA=/opt/data ENGINE_DIR=/opt/engine SHARDS_DIR=/opt/shards
export AWS_DEFAULT_REGION=$REGION
NODE_VERSION=22.12.0
S3=s3://$BUCKET/runs/$RUN_ID

DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git make g++ xz-utils libatomic1 >/dev/null

# Node, checked against nodejs.org's published sums.
cd /tmp
curl -fsSLO --retry 3 "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz"
curl -fsSLO --retry 3 "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
grep " node-v$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
mkdir -p /opt/node
tar -xJf "node-v$NODE_VERSION-linux-x64.tar.xz" -C /opt/node --strip-components 1
export PATH=/opt/node/bin:$PATH

# The miner's bare imports, versions from package-lock.json, as the Modal image;
# @mistboard/game is a shim onto the bundled TypeScript source.
npm install --prefix /opt/runtime --ignore-scripts --no-audit --no-fund \
  tsx@4.23.1 chessops@0.15.1 elephantops@0.1.1 pg@8.22.0 pino@10.3.1 >/dev/null
mkdir -p /opt/runtime/node_modules/@mistboard/game
printf '%s\n' '{"name":"@mistboard/game","private":true,"type":"module","exports":{".":"./index.ts"}}' \
  > /opt/runtime/node_modules/@mistboard/game/package.json
printf '%s\n' "export * from '$WORK/packages/game/src/index.ts';" \
  > /opt/runtime/node_modules/@mistboard/game/index.ts
ln -sfn /opt/runtime/node_modules "$WORK/node_modules"

# The engine. Exit 3 on a bench mismatch: the user-data records it and powers off.
bash "$WORK/aws-mine/box/build-pikafish.sh" "$WORK/pikafish.ref" "$WORK/pikafish-cc0-net.patch" "$ENGINE_DIR"

# Inputs.
mkdir -p "$DATA" "$SHARDS_DIR"
aws s3 cp --only-show-errors "$S3/input/games.jsonl" "$DATA/games.jsonl"
aws s3 cp --only-show-errors "$S3/input/classification.jsonl" "$DATA/classification.jsonl"
if aws s3api head-object --bucket "$BUCKET" --key "runs/$RUN_ID/input/prior-store.tgz" >/dev/null 2>&1; then
  aws s3 cp --only-show-errors "$S3/input/prior-store.tgz" /tmp/prior-store.tgz
  mkdir -p "$DATA/prior"
  tar -xzf /tmp/prior-store.tgz -C "$DATA/prior"
fi

node "$WORK/aws-mine/box/run.mjs"
