-- migrate:no-transaction
-- #1477: the public broadcast index reads the newest sync log of every listed
-- tour (listLatestXiangqiBroadcastSyncLogs, ORDER BY created_at DESC, id DESC
-- LIMIT 1 per tour). The older xiangqi_broadcast_sync_logs_tour_idx leads with
-- (tour_slug, round_id), so it cannot serve that order without a sort; this one
-- matches it column for column. CONCURRENTLY, so the build does not block the
-- poller's log inserts; the runner runs this file outside its transaction. The
-- DROP clears an invalid index left by an interrupted build: the file is
-- recorded only after both statements succeed, so a rerun starts from the top.
DROP INDEX CONCURRENTLY IF EXISTS xiangqi_broadcast_sync_logs_tour_latest_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS xiangqi_broadcast_sync_logs_tour_latest_idx
  ON xiangqi_broadcast_sync_logs (tour_slug, created_at DESC, id DESC);
