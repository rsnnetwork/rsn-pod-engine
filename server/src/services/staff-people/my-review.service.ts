// ─── The member's own side: a profile prepared for them, and what staff changed or suggested (21 Dec 2026) ───────
//
// A prepared profile is offered to one person only: the signed-in member whose VERIFIED email is the one on it, and
// only when it is the one record that could be theirs. When two compete (the same email, or the same LinkedIn, on
// another prepared profile) nothing is offered and nothing is said: they carry on as they are, and staff see both marked
// as duplicates. Every answer here is built field by field, so a staff note, owner or next action has no way out.

import {
  ErrorCodes, samePersonValue, type MyPreparedProfile, type MyProfileChange, type PersonField,
} from '@rsn/shared';
import { query, transaction } from '../../db';
import { ConflictError, NotFoundError } from '../../middleware/errors';
import { fanoutUserEntity } from '../../realtime/fanout';
import { writeHistory } from './history';
import { changedSinceSeen, conflictsOf, isFact, readMemberValues, writeFacts, writeIntentions, type FieldWrite } from './member-values';
import { OFFERED_FIELDS } from './prepared.service';
import { tellProfileChanged, tellStaff } from './tell';

type Offered = Record<(typeof OFFERED_FIELDS)[number], string | null> & { id: string; version: number; source: string };

/** The one prepared profile that is safely this member's, or null. */
async function preparedFor(userId: string): Promise<Offered | null> {
  const r = await query<Offered>(
    `WITH mine AS (
       SELECT p.* FROM prepared_profiles p JOIN users u ON lower(u.email) = p.email
        WHERE u.id = $1 AND u.email_verified = TRUE AND u.status = 'active' AND p.status = 'prepared'
     )
     SELECT m.id, m.version, m.source, m.display_name AS "displayName", m.job_title AS "jobTitle", m.company, m.location,
            m.linkedin_url AS "linkedinUrl", m.experience, m.possible_reasons AS meet, m.possible_offers AS offer, m.meeting_conditions AS conditions
       FROM mine m
      WHERE NOT EXISTS (
        SELECT 1 FROM prepared_profiles o
         WHERE o.status = 'prepared' AND o.id <> m.id AND (o.email = m.email OR o.linkedin_slug = m.linkedin_slug))`,
    [userId],
  );
  return r.rows.length === 1 ? r.rows[0] : null;
}

export async function getMyPreparedProfile(userId: string): Promise<MyPreparedProfile | null> {
  const p = await preparedFor(userId);
  if (!p) return null;
  const now = await readMemberValues(userId);
  const fields = OFFERED_FIELDS.flatMap((field) => {
    const suggested = p[field];
    return suggested && !samePersonValue(suggested, now[field]) ? [{ field, suggested, current: now[field] }] : [];
  });
  return { id: p.id, version: p.version, source: p.source, fields };
}

const nothingWaiting = () => new NotFoundError('PreparedProfile', undefined, 'This is no longer waiting for you.');

/**
 * Keep the fields the member chose, in their own final words. Fields left out change nothing. Their wants are written
 * first: a second press or a retry finds them already saved and carries on, and the profile is claimed exactly once.
 */
export async function acceptMyPreparedProfile(userId: string, body: { id: string; version: number; fields: FieldWrite[] }): Promise<void> {
  const p = await preparedFor(userId);
  if (!p || p.id !== body.id) throw nothingWaiting();
  if (p.version !== body.version) {
    throw new ConflictError(ErrorCodes.PROFILE_CHANGED_SINCE_SEEN, 'This was updated since you opened it. Look again before you save.');
  }
  const conflicts = conflictsOf(await readMemberValues(userId), body.fields);
  if (conflicts.length) throw changedSinceSeen(conflicts);

  const wants = await writeIntentions(userId, body.fields.filter((f) => !isFact(f.field)));
  await transaction(async (client) => {
    const claimed = await client.query(
      `UPDATE prepared_profiles SET status = 'claimed', claimed_by_user_id = $2, claimed_at = NOW(), version = version + 1, updated_at = NOW()
        WHERE id = $1 AND status = 'prepared' AND version = $3`, [p.id, userId, p.version]);
    if (claimed.rowCount === 0) throw nothingWaiting();
    const facts = await writeFacts(client, userId, body.fields.filter((f) => isFact(f.field)));
    await writeHistory(client, [
      { userId, preparedProfileId: p.id, actorId: userId, actorKind: 'member', action: 'prepared.claimed', source: p.source },
      ...[...facts, ...wants].map((w) => ({
        userId, preparedProfileId: p.id, actorId: userId, actorKind: 'member' as const, action: 'prepared.field_kept',
        field: w.field, previousValue: w.previous, newValue: w.next, source: p.source,
      })),
    ]);
  });
  await tellProfileChanged(userId);
}

export async function discardMyPreparedProfile(userId: string, id: string): Promise<void> {
  const p = await preparedFor(userId);
  if (!p || p.id !== id) throw nothingWaiting();
  await transaction(async (client) => {
    const r = await client.query(
      `UPDATE prepared_profiles SET status = 'discarded', claimed_by_user_id = $2, claimed_at = NOW(), version = version + 1, updated_at = NOW()
        WHERE id = $1 AND status = 'prepared'`, [p.id, userId]);
    if (r.rowCount === 0) throw nothingWaiting();
    await writeHistory(client, [{ userId, preparedProfileId: p.id, actorId: userId, actorKind: 'member', action: 'prepared.discarded' }]);
  });
  await Promise.all([fanoutUserEntity(userId), tellStaff()]);
}

