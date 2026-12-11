"""Modal-free tests for xiangqi_corpus_mine.py: planning, resume, spend guard, merge.

Run: python3 -m pytest scripts/modal/test_xiangqi_corpus_mine.py -q
The shard fixtures are written by hand in the miner's real output shapes
(review.json, metrics.json, setup-games.json, judgments.jsonl from a v2 run).
"""
from __future__ import annotations

import concurrent.futures
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import xiangqi_corpus_mine as m  # noqa: E402


def game_line(ident: int, source: str = "dpxq") -> str:
    return json.dumps({"scope": "local-only", "moveFormat": "dhtmlxq", "source": source, "id": ident,
                       "start": "standard", "moves": "7747"})


# ------------------------------------------------------------------ planning

def test_shard_matches_the_miner_hash():
    # Vectors from Node: parseInt(sha256(id).slice(0, 8), 16) % n, the miner's xiangqiCorpusShard.
    assert m.miner_shard("dpxq-9054", 7) == 1
    assert m.miner_shard("dpxq-9054", 41) == 22
    assert m.miner_shard("dpxq-10256", 7) == 2
    assert m.miner_shard("dpxq-10256", 41) == 18
    assert m.miner_shard("dpxq-1", 41) == 2


def test_plan_puts_every_game_in_the_shard_the_miner_keeps():
    lines = [game_line(i) for i in range(1, 403)] + ["not json", game_line(5, source="other")]
    plan = m.plan_shards(lines, 10)
    assert plan["total"] == 41
    seen = []
    for index, shard_lines in enumerate(plan["shards"]):
        for line in shard_lines:
            gid, _ = m.game_key(line)
            if gid:
                assert m.miner_shard(gid, 41) == index
                seen.append(gid)
    assert sorted(seen) == sorted(f"dpxq-{i}" for i in range(1, 403))
    assert "not json" in plan["shards"][0]  # counted as skipped once, by shard 0's loader


def test_limit_keeps_the_first_keyed_games(tmp_path):
    path = tmp_path / "games.jsonl"
    path.write_text("\n".join(["junk", *[game_line(i) for i in range(1, 30)]]) + "\n")
    lines = m.read_game_lines(path, limit=10)
    assert [m.game_key(line)[1] for line in lines] == list(range(1, 11))
    assert m.plan_shards(lines, 5)["total"] == 2


