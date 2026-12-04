"""Sharded xiangqi corpus mining on preemptible one-core Modal workers.

Runs `scripts/variant-lab/xiangqi-corpus-mine.ts` (profile v3) one shard per
container, keeps every shard's store, verdict cache and outputs in a private
Volume, refuses to resume a run whose inputs or sources changed, stops starting
shards before a spend ceiling, and merges the shards into one output directory
shaped like a local run. Owner commands and caveats: scripts/modal/README.md.

The pure helpers (planning, resume, spend guard, merge) import without Modal:
`python3 scripts/modal/xiangqi_corpus_mine.py merge --out <dir>` re-merges a
finished run locally, and test_xiangqi_corpus_mine.py exercises them.
"""
from __future__ import annotations

import concurrent.futures
import datetime as dt
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

try:
    import modal
except ImportError:  # the pure helpers run without Modal (tests, local merge)
    modal = None

# Engine pins: the same CC0 build the corpus audit image carries.
REF = "6a59ee2f7b105bff64d9efc2692591107787e2b1"
PATCH_SHA = "790609318c020e3aeeb71a76ee7e987ee346d66005bb5eb26675544b2182d10b"
NET_SHA = "c07e94a5c7cbeae443ed79a8fa412875d833a7f8e04333815e39729c59d52e11"
NET_NAME = "xiangqi-c07e94a5c7cb.nnue"
BINARY_SHA = "68bc5d9520797dcf5895ffc4acc9f300f8bc6a41a389b73e68da558230ff2e90"
BENCH_NODES = 1_650_882
BASE_IMAGE = "im-q1Blke5wtvNSvzxQA8qbZm"  # xiangqi_corpus_quality_audit.py's image
REMOTE = Path("/opt/work")
ENGINE = Path("/opt/pikafish/src/pikafish")
NET = ENGINE.parent / NET_NAME
TSX = "/opt/runtime/node_modules/.bin/tsx"
VOLUME_NAME = "mistboard-puzzle-evidence-20261109"  # the audit's Volume; already exists
VOLUME_MOUNT = Path("/evidence")
VOLUME_PREFIX = "corpus-mine"

MINER = "scripts/variant-lab/xiangqi-corpus-mine.ts"
LAUNCHER = "scripts/modal/xiangqi_corpus_mine.py"
# v3 (#1310): v2 with node-bounded kernel mate proofs, so a verdict does not
# depend on how fast the container is.
PROFILE = "v3"
SOURCE = "dpxq"
# The engine id the store is keyed on, and the v2/v3 scan budget. The pinned Linux
# build and the Mac build that made the stored scans are different compiles of
# one source with the same bench signature (BENCH_NODES, checked in the
# container and measured on the Mac 2026-11-29), so the Linux build reads and
# writes the Mac build's store via the miner's --engine-id-as.
BUILD_ENGINE_ID = f"pikafish-{BINARY_SHA[:12]}-{NET_SHA[:12]}"
ENGINE_ID = f"pikafish-e5c4810e9889-{NET_SHA[:12]}"
BUDGET = "scan-60000n-mpv2-h64"
HASH_MB = 64  # the v2/v3 profiles' verification hash; the evidence store is per hash
EVIDENCE_DIR = f"evidence/{ENGINE_ID}/h{HASH_MB}-t1"
DEFAULT_CLASSIFICATION = "~/projects/xiangqi-corpus/classification-2026-11-27/game-classifications.jsonl"
DEFAULT_STORE_ROOT = "~/projects/xiangqi-corpus"
DEFAULT_LEDGER = "~/.local/share/mistboard/modal-spend.jsonl"

# Container shape. One engine at 64 MB hash plus an 11 MB net plus Node; peak
# RSS measured locally is in the README. The limits are hard so billing never
# exceeds the request (Modal bills max(request, usage)).
CPU = 1.0
MEMORY_MIB = 768
MAX_CONTAINERS = 40
GAMES_PER_SHARD = 10
# Each shard gets this many container-seconds across all its attempts; the
# container kills the miner when it is reached and keeps its partial store.
# Preemption restarts an attempt. A relaunch with a larger --shard-seconds (up
# to MAX_SHARD_SECONDS) lets an exhausted shard finish from what it stored.
# Measured locally (Apple M-series, concurrency 1): 183 core-seconds a game
# with no stored scans; x86 Modal cores are assumed up to 2-3x slower.
SHARD_BUDGET_SECONDS = 10800
MAX_SHARD_SECONDS = 21600
MAX_ATTEMPTS = 3
MAX_ATTEMPTS_CEILING = 8  # --max-attempts: a relaunch may grant a reclaimed shard more tries
# Billed time the container cannot see: cold start, image pull, the gap since
# the last heartbeat on a preemption, the scaledown window.
ATTEMPT_OVERHEAD_SECONDS = 60
HEARTBEAT_SECONDS = 30
IMAGE_BUILD_SECONDS = 300  # charged once per launch, conservatively
CPU_USD_PER_CORE_SECOND = 0.0000131
MEMORY_USD_PER_GIB_SECOND = 0.00000222
DEFAULT_MAX_USD = 5.50

BARE_IMPORTS_ALLOWED = ("node:", "chessops", "elephantops", "pg", "pino", "@mistboard/game")
NPM_EXTRA = ("pg@8.22.0", "pino@10.3.1")  # versions from package-lock.json


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


# ---------------------------------------------------------------- planning --

