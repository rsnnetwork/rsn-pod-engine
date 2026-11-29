-- server/src/db/migrations/163_meet_words_500.sql
-- Stefan (27 Nov 2026), on "Who would you like to meet?": "I should free text style, write WHOM I want to meet". Q1 now
-- opens with the member's own words, up to 500 characters, with or without a tick (shared ONBOARDING_V2_LIMITS
-- .meetWordsMaxLen). They are kept where "Something else" kept them: users.meet_other, which held 120 (migration 106).
--
-- Widening a VARCHAR is a change to the catalogue only: no row is rewritten and no stored value changes. The block
-- widens it only while it is narrower, so running this twice does nothing the second time. Postgres counts a
-- VARCHAR's length in characters (code points), as the server's check does. No BEGIN/COMMIT: the runner wraps this
-- file in its own transaction.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'meet_other'
       AND character_maximum_length < 500
  ) THEN
    ALTER TABLE users ALTER COLUMN meet_other TYPE VARCHAR(500);
  END IF;
END $$;
