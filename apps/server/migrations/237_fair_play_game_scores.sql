-- Fair-play game scores (stage 1 of the fair-play plan, decided 2026-12-13).
-- One row per scored seat of a finished game: each signal's value, the line it
-- was judged against, and whether it crossed it. A score only: nothing reads
-- this table to restrict, hide or mark a player. It is admin-only;
-- routes/fair-play-flagged.ts is the only reader, and no player-facing payload,
-- public API or analytics event carries a score.
--
-- Bot games come first (the opponent's strength is known). `mode` admits rated
-- PvP already, so taking PvP games later needs no migration. Signals live in
-- one JSONB object keyed by signal name, so a new signal needs none either.
CREATE TABLE fair_play_game_scores (
  game_id TEXT NOT NULL REFERENCES games(room_id) ON DELETE CASCADE,
  color TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('pve', 'pvp')),
  variant TEXT NOT NULL,
  time_class TEXT NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  scorer_version INTEGER NOT NULL,
  -- { "<signal>": { "value": number|null, "line": number, "over": boolean, ... } }
  signals JSONB NOT NULL,
  signals_over SMALLINT NOT NULL CHECK (signals_over >= 0),
  -- Two or more signals over their lines; one alone never flags.
  flagged BOOLEAN NOT NULL,
  -- Median think time of the seat's counted moves, kept as the player's own
  -- baseline for later games in the same variant and pace.
  median_ms INTEGER,
  timed_moves INTEGER NOT NULL DEFAULT 0,
  -- not_needed: no timing signal crossed its line, so no engine pass.
  -- queued: passed the timing screen, waiting for the idle analysis lane.
  -- done: engine agreement scored. unavailable: no analysis could be had.
  engine_status TEXT NOT NULL
    CHECK (engine_status IN ('not_needed', 'queued', 'done', 'unavailable')),
  scored_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, color),
  CHECK (flagged = (signals_over >= 2))
);

-- The Flagged tab reads flagged games, newest first.
CREATE INDEX fair_play_game_scores_flagged_idx
  ON fair_play_game_scores (ended_at DESC) WHERE flagged;

-- The analysis lane takes the oldest queued game first.
CREATE INDEX fair_play_game_scores_queued_idx
  ON fair_play_game_scores (ended_at) WHERE engine_status = 'queued';

-- A player's own baseline: earlier games in the same variant and pace.
CREATE INDEX fair_play_game_scores_baseline_idx
  ON fair_play_game_scores (account_id, variant, time_class, ended_at DESC);

-- Where the scorer stopped: the last (ended_at, room_id) it read, so games with
-- no scoreable seat still move it on. One row.
CREATE TABLE fair_play_scorer_cursor (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ended_at TIMESTAMPTZ NOT NULL,
  room_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
