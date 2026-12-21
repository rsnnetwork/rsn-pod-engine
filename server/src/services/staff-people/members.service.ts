// ─── The People workspace: everyone staff follow, and what staff may do to a member (21 Dec 2026) ────────────────
//
// Staff correct a fact at once, saying where it came from and why; the member's bell rings and they can undo it. Staff
// suggest anything about what the member wants, offers or is open to; it changes nothing until the member accepts it.

import {
  ErrorCodes, PERSON_FIELDS, samePersonValue, type PersonCare, type PersonIntentionField, type StaffMemberDetail, type StaffOption,
  type StaffPeopleList, type StaffPeopleView, type StaffPersonRow, type StaffProfileChange,
} from '@rsn/shared';
import { query, transaction } from '../../db';
import { ConflictError, NotFoundError, ValidationError } from '../../middleware/errors';
import { fanoutUserEntity } from '../../realtime/fanout';
import { readHistory, writeHistory } from './history';
import { readMemberValues, writeFacts, type FieldWrite } from './member-values';
import { staffOwnerName } from './prepared.service';
import { ringMember, tellProfileChanged, tellStaff } from './tell';

export const PEOPLE_PAGE_SIZE = 25;

/** Members in use and every prepared profile, as one list. An event guest is not a member yet, so is not in it. */
const PEOPLE = `
  SELECT 'member' AS kind, u.id, u.display_name AS name, u.email, u.company, u.job_title AS "jobTitle", u.location,
         CASE WHEN u.avatar_url LIKE 'data:%' THEN NULL ELSE u.avatar_url END AS "avatarUrl",
         NULL::text AS status, c.owner_id, c.next_action AS "nextAction", c.review_on,
         (u.who_i_want_to_meet IS NOT NULL OR u.meet_other IS NOT NULL OR cardinality(COALESCE(u.looking_to_meet, '{}')) > 0
           OR EXISTS (SELECT 1 FROM matching_agents a WHERE a.user_id = u.id AND a.status = 'active')) AS "hasReason",
         FALSE AS duplicate,
         (SELECT COUNT(*)::int FROM member_profile_changes m WHERE m.user_id = u.id AND m.status = 'open') AS "openSuggestions",
         GREATEST(u.created_at, c.updated_at) AS moved_at
    FROM users u LEFT JOIN person_care c ON c.user_id = u.id
   WHERE u.status = 'active' AND u.account_kind = 'member'
  UNION ALL
  SELECT 'prepared', p.id, p.display_name, p.email, p.company, p.job_title, p.location, NULL, p.status, p.owner_id, p.next_action, p.review_on,
         p.possible_reasons IS NOT NULL,
         p.status = 'prepared' AND EXISTS (
           SELECT 1 FROM prepared_profiles o WHERE o.status = 'prepared' AND o.id <> p.id AND (o.email = p.email OR o.linkedin_slug = p.linkedin_slug)),
         0, p.updated_at
    FROM prepared_profiles p`;

const IN_USE = `(status IS NULL OR status = 'prepared')`;
/** Each list's condition; $1 is the staff member asking. */
const VIEW: Record<StaffPeopleView, string> = {
  all: IN_USE,
  prepared: `status = 'prepared'`,
  missing_reason: `${IN_USE} AND NOT "hasReason"`,
  review: `${IN_USE} AND review_on <= CURRENT_DATE`,
  mine: `${IN_USE} AND owner_id = $1::uuid`,
  duplicates: 'duplicate',
  closed: `status IN ('claimed', 'discarded', 'archived')`,
};
export const PEOPLE_VIEWS = Object.keys(VIEW) as StaffPeopleView[];
const SEARCHED = `($2::text IS NULL OR name ILIKE $2 OR email ILIKE $2 OR company ILIKE $2 OR "jobTitle" ILIKE $2)`;

