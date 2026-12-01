// Config entries for the variant PvE smokes. Each prod-<variant>-smoke.mjs
// entry point is one row here plus a two-line script; the shared runner lives
// in variant-smoke.mjs.
//
// Engine-seat assertions are version-agnostic by prefix wherever the engine id
// carries a version suffix. Pinning a specific version silently breaks the
// smoke on every engine bump: the check never matches the new seat id and the
// smoke times out on a perfectly healthy engine (hit exactly this on the DXQ
// v1.0 -> v1.1 flip, fixed in bfb02b95). `equals` is reserved for ids with no
// version suffix at all.

export const VARIANT_SMOKE_CONFIGS = {
  gomoku: {
    name: 'gomoku',
    label: 'Gomoku',
    usage: 'npm run prod:smoke:gomoku -- [options]',
    gameSpecId: 'gomoku',
    defaultTimeoutMs: 60_000,
    // Gomoku seats Rapfi as white for a black human; dealt openings may start either side.
    engineColor: 'white',
    dealtOpening: true,
    engineSeat: { prefix: 'rapfi-level-' },
  },
  go: {
    name: 'go',
    label: 'Go',
    usage: 'npm run prod:smoke:go -- [options]',
    gameSpecId: 'go',
    // Unlaunched (#1231): an anonymous create gets 404 go_disabled until Go
    // ships, so on prod this row reports a clean skip. On a dev pair started
    // with MISTBOARD_GO_ENABLED=true it plays the default level (1, the
    // in-process search on a worker thread).
    defaultTimeoutMs: 40_000,
    // Black moves first in Go, so the human takes white and the bot opens on
    // black; one stone in, the pregame abort still applies.
    humanColor: 'white',
    engineColor: 'black',
    engineSeat: { prefix: 'go-bot-level-' },
  },
  atomic: {
    name: 'atomic',
    label: 'Atomic Xiangqi',
    usage: 'npm run prod:smoke:atomic -- [options]',
    gameSpecId: 'atomic-xiangqi',
    // Its own patched Fairy-Stockfish build (blast rules, no NNUE) on a warm
    // session; a healthy first move is a few hundred ms, the ceiling covers a
    // cold spawn on a fragmented host.
    defaultTimeoutMs: 40_000,
    // Prefix-matched like the others: the rung the room hands a player is a
    // knob, not part of the contract.
    engineSeat: { prefix: 'fairy-stockfish-atomic-xiangqi-' },
  },
  crazyhouse: {
    name: 'crazyhouse',
    label: 'Crazyhouse Xiangqi',
    usage: 'npm run prod:smoke:crazyhouse -- [options]',
    gameSpecId: 'crazyhouse-xiangqi',
    // Stock Fairy-Stockfish with crazyhouse-xiangqi.ini, classical eval; the
    // same ceiling as atomic and fortress, which cover a cold spawn.
    defaultTimeoutMs: 40_000,
    // Prefix-matched like the others: the rung the room hands a player is a
    // knob, not part of the contract.
    engineSeat: { prefix: 'fairy-stockfish-crazyhouse-xiangqi-' },
  },
  duck: {
    name: 'duck',
    label: 'Duck',
    usage: 'npm run prod:smoke:duck -- [options]',
    gameSpecId: 'duck-xiangqi',
    // Higher than the fortress ceiling on purpose. This engine is its own
    // patched Fairy-Stockfish build with no NNUE, searching a root roughly
    // 2,554 turns wide against xiangqi's 44, so a healthy first move here is
    // slower than a healthy first move anywhere else on the site.
    defaultTimeoutMs: 60_000,
    // Prefix-matched for the same reason as fortress: the rung the product
    // hands a player is a knob (landing-bot-policy.ts), and pinning one level
    // makes this smoke fail when that knob moves.
    engineSeat: { prefix: 'fairy-stockfish-duck-xiangqi-' },
  },
  fortress: {
    name: 'fortress',
    label: 'Fortress',
    usage: 'npm run prod:smoke:fortress -- [options]',
    gameSpecId: 'fortress-xiangqi',
    defaultTimeoutMs: 40_000,
    // Prod assigns a Fairy-Stockfish Fortress Xiangqi engine to the red seat
    // for a PvE room. Prefix-matched, NOT pinned to one rung: the default is a
    // product knob (an 8-level ladder since the 2026-07 bot consolidation),
    // and pinning the old 'strong' id made this smoke time out on a perfectly
    // healthy engine when the default moved to Level 4 — the exact bfb02b95
    // failure mode described above.
    engineSeat: { prefix: 'fairy-stockfish-fortress-xiangqi-' },
  },
  dxq: {
    name: 'dxq',
    label: 'DXQ',
    usage: 'npm run prod:smoke:dxq -- [options]',
    gameSpecId: 'dark-xiangqi',
    defaultTimeoutMs: 80_000,
    // version-agnostic: any Dark Xiangqi engine id (python-fdx-*).
    engineSeat: { prefix: 'python-fdx-' },
  },
  banqi: {
    name: 'banqi',
    label: 'Banqi',
    usage: 'npm run prod:smoke:banqi -- [options]',
    gameSpecId: 'banqi',
    defaultTimeoutMs: 30_000,
    // 'misty-banqi' carries no version suffix today. Prefix-matched anyway, so
    // a later 'misty-banqi-v2' does not red a healthy engine (bfb02b95).
    engineSeat: { prefix: 'misty-banqi' },
  },
  'three-kingdoms-banqi': {
    name: 'three-kingdoms-banqi',
    label: 'Three Kingdoms Banqi',
    usage: 'npm run prod:smoke:three-kingdoms-banqi -- [options]',
    gameSpecId: 'three-kingdoms-banqi',
    defaultTimeoutMs: 30_000,
    // Two player seats despite the three piece factions. The default search
    // engine takes red; accept its historical id and the numbered ladder.
    engineSeat: { prefix: 'misty-three-kingdoms-banqi' },
  },
  'ffq-banqi': {
    name: 'ffq-banqi',
    label: 'Fanfanqi',
    usage: 'npm run prod:smoke:ffq-banqi -- [options]',
    gameSpecId: 'ffq-banqi',
    defaultTimeoutMs: 30_000,
    // Accept any rung so changing the default level does not break the probe.
    engineSeat: { prefix: 'misty-ffq-banqi-level-' },
  },
  jieqi: {
    name: 'jieqi',
    label: 'Jieqi',
    usage: 'npm run prod:smoke:jieqi -- [options]',
    gameSpecId: 'jieqi',
    // The strongest rung searches 4s behind an 8s hard timeout and retries
    // once, so a slow-but-working engine can legitimately need ~17s. Measured
    // healthy: 4.4s.
    defaultTimeoutMs: 60_000,
    // Any rung: 'pikafish-jieqi-strongest' fronts PvE today, with amateur and
    // strong rungs behind it.
    engineSeat: { prefix: 'pikafish-jieqi-' },
  },
  jungle: {
    name: 'jungle',
    label: 'Jungle',
    usage: 'npm run prod:smoke:jungle -- [options]',
    gameSpecId: 'jungle',
    defaultTimeoutMs: 30_000,
    // 'misty-jungle-level-', NOT 'misty-jungle': the shorter prefix also
    // matches 'misty-jungle-flip', which is a different variant's engine.
    engineSeat: { prefixes: ['misty-jungle-level-', 'misty-jungle-classical-level-'] },
  },
  'jungle-flip': {
    name: 'jungle-flip',
    label: 'Flip Jungle',
    usage: 'npm run prod:smoke:jungle-flip -- [options]',
    gameSpecId: 'jungle-flip',
    defaultTimeoutMs: 30_000,
    engineSeat: { prefix: 'misty-jungle-flip' },
  },
  xiangqi: {
    name: 'xiangqi',
    label: 'Xiangqi',
    usage: 'npm run prod:smoke:xiangqi -- [options]',
    gameSpecId: 'xiangqi',
    defaultTimeoutMs: 40_000,
    // The ONLY variant served by two engine families: the Fairy-Stockfish
    // ladder (what a bare PvE create resolves to today) and Pikafish Level 8.
    // Both are accepted, because which one fronts the default is a product
    // knob and pinning the current answer is the bfb02b95 failure mode.
    engineSeat: { prefixes: ['fairy-stockfish-xiangqi-level-', 'pikafish-xiangqi-'] },
  },
  // Top-bot rows: a variant served by more than one engine family smokes each
  // family the default create does not reach, by naming its engine. On
  // 2026-10-03 Pikafish Level 8 resigned every xiangqi game at move 1 for
  // fifteen hours (its net could not load) while the xiangqi row above, which
  // plays the default Fairy-Stockfish rung, stayed green. `equals`, not a
  // prefix: a room that silently seated another engine must fail here.
  // scripts/pve-smoke-coverage.test.ts derives the families from the bot
  // roster and fails when one goes unsmoked.
  'xiangqi-pikafish': {
    name: 'xiangqi-pikafish',
    label: 'Xiangqi Pikafish Level 8',
    usage: 'npm run prod:smoke:xiangqi-pikafish -- [options]',
    gameSpecId: 'xiangqi',
    engineId: 'pikafish-xiangqi-level-8',
    // 4s movetime, one retry. Measured healthy: 5.5s.
    defaultTimeoutMs: 40_000,
    engineSeat: { equals: 'pikafish-xiangqi-level-8' },
  },
  // General Blunder (2026-10-17): Fairy-Stockfish over every root move, playing
  // the worst one. Its own warm session and pick path, so the ladder row above
  // does not reach it.
  'xiangqi-worst': {
    name: 'xiangqi-worst',
    label: 'Xiangqi General Blunder',
    usage: 'npm run prod:smoke:xiangqi-worst -- [options]',
    gameSpecId: 'xiangqi',
    engineId: 'fairy-stockfish-xiangqi-worst',
    // 1M nodes under a 3s ceiling. Measured healthy locally: ~1.5s.
    defaultTimeoutMs: 40_000,
    engineSeat: { equals: 'fairy-stockfish-xiangqi-worst' },
  },
  // AB-JChess (the top jieqi bot again from AB-JChess-20261031, 2026-10-31): the seat
  // waits for its first reply, so a binary that cannot load the 20261030 net, or a
  // build that skipped it after a sha or bench mismatch, fails this row.
  'jieqi-abjchess': {
    name: 'jieqi-abjchess',
    label: 'Jieqi AB-JChess',
    usage: 'npm run prod:smoke:jieqi-abjchess -- [options]',
    gameSpecId: 'jieqi',
    engineId: 'ab-jchess-jieqi',
    defaultTimeoutMs: 60_000,
    engineSeat: { equals: 'ab-jchess-jieqi' },
    // The build fetches the net from the authors' release and ships without it
    // when that fails (scripts/fetch-abjchess-net.sh), which hides this slot.
    unavailableCause:
      'the server has no AB-JChess binary or net. The build skips the net when the download from the authors\' release fails or its sha256 does not match; search the web build log for "abjchess-net: WARNING", then redeploy once their release answers',
  },
  // jqe (2026-10-22): one rung under AB-JChess, its own binary and net. Held behind
  // MISTBOARD_JQE_ENABLED: off, the server answers 404 `jqe_disabled` and this row
  // skips; on, a missing binary or net is `invalid_engine` and fails it.
  'jieqi-jqe': {
    name: 'jieqi-jqe',
    label: 'Jieqi jqe',
    usage: 'npm run prod:smoke:jieqi-jqe -- [options]',
    gameSpecId: 'jieqi',
    engineId: 'jqe-jieqi',
    // 4s movetime behind the jieqi hard timeout, one retry.
    defaultTimeoutMs: 60_000,
    engineSeat: { equals: 'jqe-jieqi' },
    unavailableCause:
      'MISTBOARD_JQE_ENABLED is on but the server has no jqe binary or net; check the engines release assets (jqe, it014.jqn) in the web build log',
  },
  'jungle-katago': {
    name: 'jungle-katago',
    label: 'Jungle KataGo',
    usage: 'npm run prod:smoke:jungle-katago -- [options]',
    gameSpecId: 'jungle',
    engineId: 'katago-jungle',
    defaultTimeoutMs: 60_000,
    engineSeat: { equals: 'katago-jungle' },
  },
};

export function matchesEngineSeat(engineSeat, seatId) {
  if (typeof seatId !== 'string') return false;
  if (engineSeat.equals !== undefined) return seatId === engineSeat.equals;
  // `prefixes` is for a variant served by more than one engine family (xiangqi).
  if (engineSeat.prefixes !== undefined) {
    return engineSeat.prefixes.some((prefix) => seatId.startsWith(prefix));
  }
  return seatId.startsWith(engineSeat.prefix);
}
