#!/bin/sh
# The four KataGo nets for Go 9x9, fetched from KataGo's own site and releases
# at image build time (#1231):
#   katago-go-small     b6c96, the main net beside the human model (levels 4, 5)
#   katago-go-large     b10c128 (levels 6 to 8)
#   katago-go-human     b18c384nbt-humanv0, the human-style model (levels 4, 5)
#   katago-go-analysis  kata9x9-b18c384nbt, the 9x9 finetune (game review)
#
# The KataGo network licence is MIT-style and covers all four
# (https://katagotraining.org/network_license/; for the 9x9 net, the author's
# answer on lightvector/KataGo#1287). It allows redistribution with the notice;
# we still fetch from the source and never put a net in a release or repo of ours.
#
# Soft-fail on the upstream, like fetch-abjchess-net.sh: a failed download or a
# checksum mismatch warns and exits 0 with NO Go net installed, so one bad day
# on their server never blocks a web deploy. The server then plays every level
# with the TypeScript bot, and the boot check reports katago-go as missing. All
# four install together or none do: half a set would serve a ladder nobody
# measured. Nets that verify but do not play a move are our pin's fault: fatal.
#
# Usage: scripts/fetch-katago-go-nets.sh <bindir> <gtp config>
#        (needs <bindir>/katago-go; the config is apps/server/src/katago-go-gtp.cfg)
set -eu

bin=${1:?bindir}
cfg=${2:?gtp config}
kata1=https://media.katagotraining.org/uploaded/networks/models/kata1
releases=https://github.com/lightvector/KataGo/releases/download

small=katago-go-small.txt.gz
small_url=$kata1/kata1-b6c96-s175395328-d26788732.txt.gz
small_sha=48d6754de3c4754f95bf6a5ca40957a49e5e915aaaeede133a17b9ccf8fa5fcb
large=katago-go-large.txt.gz
large_url=$kata1/kata1-b10c128-s1141046784-d204142634.txt.gz
large_sha=3d8a24697ba25fe4da39af4c2b6bd405907b0ad8295322f5a550fa2d8fe4a2f4
human=katago-go-human.bin.gz
human_url=$releases/v1.15.0/b18c384nbt-humanv0.bin.gz
human_sha=637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5
analysis=katago-go-analysis.bin.gz
analysis_url=$releases/v1.13.2-kata9x9/kata9x9-b18c384nbt-20231025.bin.gz
analysis_sha=a1298ce1adc1dad7bd868ca962b2384cc8388ed373a00e6bae1114fa6f9e2d61

log() { echo "katago-go-nets: $*"; }
die() { echo "katago-go-nets: $*" >&2; exit 1; }
skip() {
  echo "katago-go-nets: WARNING: $*" >&2
  echo "katago-go-nets: WARNING: building WITHOUT the KataGo Go nets; every Go level is the TypeScript bot until a build fetches them" >&2
  exit 0
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-64; else shasum -a 256 "$1" | cut -c1-64; fi
}

test -x "$bin/katago-go" || die "$bin/katago-go is missing; fetch the engines first"
test -s "$cfg" || die "$cfg is missing"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# get <name> <url> <sha256>
get() {
  curl -fsSL --proto =https --tlsv1.2 --retry 3 -o "$tmp/$1" "$2" || skip "download failed: $2"
  [ "$(sha256 "$tmp/$1")" = "$3" ] || skip "$1 sha256 mismatch (want $3)"
  log "$1 ok"
}
get "$small" "$small_url" "$small_sha"
get "$large" "$large_url" "$large_sha"
get "$human" "$human_url" "$human_sha"
get "$analysis" "$analysis_url" "$analysis_sha"

# plays <label> <katago arguments>: loads the nets and answers one 9x9 move.
plays() {
  label=$1
  shift
  printf 'boardsize 9\nclear_board\nkomi 7\nkata-set-param maxVisits 8\ngenmove b\nquit\n' |
    "$bin/katago-go" gtp "$@" -config "$cfg" > "$tmp/gtp.out" 2> "$tmp/gtp.err" ||
    die "katago-go exited non-zero with $label: $(tail -3 "$tmp/gtp.err")"
  grep -q '^= [A-HJ][1-9]$' "$tmp/gtp.out" || die "katago-go did not answer a move with $label: $(cat "$tmp/gtp.out")"
  log "$label plays"
}
plays large -model "$tmp/$large"
plays 'small and human' -model "$tmp/$small" -human-model "$tmp/$human"
plays analysis -model "$tmp/$analysis"

for net in "$small" "$large" "$human" "$analysis"; do mv "$tmp/$net" "$bin/$net"; done
log "installed the four Go nets into $bin"
