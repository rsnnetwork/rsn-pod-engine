// ─── Prepared profiles: a possible future member, as staff know them (21 Dec 2026) ───────────────────────────────
//
// Not an account. Nothing outside this folder reads prepared_profiles, so no member list, search, match or count can
// show one (staff-people-boundaries.test.ts holds that). Staff write them; the person reviews theirs in my-review.

import type { PoolClient } from 'pg';
import {
  ErrorCodes, samePersonValue, type PersonField, type PossibleDuplicate, type PreparedProfile, type PreparedProfileDetail,
} from '@rsn/shared';
import { query, transaction } from '../../db';
import { ConflictError, NotFoundError, ValidationError } from '../../middleware/errors';
import { readHistory, writeHistory } from './history';
import { tellOwnersOf, tellStaff } from './tell';

/** What staff send, already cleaned by the route (cleanPersonValue). */
export interface PreparedInput {
  displayName: string;
  email: string | null;
  linkedinUrl: string | null;
  company: string | null;
  jobTitle: string | null;
  location: string | null;
  experience: string | null;
  meet: string | null;
  offer: string | null;
  conditions: string | null;
  source: string;
  ownerId: string | null;
  nextAction: string | null;
  reviewOn: string | null;
  staffNote: string | null;
}

const COLUMN: Record<keyof PreparedInput, string> = {
  displayName: 'display_name', email: 'email', linkedinUrl: 'linkedin_url', company: 'company', jobTitle: 'job_title',
  location: 'location', experience: 'experience', meet: 'possible_reasons', offer: 'possible_offers',
  conditions: 'meeting_conditions', source: 'source', ownerId: 'owner_id', nextAction: 'next_action', reviewOn: 'review_on',
  staffNote: 'staff_note',
};
const KEYS = Object.keys(COLUMN) as Array<keyof PreparedInput>;

/** The prepared fields a person is offered on their own profile, in the order they are shown. */
export const OFFERED_FIELDS = [
  'displayName', 'jobTitle', 'company', 'location', 'linkedinUrl', 'experience', 'meet', 'offer', 'conditions',
] as const satisfies readonly (PersonField & keyof PreparedInput)[];

const SELECT = `
  SELECT p.id, p.status, p.version, p.display_name AS "displayName", p.email, p.linkedin_url AS "linkedinUrl", p.company,
         p.job_title AS "jobTitle", p.location, p.experience, p.possible_reasons AS meet, p.possible_offers AS offer,
         p.meeting_conditions AS conditions, p.source, p.owner_id AS "ownerId", o.display_name AS "ownerName",
         p.next_action AS "nextAction", to_char(p.review_on, 'YYYY-MM-DD') AS "reviewOn", p.staff_note AS "staffNote",
         p.claimed_by_user_id AS "claimedByUserId", p.claimed_at AS "claimedAt", p.created_at AS "createdAt", p.updated_at AS "updatedAt"
    FROM prepared_profiles p LEFT JOIN users o ON o.id = p.owner_id`;

