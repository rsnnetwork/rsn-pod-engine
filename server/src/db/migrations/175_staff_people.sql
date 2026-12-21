-- 175: the staff People workspace (Stefan's release 1 brief, 20 Dec 2026, pages 7 and 8). Dark behind STAFF_PROFILES.
--
-- 1. prepared_profiles: a possible future member, as staff know them. Not an account: no credentials, no users row, and
--    no member route reads this table. A person whose verified email matches exactly one of them reviews it privately.
-- 2. person_care: what staff keep about a member's follow-up (owner, next action, review date, private note).
-- 3. member_profile_changes: a correction staff made to a member's fact (already applied; the member can undo it), or a
--    suggestion about what the member wants (changes nothing until the member accepts it). One open suggestion a field.
-- 4. person_history: who changed what, from where and why. Append only: the trigger refuses any update except the ones
--    Postgres makes itself when a referenced account is deleted.
-- 5. users.meeting_conditions: when and how a member is open to meeting, in words they confirmed. Private to them and staff.
-- 6. notifications_type_check is restated in full: 157's list plus 'profile_update' (the member's bell for 3).
--
-- Additive and safe to run twice. No BEGIN/COMMIT: the runner wraps this file in its own transaction.

CREATE TABLE IF NOT EXISTS prepared_profiles (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status              TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'claimed', 'discarded', 'archived')),
  version             INTEGER NOT NULL DEFAULT 1,
  display_name        VARCHAR(100) NOT NULL CHECK (length(trim(display_name)) > 0),
  email               VARCHAR(255) NULL CHECK (email IS NULL OR email = lower(trim(email))),
  linkedin_url        TEXT NULL,
  linkedin_slug       TEXT NULL,
  company             VARCHAR(120) NULL,
  job_title           VARCHAR(120) NULL,
  location            VARCHAR(200) NULL,
  experience          VARCHAR(2000) NULL,
  possible_reasons    VARCHAR(500) NULL,
  possible_offers     VARCHAR(120) NULL,
  meeting_conditions  VARCHAR(500) NULL,
  source              VARCHAR(300) NOT NULL CHECK (length(trim(source)) > 0),
  owner_id            UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  next_action         VARCHAR(300) NULL,
  review_on           DATE NULL,
  staff_note          VARCHAR(2000) NULL,
  claimed_by_user_id  UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  claimed_at          TIMESTAMPTZ NULL,
  created_by          UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_prepared_profiles_email ON prepared_profiles (email) WHERE status = 'prepared';
CREATE INDEX IF NOT EXISTS idx_prepared_profiles_linkedin ON prepared_profiles (linkedin_slug) WHERE status = 'prepared';
CREATE INDEX IF NOT EXISTS idx_prepared_profiles_status ON prepared_profiles (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_prepared_profiles_owner ON prepared_profiles (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_prepared_profiles_claimed ON prepared_profiles (claimed_by_user_id) WHERE claimed_by_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS person_care (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL DEFAULT 1,
  owner_id     UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  next_action  VARCHAR(300) NULL,
  review_on    DATE NULL,
  staff_note   VARCHAR(2000) NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_person_care_owner ON person_care (owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_person_care_review ON person_care (review_on) WHERE review_on IS NOT NULL;

CREATE TABLE IF NOT EXISTS member_profile_changes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('correction', 'suggestion')),
  field           TEXT NOT NULL,
  previous_value  TEXT NULL,
  new_value       TEXT NULL,
  final_value     TEXT NULL,
  source          VARCHAR(300) NOT NULL,
  reason          VARCHAR(300) NOT NULL,
  status          TEXT NOT NULL,
  actor_id        UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at      TIMESTAMPTZ NULL,
  CONSTRAINT member_profile_changes_status_check CHECK (
    (kind = 'correction' AND status IN ('applied', 'undone', 'kept'))
    OR (kind = 'suggestion' AND status IN ('open', 'accepted', 'declined', 'withdrawn')))
);
CREATE INDEX IF NOT EXISTS idx_member_profile_changes_user ON member_profile_changes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_member_profile_changes_actor ON member_profile_changes (actor_id) WHERE actor_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_member_profile_changes_open
  ON member_profile_changes (user_id, field) WHERE kind = 'suggestion' AND status = 'open';

CREATE TABLE IF NOT EXISTS person_history (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NULL REFERENCES users(id) ON DELETE CASCADE,
  prepared_profile_id  UUID NULL REFERENCES prepared_profiles(id) ON DELETE CASCADE,
  actor_id             UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  actor_kind           TEXT NOT NULL CHECK (actor_kind IN ('staff', 'member')),
  action               TEXT NOT NULL,
  field                TEXT NULL,
  previous_value       TEXT NULL,
  new_value            TEXT NULL,
  source               TEXT NULL,
  reason               TEXT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (user_id IS NOT NULL OR prepared_profile_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_person_history_user ON person_history (user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_person_history_prepared ON person_history (prepared_profile_id, created_at DESC) WHERE prepared_profile_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_person_history_actor ON person_history (actor_id) WHERE actor_id IS NOT NULL;

CREATE OR REPLACE FUNCTION person_history_append_only() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- ON DELETE SET NULL on the actor is the one change a row ever sees.
  IF NEW.actor_id IS NULL AND (to_jsonb(NEW) - 'actor_id') = (to_jsonb(OLD) - 'actor_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'person_history is append only';
END;
$$;
DROP TRIGGER IF EXISTS person_history_append_only ON person_history;
CREATE TRIGGER person_history_append_only BEFORE UPDATE ON person_history
  FOR EACH ROW EXECUTE FUNCTION person_history_append_only();

ALTER TABLE users ADD COLUMN IF NOT EXISTS meeting_conditions VARCHAR(500) NULL;

ALTER TABLE notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('event_invite', 'pod_invite', 'join_request', 'approval', 'direct_message',
                  'poke', 'platform_match', 'meeting_confirmed', 'circle_post', 'poke_accepted',
                  'circle_reaction', 'circle_comment', 'circle_reply',
                  'incoming_call', 'availability_updated', 'meeting_proposed',
                  'meeting_reminder', 'meeting_cancelled',
                  'pod_post', 'pod_comment', 'pod_reply', 'pod_reaction',
                  'group_message',
                  'circle_invite',
                  'event_cancelled', 'event_reminder', 'event_rescheduled', 'event_schedule_changed',
                  'event_waitlist_promoted',
                  'circle_request', 'circle_request_answered',
                  'profile_update'));
