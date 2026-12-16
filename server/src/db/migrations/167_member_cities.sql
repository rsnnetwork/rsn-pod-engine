-- Migration 167: Your city (Shradha, 11 Dec 2026; Stefan's yes, 13 Dec)
--
-- "Can we add a feature where members can find people in the same city too, for in person meeting ... we ask for the
-- consent and for the ones interested they get the list." A row IS the consent: a member with one is listed to the
-- other members of the same city who have one, and sees them. Switching it off deletes the row.
--
--   city_key    the city as one key however it was written ("united-kingdom.london",
--               "united-states.maine.portland"): services/people/city-key.ts
--   city_name   the town alone, as shown in a heading ("London")
--   city_label  with its country, and its state in the US and Canada ("Portland, Maine, United States")
--
-- Additive only: one new table, made only when missing. The migration runner wraps this file in its own transaction.

CREATE TABLE IF NOT EXISTS member_cities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  city_key    VARCHAR(200) NOT NULL CHECK (city_key <> ''),
  city_name   VARCHAR(120) NOT NULL,
  city_label  VARCHAR(200) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_member_cities_city_key ON member_cities (city_key);
