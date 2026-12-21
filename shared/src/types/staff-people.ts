// ─── The staff People workspace (release 1, 21 Dec 2026) ─────────────────────────────────────────────────────────
//
// Behind STAFF_PROFILES (PublicConfig.staffProfiles). The Staff* and Prepared* shapes are answered only on
// /api/admin/people; the My* shapes are all a member is ever sent, and carry no staff note, owner or next action.

import type { PersonField } from '../staff/person-fields';

/**
 * prepared: a possible future member. claimed: they reviewed it and kept what they wanted. discarded: they turned it
 * down. archived: staff put it away.
 */
export type PreparedStatus = 'prepared' | 'claimed' | 'discarded' | 'archived';

/** The lists of the workspace. `closed` is prepared profiles that are claimed, discarded or archived. */
export type StaffPeopleView = 'all' | 'prepared' | 'missing_reason' | 'review' | 'mine' | 'duplicates' | 'closed';

export interface StaffPersonRow {
  kind: 'prepared' | 'member';
  id: string;
  name: string;
  email: string | null;
  company: string | null;
  jobTitle: string | null;
  location: string | null;
  avatarUrl: string | null;
  /** Null for a member. */
  status: PreparedStatus | null;
  ownerName: string | null;
  nextAction: string | null;
  /** YYYY-MM-DD */
  reviewOn: string | null;
  reviewDue: boolean;
  hasReason: boolean;
  /** Another prepared profile has the same email or LinkedIn, so neither is offered to the person until one is archived. */
  duplicate: boolean;
  /** Suggestions still waiting for the member. */
  openSuggestions: number;
}

export interface StaffPeopleList {
  people: StaffPersonRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<StaffPeopleView, number>;
}

export interface StaffOption { id: string; name: string }

export interface PreparedProfile {
  id: string;
  status: PreparedStatus;
  /** Moves on every save; a save made against an older one is refused. */
  version: number;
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
  ownerName: string | null;
  nextAction: string | null;
  reviewOn: string | null;
  staffNote: string | null;
  claimedByUserId: string | null;
  claimedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Someone who may be the same person, and what says so. */
export interface PossibleDuplicate {
  kind: 'prepared' | 'member';
  id: string;
  name: string;
  email: string | null;
  company: string | null;
  jobTitle: string | null;
  match: 'email' | 'linkedin' | 'name';
}

export interface PersonHistoryEntry {
  id: string;
  /** e.g. 'prepared.created', 'member.corrected', 'suggestion.accepted' */
  action: string;
  field: string | null;
  previousValue: string | null;
  newValue: string | null;
  source: string | null;
  reason: string | null;
  actorName: string | null;
  actorKind: 'staff' | 'member';
  createdAt: string;
}

export interface PreparedProfileDetail {
  profile: PreparedProfile;
  duplicates: PossibleDuplicate[];
  history: PersonHistoryEntry[];
}

/** What staff keep about a member's follow-up. Staff only. */
export interface PersonCare {
  ownerId: string | null;
  ownerName: string | null;
  nextAction: string | null;
  reviewOn: string | null;
  staffNote: string | null;
  version: number;
}

export type ProfileChangeStatus = 'applied' | 'undone' | 'kept' | 'open' | 'accepted' | 'declined' | 'withdrawn';

export interface StaffProfileChange {
  id: string;
  kind: 'correction' | 'suggestion';
  field: PersonField;
  previousValue: string | null;
  newValue: string | null;
  finalValue: string | null;
  source: string;
  reason: string;
  status: ProfileChangeStatus;
  actorName: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface StaffMemberDetail {
  id: string;
  email: string;
  avatarUrl: string | null;
  /** Every fact and intention, as stored. */
  values: Record<PersonField, string | null>;
  onboarded: boolean;
  care: PersonCare;
  changes: StaffProfileChange[];
  /** Prepared profiles this member claimed, or that wait for them. */
  prepared: Array<{ id: string; displayName: string; status: PreparedStatus }>;
  history: PersonHistoryEntry[];
}

/** One field the server found changed since the page read it (409 PROFILE_CHANGED_SINCE_SEEN, details.conflicts). */
export interface PersonFieldConflict {
  field: PersonField;
  /** What is stored now. */
  current: string | null;
  /** What this save would have written. */
  yours: string | null;
}

// ─── What the member sees ────────────────────────────────────────────────────

export interface MyPreparedField {
  field: PersonField;
  /** What staff prepared. */
  suggested: string;
  /** What the member has now, always shown beside it. */
  current: string | null;
}

/** GET /api/me/prepared-profile: null when there is nothing to review. */
export interface MyPreparedProfile {
  id: string;
  version: number;
  source: string;
  fields: MyPreparedField[];
}

export interface MyProfileChange {
  id: string;
  kind: 'correction' | 'suggestion';
  field: PersonField;
  previousValue: string | null;
  newValue: string | null;
  /** What the member has now (a suggestion is shown beside it). */
  current: string | null;
  source: string;
  reason: string;
  createdAt: string;
}
