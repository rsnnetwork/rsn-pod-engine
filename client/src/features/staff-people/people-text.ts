// The People workspace's words and small rules. Pure (no React, no router), so the server's test suite can run it.
import {
  PERSON_FIELDS, type PersonField, type PersonFieldConflict, type PersonHistoryEntry, type PossibleDuplicate, type PreparedStatus, type StaffPeopleView,
} from '@rsn/shared';

export const VIEWS: ReadonlyArray<{ view: StaffPeopleView; label: string; empty: string }> = [
  { view: 'all', label: 'Everyone', empty: 'Nobody here yet.' },
  { view: 'prepared', label: 'Prepared', empty: 'No prepared profiles are waiting. Create one for someone you have met.' },
  { view: 'missing_reason', label: 'Missing Reason', empty: 'Everyone has said who they want to meet.' },
  { view: 'review', label: 'Due for review', empty: 'Nobody is due for review today.' },
  { view: 'mine', label: 'Assigned to me', empty: 'Nobody is assigned to you.' },
  { view: 'duplicates', label: 'Duplicates', empty: 'No prepared profiles compete for the same person.' },
  { view: 'closed', label: 'Claimed and closed', empty: 'Nothing has been claimed, discarded or archived yet.' },
];

export const STATUS_LABEL: Record<PreparedStatus, string> = {
  prepared: 'Prepared', claimed: 'Claimed', discarded: 'Discarded by them', archived: 'Archived',
};

export const MATCH_LABEL: Record<PossibleDuplicate['match'], string> = {
  email: 'Same email', linkedin: 'Same LinkedIn', name: 'Same name',
};

/** What a possible duplicate means for this prepared profile, the most pressing first. */
export function duplicateAdvice(people: Array<Pick<PossibleDuplicate, 'kind' | 'match'>>): string {
  if (people.some((d) => d.kind === 'prepared' && d.match !== 'name')) {
    return 'Two prepared profiles share an email or LinkedIn, so neither is offered to the person. Archive the one you do not need.';
  }
  if (people.some((d) => d.kind === 'member' && d.match === 'email')) return 'This email already belongs to a member. They can review this profile when they open REASON.';
  return 'Open them to check whether it is the same person.';
}

const OTHER_FIELDS: Record<string, string> = {
  email: 'Email', source: 'Source', ownerId: 'Staff owner', nextAction: 'Next action', reviewOn: 'Review date', staffNote: 'Staff note',
};
export const fieldLabel = (field: string): string => PERSON_FIELDS[field as PersonField]?.label ?? OTHER_FIELDS[field] ?? field;

const ACTIONS: Record<string, string> = {
  'prepared.created': 'Prepared this profile',
  'prepared.edited': 'Edited',
  'prepared.archived': 'Archived it',
  'prepared.restored': 'Brought it back',
  'prepared.claimed': 'Reviewed and claimed the prepared profile',
  'prepared.field_kept': 'Kept',
  'prepared.discarded': 'Discarded the prepared profile',
  'member.corrected': 'Corrected',
  'correction.undone': 'Undid the correction to',
  'correction.kept': 'Agreed with the correction to',
  'suggestion.made': 'Suggested a change to',
  'suggestion.accepted': 'Accepted the suggestion for',
  'suggestion.declined': 'Declined the suggestion for',
  'suggestion.withdrawn': 'Took back the suggestion for',
  'follow_up.changed': 'Changed',
};
export function historyTitle(e: Pick<PersonHistoryEntry, 'action' | 'field'>): string {
  const what = ACTIONS[e.action] ?? 'Changed';
  return e.field ? `${what} ${fieldLabel(e.field).toLowerCase().replace('linkedin', 'LinkedIn')}` : what;
}

export const blankOr = (v: string | null | undefined): string => (v && v.trim() ? v : 'Blank');

interface Refusal { response?: { status?: number; data?: { error?: { code?: string; message?: string; details?: Record<string, unknown> } } } }
const refusal = (err: unknown) => (err as Refusal | null)?.response?.data?.error;

/** The sentence for a failed request: the server's own, when it sent one. */
export const failureText = (err: unknown): string => refusal(err)?.message?.trim() || 'That did not go through. Check your connection and try again.';
export const refusalCode = (err: unknown): string | null => refusal(err)?.code ?? null;
/** The first sentence the server gave for each field. */
export function fieldErrors(err: unknown): Record<string, string> {
  const details = refusal(err)?.details ?? {};
  return Object.fromEntries(Object.entries(details).flatMap(([k, v]) => (Array.isArray(v) && typeof v[0] === 'string' ? [[k, v[0]]] : [])));
}
export const conflictsIn = (err: unknown): PersonFieldConflict[] => {
  const list = refusal(err)?.details?.conflicts;
  return Array.isArray(list) ? (list as PersonFieldConflict[]) : [];
};
export const duplicatesIn = (err: unknown): PossibleDuplicate[] => {
  const list = refusal(err)?.details?.duplicates;
  return Array.isArray(list) ? (list as PossibleDuplicate[]) : [];
};
