-- Migration 165: open meeting times (Shradha, 11 Dec 2026; Stefan's yes, 13 Dec)
--
-- "Create meeting slot at once and share the same to all ... because creating different slots at different inbox can
-- clash." A member keeps weekly ranges on their own clock ("Monday 09:00 to 12:00"); every conversation's scheduler
-- offers them, less the times the member is already booked (services/meetings/open-times.ts).
--
--   member_open_times  one row per weekly range. weekday 0 = Sunday ... 6 = Saturday; start_min and end_min are minutes
--                      from midnight on the member's clock in time_zone, on the half hour, end exclusive (1440 = the
--                      day's end). A save replaces the member's rows; the service keeps at most three a day, none
--                      overlapping. time_zone is the zone the member saved them in (the same on all their rows).
--
-- Additive only: one new table, made only when missing. The migration runner wraps this file in its own transaction.

CREATE TABLE IF NOT EXISTS member_open_times (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  weekday     SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min   SMALLINT NOT NULL CHECK (start_min >= 0 AND start_min < 1440 AND start_min % 30 = 0),
  end_min     SMALLINT NOT NULL CHECK (end_min > 0 AND end_min <= 1440 AND end_min % 30 = 0),
  time_zone   VARCHAR(64) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_min > start_min)
);

CREATE INDEX IF NOT EXISTS idx_member_open_times_user ON member_open_times (user_id, weekday, start_min);
