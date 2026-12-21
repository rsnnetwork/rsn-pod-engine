// ─── What staff may write about a person, field by field (Stefan's release 1 brief, 21 Dec 2026) ────────────────
//
// One rule per field, run by the forms (so a wrong value is said next to its box) and by the server (which never trusts
// the form). Two kinds, and the difference is the whole point:
//   fact       something checkable (a name, a company, a role). Staff may correct it on a member at once; the member is
//              told and can undo it.
//   intention  what the person wants or is open to. Staff may only suggest it. It changes when the person says so.
// The email a person signs in with is in neither list: it changes only through the member's own verified email change.

import { linkedinProfileUrl, LINKEDIN_PROFILE_HELP } from '../linkedin/profile-url';
import { parseProfileUrl, PROFILE_LINK_HELP } from '../profile/links';
import { isLocationComplete } from '../location/countries';

export type PersonFactField = 'displayName' | 'company' | 'jobTitle' | 'location' | 'industry' | 'linkedinUrl' | 'websiteUrl' | 'experience';
export type PersonIntentionField = 'meet' | 'find' | 'offer' | 'conditions';
export type PersonField = PersonFactField | PersonIntentionField;

export interface PersonFieldInfo {
  kind: 'fact' | 'intention';
  /** As staff read it. */
  label: string;
  /** As the person themselves reads it. */
  yourLabel: string;
  max: number;
  /** Drawn as a text area. */
  long?: boolean;
  /** Can never be emptied on a member. */
  required?: boolean;
}

export const PERSON_FIELDS: Record<PersonField, PersonFieldInfo> = {
  displayName: { kind: 'fact', label: 'Name', yourLabel: 'Name', max: 100, required: true },
  company: { kind: 'fact', label: 'Company', yourLabel: 'Company', max: 120 },
  jobTitle: { kind: 'fact', label: 'Role', yourLabel: 'Role', max: 120 },
  location: { kind: 'fact', label: 'Based in', yourLabel: 'Where you are based', max: 200, required: true },
  industry: { kind: 'fact', label: 'Industry', yourLabel: 'Industry', max: 100 },
  linkedinUrl: { kind: 'fact', label: 'LinkedIn', yourLabel: 'LinkedIn', max: 500 },
  websiteUrl: { kind: 'fact', label: 'Website', yourLabel: 'Website', max: 300 },
  experience: { kind: 'fact', label: 'Relevant experience', yourLabel: 'Your experience', max: 2000, long: true },
  meet: { kind: 'intention', label: 'Who they want to meet, and why', yourLabel: 'Who you want to meet, and why', max: 500, long: true },
  find: { kind: 'intention', label: 'What they are looking for', yourLabel: 'What you are looking for', max: 300, long: true },
  offer: { kind: 'intention', label: 'What they can offer', yourLabel: 'What you can offer', max: 120 },
  conditions: { kind: 'intention', label: 'Meeting conditions', yourLabel: 'Your meeting conditions', max: 500, long: true },
};

export const PERSON_FACT_FIELDS: readonly PersonFactField[] = [
  'displayName', 'jobTitle', 'company', 'industry', 'location', 'linkedinUrl', 'websiteUrl', 'experience',
];
export const PERSON_INTENTION_FIELDS: readonly PersonIntentionField[] = ['meet', 'find', 'offer', 'conditions'];

export type PersonValueResult = { ok: true; value: string | null } | { ok: false; message: string };

/**
 * What was typed for one field, in the form it is stored, or why it is refused. Blank is "not known" (null).
 * `on: 'member'` is stricter than a prepared profile: a member's name and location cannot be emptied, and the location
 * must name a city, as onboarding asks (otherwise the member would be stopped at sign-in to complete it).
 */
export function cleanPersonValue(field: PersonField, raw: string | null | undefined, on: 'member' | 'prepared'): PersonValueResult {
  const info = PERSON_FIELDS[field];
  const text = (raw ?? '').replace(/\u0000/g, '');
  const value = info.long ? text.replace(/\r\n?/g, '\n').trim() : text.replace(/\s+/g, ' ').trim();
  if (!value) {
    if (on === 'member' && info.required) return { ok: false, message: field === 'displayName' ? 'A name is needed.' : 'Add a city and country.' };
    return { ok: true, value: null };
  }
  if (value.length > info.max) return { ok: false, message: `Keep this to ${info.max} characters.` };
  if (field === 'linkedinUrl') {
    const url = linkedinProfileUrl(value);
    return url ? { ok: true, value: url } : { ok: false, message: LINKEDIN_PROFILE_HELP };
  }
  if (field === 'websiteUrl') {
    const site = parseProfileUrl('website', value);
    return site.ok ? { ok: true, value: site.url } : { ok: false, message: PROFILE_LINK_HELP.website };
  }
  if (field === 'location' && on === 'member' && !isLocationComplete(value)) return { ok: false, message: 'Add a city and country.' };
  return { ok: true, value };
}

/** Whether two stored values say the same thing: nothing and blank are one. */
export const samePersonValue = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? '').trim() === (b ?? '').trim();
