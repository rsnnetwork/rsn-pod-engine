-- 181: the line under a member's name, as they write it on Edit profile (30 Dec 2026). Until now the line came only from
-- their sign-up answer to "How would you describe yourself?" (professional_role), which that form could not change. NULL:
-- the line follows that answer, as before, so nobody's profile changes until they write one. Shown, never matched on.
-- The runner wraps this file in its own transaction.
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_line TEXT NULL;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_profile_line_check;
ALTER TABLE users ADD CONSTRAINT users_profile_line_check
  CHECK (profile_line IS NULL OR char_length(profile_line) BETWEEN 1 AND 160);
