-- 176: events that repeat every month on the same weekday (22 Dec 2026). Additive: every existing event has no series.
CREATE TABLE IF NOT EXISTS event_series (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pod_id         UUID NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
  -- What each date is created with: the create form's own body, without its date.
  input          JSONB NOT NULL,
  week           SMALLINT NOT NULL CHECK (week BETWEEN 1 AND 5),
  weekday        SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  local_time     TEXT NOT NULL CHECK (local_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  timezone       TEXT NOT NULL,
  tell_everyone  BOOLEAN NOT NULL DEFAULT FALSE,
  -- The latest day made: a date cancelled or deleted is never made again.
  last_day       DATE NOT NULL,
  ended_at       TIMESTAMPTZ NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_event_series_due ON event_series (last_day) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_event_series_host ON event_series (host_user_id);
CREATE INDEX IF NOT EXISTS idx_event_series_pod ON event_series (pod_id);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS series_id UUID NULL REFERENCES event_series(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS series_day DATE NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_sessions_series_day ON sessions (series_id, series_day) WHERE series_id IS NOT NULL;

-- One bell per member per day, however many events that day holds.
CREATE TABLE IF NOT EXISTS event_series_notices (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, day)
);
