-- 178: what the platform's first stats need and nothing recorded (Shradha's review of 28 Dec 2026, part 2).
--
-- sign_ins: one row each time someone signs in. refresh_tokens cannot say it: a new one is made every time a page
-- renews its session.
-- email_sends: one row per email handed to the provider, by what kind of email it was, stamped the first time a link in
-- it is opened. No address and no subject is kept.
-- Both count from the day this runs; nothing can be filled in for the time before.
-- The runner wraps this file in its own transaction.

CREATE TABLE IF NOT EXISTS sign_ins (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sign_ins_created ON sign_ins (created_at);
CREATE INDEX IF NOT EXISTS idx_sign_ins_user ON sign_ins (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS email_sends (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL CHECK (char_length(kind) BETWEEN 1 AND 40),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  clicked_at  TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_email_sends_created ON email_sends (created_at);
