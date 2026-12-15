-- Migration 166: open times in steps of five minutes (Shradha, 15 Dec 2026)
--
-- "It must let me type my options too like 18:00 then in case i want 15 or 20 mins slot there must be that option."
-- Migration 165 let an open time start and end on the half hour only. Its two checks now take any five minutes. No row
-- is read or changed: every half hour already saved passes. The service keeps the rest (at least ten minutes long, three
-- a day, none overlapping: services/meetings/open-times.ts).
--
-- Safe to run again: each check is dropped if it is there, then made. The migration runner wraps this file in its own
-- transaction, so the table is never without them.

ALTER TABLE member_open_times DROP CONSTRAINT IF EXISTS member_open_times_start_min_check;
ALTER TABLE member_open_times ADD CONSTRAINT member_open_times_start_min_check
  CHECK (start_min >= 0 AND start_min < 1440 AND start_min % 5 = 0);

ALTER TABLE member_open_times DROP CONSTRAINT IF EXISTS member_open_times_end_min_check;
ALTER TABLE member_open_times ADD CONSTRAINT member_open_times_end_min_check
  CHECK (end_min > 0 AND end_min <= 1440 AND end_min % 5 = 0);
