-- 177: members are told of a monthly event's day twice, about two weeks before and a week before (22 Dec 2026).
ALTER TABLE event_series_notices ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'week' CHECK (kind IN ('early', 'week'));
CREATE UNIQUE INDEX IF NOT EXISTS uniq_event_series_notices_kind ON event_series_notices (user_id, day, kind);
ALTER TABLE event_series_notices DROP CONSTRAINT IF EXISTS event_series_notices_user_id_day_key;
