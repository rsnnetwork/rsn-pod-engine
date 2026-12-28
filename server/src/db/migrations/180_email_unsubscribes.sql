-- 180: who stopped an email from the link in it, and when (Shradha's review of 28 Dec 2026, part 2, last set).
-- Counted from the day this runs. The switch itself stays where it was, in the member's own settings.
-- The runner wraps this file in its own transaction.
CREATE TABLE IF NOT EXISTS email_unsubscribes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('weekly', 'suggestions')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_email_unsubscribes_created ON email_unsubscribes(created_at);
CREATE INDEX IF NOT EXISTS idx_email_unsubscribes_user ON email_unsubscribes(user_id, kind, created_at);