def miner_shard(game_id: str, total: int) -> int:
    """xiangqiCorpusShard: first 8 hex digits of sha256(gameId) mod total."""
    return int(sha(game_id.encode())[:8], 16) % total


def game_key(line: str) -> tuple[str | None, int | None]:
    """The miner's game id (`dpxq-<id>`) and numeric id of one input line."""
    try:
        row = json.loads(line)
    except json.JSONDecodeError:
        return None, None
    if not isinstance(row, dict):
        return None, None
    ident = row.get("id")
    if row.get("source") != SOURCE or not isinstance(ident, int) or isinstance(ident, bool):
        return None, None
    return f"{SOURCE}-{ident}", ident


def read_game_lines(path: Path, limit: int = 0) -> list[str]:
    lines = [line for line in path.read_text().splitlines() if line.strip()]
    if limit > 0:
        keyed = [line for line in lines if game_key(line)[0]]
        return keyed[:limit]
    return lines


def plan_shards(lines: list[str], games_per_shard: int = GAMES_PER_SHARD) -> dict:
    """Shard count and each shard's input lines.

    Lines go to the shard the miner itself would pick, so each container also
    runs `--shard i/n` on its subset and the miner's own filter agrees. Lines the
    miner cannot key (malformed, other sources) go to shard 0, where its loader
    counts them as skipped exactly once.
    """
    keyed = {game_key(line)[0] for line in lines} - {None}
    total = max(1, math.ceil(len(keyed) / max(1, games_per_shard)))
    shards: list[list[str]] = [[] for _ in range(total)]
    for line in lines:
        gid, _ = game_key(line)
        shards[miner_shard(gid, total) if gid else 0].append(line)
    return {"total": total, "shards": shards}


def subset_classification(path: Path, ids: set[int]) -> str:
    out = []
    with path.open() as stream:
        for line in stream:
            match = re.search(r'"id":\s*(\d+)', line)
            if not match or int(match[1]) not in ids:
                continue
            row = json.loads(line)
            if row.get("source") == SOURCE and row.get("id") in ids:
                out.append(line if line.endswith("\n") else line + "\n")
    return "".join(out)


def collect_scans(store_root: Path, game_ids: set[str], engine_id: str = ENGINE_ID,
                  budget: str = BUDGET) -> dict[str, str]:
    """Stored scan lines for these games, first record per (gameId, gameHash)."""
    folder = store_root / "engine-results" / SOURCE / engine_id / budget
    found: dict[str, list[str]] = {}
    seen: set[tuple[str, str]] = set()
    if not folder.is_dir():
        return {}
    for part in sorted(folder.iterdir()):
        if not re.match(r"^part-.+\.jsonl$", part.name):
            continue
        for line in part.read_text().split("\n"):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue  # a partial last line: the miner rescans that game
            gid, ghash = row.get("gameId"), row.get("gameHash")
            if gid in game_ids and (gid, ghash) not in seen and row.get("engineId") == engine_id \
                    and row.get("budget") == budget:
                seen.add((gid, ghash))
                found.setdefault(gid, []).append(line + "\n")
    return {gid: "".join(rows) for gid, rows in found.items()}


def collect_evidence(store_root: Path, game_ids: set[str], engine_id: str = ENGINE_ID,
                     hash_mb: int = HASH_MB) -> dict[str, str]:
    """Stored verification searches (#1310) for these games, first record per key.

    A record carries the game whose verification first asked for it; a search
    another game asked for first goes with that game's shard, and a shard
    without it runs the search again. The miner checks every row's engine,
    hash and key itself and refuses a mismatch; this filter only keeps the
    upload to rows it would accept."""
    folder = store_root / "evidence" / engine_id / f"h{hash_mb}-t1"
    found: dict[str, list[str]] = {}
    seen: set[str] = set()
    if not folder.is_dir():
        return {}
    for part in sorted(folder.iterdir()):
        if not re.match(r"^part-.+\.jsonl$", part.name):
            continue
        for line in part.read_text().split("\n"):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue  # a partial last line: that search runs again
            gid, key = row.get("gameId"), row.get("key")
            if gid in game_ids and key not in seen and row.get("engineId") == engine_id \
                    and row.get("hashMb") == hash_mb:
                seen.add(key)
                found.setdefault(gid, []).append(line + "\n")
    return {gid: "".join(rows) for gid, rows in found.items()}


def build_shard_inputs(lines: list[str], classification: Path, store_root: Path,
                       games_per_shard: int) -> dict:
    plan = plan_shards(lines, games_per_shard)
    ids = {num for _, num in map(game_key, lines) if num is not None}
    classification_text = subset_classification(classification, ids)
    by_id: dict[int, str] = {}
    for line in classification_text.splitlines(keepends=True):
        by_id.setdefault(json.loads(line)["id"], "")
        by_id[json.loads(line)["id"]] += line
    scans = collect_scans(store_root, {f"{SOURCE}-{i}" for i in ids})
    evidence = collect_evidence(store_root, {f"{SOURCE}-{i}" for i in ids})
    shards = []
    for index, shard_lines in enumerate(plan["shards"]):
        nums = [num for _, num in map(game_key, shard_lines) if num is not None]
        shards.append({
            "shard": index,
            "games": "".join(line + "\n" for line in shard_lines),
            "classification": "".join(by_id.get(num, "") for num in sorted(set(nums))),
            "scans": "".join(scans.get(f"{SOURCE}-{num}", "") for num in sorted(set(nums))),
            "evidence": "".join(evidence.get(f"{SOURCE}-{num}", "") for num in sorted(set(nums))),
            "gameIds": [f"{SOURCE}-{num}" for num in nums],
        })
    return {"total": plan["total"], "shards": shards}


