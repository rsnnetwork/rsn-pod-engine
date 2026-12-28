-- 179: where a new member came from (Shradha's review of 28 Dec 2026, part 2, second set). Set once, soon after the
-- account is made, by the browser that brought them; NULL when it is not known, as for every account before this.
-- The runner wraps this file in its own transaction.
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_source TEXT NULL;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_signup_source_check;
ALTER TABLE users ADD CONSTRAINT users_signup_source_check
  CHECK (signup_source IN ('luma', 'linkedin', 'whatsapp', 'email', 'invite', 'search', 'website', 'other', 'direct'));
