// ─── Public card (Stefan, 9 Sep 2026) ────────────────────────────────────────
//
// The profile that onboarding builds — why you're here, who you want to meet
// and why, your intent, interests, reasons to connect — is PRIVATE: only the
// member and admins see it. Everyone else sees the public card: who you are
// and what you offer. Matching and agents keep reading the full row on the
// server; this projection is only for what leaves the server about ANOTHER
// member. Every such read path goes through here, so a new private column
// added to `users` cannot leak by accident on some other screen.

import { PROFILE_BADGES, type PublicCardBasics, type PublicMember, type User } from '@rsn/shared';
import type { IntentProfile } from '../matching/platform-match.service';

/** Keys of `User` that must never reach another member. */
export const PRIVATE_MEMBER_KEYS: ReadonlySet<string> = new Set([
  // contact
  'email', 'phone', 'timezone',
  // why they are here / what they want
  'whoIWantToMeet', 'whyIWantToMeet', 'myIntent', 'goals', 'reasonsToConnect',
  'interests', 'whatICareAbout', 'matchingNotes', 'careerStage', 'currentState',
  'meetingPreferences',
  // account / prefs / lifecycle
  'invitedByUserId', 'notifyEmail', 'notifyEventReminders', 'notifyMatches',
  'profileVisible', 'inviteOptOutPublicEvents', 'onboardingStatus', 'lastOnboardedAt',
  // the public profile link (Shirley pilot S6): only its owner is ever told it
  'publicProfileToken', 'publicProfileTokenCreatedAt',
  // whether their profile lists their communities (Shirley pilot S3): a setting of theirs, not part of the card
  'showCommunities',
  // the note and format their meeting requests start with (21 Nov 2026): their own wording, sent only when they send it
  'meetNoteDefault', 'meetFormatDefault',
]);

/** The public card: who they are and what they offer — nothing about why they're here. */
export function toPublicMember(u: Partial<User> & { id: string }): PublicMember {
  return {
    id: u.id,
    displayName: u.displayName ?? '',
    firstName: u.firstName ?? '',
    lastName: u.lastName ?? '',
    avatarUrl: u.avatarUrl ?? null,
    bannerUrl: u.bannerUrl ?? null,
    bio: u.bio ?? null,
    company: u.company ?? null,
    jobTitle: u.jobTitle ?? null,
    industry: u.industry ?? null,
    location: u.location ?? null,
    linkedinUrl: u.linkedinUrl ?? null,
    websiteUrl: u.websiteUrl || null,
    instagramUrl: u.instagramUrl || null,
    xUrl: u.xUrl || null,
    facebookUrl: u.facebookUrl || null,
    languages: u.languages ?? [],
    professionalRole: u.professionalRole ?? [],
    // The line they wrote under their name (30 Dec 2026); null while it follows their sign-up answer.
    profileLine: u.profileLine || null,
    expertiseText: u.expertiseText ?? null,
    whatICanHelpWith: u.whatICanHelpWith ?? null,
    // The badge an admin gave them (21 Nov 2026): public, it is shown beside their name. A value this build does not
    // know is read as none.
    profileBadge: u.profileBadge && (PROFILE_BADGES as readonly string[]).includes(u.profileBadge) ? u.profileBadge : null,
  };
}

/**
 * The thinnest public card, for a list of many people (an entity's people, 21 Oct 2026): who they
 * are and nothing more. It is cut from the public card, so it can only ever hold less.
 */
export function toPublicCardBasics(u: Partial<User> & { id: string }): PublicCardBasics {
  const card = toPublicMember(u);
  return {
    id: card.id,
    displayName: card.displayName,
    firstName: card.firstName,
    lastName: card.lastName,
    avatarUrl: card.avatarUrl,
    jobTitle: card.jobTitle,
    company: card.company,
    location: card.location,
  };
}

/**
 * What a matching scorer may read about ANOTHER member when the screen can be aimed at any
 * member by id (the Human Profile brief): the public card's fields and nothing of why they
 * are here. The scorer counts a member's interests and what they care about as things they
 * offer, and words its reason from whatever matched, so a scorer given those fields spells
 * them out to whoever is looking (5 Oct 2026). Lists such as For You score the whole profile
 * on purpose, to choose whom to suggest, and never print a word from a private field.
 *
 * Every field is named here, so a field added to IntentProfile later is left out (or, when
 * it is required, fails the build) until someone decides it belongs on the public card.
 */
export function toPublicIntentProfile(p: IntentProfile): IntentProfile {
  return {
    id: p.id,
    displayName: p.displayName ?? null,
    avatarUrl: p.avatarUrl ?? null,
    professionalRole: p.professionalRole ?? null,
    jobTitle: p.jobTitle ?? null,
    // Provenance of the title, which decides which title the reason names. Not on the card, and says nothing about the member.
    jobTitleSource: p.jobTitleSource ?? null,
    company: p.company ?? null,
    expertiseText: p.expertiseText ?? null,
    whatICanHelpWith: p.whatICanHelpWith ?? null,
    industry: p.industry ?? null,
    bio: p.bio ?? null,
    location: p.location ?? null,
    // Private to the member (PRIVATE_MEMBER_KEYS): why they are here and what they want.
    whatICareAbout: null,
    goals: null,
    interests: null,
    myIntent: null,
    whoIWantToMeet: null,
    whyIWantToMeet: null,
  };
}

/**
 * Member / participant list rows for a NORMAL member: drop the email (and the
 * private `interests`). Admins, and hosts for their own event, keep the row as
 * is because they invite people by address.
 */
export function withoutEmail<T extends { email?: unknown; interests?: unknown }>(
  rows: T[],
): Omit<T, 'email' | 'interests'>[] {
  return rows.map((row) => {
    const { email: _e, interests: _i, ...rest } = row;
    return rest;
  });
}
