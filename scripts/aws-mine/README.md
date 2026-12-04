# AWS spot runs of the xiangqi corpus miner

Runs `scripts/variant-lab/xiangqi-corpus-mine.ts` on EC2 spot boxes that need
nothing from the launching machine once `launch.mjs` returns: the Mac can sleep
or power off mid-run. Boxes read their inputs from S3, claim shards there,
sync results there and terminate themselves. Same engine pin, engine id, shard
split and output layout as `scripts/modal/xiangqi_corpus_mine.py`, so AWS and
Modal evidence share one store.

## Setup (once)

1. An account admin pastes `setup-aws.sh` into CloudShell with
   `BUCKET=<unique name> REGION=<region>` (optional `EXPIRE_DAYS=90`). It
   creates the bucket (public access blocked), the role and instance profile
   `mistboard-mining-box` (EC2 trust, S3 on that bucket only), and an inline
   policy on the `mistboard-compute` user (PassRole on that role, S3 on that
   bucket). It is idempotent.
2. On the Mac, the non-secret config, one `KEY=value` per line:
   `~/.config/mistboard/aws-mining.env` with `BUCKET=` and `REGION=`. The
   environment variables `BUCKET` and `REGION` override it.

Every AWS call uses `aws --profile compute`. The first launch creates the
security group `mistboard-mining-no-inbound` (no inbound rules; boxes have no
SSH).

## Run

```
# a stratified sample: equal games per rung
node scripts/aws-mine/sample.mjs --games <local-games.jsonl> \
  --classification <game-classifications.jsonl> --rungs 4-10 --total 1000 --out <dir>

# check permissions and price without creating anything
node scripts/aws-mine/launch.mjs --dry-run --source <checkout> \
  --games <dir>/games.jsonl --classification <dir>/classification.jsonl \
  --rungs 4-10 --profile v5 --max-price 1.50

# launch (asks y/N; --yes skips)
node scripts/aws-mine/launch.mjs --source <checkout> --games ... --classification ... \
  --rungs 4-10 --profile v5 --max-price 1.50 [--count 1] [--max-minutes 180] \
  [--prior-store ~/projects/xiangqi-corpus] [--run-id <id>]

node scripts/aws-mine/status.mjs --run-id <id>      # S3 only; works with the Mac asleep earlier
node scripts/aws-mine/fetch.mjs --run-id <id>       # into mining-runs/<profileId>/<id>/
node scripts/aws-mine/teardown.mjs --run-id <id>    # terminate by tag, after y/N
node scripts/aws-mine/launch.mjs --resume <id> --max-price 1.50   # finish leftover shards
```

`--source` is a checkout whose working tree is bundled as it is on disk
(uncommitted edits included); the bundle records the miner's source tree hash
(the Modal launcher's `sourceTree`), the git head and whether it was dirty.

## How a box runs

User-data first schedules `shutdown -h +MAX` (the hard stop), traps every exit
to upload its log and `shutdown -h now`, and the instance is launched with
`--instance-initiated-shutdown-behavior terminate`, so power-off is
termination. A spot price cap is required (`--max-price`; launch refuses
without one). The box installs Node 22 (checked against nodejs.org's sums)
and the miner's runtime packages, builds Pikafish from the pinned ref and patch
and runs `bench`: anything but 1650882 nodes exits 3, writes `bench-mismatch`
to its status object and powers off without mining.

Then `box/run.mjs` runs `slots` claim loops (default 2), each mining a shard
with concurrency = vCPUs / slots. Verification searches have a movetime cap as
well as a node budget, so an oversubscribed box changes results: searches hit
the clock and candidates end as `search-time-cap` (bench-v5-1000-1204 ran 64
workers on 32 vCPUs and lost 11 of 287 candidates that way).

S3 layout under `runs/<id>/`: `input/` (bundle, games, classification,
optional prior store, manifest), `claims/`, `done/`, `shards/shard-NNNN/{out,store}/`,
`boxes/<instance>.json`, `logs/`, `launches/`.

Claims: a claim is created with `If-None-Match: *`, refreshed every 2 minutes
with `If-Match` on its own ETag, and may be taken over with `If-Match` on the
old ETag once its last write is 15 minutes old. A holder whose heartbeat fails
stops its miner. A shard with a done marker is never claimed again. Outputs and
new evidence parts sync every 10 minutes, on a spot interruption notice and at
the end; a takeover starts from the synced parts. A box stops when nothing is
claimable; shards left stale after every box has gone are finished by
`--resume`.

Spend: `fetch.mjs` appends an estimate to `~/.local/share/mistboard/aws-spend.jsonl`
(box-hours at the launch spot price; the latest row per run counts). Cost
Explorer has the bill.

Tests: `node --test scripts/aws-mine/aws-mine.test.mjs` (also in `npm run test:tooling`).
