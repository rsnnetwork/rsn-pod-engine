// ─── A member's facts and intentions, read and written one field at a time (21 Dec 2026) ─────────────────────────
//
// The only place this workspace writes a member's row. Every write says what the writer last saw: when the stored value
// is no longer that, nothing is written and the refusal carries both values, so a newer edit is never lost silently.
//
// Intentions are written the way onboarding writes them, so a search and a match follow the member's words at once: a
// member who finished the current onboarding goes through its confirm; anyone else gets them as a draft, which they see
// filled in when they reach that question and which counts for nothing until they confirm it.

import type { PoolClient } from 'pg';
import {
  ErrorCodes, PERSON_FACT_FIELDS, PERSON_FIELDS, samePersonValue,
  type PersonFactField, type PersonField, type PersonFieldConflict, type PersonIntentionField,
} from '@rsn/shared';
import { query } from '../../db';
import { ConflictError, NotFoundError, ValidationError } from '../../middleware/errors';
import * as answersV2 from '../onboarding/answers-v2.repo';
import { confirmSchemaV2, draftSchemaV2 } from '../onboarding/answers-v2.schema';
import { syncSearchesFromV2Answers } from '../matching/first-agent.service';

const FACT_COLUMN: Record<PersonFactField, string> = {
  displayName: 'display_name', company: 'company', jobTitle: 'job_title', location: 'location', industry: 'industry',
  linkedinUrl: 'linkedin_url', websiteUrl: 'website_url', experience: 'expertise_text',
};

export type MemberValues = Record<PersonField, string | null>;

export interface FieldWrite {
  field: PersonField;
  /** The value the writer was shown. */
  seen: string | null;
  value: string | null;
}

export const isFact = (field: PersonField): field is PersonFactField => PERSON_FIELDS[field].kind === 'fact';

const FACTS_SQL = PERSON_FACT_FIELDS.map((f) => `${FACT_COLUMN[f]} AS "${f}"`).join(', ');

/** Everything a member has now, as this workspace names it. Intentions come from the answers their own screens show. */
export async function readMemberValues(userId: string): Promise<MemberValues> {
  const r = await query<Record<PersonFactField, string | null> & { conditions: string | null }>(
    `SELECT ${FACTS_SQL}, meeting_conditions AS conditions FROM users WHERE id = $1`, [userId]);
  const row = r.rows[0];
  if (!row) throw new NotFoundError('User', userId);
  const { answers } = await answersV2.getState(userId);
  return { ...row, meet: answers.meetOther, find: answers.findSpecific, offer: answers.offerOther };
}

export const changedSinceSeen = (conflicts: PersonFieldConflict[]): ConflictError => new ConflictError(
  ErrorCodes.PROFILE_CHANGED_SINCE_SEEN,
  'Some of this changed since you opened it. Compare the two and choose again.',
  { conflicts },
);

/** The writes whose stored value is neither what the writer saw nor what they are writing. */
export function conflictsOf(now: Partial<MemberValues>, writes: FieldWrite[]): PersonFieldConflict[] {
  return writes
    .filter((w) => !samePersonValue(now[w.field], w.seen) && !samePersonValue(now[w.field], w.value))
    .map((w) => ({ field: w.field, current: now[w.field] ?? null, yours: w.value }));
}

export interface AppliedWrite { field: PersonField; previous: string | null; next: string | null }

/**
 * Write facts inside the caller's transaction, with the member's row locked. Throws the 409 before anything is written.
 * Answers only what really changed.
 */
export async function writeFacts(client: PoolClient, userId: string, writes: FieldWrite[]): Promise<AppliedWrite[]> {
  if (writes.length === 0) return [];
  const r = await client.query<Record<PersonFactField, string | null>>(`SELECT ${FACTS_SQL} FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  const now = r.rows[0];
  if (!now) throw new NotFoundError('User', userId);
  const conflicts = conflictsOf(now, writes);
  if (conflicts.length) throw changedSinceSeen(conflicts);

  const changed = writes.filter((w) => !samePersonValue(now[w.field as PersonFactField], w.value));
  if (changed.length === 0) return [];
  const sets: string[] = [];
  const params: unknown[] = [userId];
  const set = (column: string, value: unknown) => { params.push(value); sets.push(`${column} = $${params.length}`); };
  for (const w of changed) {
    set(FACT_COLUMN[w.field as PersonFactField], w.value);
    if (w.field === 'displayName' && w.value) {
      const [first, ...rest] = w.value.split(/\s+/);
      set('first_name', first);
      set('last_name', rest.join(' '));
    }
    if (w.field === 'jobTitle' && w.value) set('job_title_source', 'stated');
  }
  await client.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);
  return changed.map((w) => ({ field: w.field, previous: now[w.field as PersonFactField], next: w.value }));
}

/** Write what the member themselves just accepted. Checks what they saw first; answers only what changed. */
export async function writeIntentions(userId: string, writes: FieldWrite[]): Promise<AppliedWrite[]> {
  if (writes.length === 0) return [];
  const now = await readMemberValues(userId);
  const conflicts = conflictsOf(now, writes);
  if (conflicts.length) throw changedSinceSeen(conflicts);
  const changed = writes.filter((w) => !samePersonValue(now[w.field], w.value));
  if (changed.length === 0) return [];
  const next = (field: PersonIntentionField) => changed.find((w) => w.field === field);

  const conditions = next('conditions');
  if (conditions) await query('UPDATE users SET meeting_conditions = $2 WHERE id = $1', [userId, conditions.value]);

  const [meet, find, offer] = [next('meet'), next('find'), next('offer')];
  if (meet || find || offer) {
    const state = await answersV2.getState(userId);
    const canOffer = offer && !state.answers.canOffer.includes('offer_other') ? [...state.answers.canOffer, 'offer_other'] : state.answers.canOffer;
    const words = {
      ...(meet ? { meetOther: meet.value } : {}),
      ...(find ? { findSpecific: find.value } : {}),
      ...(offer ? { canOffer, offerOther: offer.value } : {}),
    };
    if (state.status === 'completed' && state.version === 2) {
      const input = confirmSchemaV2.safeParse({ ...state.answers, ...words });
      if (!input.success) throw new ValidationError('We could not save that. Open Edit answers on your profile and save them there.');
      const result = await answersV2.confirm(userId, input.data);
      if (result.changed) await syncSearchesFromV2Answers(userId, result.answers.lookingToMeet, result.answers.meetOther);
    } else {
      await answersV2.saveDraft(userId, draftSchemaV2.parse(words));
    }
  }
  return changed.map((w) => ({ field: w.field, previous: now[w.field], next: w.value }));
}
