-- Migration 168: when both people have left a 1:1 meeting (Shradha, 17 Dec 2026)
--
-- "After the event was completed, the Events notification still alerted me with event (1)." The Events count kept a
-- meeting until 30 minutes after its planned end, the time its room stays open. It now counts one until its planned
-- end, or until both people, having met, have left the room: this is when that happened, and NULL again once either
-- comes back in. Additive only; nothing is filled in for meetings already over.

ALTER TABLE meetings ADD COLUMN IF NOT EXISTS both_left_at TIMESTAMPTZ;