export async function listPeople(actorId: string, opts: { view: StaffPeopleView; search?: string; page: number }): Promise<StaffPeopleList> {
  const term = (opts.search ?? '').trim();
  const like = term ? `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const [rows, counts] = await Promise.all([
    query<StaffPersonRow>(
      `WITH people AS (${PEOPLE})
       SELECT p.kind, p.id, p.name, p.email, p.company, p."jobTitle", p.location, p."avatarUrl", p.status, o.display_name AS "ownerName",
              p."nextAction", to_char(p.review_on, 'YYYY-MM-DD') AS "reviewOn", COALESCE(p.review_on <= CURRENT_DATE, FALSE) AS "reviewDue",
              p."hasReason", p.duplicate, p."openSuggestions"
         FROM (SELECT * FROM people WHERE $1::uuid IS NOT NULL AND ${VIEW[opts.view]} AND ${SEARCHED}) p
         LEFT JOIN users o ON o.id = p.owner_id
        ORDER BY (p.status IS NULL), p.moved_at DESC, p.id LIMIT $3 OFFSET $4`,
      [actorId, like, PEOPLE_PAGE_SIZE, (opts.page - 1) * PEOPLE_PAGE_SIZE]),
    query<Record<StaffPeopleView, number>>(
      `WITH people AS (${PEOPLE})
       SELECT ${PEOPLE_VIEWS.map((v) => `(COUNT(*) FILTER (WHERE ${VIEW[v]}))::int AS "${v}"`).join(', ')}
         FROM people WHERE ${SEARCHED}`, [actorId, like]),
  ]);
  return { people: rows.rows, total: counts.rows[0][opts.view], page: opts.page, pageSize: PEOPLE_PAGE_SIZE, counts: counts.rows[0] };
}

/** Who can own a person's follow-up. */
export async function listStaff(): Promise<StaffOption[]> {
  const r = await query<StaffOption>(
    `SELECT id, COALESCE(NULLIF(trim(display_name), ''), email) AS name FROM users
      WHERE role IN ('admin', 'super_admin') AND status = 'active' ORDER BY 2 LIMIT 200`);
  return r.rows;
}

const NO_CARE: PersonCare = { ownerId: null, ownerName: null, nextAction: null, reviewOn: null, staffNote: null, version: 0 };

export async function getMemberDetail(userId: string): Promise<StaffMemberDetail> {
  const who = await query<{ id: string; email: string; avatarUrl: string | null; onboarded: boolean }>(
    `SELECT id, email, CASE WHEN avatar_url LIKE 'data:%' THEN NULL ELSE avatar_url END AS "avatarUrl", onboarding_status = 'completed' AS onboarded
       FROM users WHERE id = $1 AND status = 'active' AND account_kind = 'member'`, [userId]);
  if (!who.rows[0]) throw new NotFoundError('User', userId);
  const [values, care, changes, prepared] = await Promise.all([
    readMemberValues(userId),
    query<PersonCare>(
      `SELECT c.owner_id AS "ownerId", o.display_name AS "ownerName", c.next_action AS "nextAction", to_char(c.review_on, 'YYYY-MM-DD') AS "reviewOn",
              c.staff_note AS "staffNote", c.version FROM person_care c LEFT JOIN users o ON o.id = c.owner_id WHERE c.user_id = $1`, [userId]),
    query<Omit<StaffProfileChange, 'createdAt' | 'decidedAt'> & { createdAt: Date; decidedAt: Date | null }>(
      `SELECT m.id, m.kind, m.field, m.previous_value AS "previousValue", m.new_value AS "newValue", m.final_value AS "finalValue", m.source, m.reason,
              m.status, a.display_name AS "actorName", m.created_at AS "createdAt", m.decided_at AS "decidedAt"
         FROM member_profile_changes m LEFT JOIN users a ON a.id = m.actor_id WHERE m.user_id = $1 ORDER BY m.created_at DESC LIMIT 100`, [userId]),
    query<StaffMemberDetail['prepared'][number]>(
      `SELECT id, display_name AS "displayName", status FROM prepared_profiles
        WHERE claimed_by_user_id = $1 OR (status = 'prepared' AND email = lower($2)) ORDER BY updated_at DESC LIMIT 20`, [userId, who.rows[0].email]),
  ]);
  // The prepared rows of a claim carry both ids, so the member's own history already has them; the earlier ones do not.
  const answered = prepared.rows.filter((p) => p.status !== 'prepared').map((p) => p.id);
  return {
    ...who.rows[0],
    values,
    care: care.rows[0] ?? NO_CARE,
    changes: changes.rows.map((c) => ({ ...c, createdAt: c.createdAt.toISOString(), decidedAt: c.decidedAt?.toISOString() ?? null })),
    prepared: prepared.rows,
    history: await readHistory({ userId, preparedIds: answered }),
  };
}

async function requireMember(userId: string): Promise<void> {
  const r = await query(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND account_kind = 'member'`, [userId]);
  if (r.rows.length === 0) throw new NotFoundError('User', userId);
}

const inShort = (v: string | null) => (v ? (v.length > 60 ? `${v.slice(0, 57)}...` : v) : 'blank');

/** Correct facts now. Refused whole, showing both values, when any of them changed since staff opened the member. */
export async function correctFacts(
  actorId: string, userId: string, changes: FieldWrite[], source: string, reason: string,
): Promise<StaffMemberDetail> {
  await requireMember(userId);
  const applied = await transaction(async (client) => {
    const written = await writeFacts(client, userId, changes);
    for (const w of written) {
      await client.query(
        `INSERT INTO member_profile_changes (user_id, kind, field, previous_value, new_value, source, reason, status, actor_id)
         VALUES ($1, 'correction', $2, $3, $4, $5, $6, 'applied', $7)`, [userId, w.field, w.previous, w.next, source, reason, actorId]);
    }
    await writeHistory(client, written.map((w) => ({
      userId, actorId, actorKind: 'staff' as const, action: 'member.corrected', field: w.field, previousValue: w.previous, newValue: w.next, source, reason,
    })));
    return written;
  });
  if (applied.length) {
    const first = applied[0];
    await ringMember(
      userId,
      'The REASON team corrected your profile',
      applied.length === 1
        ? `${PERSON_FIELDS[first.field].yourLabel} changed from ${inShort(first.previous)} to ${inShort(first.next)}. You can undo it.`
        : `${applied.length} details changed. You can look at each one and undo it.`,
    );
    await tellProfileChanged(userId);
  }
  return getMemberDetail(userId);
}

