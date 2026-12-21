-- 174: the answer someone types on the front page before they have an account (Stefan's brief of 20 Dec 2026, page 3).
--
-- "Who would you like to meet?" is asked before sign in. The words are bound to the sign-in email they were sent with
-- (link_token_hash, the same hash magic_links holds), so they arrive with the person even when the email is opened on
-- another device, and never travel in an address. Google signs in in the same tab, which gives them once signed in
-- (user_id set from the start, no link). Used once: the row is redeemed by the first person that link signs in.
--
-- An unredeemed row is short lived and says nothing about anyone; the service clears those a day after they expire.
-- The runner wraps this file in its own transaction. Every statement is guarded.

CREATE TABLE IF NOT EXISTS reason_drafts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  link_token_hash  TEXT NULL UNIQUE,
  user_id          UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  text             TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 500),
  expires_at       TIMESTAMPTZ NOT NULL,
  redeemed_at      TIMESTAMPTZ NULL,
  resolved_at      TIMESTAMPTZ NULL,
  outcome          TEXT NULL CHECK (outcome IN ('onboarding', 'kept', 'discarded')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (user_id IS NOT NULL OR link_token_hash IS NOT NULL),
  CHECK ((resolved_at IS NULL) = (outcome IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_reason_drafts_open ON reason_drafts (user_id, created_at DESC) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reason_drafts_stale ON reason_drafts (expires_at) WHERE redeemed_at IS NULL;
