-- Player reports (#1186): a signed-in player reports another account, and an
-- admin reviews the report at /reports. Never readable by the reported player
-- or the public; routes/player-reports.ts is the only reader.
--
-- Closing an account keeps its users row (persistence-auth.ts), so a report
-- outlives either side closing. A hard delete of the reported account takes
-- its reports with it; a hard delete of the reporter or the reviewer only
-- clears that column.
CREATE TABLE player_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reported_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (
    reason IN ('cheat', 'stall', 'boost', 'abuse', 'username', 'other')
  ),
  details TEXT NOT NULL CHECK (char_length(details) BETWEEN 5 AND 3000),
  -- games.room_id of the linked games the reported player took part in,
  -- resolved when the report was filed. No foreign key: a game that is later
  -- removed must not take the report with it.
  game_ids TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'dismissed', 'handled', 'marked')),
  closed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (reporter_id IS NULL OR reporter_id <> reported_id),
  CHECK ((status = 'open') = (closed_at IS NULL))
);

-- One open report per reporter, player and reason.
CREATE UNIQUE INDEX player_reports_one_open
  ON player_reports (reporter_id, reported_id, reason) WHERE status = 'open';

-- The daily cap counts one reporter's recent reports.
CREATE INDEX player_reports_reporter_idx ON player_reports (reporter_id, created_at);

-- The review queue reads open reports, newest first.
CREATE INDEX player_reports_open_idx ON player_reports (created_at DESC) WHERE status = 'open';

-- The history reads closed reports, newest decision first.
CREATE INDEX player_reports_closed_idx ON player_reports (closed_at DESC) WHERE status <> 'open';

-- Deleting an account looks its reports up by the reported side.
CREATE INDEX player_reports_reported_idx ON player_reports (reported_id);