// ─── Corrections and suggestions ──────────────────────────────────────────────

interface ChangeRow {
  id: string;
  kind: 'correction' | 'suggestion';
  field: PersonField;
  previousValue: string | null;
  newValue: string | null;
  source: string;
  reason: string;
  createdAt: Date;
}
const CHANGE_COLUMNS = `id, kind, field, previous_value AS "previousValue", new_value AS "newValue", source, reason, created_at AS "createdAt"`;
/** A correction is offered back for this long; the history keeps it for good. */
const CORRECTION_SHOWN_DAYS = 30;

/** What still waits for the member: open suggestions, and corrections still standing that they have not answered. */
export async function listMyProfileChanges(userId: string): Promise<MyProfileChange[]> {
  const r = await query<ChangeRow>(
    `SELECT ${CHANGE_COLUMNS} FROM member_profile_changes
      WHERE user_id = $1 AND (status = 'open' OR (status = 'applied' AND created_at > NOW() - INTERVAL '${CORRECTION_SHOWN_DAYS} days'))
      ORDER BY created_at DESC LIMIT 50`, [userId]);
  if (r.rows.length === 0) return [];
  const now = await readMemberValues(userId);
  return r.rows
    // Changed since by the member, or corrected again: that correction no longer stands, so there is nothing to undo.
    .filter((c) => c.kind === 'suggestion' || samePersonValue(now[c.field], c.newValue))
    .map((c) => ({ ...c, current: now[c.field], createdAt: c.createdAt.toISOString() }));
}

async function myChange(userId: string, id: string, status: 'open' | 'applied'): Promise<ChangeRow> {
  const r = await query<ChangeRow>(
    `SELECT ${CHANGE_COLUMNS} FROM member_profile_changes WHERE id = $1 AND user_id = $2 AND status = $3`, [id, userId, status]);
  if (!r.rows[0]) throw nothingWaiting();
  return r.rows[0];
}

/** Put a corrected fact back to what it was. Refused, showing both, if the member has changed it since. */
export async function undoCorrection(userId: string, id: string): Promise<void> {
  const c = await myChange(userId, id, 'applied');
  await transaction(async (client) => {
    const r = await client.query(`UPDATE member_profile_changes SET status = 'undone', decided_at = NOW() WHERE id = $1 AND status = 'applied'`, [id]);
    if (r.rowCount === 0) throw nothingWaiting();
    await writeFacts(client, userId, [{ field: c.field, seen: c.newValue, value: c.previousValue }]);
    await writeHistory(client, [{
      userId, actorId: userId, actorKind: 'member', action: 'correction.undone', field: c.field, previousValue: c.newValue, newValue: c.previousValue,
    }]);
  });
  await tellProfileChanged(userId);
}

/** "That's right": the correction stays and stops being shown. */
export async function keepCorrection(userId: string, id: string): Promise<void> {
  await decide(userId, await myChange(userId, id, 'applied'), 'kept', 'correction.kept');
}

export async function declineSuggestion(userId: string, id: string): Promise<void> {
  await decide(userId, await myChange(userId, id, 'open'), 'declined', 'suggestion.declined');
}

async function decide(userId: string, c: ChangeRow, status: 'kept' | 'declined', action: string): Promise<void> {
  await transaction(async (client) => {
    const r = await client.query(
      `UPDATE member_profile_changes SET status = $2, decided_at = NOW() WHERE id = $1 AND status IN ('open', 'applied')`, [c.id, status]);
    if (r.rowCount === 0) throw nothingWaiting();
    await writeHistory(client, [{ userId, actorId: userId, actorKind: 'member', action, field: c.field, newValue: c.newValue }]);
  });
  await Promise.all([fanoutUserEntity(userId), tellStaff()]);
}

/** Which field a waiting suggestion is about, so the route can hold the member's words to that field's rule. */
export async function suggestionField(userId: string, id: string): Promise<PersonField> {
  return (await myChange(userId, id, 'open')).field;
}

/** The member takes a suggestion, as it was or in their own words. Only now does what they want change. */
export async function acceptSuggestion(userId: string, id: string, seen: string | null, value: string): Promise<void> {
  const c = await myChange(userId, id, 'open');
  const written = await writeIntentions(userId, [{ field: c.field, seen, value }]);
  await transaction(async (client) => {
    const r = await client.query(
      `UPDATE member_profile_changes SET status = 'accepted', final_value = $2, decided_at = NOW() WHERE id = $1 AND status = 'open'`, [id, value]);
    if (r.rowCount === 0) throw nothingWaiting();
    await writeHistory(client, [{
      userId, actorId: userId, actorKind: 'member', action: 'suggestion.accepted', field: c.field,
      previousValue: written[0]?.previous ?? seen, newValue: value, source: c.source,
    }]);
  });
  await tellProfileChanged(userId);
}