def test_inputs_carry_only_the_shards_own_scans_and_classifications(tmp_path):
    store = tmp_path / "store"
    folder = store / "engine-results" / "dpxq" / m.ENGINE_ID / m.BUDGET
    folder.mkdir(parents=True)
    scan = {"v": 1, "source": "dpxq", "engineId": m.ENGINE_ID, "budget": m.BUDGET, "gameHash": "h",
            "positions": 2, "plies": []}
    other_engine = {**scan, "engineId": "pikafish-000000000000-c07e94a5c7cb"}
    rows = [{**scan, "gameId": "dpxq-1"}, {**scan, "gameId": "dpxq-1", "positions": 9},
            {**scan, "gameId": "dpxq-2"}, {**scan, "gameId": "dpxq-99"},
            {**other_engine, "gameId": "dpxq-3"}]
    (folder / "part-a.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows) + '{"partial')
    (folder / "notes.jsonl").write_text(json.dumps({**scan, "gameId": "dpxq-3"}) + "\n")
    classification = tmp_path / "c.jsonl"
    classification.write_text("".join(json.dumps({"source": "dpxq", "id": i, "rung": 1}) + "\n"
                                      for i in (1, 2, 3, 77)))
    inputs = m.build_shard_inputs([game_line(1), game_line(2), game_line(3)], classification, store, 2)
    assert inputs["total"] == 2
    all_scans = [json.loads(line) for s in inputs["shards"] for line in s["scans"].splitlines()]
    # first record per game wins, other engine ids and non-part files are left out
    assert sorted(r["gameId"] for r in all_scans) == ["dpxq-1", "dpxq-2"]
    assert all(r["positions"] == 2 for r in all_scans)
    for shard in inputs["shards"]:
        ids = {json.loads(line)["id"] for line in shard["classification"].splitlines()}
        assert ids == {int(g.split("-")[1]) for g in shard["gameIds"]}


def test_inputs_carry_the_shards_own_verify_evidence(tmp_path):
    # #1310: each shard uploads the verification searches its games asked for,
    # so a re-run under a new admission rule needs no engine for them.
    store = tmp_path / "store"
    folder = store / m.EVIDENCE_DIR
    folder.mkdir(parents=True)
    row = {"v": 1, "engineId": m.ENGINE_ID, "hashMb": 64, "threads": 1,
           "request": {"position": "position fen x", "go": "go nodes 1", "multipv": 2},
           "result": {"lines": [], "bestmove": None, "nodes": 1, "elapsedMs": 1}}
    rows = [{**row, "key": "k1", "gameId": "dpxq-1"}, {**row, "key": "k1", "gameId": "dpxq-2"},
            {**row, "key": "k2", "gameId": "dpxq-2"}, {**row, "key": "k3", "gameId": "dpxq-99"},
            {**row, "key": "k4", "gameId": "dpxq-3", "hashMb": 16},
            {**row, "key": "k5", "gameId": "dpxq-3", "engineId": "pikafish-000000000000-c07e94a5c7cb"},
            {**row, "key": "k6"}]
    (folder / "part-a.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows) + '{"partial')
    (folder / "notes.jsonl").write_text(json.dumps({**row, "key": "k7", "gameId": "dpxq-3"}) + "\n")
    other_hash = store / "evidence" / m.ENGINE_ID / "h16-t1"
    other_hash.mkdir(parents=True)
    (other_hash / "part-b.jsonl").write_text(json.dumps({**row, "key": "k8", "gameId": "dpxq-3"}) + "\n")
    classification = tmp_path / "c.jsonl"
    classification.write_text("")
    inputs = m.build_shard_inputs([game_line(1), game_line(2), game_line(3)], classification, store, 2)
    by_shard = {tuple(s["gameIds"]): [json.loads(line) for line in s["evidence"].splitlines()]
                for s in inputs["shards"]}
    # first record per key, only this engine and hash, only the shard's own games
    keys = sorted((r["gameId"], r["key"]) for rows in by_shard.values() for r in rows)
    assert keys == [("dpxq-1", "k1"), ("dpxq-2", "k2")]
    for ids, rows in by_shard.items():
        assert all(r["gameId"] in ids for r in rows)
    assert m.collect_evidence(tmp_path / "missing", {"dpxq-1"}) == {}


def test_identity_covers_evidence_only_when_there_is_some():
    # A run launched before #1310 uploads no evidence and keeps its identity.
    assert "evidence" not in identity()["inputs"]
    with_evidence = {"total": 2, "shards": [{"games": "a", "classification": "b", "scans": "", "evidence": "e"},
                                            {"games": "c", "classification": "d", "scans": ""}]}
    assert identity(inputs=with_evidence)["inputs"]["evidence"] != \
        identity(inputs={**with_evidence, "shards": [{**with_evidence["shards"][0], "evidence": "f"},
                                                     with_evidence["shards"][1]]})["inputs"]["evidence"]


# ------------------------------------------------------------ manifest/resume

def identity(**changes):
    inputs = {"total": 2, "shards": [{"games": "a", "classification": "b", "scans": ""},
                                     {"games": "c", "classification": "d", "scans": ""}]}
    base = dict(inputs=inputs, rungs="1-3", games_per_shard=10, source_tree="tree-1", limit=0)
    base.update(changes)
    return m.run_identity(**base)


def shard_payload(index: int) -> dict:
    files = {name: f"{name} of {index}\n" for name in m.SHARD_FILES}
    return {"files": files, "store": {f"verify-cache/x/part-{index}.jsonl": "{}\n"},
            "usage": {"attempts": [{"n": 1, "seconds": 100, "state": "done"}]}}


def test_resume_skips_shards_with_a_receipt(tmp_path):
    manifest = m.open_manifest(tmp_path, identity(), [["dpxq-1"], ["dpxq-2"]], {"a": "1"})
    assert m.pending_shards(tmp_path, manifest) == [0, 1]
    m.save_shard(tmp_path, 1, manifest["runId"], shard_payload(1))
    again = m.open_manifest(tmp_path, identity(), [["dpxq-1"], ["dpxq-2"]], {"a": "1"})
    assert again["runId"] == manifest["runId"]
    assert m.pending_shards(tmp_path, again) == [0]
    # a receipt whose file no longer matches is not a finished shard
    (m.shard_dir(tmp_path, 1) / "metrics.json").write_text("tampered")
    assert m.pending_shards(tmp_path, again) == [0, 1]


def test_planted_changed_source_tree_refuses_to_resume(tmp_path):
    m.open_manifest(tmp_path, identity(source_tree="tree-1"), [["dpxq-1"], ["dpxq-2"]], {"a": "1"})
    m.save_shard(tmp_path, 0, json.loads((tmp_path / "manifest.json").read_text())["runId"], shard_payload(0))
    with pytest.raises(m.ResumeRefused, match="sourceTree"):
        m.open_manifest(tmp_path, identity(source_tree="tree-2"), [["dpxq-1"], ["dpxq-2"]], {"a": "2"})
    # and the manifest on disk is untouched
    assert json.loads((tmp_path / "manifest.json").read_text())["identity"]["sourceTree"] == "tree-1"


def test_changed_inputs_or_rungs_refuse_too(tmp_path):
    m.open_manifest(tmp_path, identity(), [["dpxq-1"], ["dpxq-2"]], {})
    with pytest.raises(m.ResumeRefused):
        m.open_manifest(tmp_path, identity(rungs="1-4"), [["dpxq-1"], ["dpxq-2"]], {})
    with pytest.raises(m.ResumeRefused):
        m.open_manifest(tmp_path, identity(limit=10), [["dpxq-1"], ["dpxq-2"]], {})


def test_source_tree_hash_sees_one_byte(tmp_path):
    (tmp_path / "a.ts").write_text("export const a = 1;\n")
    before = m.tree_hash(m.source_hashes(tmp_path, ["a.ts"]))
    (tmp_path / "a.ts").write_text("export const a = 2;\n")
    assert m.tree_hash(m.source_hashes(tmp_path, ["a.ts"])) != before


def test_closure_follows_value_imports_and_refuses_unknown_packages(tmp_path):
    (tmp_path / "scripts/variant-lab").mkdir(parents=True)
    (tmp_path / "scripts/variant-lab/xiangqi-corpus-mine.ts").write_text(
        "import { a } from './b.js';\nimport type { T } from './types.js';\nimport pino from 'pino';\n")
    (tmp_path / "scripts/variant-lab/b.ts").write_text("export { c } from '../c';\nimport 'node:fs';\n")
    (tmp_path / "scripts/c.ts").write_text("import x from 'left-pad';\n")
    files, bare = m.source_closure(tmp_path)
    assert files == ["scripts/c.ts", "scripts/variant-lab/b.ts", "scripts/variant-lab/xiangqi-corpus-mine.ts"]
    assert bare == ["left-pad", "node:fs", "pino"]
    with pytest.raises(RuntimeError, match="left-pad"):
        m.check_bare_imports(bare)
    m.check_bare_imports(["node:fs", "pino", "pg", "@mistboard/game", "chessops/fen", "elephantops/xiangqi"])


# ---------------------------------------------------------------- spend guard

class Clock:
    """Futures that finish only when the test says so."""

    def __init__(self):
        self.futures: dict[int, concurrent.futures.Future] = {}
        self.submitted: list[int] = []

    def submit(self, shard):
        future = concurrent.futures.Future()
        self.submitted.append(shard)
        self.futures[shard] = future
        future.set_result({"shard": shard})
        return future


def test_planted_ceiling_that_fits_two_shards_starts_exactly_two():
    reserve = m.shard_reserve_usd()
    ceiling = 0.05 + 2 * reserve + reserve * 0.5  # spent 0.05; room for 2.5 reserves
    guard = m.SpendGuard(ceiling, spent_usd=0.05, reserve_usd=reserve)
    clock = Clock()
    # Each shard really bills its full reserve, so finishing frees no headroom.
    result = m.schedule(list(range(10)), clock.submit, guard, max_parallel=40,
                        on_done=lambda shard, future: reserve)
    assert clock.submitted == [0, 1], clock.submitted
    assert result["started"] == [0, 1]
    assert result["notStarted"] == list(range(2, 10))
    assert guard.spent <= ceiling


def test_guard_counts_in_flight_reserves_before_any_finish():
    reserve = 1.0
    guard = m.SpendGuard(2.5, spent_usd=0.0, reserve_usd=reserve)
    assert guard.try_start(0) and guard.try_start(1)
    assert not guard.try_start(2)  # 2 in flight + 1 > 2.5
    guard.finish(0, 0.25)  # measured spend replaces the reserve
    assert guard.try_start(2)
    assert not guard.try_start(3)


def test_a_failed_shard_without_usage_is_charged_its_full_reserve():
    guard = m.SpendGuard(10, 0, 1.0)
    assert guard.try_start(0)
    guard.finish(0, None)
    assert guard.spent == 1.0


def test_cheaper_shards_free_headroom_for_more():
    reserve = 1.0
    guard = m.SpendGuard(2.0, spent_usd=0.0, reserve_usd=reserve)
    clock = Clock()
    result = m.schedule(list(range(6)), clock.submit, guard, max_parallel=40,
                        on_done=lambda shard, future: 0.4)
    # 0 and 1 reserve 2.0 and bill 0.4 each; at 0.8 spent one more full reserve fits; at 1.2 none does.
    assert result["started"] == [0, 1, 2]
    assert guard.spent == pytest.approx(1.2)


def test_ledger_counts_the_canary_and_latest_entry_per_item(tmp_path):
    ledger = tmp_path / "spend.jsonl"
    m.ledger_record(ledger, "2026-11", "canary", "shard-0", 0.02)
    m.ledger_record(ledger, "2026-11", "full", "shard-0", 0.10)
    m.ledger_record(ledger, "2026-11", "full", "shard-0", 0.03)  # measured replaces reserve
    m.ledger_record(ledger, "2026-10", "old", "shard-0", 4.00)  # last month does not count
    assert m.ledger_total(ledger, "2026-11") == pytest.approx(0.05)


def test_usage_cost_includes_overhead_per_attempt():
    usage = {"attempts": [{"seconds": 1000}, {"seconds": 200}]}
    expected = (1200 + 2 * m.ATTEMPT_OVERHEAD_SECONDS) * m.usd_per_second()
    assert m.usage_usd(usage) == pytest.approx(expected)
    assert m.usd_per_second() == pytest.approx(0.0000131 + 0.75 * 0.00000222)


# --------------------------------------------------------------------- merge

HEADER = {"profileId": "dpxq-reserve-2026-11-v2", "profileHash": "36345c74",
          "engineId": m.ENGINE_ID, "binarySha256": m.BINARY_SHA}


def board(*extra):
    pieces = {"e1": {"color": "red", "role": "general"}, "e10": {"color": "black", "role": "general"},
              "d1": {"color": "red", "role": "advisor"}}
    for sq, color, role in extra:
        pieces[sq] = {"color": color, "role": role}
    return pieces


def packet(game: int, ply: int, pieces: dict, turn: str = "red", themes=("checkmate", "matein3")) -> dict:
    pid = f"xq-mined-dpxq-{game}-{ply}"
    return {"kind": "puzzle-review", "publishable": False, "policyVersion": "dpxq-reserve-2026-11-v2",
            "id": pid, "variant": "xiangqi", "title": "Red mate in 3",
            "initial": {"id": pid, "board": pieces, "status": {"type": "playing", "turn": turn},
                        "moveNumber": 1, "progressClock": 0, "positionCounts": {}, "progressClockLimit": 60,
                        "lastMove": {"from": "e6", "to": "b6"}},
            "solution": [{"from": "h6", "to": "h1"}], "goal": {"type": "mate", "moves": 3},
            "themes": list(themes), "credit": {"source": "dpxq", "gameId": game}, "setupMove": {"from": "a1", "to": "a2"}}


def metrics(**over) -> dict:
    base = {"gamesRequested": 2, "gamesLoaded": 2, "gamesScanned": 2, "gamesFailed": 0, "gamesIllegalReplay": 0,
            "positionsEvaluated": 80, "verifyEvals": 12, "candidates": 4, "verified": 2,
            "rejects": {"near-tie": 1}, "themes": {"checkmate": 2, "matein3": 2}, "scansStoredBefore": 0,
            "scansRun": 2, "scansReused": 0, "analysisSourced": {}, "analysisMissing": {}, "verifyCacheHits": 0,
            "verifyCacheMisses": 4, "positionOnlyRefused": 0, "reviewPackets": 2,
            "profileId": "dpxq-reserve-2026-11-v2", "engineId": m.ENGINE_ID, "budget": m.BUDGET,
            "shard": "0/3", "gamesSkippedAtLoad": {}, "wallMs": 1000}
    base.update(over)
    return base


def write_shard(folder: Path, packets: list[dict], shard_metrics: dict, judgments: list[dict]) -> None:
    folder.mkdir(parents=True)
    (folder / "review.json").write_text(json.dumps({**HEADER, "packets": packets}, indent=2) + "\n")
    (folder / "metrics.json").write_text(json.dumps(shard_metrics, indent=2) + "\n")
    games = sorted({p["credit"]["gameId"] for p in packets})
    (folder / "setup-games.json").write_text(json.dumps(
        {"games": [{"id": f"dpxq-{g}", "moves": [{"from": "h3", "to": "e3"}]} for g in games]},
        separators=(",", ":")) + "\n")
    (folder / "judgments.jsonl").write_text("".join(json.dumps(j) + "\n" for j in judgments))


def judgment(game: int, verdict: str = "reject") -> dict:
    return {"gameId": f"dpxq-{game}", "postBlunderPly": 29, "verdict": verdict, "reason": "near-tie",
            "evidence": {"phase": "gated-line", "evals": 0}, "scan": {"ply": 28, "preBestCp": -48}}


def build_three(tmp_path: Path) -> list[Path]:
    dup = board(("b6", "red", "chariot"))
    a = tmp_path / "s0"
    b = tmp_path / "s1"
    c = tmp_path / "s2"
    # shard 0: games 40 and 7. shard 1: game 12 repeats game 7's position (and its themes), game 3 unique.
    write_shard(a, [packet(40, 31, board(("c3", "red", "cannon"))), packet(7, 50, dup)],
                metrics(shard="0/3", rejects={"near-tie": 1, "same-mate-line": 1}, gamesSkippedAtLoad={"short": 1}),
                [judgment(40), judgment(7, "pass")])
    write_shard(b, [packet(12, 61, dup, themes=("checkmate", "matein5")), packet(3, 22, board(("i7", "black", "chariot")))],
                metrics(shard="1/3", themes={"checkmate": 2, "matein5": 1, "matein3": 1}, wallMs=500,
                        analysisSourced={"site": 1}),
                [judgment(12, "pass"), judgment(3, "pass")])
    write_shard(c, [], metrics(shard="2/3", gamesRequested=1, gamesLoaded=1, gamesScanned=1, verified=0,
                               candidates=1, themes={}, reviewPackets=0, rejects={"too-short": 1}),
                [judgment(5)])
    return [a, b, c]


def test_merge_matches_a_single_run_shape(tmp_path):
    out = tmp_path / "out"
    merged = m.merge_shards(build_three(tmp_path), out)
    review = json.loads((out / "review.json").read_text())
    assert {k: v for k, v in review.items() if k != "packets"} == HEADER
    # game order, and game 12's repeat of game 7's position is dropped as the miner drops it
    assert [p["id"] for p in review["packets"]] == ["xq-mined-dpxq-3-22", "xq-mined-dpxq-7-50", "xq-mined-dpxq-40-31"]
    assert merged["reviewPackets"] == 3
    assert merged["verified"] == 2 + 2 + 0 - 1
    assert merged["rejects"] == {"near-tie": 2, "same-mate-line": 1, "too-short": 1, "duplicate-position": 1}
    assert merged["themes"] == {"checkmate": 3, "matein3": 3}  # matein5 came only from the dropped repeat
    assert merged["gamesRequested"] == 5 and merged["gamesScanned"] == 5 and merged["candidates"] == 9
    assert merged["gamesSkippedAtLoad"] == {"short": 1} and merged["analysisSourced"] == {"site": 1}
    assert merged["shard"] == "0/1" and merged["wallMs"] == 2500
    assert list(merged) == list(metrics())  # key order of a local run
    setup = json.loads((out / "setup-games.json").read_text())
    assert [g["id"] for g in setup["games"]] == ["dpxq-3", "dpxq-7", "dpxq-40"]
    judgments = (out / "judgments.jsonl").read_text().splitlines()
    assert [json.loads(j)["gameId"] for j in judgments] == ["dpxq-40", "dpxq-7", "dpxq-12", "dpxq-3", "dpxq-5"]
    # byte shape: review/metrics indent 2 with a newline, setup compact with a newline
    raw = (out / "review.json").read_text()
    assert raw.startswith('{\n  "profileId"') and raw.endswith("\n}\n")
    assert (out / "metrics.json").read_text().startswith('{\n  "gamesRequested": 5,')
    assert (out / "setup-games.json").read_text().startswith('{"games":[{"id":"dpxq-3"')


def test_turn_is_part_of_the_position(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    write_shard(a, [packet(1, 20, board(), turn="red")], metrics(verified=1, reviewPackets=1,
                                                                 themes={"checkmate": 1, "matein3": 1}), [])
    write_shard(b, [packet(2, 20, board(), turn="black")], metrics(verified=1, reviewPackets=1,
                                                                   themes={"checkmate": 1, "matein3": 1}), [])
    merged = m.merge_shards([a, b], tmp_path / "out")
    assert merged["reviewPackets"] == 2 and "duplicate-position" not in merged["rejects"]


def test_merge_refuses_shards_from_another_engine(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    write_shard(a, [], metrics(), [])
    write_shard(b, [], metrics(engineId="pikafish-000000000000-c07e94a5c7cb"), [])
    with pytest.raises(RuntimeError, match="engineId"):
        m.merge_shards([a, b], tmp_path / "out")


def test_merge_collects_new_store_parts(tmp_path):
    folders = build_three(tmp_path)
    part = folders[1] / "store/engine-results/dpxq" / m.ENGINE_ID / m.BUDGET / "part-2026-11-29-7-s1of3.jsonl"
    part.parent.mkdir(parents=True)
    part.write_text('{"gameId":"dpxq-12"}\n')
    evidence = folders[2] / "store" / m.EVIDENCE_DIR / "part-2026-11-29-7-s2of3.jsonl"
    evidence.parent.mkdir(parents=True)
    evidence.write_text('{"key":"k","gameId":"dpxq-13"}\n')
    m.merge_shards(folders, tmp_path / "out")
    assert (tmp_path / "out/store/engine-results/dpxq" / m.ENGINE_ID / m.BUDGET / part.name).read_text() == \
        '{"gameId":"dpxq-12"}\n'
    assert (tmp_path / "out/store" / m.EVIDENCE_DIR / evidence.name).read_text() == \
        '{"key":"k","gameId":"dpxq-13"}\n'


# --------------------------------------------------------- container body

FAKE_MINER = r'''
import json, sys, os
args = dict(zip(sys.argv[1::2], sys.argv[2::2]))
out = args["--out"]; os.makedirs(out, exist_ok=True)
assert args["--concurrency"] == "1" and args["--profile"] == "v3", args
root = args["--root"]
store = os.path.join(root, "verify-cache", "x", "p")
os.makedirs(store, exist_ok=True)
with open(os.path.join(store, "part-new.jsonl"), "a") as f: f.write("{}\n")
if os.environ.get("FAKE_FAIL") and not os.path.exists(os.path.join(root, "failed-once")):
    open(os.path.join(root, "failed-once"), "w").close(); sys.exit(3)
for name, body in {"review.json": {"packets": []}, "metrics.json": {"shard": args["--shard"]},
                   "setup-games.json": {"games": []}}.items():
    json.dump(body, open(os.path.join(out, name), "w"))
# like the miner, no judgments.jsonl when no candidate reached a verdict
'''


def test_container_body_retries_into_a_fresh_attempt_and_keeps_the_store(tmp_path, monkeypatch):
    miner = tmp_path / "fake_miner.py"
    miner.write_text(FAKE_MINER)
    monkeypatch.setenv("FAKE_FAIL", "1")
    inputs = {"shard": 3, "games": game_line(1) + "\n", "classification": "", "scans": '{"gameId":"dpxq-1"}\n',
              "evidence": '{"key":"k1","gameId":"dpxq-1"}\n'}
    base = tmp_path / "vol/shard-0003"
    kwargs = dict(base=base, inputs=inputs, total=41, rungs="1-3", budget_seconds=7200,
                  miner_cmd=[sys.executable, str(miner)], binary="pf", net="net", cwd=tmp_path)
    with pytest.raises(RuntimeError, match="exited 3"):
        m.run_shard_body(**kwargs)
    result = m.run_shard_body(**kwargs)
    assert json.loads(result["files"]["metrics.json"]) == {"shard": "3/41"}
    assert result["files"]["judgments.jsonl"] == ""
    assert [a["state"] for a in result["usage"]["attempts"]] == ["failed", "done"]
    assert "verify-cache/x/p/part-new.jsonl" in result["store"]
    assert all("uploaded" not in name for name in result["store"])
    uploaded = base / "root/engine-results/dpxq" / m.ENGINE_ID / m.BUDGET / "part-0000-uploaded.jsonl"
    assert uploaded.read_text() == inputs["scans"]
    evidence = base / "root" / m.EVIDENCE_DIR / "part-0000-uploaded.jsonl"
    assert evidence.read_text() == inputs["evidence"]
    # a finished shard returns its receipt's outputs without running again
    miner.write_text("raise SystemExit(9)")
    assert m.run_shard_body(**kwargs)["files"] == result["files"]


def test_container_body_refuses_past_its_attempts(tmp_path):
    base = tmp_path / "shard"
    base.mkdir()
    (base / "usage.json").write_text(json.dumps({"attempts": [{"seconds": 1}] * m.MAX_ATTEMPTS}))
    with pytest.raises(RuntimeError, match="budget spent"):
        m.run_shard_body(base=base, inputs={"shard": 0}, total=1, rungs="1-3", budget_seconds=7200,
                         miner_cmd=["false"], binary="", net="", cwd=tmp_path)


def test_relaunch_with_more_attempts_runs_a_reclaimed_shard(tmp_path):
    # Shard 30 of the 12-03 re-mine was preempted three times; a relaunch with
    # a larger --shard-seconds still refused it, because attempts count across
    # launches. --max-attempts lets the relaunch try again, up to a ceiling.
    base = tmp_path / "shard"
    base.mkdir()
    (base / "usage.json").write_text(json.dumps({"attempts": [{"seconds": 1}] * m.MAX_ATTEMPTS}))
    kwargs = dict(base=base, inputs={"shard": 0}, total=1, rungs="1-3", budget_seconds=7200,
                  miner_cmd=["false"], binary="", net="", cwd=tmp_path)
    # past the attempt check it reads the shard's games, which this bare input lacks
    with pytest.raises(KeyError, match="games"):
        m.run_shard_body(**kwargs, max_attempts=m.MAX_ATTEMPTS + 1)
    (base / "usage.json").write_text(json.dumps({"attempts": [{"seconds": 1}] * m.MAX_ATTEMPTS_CEILING}))
    with pytest.raises(RuntimeError, match="budget spent"):
        m.run_shard_body(**kwargs, max_attempts=m.MAX_ATTEMPTS_CEILING + 5)


def test_store_is_keyed_on_the_mac_build_and_the_miner_is_told():
    # The stored scans were made by the Mac build; the Linux build shares its
    # bench signature, so it reads and writes that store under its id.
    assert m.ENGINE_ID == "pikafish-e5c4810e9889-c07e94a5c7cb"
    assert m.BUILD_ENGINE_ID != m.ENGINE_ID
    source = open(m.__file__).read()
    assert '"--engine-id-as", ENGINE_ID' in source


def test_repo_root_survives_the_container_path():
    # Modal mounts the launcher at /root/xiangqi_corpus_mine.py; parents[2]
    # raised IndexError there and every container crashed at startup (2026-11-29).
    import pytest
    with pytest.raises(IndexError):
        Path("/root/xiangqi_corpus_mine.py").resolve().parents[2]
    assert m.repo_root(Path("/root/xiangqi_corpus_mine.py")) == Path("/")
    here = Path(m.__file__)
    assert m.repo_root(here) == here.resolve().parents[2]
