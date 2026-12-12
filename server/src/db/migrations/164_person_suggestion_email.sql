-- Migration 164: "You should meet …" emails (Shradha, 11 Dec 2026)
--
-- "Can the algorithm, based on the answers, send notifications to people: maybe you should meet Stefan, as he is also
-- an author." For You already shows the people; this emails one of them, twice a week at most, with the reason.
--
--   person_suggestion_emails  who was suggested to whom, and when. A person is suggested to a member once, ever, so
--                             the email never repeats a name; the member's last row tells when the next one is due.
--   notification_email_deliveries.kind gains 'suggestion': the claim for a member's suggestion on their own day (one a
--                             day at most, one instance sends it), and it counts towards their "Most emails a day".
--   email_config 'person_suggestion'  the admin switch. OFF until the owner has read a sample, as the weekly digest was.
--
-- The member's own switch is notification_prefs.person_suggestions (JSONB, read with a default of on), so no column.
-- Additive only. The migration runner wraps this file in its own transaction.

CREATE TABLE IF NOT EXISTS person_suggestion_emails (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  suggested_user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delivery_id        UUID REFERENCES notification_email_deliveries(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, suggested_user_id)
);

CREATE INDEX IF NOT EXISTS idx_person_suggestion_emails_user_created
  ON person_suggestion_emails (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_person_suggestion_emails_suggested
  ON person_suggestion_emails (suggested_user_id);

ALTER TABLE notification_email_deliveries DROP CONSTRAINT IF EXISTS notification_email_deliveries_kind_check;
ALTER TABLE notification_email_deliveries
  ADD CONSTRAINT notification_email_deliveries_kind_check CHECK (kind IN ('instant', 'daily', 'weekly', 'suggestion'));

-- One suggestion claim per member per day of their own, as the daily and weekly claims are.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_email_deliveries_suggestion_day
  ON notification_email_deliveries (user_id, kind, local_day) WHERE kind = 'suggestion';

INSERT INTO email_config (email_type, enabled, subject) VALUES
  ('person_suggestion', FALSE, 'Someone worth meeting on REASON')
ON CONFLICT (email_type) DO NOTHING;