# ------------------------------------------------------------------ sources --

IMPORT_RE = re.compile(
    r"""^\s*(?:import|export)\s(?!type\s)[^;]*?\sfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]""",
    re.M | re.S,
)


def source_closure(root: Path, entry: str = MINER) -> tuple[list[str], list[str]]:
    """Repo files the miner loads at runtime (static, non-type imports) and the
    bare packages they name. Dynamic imports are left out: the only one,
    import-dpxq-archive.ts, loads only under --broadcast-list, which this
    launcher never passes."""
    seen: set[Path] = set()
    bare: set[str] = set()
    stack = [(root / entry).resolve()]
    while stack:
        path = stack.pop()
        if path in seen:
            continue
        seen.add(path)
        for match in IMPORT_RE.finditer(path.read_text()):
            spec = match[1] or match[2]
            if not spec.startswith("."):
                bare.add(spec)
                continue
            base = path.parent / spec
            options = [base, Path(str(base) + ".ts"), base / "index.ts"]
            if spec.endswith(".js"):
                options.insert(0, Path(str(base)[:-3] + ".ts"))
            target = next((p for p in options if p.is_file()), None)
            if target is None:
                raise RuntimeError(f"Unresolved import {spec!r} in {path}")
            stack.append(target.resolve())
    files = sorted(str(p.relative_to(root.resolve())) for p in seen)
    return files, sorted(bare)


def check_bare_imports(bare: list[str]) -> None:
    unknown = [b for b in bare if not any(b == a or b.startswith(a.rstrip(":") + ("" if a.endswith(":") else "/"))
                                           or (a.endswith(":") and b.startswith(a)) for a in BARE_IMPORTS_ALLOWED)]
    if unknown:
        raise RuntimeError(f"The image has no package for: {', '.join(unknown)}")


def copied_files(root: Path) -> list[str]:
    """Every file the image copies from the launching checkout."""
    files, bare = source_closure(root)
    check_bare_imports(bare)
    return sorted({*game_dir_files(root), *files, "package.json", LAUNCHER})


GAME_DIR = "packages/game/src"
GAME_DIR_IGNORE = ["**/*.test.ts", "**/*.slowtest.ts", "**/.git/**", "**/.env*"]  # as the audit image


def game_dir_files(root: Path) -> list[str]:
    """What add_local_dir(GAME_DIR, ignore=GAME_DIR_IGNORE) copies."""
    out = []
    for p in (root / GAME_DIR).rglob("*"):
        rel = p.relative_to(root)
        if p.is_file() and not p.name.endswith((".test.ts", ".slowtest.ts")) \
                and not p.name.startswith(".env") and ".git" not in rel.parts:
            out.append(str(rel))
    return sorted(out)


def source_hashes(root: Path, files: list[str]) -> dict[str, str]:
    return {name: sha((root / name).read_bytes()) for name in files}


def tree_hash(hashes: dict[str, str]) -> str:
    return sha(canonical(hashes))


# ----------------------------------------------------------------- manifest --

class ResumeRefused(RuntimeError):
    pass


def run_identity(*, inputs: dict, rungs: str, games_per_shard: int, source_tree: str,
                 limit: int) -> dict:
    shards = inputs["shards"]
    return {
        "kind": "xiangqi-corpus-mine-modal",
        "version": 1,
        "miner": MINER,
        "profile": PROFILE,
        "rungs": rungs,
        "limit": limit,
        "gamesPerShard": games_per_shard,
        "shardCount": inputs["total"],
        "engine": {"ref": REF, "patchSha256": PATCH_SHA, "networkSha256": NET_SHA,
                   "binarySha256": BINARY_SHA, "engineId": ENGINE_ID, "budget": BUDGET},
        "inputs": {
            "games": sha("".join(s["games"] for s in shards).encode()),
            "classification": sha("".join(s["classification"] for s in shards).encode()),
            "scans": sha("".join(s["scans"] for s in shards).encode()),
            # Only when any is uploaded, so a run launched before #1310 resumes.
            **({"evidence": sha("".join(s.get("evidence", "") for s in shards).encode())}
               if any(s.get("evidence") for s in shards) else {}),
        },
        "sourceTree": source_tree,
        "volume": VOLUME_NAME,
    }


def open_manifest(out: Path, identity: dict, shard_games: list[list[str]], sources: dict) -> dict:
    """New manifest, or the existing one when it describes the same run.

    A manifest whose identity differs in anything (inputs, rungs, shard plan,
    source tree) refuses: its shards were mined from something else."""
    out.mkdir(parents=True, exist_ok=True)
    path = out / "manifest.json"
    run_id = sha(canonical(identity))[:16]
    if path.exists():
        existing = json.loads(path.read_text())
        old = existing.get("identity", {})
        if old != identity or existing.get("runId") != run_id:
            changed = sorted(k for k in set(old) | set(identity) if old.get(k) != identity.get(k))
            raise ResumeRefused(f"{path} describes a different run (changed: {', '.join(changed) or 'runId'}); "
                                "use a new --out or restore the original tree")
        return existing
    manifest = {
        "runId": run_id,
        "identity": identity,
        "sourceHashes": sources,
        "shards": [{"shard": i, "games": ids} for i, ids in enumerate(shard_games)],
        "spend": {},
        "spentUsd": 0.0,
        "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    write_json(path, manifest)
    return manifest


def write_json(path: Path, value) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, indent=2) + "\n")
    tmp.replace(path)


