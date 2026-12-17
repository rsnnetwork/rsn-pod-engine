// ─── "You should meet …" emails (Shradha, 11 Dec 2026) ────────────────────────────────────────────────────────
//
// "Can the algorithm, based on the answers, send notifications to people: maybe you should meet Stefan, as he is also
// an author. We need to engage people and only messaging is not working." person-suggestion.rules.ts says who and when;
// this reads the rows and sends.
//
//   run     every DIGEST_INTERVAL_MS (index.ts), after the digests. Members whose own clock says Tuesday or Thursday,
//           SUGGESTION_HOUR or later, "People worth meeting" not switched off, and no suggestion claim today.
//   claim   one notification_email_deliveries row (kind 'suggestion') per member per day of their own: the instance that
//           inserts it is the one that sends; a member online with "only when away" on is not claimed and is tried
//           again at the next run, the same day.
//   person  one person from For You's wider list, not asked, saved or emailed before (person_suggestion_emails,
//           migration 164), whose card answers something the member wrote (person-reason.service.ts, 17 Dec 2026).
//           Nobody: the day is claimed and skipped. Most members get no email most days, on purpose.
//   switch  email_config 'person_suggestion', OFF until the owner has read a sample (sendPersonSuggestionSample); a
//           missing row or a failed read is off. The member's own: Settings, "People worth meeting", and the email's
//           one-click unsubscribe (routes/email-unsubscribe.ts).

import jwt from 'jsonwebtoken';
import config from '../../config';
import logger from '../../config/logger';
import { query } from '../../db';
import * as emailService from '../email/email.service';
import { isReservedTestAddress } from '../identity/reserved-address';
import { prefsFromStored } from '../notification-prefs/notification-prefs.service';
import { presenceState } from '../presence/presence.service';
import { digestRecipient, digestSwitchOn } from './notification-digest.service';
import { greetingName, loadGateMember, memberZoneSql } from './notification-email.service';
import {
  SUGGESTED_PER_WEEK, SUGGESTION_HOUR, SUGGESTION_WEEKDAYS, decideSuggestionSend, maySuggest, suggestionEmailData, type SuggestionCandidate,
} from './person-suggestion.rules';
import { canFindReasons, findPersonReason } from './person-reason.service';
import type { PersonReason } from './person-reason.rules';

export const SUGGESTION_EMAIL_TYPE = 'person_suggestion';
const MEMBERS_PER_RUN = 50;
/** How many of For You's people are read to find one with a reason. */
const MATCHES_READ = 50;
const UNSUBSCRIBE_PURPOSE = 'person-suggestion-unsubscribe';
const UNSUBSCRIBE_TTL = '60d';

// ── The one-click unsubscribe ───────────────────────────────────────────────────────────────────────────────

/** Signed, for this member only, and for nothing else (not the weekly email's, not a sign-in). */
export function mintSuggestionUnsubscribeToken(userId: string): string {
  return jwt.sign({ sub: userId, purpose: UNSUBSCRIBE_PURPOSE }, config.jwtSecret, { expiresIn: UNSUBSCRIBE_TTL });
}

export function readSuggestionUnsubscribeToken(token: unknown): string | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2000) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub?: unknown; purpose?: unknown };
    return payload.purpose === UNSUBSCRIBE_PURPOSE && typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    return null;
  }
}