type Row = Omit<PreparedProfile, 'claimedAt' | 'createdAt' | 'updatedAt'> & { claimedAt: Date | null; createdAt: Date; updatedAt: Date };
const toProfile = (r: Row): PreparedProfile => ({
  ...r, claimedAt: r.claimedAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

const gone = () => new NotFoundError('PreparedProfile', undefined, "We couldn't find that prepared profile.");
const staleSave = () => new ConflictError(
  ErrorCodes.PROFILE_CHANGED_SINCE_SEEN, 'This profile changed while you had it open. Open it again to see it as it is now.');

export async function getPrepared(id: string): Promise<PreparedProfile> {
  const r = await query<Row>(`${SELECT} WHERE p.id = $1`, [id]);
  if (!r.rows[0]) throw gone();
  return toProfile(r.rows[0]);
}

export async function getPreparedDetail(id: string): Promise<PreparedProfileDetail> {
  const profile = await getPrepared(id);
  const [duplicates, history] = await Promise.all([
    profile.status === 'prepared' ? findDuplicates(profile, id) : Promise.resolve([]),
    readHistory({ preparedIds: [id] }),
  ]);
  return { profile, duplicates, history };
}

const DUPLICATES_MAX = 10;
const slugSql = (column: string) => `lower(substring(${column} from '/[iI][nN]/([^/?#]+)'))`;
const nameSql = (value: string) => `lower(regexp_replace(trim(${value}), '\\s+', ' ', 'g'))`;

/** The name in a LinkedIn address exactly as it is stored (percent-encoded), so it compares with what slugSql reads. */
const slugOf = (url: string | null): string | null => /\/in\/([^/?#]+)/i.exec(url ?? '')?.[1].toLowerCase() ?? null;

/**
 * Who this may already be: the same email or LinkedIn first (they identify a person), then the same name (which only
 * suggests it). Members of every status, since a closed account is still that person's, and prepared profiles in use.
 */
export async function findDuplicates(
  who: { displayName: string; email: string | null; linkedinUrl: string | null }, exceptPreparedId?: string,
): Promise<PossibleDuplicate[]> {
  const r = await query<PossibleDuplicate>(
    `WITH people AS (
       SELECT 'member' AS kind, u.id, u.display_name AS name, u.email, u.company, u.job_title AS "jobTitle",
              lower(u.email) AS e, ${slugSql('u.linkedin_url')} AS slug, ${nameSql('u.display_name')} AS n
         FROM users u
       UNION ALL
       SELECT 'prepared', p.id, p.display_name, p.email, p.company, p.job_title, p.email, p.linkedin_slug, ${nameSql('p.display_name')}
         FROM prepared_profiles p WHERE p.status = 'prepared' AND p.id IS DISTINCT FROM $4::uuid
     ), found AS (
       SELECT kind, id, name, email, company, "jobTitle",
              CASE WHEN e = $1::text THEN 'email' WHEN slug = $2::text THEN 'linkedin' WHEN n = ${nameSql('$3::text')} THEN 'name' END AS match
         FROM people
     )
     SELECT * FROM found WHERE match IS NOT NULL
      ORDER BY CASE match WHEN 'email' THEN 0 WHEN 'linkedin' THEN 1 ELSE 2 END, name LIMIT ${DUPLICATES_MAX}`,
    [who.email, slugOf(who.linkedinUrl), who.displayName, exceptPreparedId ?? null],
  );
  return r.rows;
}

/** Staff see who it may already be before it is saved; saving anyway is their choice, said in the request. */
async function refusePossibleDuplicates(input: PreparedInput, exceptId?: string): Promise<void> {
  const duplicates = await findDuplicates(input, exceptId);
  if (duplicates.length === 0) return;
  throw new ConflictError(ErrorCodes.POSSIBLE_DUPLICATE, 'This may be someone who is already here.', { duplicates });
}

/** The name of the staff member who owns a follow-up, refusing anyone who is not on the staff. */
export async function staffOwnerName(client: PoolClient, ownerId: string | null): Promise<string | null> {
  if (!ownerId) return null;
  const r = await client.query<{ name: string }>(
    `SELECT display_name AS name FROM users WHERE id = $1 AND role IN ('admin', 'super_admin') AND status = 'active'`, [ownerId]);
  if (!r.rows[0]) throw new ValidationError('Choose someone on the staff.', { ownerId: ['Choose someone on the staff.'] });
  return r.rows[0].name;
}

export async function createPrepared(actorId: string, input: PreparedInput, confirmDuplicates: boolean): Promise<PreparedProfile> {
  if (!confirmDuplicates) await refusePossibleDuplicates(input);
  const id = await transaction(async (client) => {
    await staffOwnerName(client, input.ownerId);
    const columns = [...KEYS.map((k) => COLUMN[k]), 'linkedin_slug', 'created_by'];
    const values = [...KEYS.map((k) => input[k]), slugOf(input.linkedinUrl), actorId];
    const r = await client.query<{ id: string }>(
      `INSERT INTO prepared_profiles (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values);
    await writeHistory(client, [{
      preparedProfileId: r.rows[0].id, actorId, actorKind: 'staff', action: 'prepared.created', newValue: input.displayName, source: input.source,
    }]);
    return r.rows[0].id;
  });
  await Promise.all([tellStaff(), tellOwnersOf([input.email])]);
  return getPrepared(id);
}

/** Save an edit made against `version`. When anyone saved it since, or the person claimed it, nothing is written. */
export async function updatePrepared(
  actorId: string, id: string, version: number, input: PreparedInput, reason: string | null, confirmDuplicates: boolean,
): Promise<PreparedProfile> {
  const before = await getPrepared(id);
  if (before.status !== 'prepared' || before.version !== version) throw staleSave();
  const identityMoved = !samePersonValue(before.email, input.email) || !samePersonValue(before.linkedinUrl, input.linkedinUrl)
    || !samePersonValue(before.displayName, input.displayName);
  if (identityMoved && !confirmDuplicates) await refusePossibleDuplicates(input, id);

  const changed = KEYS.filter((k) => !samePersonValue(before[k], input[k]));
  if (changed.length === 0) return before;
  await transaction(async (client) => {
    const ownerName = await staffOwnerName(client, input.ownerId);
    const params = [id, version, ...KEYS.map((k) => input[k]), slugOf(input.linkedinUrl)];
    const sets = KEYS.map((k, i) => `${COLUMN[k]} = $${i + 3}`);
    const r = await client.query(
      `UPDATE prepared_profiles SET ${sets.join(', ')}, linkedin_slug = $${params.length}, version = version + 1, updated_at = NOW()
        WHERE id = $1 AND version = $2 AND status = 'prepared'`, params);
    if (r.rowCount === 0) throw staleSave();
    await writeHistory(client, changed.map((k) => ({
      preparedProfileId: id, actorId, actorKind: 'staff' as const, action: 'prepared.edited', field: k,
      previousValue: k === 'ownerId' ? before.ownerName : before[k], newValue: k === 'ownerId' ? ownerName : input[k], source: input.source, reason,
    })));
  });
  await Promise.all([tellStaff(), tellOwnersOf([before.email, input.email])]);
  return getPrepared(id);
}

/** Put a prepared profile away (it stops waiting for the person), or bring an archived one back. */
export async function setPreparedArchived(actorId: string, id: string, archived: boolean, reason: string | null): Promise<PreparedProfile> {
  const before = await getPrepared(id);
  const [from, to] = archived ? ['prepared', 'archived'] : ['archived', 'prepared'];
  await transaction(async (client) => {
    const r = await client.query(
      `UPDATE prepared_profiles SET status = $2, version = version + 1, updated_at = NOW() WHERE id = $1 AND status = $3`, [id, to, from]);
    if (r.rowCount === 0) throw staleSave();
    await writeHistory(client, [{
      preparedProfileId: id, actorId, actorKind: 'staff', action: archived ? 'prepared.archived' : 'prepared.restored', reason,
    }]);
  });
  await Promise.all([tellStaff(), tellOwnersOf([before.email])]);
  return getPrepared(id);
}