def shard_dir(out: Path, index: int) -> Path:
    return out / "shards" / f"shard-{index:04d}"


SHARD_FILES = ("judgments.jsonl", "review.json", "setup-games.json", "metrics.json")


def receipt_ok(out: Path, index: int, run_id: str) -> bool:
    folder = shard_dir(out, index)
    receipt = folder / "receipt.json"
    if not receipt.exists():
        return False
    data = json.loads(receipt.read_text())
    if data.get("runId") != run_id or data.get("shard") != index:
        return False
    for name, digest in data.get("files", {}).items():
        if not (folder / name).exists() or sha((folder / name).read_bytes()) != digest:
            return False
    return set(SHARD_FILES) <= set(data.get("files", {}))


def pending_shards(out: Path, manifest: dict) -> list[int]:
    return [s["shard"] for s in manifest["shards"] if not receipt_ok(out, s["shard"], manifest["runId"])]


def save_shard(out: Path, index: int, run_id: str, payload: dict) -> None:
    """Write one finished shard's outputs, receipt last."""
    folder = shard_dir(out, index)
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    digests = {}
    for name, text in {**payload["files"], **{f"store/{k}": v for k, v in payload.get("store", {}).items()}}.items():
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        digests[name] = sha(target.read_bytes())
    write_json(folder / "receipt.json", {"type": "shard-receipt", "runId": run_id, "shard": index,
                                         "files": digests, "usage": payload.get("usage", {})})


# -------------------------------------------------------------------- spend --

def usd_per_second(cpu: float = CPU, memory_mib: int = MEMORY_MIB) -> float:
    return cpu * CPU_USD_PER_CORE_SECOND + (memory_mib / 1024) * MEMORY_USD_PER_GIB_SECOND


def shard_reserve_usd(budget_seconds: int = SHARD_BUDGET_SECONDS) -> float:
    """The most one shard can bill: its container-second budget plus the unseen
    overhead of every attempt it may take."""
    return (budget_seconds + MAX_ATTEMPTS * ATTEMPT_OVERHEAD_SECONDS) * usd_per_second()


def usage_usd(usage: dict) -> float:
    """Billed estimate for one shard from its attempt log."""
    attempts = usage.get("attempts", [])
    seconds = sum(a.get("seconds", 0) for a in attempts) + len(attempts) * ATTEMPT_OVERHEAD_SECONDS
    return seconds * usd_per_second()


def billing_period(now: dt.datetime | None = None) -> str:
    return (now or dt.datetime.now(dt.timezone.utc)).strftime("%Y-%m")


def ledger_total(ledger: Path, period: str) -> float:
    """Spend this period across every run (canary included): the latest entry
    per (run, item) counts, so a resume that re-records a shard replaces it."""
    if not ledger.exists():
        return 0.0
    latest: dict[tuple[str, str], float] = {}
    for line in ledger.read_text().splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        if row.get("period") == period:
            latest[(row["run"], row["item"])] = float(row["usd"])
    return sum(latest.values())


def ledger_record(ledger: Path, period: str, run: str, item: str, usd: float, note: str = "") -> None:
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with ledger.open("a") as stream:
        stream.write(json.dumps({"period": period, "run": run, "item": item, "usd": round(usd, 6),
                                 "note": note, "at": dt.datetime.now(dt.timezone.utc).isoformat()}) + "\n")


class SpendGuard:
    """Starts a shard only when spent + every in-flight shard's reserve + the new
    shard's reserve stays within the ceiling. A finished shard's reserve is
    replaced by its measured spend."""

    def __init__(self, ceiling_usd: float, spent_usd: float, reserve_usd: float):
        self.ceiling = ceiling_usd
        self.spent = spent_usd
        self.reserve = reserve_usd
        self.inflight: dict[int, float] = {}
        self.lock = threading.Lock()

    def committed(self) -> float:
        return self.spent + sum(self.inflight.values())

    def try_start(self, shard: int) -> bool:
        with self.lock:
            if self.committed() + self.reserve > self.ceiling + 1e-12:
                return False
            self.inflight[shard] = self.reserve
            return True

    def finish(self, shard: int, usd: float | None) -> None:
        with self.lock:
            reserved = self.inflight.pop(shard)
            self.spent += reserved if usd is None else usd


def schedule(shards: list[int], submit, guard: SpendGuard, max_parallel: int, on_done) -> dict:
    """Run shards through `submit(shard) -> Future` under the guard.

    `on_done(shard, future)` returns the shard's measured spend (None charges its
    full reserve). Stops starting shards at the ceiling and returns what ran."""
    queue = list(shards)
    running: dict[concurrent.futures.Future, int] = {}
    started, finished, failed = [], [], []
    stopped = False
    while queue or running:
        while queue and not stopped and len(running) < max_parallel:
            if not guard.try_start(queue[0]):
                stopped = True
                break
            shard = queue.pop(0)
            started.append(shard)
            running[submit(shard)] = shard
        if not running:
            break
        done, _ = concurrent.futures.wait(running, return_when=concurrent.futures.FIRST_COMPLETED)
        for future in done:
            shard = running.pop(future)
            usd = on_done(shard, future)
            guard.finish(shard, usd)
            (failed if future.exception() else finished).append(shard)
        if stopped and queue:
            stopped = False  # a finished shard may have freed headroom
    return {"started": started, "finished": finished, "failed": failed, "notStarted": queue}