/** Suggest what the member might want. A newer suggestion for the same thing takes the older one's place. */
export async function suggest(
  actorId: string, userId: string, field: PersonIntentionField, value: string, source: string, reason: string,
): Promise<StaffMemberDetail> {
  await requireMember(userId);
  const now = await readMemberValues(userId);
  if (samePersonValue(now[field], value)) throw new ValidationError('That is what they already say.', { value: ['That is what they already say.'] });
  await transaction(async (client) => {
    // One at a time for a member, so two staff suggesting at once leave one open suggestion, not an error.
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await client.query(
      `UPDATE member_profile_changes SET status = 'withdrawn', decided_at = NOW()
        WHERE user_id = $1 AND field = $2 AND kind = 'suggestion' AND status = 'open'`, [userId, field]);
    await client.query(
      `INSERT INTO member_profile_changes (user_id, kind, field, previous_value, new_value, source, reason, status, actor_id)
       VALUES ($1, 'suggestion', $2, $3, $4, $5, $6, 'open', $7)`, [userId, field, now[field], value, source, reason, actorId]);
    await writeHistory(client, [{
      userId, actorId, actorKind: 'staff', action: 'suggestion.made', field, previousValue: now[field], newValue: value, source, reason,
    }]);
  });
  await ringMember(userId, 'A suggestion from the REASON team', `${PERSON_FIELDS[field].yourLabel}: nothing changes unless you say yes.`);
  await Promise.all([fanoutUserEntity(userId), tellStaff()]);
  return getMemberDetail(userId);
}

export async function withdrawSuggestion(actorId: string, userId: string, changeId: string): Promise<StaffMemberDetail> {
  await transaction(async (client) => {
    const r = await client.query<{ field: string; new_value: string | null }>(
      `UPDATE member_profile_changes SET status = 'withdrawn', decided_at = NOW()
        WHERE id = $1 AND user_id = $2 AND kind = 'suggestion' AND status = 'open' RETURNING field, new_value`, [changeId, userId]);
    if (!r.rows[0]) throw new NotFoundError('Suggestion', undefined, 'They have already answered this, or it was taken back.');
    await writeHistory(client, [{
      userId, actorId, actorKind: 'staff', action: 'suggestion.withdrawn', field: r.rows[0].field, newValue: r.rows[0].new_value,
    }]);
  });
  await Promise.all([fanoutUserEntity(userId), tellStaff()]);
  return getMemberDetail(userId);
}

export interface CareInput { ownerId: string | null; nextAction: string | null; reviewOn: string | null; staffNote: string | null }
const CARE_KEYS = ['ownerId', 'nextAction', 'reviewOn', 'staffNote'] as const satisfies readonly (keyof CareInput)[];

/** Staff's own follow-up on a member. The member is never told and never shown it. */
export async function saveCare(actorId: string, userId: string, version: number, input: CareInput): Promise<StaffMemberDetail> {
  const before = (await getMemberDetail(userId)).care;
  const changed = CARE_KEYS.filter((k) => !samePersonValue(before[k], input[k]));
  if (changed.length === 0) return getMemberDetail(userId);
  await transaction(async (client) => {
    const ownerName = await staffOwnerName(client, input.ownerId);
    const r = await client.query(
      `INSERT INTO person_care (user_id, owner_id, next_action, review_on, staff_note) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE
         SET owner_id = $2, next_action = $3, review_on = $4, staff_note = $5, version = person_care.version + 1, updated_at = NOW()
       WHERE person_care.version = $6`,
      [userId, input.ownerId, input.nextAction, input.reviewOn, input.staffNote, version]);
    if (r.rowCount === 0) {
      throw new ConflictError(
        ErrorCodes.PROFILE_CHANGED_SINCE_SEEN, 'Someone else saved this follow-up while you had it open. Open it again to see it as it is now.');
    }
    await writeHistory(client, changed.map((k) => ({
      userId, actorId, actorKind: 'staff' as const, action: 'follow_up.changed', field: k,
      previousValue: k === 'ownerId' ? before.ownerName : before[k], newValue: k === 'ownerId' ? ownerName : input[k],
    })));
  });
  await tellStaff();
  return getMemberDetail(userId);
}