export function suggestionUnsubscribeUrlFor(userId: string): string {
  return `${config.apiBaseUrl}/api/email/unsubscribe/suggestions?token=${encodeURIComponent(mintSuggestionUnsubscribeToken(userId))}`;
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────

interface Candidate { user_id: string; local_day: string; email: string }

async function suggestionCandidates(now: Date): Promise<Candidate[]> {
  const zone = memberZoneSql('u');
  return (await query<Candidate>(
    `SELECT u.id AS user_id, u.email,
            to_char(($1::timestamptz AT TIME ZONE z.zone)::date, 'YYYY-MM-DD') AS local_day
       FROM users u
       CROSS JOIN LATERAL (SELECT ${zone} AS zone) z
      WHERE u.status = 'active' AND u.account_kind = 'member' AND u.notify_email = TRUE AND u.email IS NOT NULL
        AND (u.notification_prefs->>'person_suggestions') IS DISTINCT FROM 'false'
        AND EXTRACT(ISODOW FROM ($1::timestamptz AT TIME ZONE z.zone)) = ANY($2::int[])
        AND EXTRACT(HOUR FROM ($1::timestamptz AT TIME ZONE z.zone)) >= ${SUGGESTION_HOUR}
        AND NOT EXISTS (SELECT 1 FROM notification_email_deliveries d
                         WHERE d.user_id = u.id AND d.kind = 'suggestion'
                           AND d.local_day = ($1::timestamptz AT TIME ZONE z.zone)::date)
      ORDER BY (SELECT MAX(d.local_day) FROM notification_email_deliveries d
                 WHERE d.user_id = u.id AND d.kind = 'suggestion' AND d.status = 'sent') ASC NULLS FIRST, u.id
      LIMIT ${MEMBERS_PER_RUN}`,
    [now, [...SUGGESTION_WEEKDAYS]],
  )).rows;
}

async function claimSuggestionDay(userId: string, localDay: string): Promise<string | null> {
  const r = await query<{ id: string }>(
    `INSERT INTO notification_email_deliveries (user_id, kind, local_day, status)
     VALUES ($1, 'suggestion', $2::date, 'sending')
     ON CONFLICT (user_id, kind, local_day) WHERE kind = 'suggestion' DO NOTHING
     RETURNING id`,
    [userId, localDay],
  );
  return r.rows[0]?.id ?? null;
}

async function settle(deliveryId: string, status: 'sent' | 'skipped' | 'failed'): Promise<void> {
  // Two parameters for the status and whether it went: one read both ways gets two types and Postgres refuses it.
  await query(
    `UPDATE notification_email_deliveries
        SET status = $2, item_count = $3, sent_at = CASE WHEN $4 THEN NOW() ELSE NULL END
      WHERE id = $1`,
    [deliveryId, status, status === 'sent' ? 1 : 0, status === 'sent'],
  );
}

/** Claim the day and settle it skipped, so the run does not pick the member again today. */
async function skipToday(userId: string, localDay: string): Promise<void> {
  const id = await claimSuggestionDay(userId, localDay);
  if (id) await settle(id, 'skipped');
}

/** Instant and suggestion emails already sent (or going) on the member's own day. */
async function emailsToday(userId: string, localDay: string): Promise<number> {
  const r = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM notification_email_deliveries
      WHERE user_id = $1 AND kind IN ('instant', 'suggestion') AND local_day = $2::date AND status IN ('sending', 'sent')`,
    [userId, localDay],
  );
  return parseInt(r.rows[0]?.n ?? '0', 10);
}

/** Who this email must not name to the member: the people it named to them before, and those named to enough members this week. */
async function notToSuggest(userId: string): Promise<Set<string>> {
  const r = await query<{ suggested_user_id: string }>(
    `SELECT suggested_user_id FROM person_suggestion_emails WHERE user_id = $1
      UNION
     SELECT suggested_user_id FROM person_suggestion_emails
      WHERE created_at > NOW() - INTERVAL '7 days'
      GROUP BY suggested_user_id HAVING COUNT(*) >= ${SUGGESTED_PER_WEEK}`,
    [userId],
  );
  return new Set(r.rows.map((x) => x.suggested_user_id));
}

/**
 * The person to name and why, or null. For You's wider list (browse), since what decides is the reason, not the score.
 * The matching service is imported when needed: it reaches back into the email services.
 */
export async function personWithReason(userId: string): Promise<{ person: SuggestionCandidate; why: PersonReason } | null> {
  const { getPlatformMatches } = await import('../matching/platform-match.service');
  const { matches } = await getPlatformMatches(userId, { browse: true, limit: MATCHES_READ });
  const people = maySuggest<SuggestionCandidate>(matches, await notToSuggest(userId));
  const why = await findPersonReason(userId, people.map((p) => p.userId));
  const person = why && people.find((p) => p.userId === why.userId);
  return person ? { person, why } : null;
}

/** One member's suggestion. Returns whether an email went. */
async function sendSuggestionFor(candidate: Candidate, now: Date): Promise<boolean> {
  const member = await loadGateMember(candidate.user_id, now);
  if (!digestRecipient(member)) {
    await skipToday(candidate.user_id, candidate.local_day);
    return false;
  }
  const prefs = prefsFromStored(member.notification_prefs);
  if (!prefs.person_suggestions) {
    await skipToday(member.id, candidate.local_day);
    return false;
  }
  const onlineNow = prefs.email_away_only ? (await presenceState(member.id)) === 'online' : false;
  const decision = decideSuggestionSend({
    awayOnly: prefs.email_away_only, onlineNow, sentToday: await emailsToday(member.id, candidate.local_day), dailyMax: prefs.email_max_per_day,
  });
  if (decision === 'later') return false;
  if (decision === 'skip') {
    await skipToday(member.id, candidate.local_day);
    return false;
  }
  const deliveryId = await claimSuggestionDay(member.id, candidate.local_day);
  if (!deliveryId) return false;
  let found: Awaited<ReturnType<typeof personWithReason>>;
  try {
    found = await personWithReason(member.id);
  } catch (err) {
    await settle(deliveryId, 'failed');
    throw err;
  }
  if (!found) {
    await settle(deliveryId, 'skipped');
    return false;
  }
  const { person, why } = found;
  let sent = false;
  try {
    const data = suggestionEmailData(greetingName(member), person, why, {
      clientUrl: config.clientUrl, settingsUrl: `${config.clientUrl}/settings`, unsubscribeUrl: suggestionUnsubscribeUrlFor(member.id),
    });
    sent = (await emailService.sendPersonSuggestionEmail(member.email, data)).sent;
  } catch (err) {
    logger.warn({ err, userId: member.id }, 'person suggestion email failed to send (not retried)');
  }
  if (sent) {
    await query(
      `INSERT INTO person_suggestion_emails (user_id, suggested_user_id, delivery_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, suggested_user_id) DO NOTHING`,
      [member.id, person.userId, deliveryId],
    );
  }
  await settle(deliveryId, sent ? 'sent' : 'failed');
  return sent;
}

export async function processPersonSuggestions(now: Date = new Date()): Promise<number> {
  if (config.notificationEmailGate === 'off') return 0;
  if (!canFindReasons() || !(await digestSwitchOn(SUGGESTION_EMAIL_TYPE))) return 0;
  let sent = 0;
  await emailService.asBulkEmail(async () => {
    for (const candidate of await suggestionCandidates(now)) {
      // The day's room for emails nobody asked for is used up (email.service.ts): the member is not claimed, and whoever
      // has waited longest goes first next time.
      if (!emailService.roomForNewsEmails()) break;
      try {
        // A reserved test address is claimed and skipped, so the run never picks it again today.
        if (isReservedTestAddress(candidate.email)) {
          await skipToday(candidate.user_id, candidate.local_day);
          continue;
        }
        if (await sendSuggestionFor(candidate, now)) sent += 1;
      } catch (err) {
        logger.warn({ err, userId: candidate.user_id }, 'person suggestion failed for a member (non-fatal)');
      }
    }
  });
  return sent;
}

// ── The admin's sample ──────────────────────────────────────────────────────────────────────────────────────

/** An example person for an admin there is no reason to introduce anyone to: invented, and marked as such. */
const EXAMPLE_PERSON: SuggestionCandidate = {
  userId: 'example', displayName: 'Anna Example', avatarUrl: null, professionalRole: 'Author', company: 'Sample Press',
  saved: false, pokeStatus: null,
};
const EXAMPLE_WHY: Pick<PersonReason, 'reason' | 'theirWords'> = {
  reason: 'Sample: you want help finding a publisher for your first book. Anna worked ten years as an editor.',
  theirWords: 'ten years as an editor at a small publishing house',
};

/**
 * One sample to the admin's own address, built from their own For You (or an example when nobody there has a reason), whatever
 * the switches say. Nothing is recorded, so the sample's person can still be suggested to them for real.
 */
export async function sendPersonSuggestionSample(adminId: string, now: Date = new Date()): Promise<{ sent: boolean; to: string; example: boolean }> {
  const member = await loadGateMember(adminId, now);
  if (!member?.email) return { sent: false, to: '', example: false };
  const found = canFindReasons() ? await personWithReason(member.id) : null;
  const data = suggestionEmailData(greetingName(member), found?.person ?? EXAMPLE_PERSON, found?.why ?? EXAMPLE_WHY, {
    clientUrl: config.clientUrl, settingsUrl: `${config.clientUrl}/settings`, unsubscribeUrl: suggestionUnsubscribeUrlFor(member.id),
  });
  const result = await emailService.sendPersonSuggestionEmail(member.email, data);
  return { sent: result.sent, to: member.email, example: found === null };
}