# -------------------------------------------------------------------- merge --

def position_key(initial: dict) -> str:
    """positionRepetitionKey (packages/game/src/variants-xiangqi.ts)."""
    pieces = sorted(f"{sq}:{p['color'][0]}.{p['role']}" for sq, p in initial["board"].items())
    return f"{initial['status']['turn']}|" + ",".join(pieces)


PACKET_GAME = re.compile(r"^xq-mined-(dpxq-(\d+))-\d+$")


def packet_game(packet: dict) -> tuple[int, str]:
    match = PACKET_GAME.match(packet.get("id", ""))
    if not match:
        raise RuntimeError(f"Unrecognised packet id {packet.get('id')!r}")
    return int(match[2]), match[1]


def merge_metric(into: dict, value: dict, path: str = "") -> None:
    for key, item in value.items():
        if key not in into:
            into[key] = json.loads(json.dumps(item))
            continue
        here = into[key]
        if isinstance(item, bool) or isinstance(here, bool):
            raise RuntimeError(f"Unexpected boolean metric {path}{key}")
        if isinstance(item, (int, float)) and isinstance(here, (int, float)):
            into[key] = here + item
        elif isinstance(item, dict) and isinstance(here, dict):
            merge_metric(here, item, f"{path}{key}.")
        elif isinstance(item, str) and isinstance(here, str):
            if key != "shard" and here != item:
                raise RuntimeError(f"Shards disagree on {path}{key}: {here!r} vs {item!r}")
        else:
            raise RuntimeError(f"Cannot merge metric {path}{key}")


def bump(table: dict, key: str, by: int) -> None:
    table[key] = table.get(key, 0) + by
    if table[key] == 0:
        del table[key]


def merge_shards(shard_dirs: list[Path], out: Path) -> dict:
    """Combine shard outputs into the miner's single-run files in `out`.

    judgments.jsonl: concatenated in shard order. metrics.json: every count and
    count table summed (wallMs is total container time), shard "0/1".
    review.json: one header (shards must agree), packets in game order.
    setup-games.json: games that keep a packet, in game order.

    The miner drops a puzzle whose position an earlier game already gave
    (`duplicate-position`); shards cannot see each other's positions, so the
    merge applies the same rule across shards in game-id order and moves the
    counts (verified, themes, reviewPackets -> rejects.duplicate-position).
    """
    metrics: dict = {}
    header: dict | None = None
    packets: list[tuple[int, int, int, dict]] = []
    games: dict[str, dict] = {}
    judgments: list[str] = []
    for order, folder in enumerate(shard_dirs):
        shard_metrics = json.loads((folder / "metrics.json").read_text())
        merge_metric(metrics, shard_metrics)
        review = json.loads((folder / "review.json").read_text())
        head = {k: v for k, v in review.items() if k != "packets"}
        if header is None:
            header = head
        elif head != header:
            raise RuntimeError(f"{folder} was mined under a different profile or engine")
        for index, packet in enumerate(review["packets"]):
            packets.append((packet_game(packet)[0], order, index, packet))
        for game in json.loads((folder / "setup-games.json").read_text())["games"]:
            games[game["id"]] = game
        text = (folder / "judgments.jsonl").read_text()
        judgments.append(text if not text or text.endswith("\n") else text + "\n")
    if header is None:
        raise RuntimeError("No shards to merge")
    metrics["shard"] = "0/1"
    packets.sort(key=lambda p: (p[0], p[1], p[2]))
    seen: set[str] = set()
    kept = []
    for _, _, _, packet in packets:
        key = position_key(packet["initial"])
        if key in seen:
            metrics["verified"] -= 1
            for theme in packet.get("themes", []):
                bump(metrics["themes"], theme, -1)
            bump(metrics["rejects"], "duplicate-position", 1)
            continue
        seen.add(key)
        kept.append(packet)
    metrics["reviewPackets"] = len(kept)
    kept_games = {packet_game(p)[1] for p in kept}
    setup = [games[gid] for gid in sorted(kept_games, key=lambda g: int(g.split("-")[1])) if gid in games]
    out.mkdir(parents=True, exist_ok=True)
    if any(judgments):  # as the miner: no candidates anywhere, no file
        (out / "judgments.jsonl").write_text("".join(judgments))
    (out / "review.json").write_text(json.dumps({**header, "packets": kept}, indent=2) + "\n")
    (out / "setup-games.json").write_text(json.dumps({"games": setup}, separators=(",", ":")) + "\n")
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    for folder in shard_dirs:  # new scans and verdicts, ready to add to the corpus store
        store = folder / "store"
        if store.is_dir():
            for part in store.rglob("part-*.jsonl"):
                target = out / "store" / part.relative_to(store)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(part, target)
    return metrics


# --------------------------------------------------------------- container --

def run_shard_body(*, base: Path, inputs: dict, total: int, rungs: str, budget_seconds: int,
                   max_attempts: int = MAX_ATTEMPTS,
                   miner_cmd: list[str], binary: str, net: str, cwd: Path,
                   commit=lambda: None, now=time.monotonic) -> dict:
    """One shard's work, Modal or not. `base` persists across attempts: the
    miner's store and verdict cache under root/ survive a preemption, so a
    restarted attempt reuses every scan and verdict it already committed."""
    index = inputs["shard"]
    receipt = base / "receipt.json"
    if receipt.exists():  # finished before a preemption hit the return
        return read_finished(base)
    usage_path = base / "usage.json"
    usage = json.loads(usage_path.read_text()) if usage_path.exists() else {"attempts": []}
    prior = sum(a["seconds"] for a in usage["attempts"]) + len(usage["attempts"]) * ATTEMPT_OVERHEAD_SECONDS
    if len(usage["attempts"]) >= min(max_attempts, MAX_ATTEMPTS_CEILING) or prior + ATTEMPT_OVERHEAD_SECONDS >= budget_seconds:
        raise RuntimeError(f"shard {index}: attempt or second budget spent ({usage})")
    attempt = {"n": len(usage["attempts"]) + 1, "seconds": 0, "state": "running"}
    usage["attempts"].append(attempt)
    started = now()

    def save_usage(state: str | None = None) -> None:
        attempt["seconds"] = round(now() - started, 1)
        if state:
            attempt["state"] = state
        write_json(usage_path, usage)
        commit()

    base.mkdir(parents=True, exist_ok=True)
    save_usage()
    input_dir = base / "input"
    if not (input_dir / "done").exists():
        input_dir.mkdir(exist_ok=True)
        (input_dir / "games.jsonl").write_text(inputs["games"])
        (input_dir / "classification.jsonl").write_text(inputs["classification"])
        scans = base / "root" / "engine-results" / SOURCE / ENGINE_ID / BUDGET
        scans.mkdir(parents=True, exist_ok=True)
        if inputs["scans"]:
            (scans / "part-0000-uploaded.jsonl").write_text(inputs["scans"])
        if inputs.get("evidence"):
            evidence = base / "root" / EVIDENCE_DIR
            evidence.mkdir(parents=True, exist_ok=True)
            (evidence / "part-0000-uploaded.jsonl").write_text(inputs["evidence"])
        (input_dir / "done").write_text("")
        commit()
    out = base / f"attempt-{attempt['n']}"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir()
    cmd = [*miner_cmd, "--games", str(input_dir / "games.jsonl"),
           "--classification", str(input_dir / "classification.jsonl"), "--rungs", rungs,
           "--profile", PROFILE, "--shard", f"{index}/{total}", "--concurrency", "1",
           "--binary", binary, "--net", net, "--engine-id-as", ENGINE_ID, "--root", str(base / "root"), "--out", str(out / "out")]
    with (out / "miner.log").open("w") as log, (out / "stdout.txt").open("w") as stdout:
        proc = subprocess.Popen(cmd, cwd=cwd, stdout=stdout, stderr=log)
        while proc.poll() is None:
            try:
                proc.wait(timeout=HEARTBEAT_SECONDS)
            except subprocess.TimeoutExpired:
                pass
            if prior + ATTEMPT_OVERHEAD_SECONDS + (now() - started) >= budget_seconds and proc.poll() is None:
                proc.kill()
                proc.wait()
                save_usage("budget-exhausted")
                raise RuntimeError(f"shard {index}: {budget_seconds}s budget reached; partial store kept")
            save_usage()
    if proc.returncode != 0:
        save_usage("failed")
        tail = (out / "miner.log").read_text()[-2000:]
        raise RuntimeError(f"shard {index}: miner exited {proc.returncode}\n{tail}")
    final = base / "out"
    if final.exists():
        shutil.rmtree(final)
    shutil.copytree(out / "out", final)
    # The miner creates judgments.jsonl on its first verdict, so a shard with no
    # candidates has none; record it as empty.
    (final / "judgments.jsonl").touch()
    save_usage("done")
    files = {name: sha((final / name).read_bytes()) for name in SHARD_FILES}
    write_json(receipt, {"type": "shard-receipt", "shard": index, "files": files, "usage": usage})
    commit()
    return read_finished(base)


def read_finished(base: Path) -> dict:
    final = base / "out"
    store = {}
    root = base / "root"
    for part in sorted(root.rglob("part-*.jsonl")) if root.is_dir() else []:
        if part.name != "part-0000-uploaded.jsonl":
            store[str(part.relative_to(root))] = part.read_text()
    usage = json.loads((base / "usage.json").read_text())
    return {"files": {name: (final / name).read_text() for name in SHARD_FILES}, "store": store,
            "usage": usage}


def repo_root(script: Path) -> Path:
    """The repo two levels above this script. In the container the file is
    /root/xiangqi_corpus_mine.py with no repo above it, and the container body
    reads only REMOTE, so it gets "/" instead of an IndexError at import."""
    parents = script.resolve().parents
    return parents[2] if len(parents) > 2 else Path("/")


# ------------------------------------------------------------------- Modal --

if modal is not None and modal.is_local():
    ROOT = Path(__file__).resolve().parents[2]
    PATCH = Path(os.environ.get("MISTBOARD_PUZZLE_CC0_PATCH", ROOT / "pikafish-cc0-net.patch"))
    if not PATCH.exists() or sha(PATCH.read_bytes()) != PATCH_SHA:
        raise RuntimeError("Pinned CC0 patch required")
    COPIED = copied_files(ROOT)
    shim_pkg = json.dumps({"name": "@mistboard/game", "private": True, "type": "module",
                           "exports": {".": "./index.ts"}})
    image = (
        modal.Image.from_id(BASE_IMAGE)
        .run_commands(
            # The miner's server-side helpers import pg and pino at load (no
            # connection is made), and `@mistboard/game`, here a shim onto the
            # copied TypeScript source that tsx compiles in place.
            f"npm install --prefix /opt/runtime --ignore-scripts --no-audit --no-fund {' '.join(NPM_EXTRA)}",
            "mkdir -p /opt/runtime/node_modules/@mistboard/game",
            f"printf '%s\\n' '{shim_pkg}' > /opt/runtime/node_modules/@mistboard/game/package.json",
            "printf '%s\\n' \"export * from '/opt/work/packages/game/src/index.ts';\" "
            "> /opt/runtime/node_modules/@mistboard/game/index.ts",
        )
    )
    image = image.add_local_dir(ROOT / GAME_DIR, str(REMOTE / GAME_DIR), copy=True, ignore=GAME_DIR_IGNORE)
    for name in COPIED:
        if not name.startswith(GAME_DIR + "/"):
            image = image.add_local_file(ROOT / name, str(REMOTE / name), copy=True)
else:
    ROOT = repo_root(Path(__file__))
    COPIED = []
    image = modal.Image.debian_slim(python_version="3.12") if modal is not None else None

if modal is not None:
    app = modal.App("mistboard-xiangqi-corpus-mine")
    volume = modal.Volume.from_name(VOLUME_NAME)

    def verified_engine(expected_sources: dict[str, str]) -> None:
        if sha(Path("/opt/cc0.patch").read_bytes()) != PATCH_SHA or sha(NET.read_bytes()) != NET_SHA:
            raise RuntimeError("CC0 artifact mismatch")
        if sha(ENGINE.read_bytes()) != BINARY_SHA:
            raise RuntimeError("Engine binary differs from the pinned build")
        for name, expected in expected_sources.items():
            if sha((REMOTE / name).read_bytes()) != expected:
                raise RuntimeError(f"Source mismatch: {name}")
        bench = subprocess.run([str(ENGINE), "bench", "16", "1", "13", "default", "depth"],
                               cwd=ENGINE.parent, capture_output=True, text=True, timeout=120, check=True)
        match = re.search(r"Nodes searched\s*:\s*(\d+)", bench.stdout + bench.stderr)
        if not match or int(match[1]) != BENCH_NODES:
            raise RuntimeError("CC0 engine benchmark mismatch")

    @app.function(image=image, cpu=(CPU, CPU), memory=(MEMORY_MIB, MEMORY_MIB), max_containers=MAX_CONTAINERS,
                  timeout=MAX_SHARD_SECONDS + 600, scaledown_window=2,
                  volumes={str(VOLUME_MOUNT): volume})
    def mine_shard(run_id: str, inputs: dict, total: int, rungs: str, budget_seconds: int,
                   expected_sources: dict[str, str], max_attempts: int = MAX_ATTEMPTS) -> dict:
        verified_engine(expected_sources)
        base = VOLUME_MOUNT / VOLUME_PREFIX / run_id / f"shard-{inputs['shard']:04d}"
        volume.reload()
        return run_shard_body(
            base=base, inputs=inputs, total=total, rungs=rungs,
            budget_seconds=min(budget_seconds, MAX_SHARD_SECONDS), max_attempts=max_attempts,
            miner_cmd=[TSX, MINER], binary=str(ENGINE), net=str(NET), cwd=REMOTE,
            commit=volume.commit,
        )

    def fetch_finished(run_id: str, index: int) -> dict | None:
        """A shard that finished in the Volume but never reached this machine."""
        base = f"{VOLUME_PREFIX}/{run_id}/shard-{index:04d}"

        def read(path: str) -> str:
            return b"".join(volume.read_file(f"{base}/{path}")).decode()

        try:
            json.loads(read("receipt.json"))
        except Exception:
            return None
        files = {name: read(f"out/{name}") for name in SHARD_FILES}
        store = {}
        for entry in volume.listdir(f"{base}/root", recursive=True):
            name = entry.path.split(f"{base}/root/", 1)[-1]
            if entry.type == modal.volume.FileEntryType.FILE and name.endswith(".jsonl") \
                    and Path(name).name.startswith("part-") and Path(name).name != "part-0000-uploaded.jsonl":
                store[name] = read(f"root/{name}")
        return {"files": files, "store": store, "usage": json.loads(read("usage.json"))}

    def shard_usage(run_id: str, index: int) -> dict | None:
        try:
            return json.loads(b"".join(volume.read_file(
                f"{VOLUME_PREFIX}/{run_id}/shard-{index:04d}/usage.json")).decode())
        except Exception:
            return None

    @app.local_entrypoint()
    def main(games: str, out: str, classification: str = DEFAULT_CLASSIFICATION, rungs: str = "1-3",
             limit: int = 0, games_per_shard: int = GAMES_PER_SHARD, max_usd: float = DEFAULT_MAX_USD,
             max_parallel: int = MAX_CONTAINERS, store_root: str = DEFAULT_STORE_ROOT,
             ledger: str = DEFAULT_LEDGER, shard_seconds: int = SHARD_BUDGET_SECONDS,
             max_attempts: int = MAX_ATTEMPTS):
        launch(games=Path(games).expanduser(), out=Path(out).expanduser(),
               classification=Path(classification).expanduser(), rungs=rungs, limit=limit,
               games_per_shard=games_per_shard, max_usd=max_usd, max_parallel=min(max_parallel, MAX_CONTAINERS),
               store_root=Path(store_root).expanduser(), ledger=Path(ledger).expanduser(),
               shard_seconds=min(shard_seconds, MAX_SHARD_SECONDS),
               max_attempts=min(max_attempts, MAX_ATTEMPTS_CEILING))


def launch(*, games: Path, out: Path, classification: Path, rungs: str, limit: int, games_per_shard: int,
           max_usd: float, max_parallel: int, store_root: Path, ledger: Path, shard_seconds: int,
           max_attempts: int = MAX_ATTEMPTS) -> None:
    lines = read_game_lines(games, limit)
    inputs = build_shard_inputs(lines, classification, store_root, games_per_shard)
    sources = source_hashes(ROOT, COPIED)
    identity = run_identity(inputs=inputs, rungs=rungs, games_per_shard=games_per_shard,
                            source_tree=tree_hash(sources), limit=limit)
    manifest = open_manifest(out, identity, [s["gameIds"] for s in inputs["shards"]], sources)
    run_id = manifest["runId"]
    manifest_path = out / "manifest.json"
    lock = threading.Lock()
    period = billing_period()
    rate = usd_per_second()

    def record(item: str, usd: float, note: str = "") -> None:
        with lock:
            manifest["spend"][item] = round(usd, 6)
            manifest["spentUsd"] = round(sum(manifest["spend"].values()), 6)
            write_json(manifest_path, manifest)
            ledger_record(ledger, period, run_id, item, usd, note)

    pending = pending_shards(out, manifest)
    for index in list(pending):  # finished in the Volume after a lost client
        usage = shard_usage(run_id, index)
        if usage:
            record(f"shard-{index}", usage_usd(usage), "volume usage")
        payload = fetch_finished(run_id, index)
        if payload:
            save_shard(out, index, run_id, payload)
            pending.remove(index)
    build_item = f"image-build-{len([k for k in manifest['spend'] if k.startswith('image-build')]) + 1}"
    if pending:
        record(build_item, IMAGE_BUILD_SECONDS * rate, "allowance")
    spent = ledger_total(ledger, period)
    guard = SpendGuard(max_usd, spent, shard_reserve_usd(shard_seconds))
    scans = sum(1 for s in inputs["shards"] for line in s["scans"].splitlines() if line.strip())
    evidence = sum(1 for s in inputs["shards"] for line in s.get("evidence", "").splitlines() if line.strip())
    upload = sum(len(s["games"]) + len(s["classification"]) + len(s["scans"]) + len(s.get("evidence", ""))
                 for s in inputs["shards"])
    print(json.dumps({"runId": run_id, "shards": inputs["total"], "pending": len(pending),
                      "games": sum(len(s["gameIds"]) for s in inputs["shards"]), "scansUploaded": scans,
                      "evidenceUploaded": evidence,
                      "uploadBytes": upload, "spentThisPeriodUsd": round(spent, 4), "ceilingUsd": max_usd,
                      "reservePerShardUsd": round(guard.reserve, 4), "volume": VOLUME_NAME}), flush=True)
    by_index = {s["shard"]: s for s in inputs["shards"]}
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=max(1, max_parallel))

    def submit(index: int):
        return pool.submit(mine_shard.remote, run_id, by_index[index], inputs["total"], rungs,
                           shard_seconds, sources, max_attempts)

    def on_done(index: int, future) -> float | None:
        error = future.exception()
        if error is None:
            payload = future.result()
            save_shard(out, index, run_id, payload)
            usd = usage_usd(payload["usage"])
        else:
            usage = shard_usage(run_id, index)
            usd = usage_usd(usage) if usage else None
            print(json.dumps({"shard": index, "error": str(error)[:500]}), flush=True)
        record(f"shard-{index}", usd if usd is not None else guard.reserve, "measured" if usd else "reserve")
        print(json.dumps({"shard": index, "ok": error is None, "usd": round(usd or guard.reserve, 4),
                          "spentUsd": round(guard.committed(), 4)}), flush=True)
        return usd

    result = schedule(pending, submit, guard, max_parallel, on_done)
    pool.shutdown(wait=True)
    left = pending_shards(out, manifest)
    if left:
        print(json.dumps({"complete": False, "remaining": left, "notStarted": result["notStarted"],
                          "failed": result["failed"], "spentThisPeriodUsd": round(ledger_total(ledger, period), 4),
                          "hint": "relaunch the same command to resume"}), flush=True)
        return
    metrics = merge_shards([shard_dir(out, s["shard"]) for s in manifest["shards"]], out)
    print(json.dumps({"complete": True, "runId": run_id, "verified": metrics.get("verified"),
                      "reviewPackets": metrics.get("reviewPackets"),
                      "spentThisPeriodUsd": round(ledger_total(ledger, period), 4)}), flush=True)


if __name__ == "__main__":
    # Local, Modal-free: re-merge a finished run's shards.
    if len(sys.argv) == 4 and sys.argv[1] == "merge" and sys.argv[2] == "--out":
        folder = Path(sys.argv[3]).expanduser()
        manifest = json.loads((folder / "manifest.json").read_text())
        missing = pending_shards(folder, manifest)
        if missing:
            raise SystemExit(f"shards without a valid receipt: {missing}")
        print(json.dumps(merge_shards([shard_dir(folder, s["shard"]) for s in manifest["shards"]], folder)))
    else:
        raise SystemExit("usage: modal run scripts/modal/xiangqi_corpus_mine.py --games … --out …\n"
                         "       python3 scripts/modal/xiangqi_corpus_mine.py merge --out <dir>")
