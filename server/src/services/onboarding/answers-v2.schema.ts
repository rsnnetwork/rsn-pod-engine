// ─── Onboarding v2: validation ───────────────────────────────────────────────
//
// Built from the shared catalogue, so a key the screens cannot show is a key
// this will not accept. Every question is "Select all that apply." (25 Oct
// review): at least one answer and no maximum, only a ceiling against a
// runaway request. "Something else" requires its words; a time zone has to be
// real. Every body is strict: an unknown field is a mistake in the caller, and
// is refused rather than quietly ignored.

import { z } from 'zod';
import {
  ONBOARDING_V2_MEET, ONBOARDING_V2_FIND, ONBOARDING_V2_OFFER, ONBOARDING_V2_SELF,
  ONBOARDING_V2_COPY, ONBOARDING_V2_LIMITS as L, ONBOARDING_V2_OTHER_KEYS, ONBOARDING_V2_STEPS, charCount,
} from '@rsn/shared';
import { canonicalTimeZone } from './time-zone';

const keysOf = <T extends readonly { key: string }[]>(list: T) =>
  list.map(o => o.key) as [T[number]['key'], ...T[number]['key'][]];

// Every refusal a member can cause says what to do, in words (never "Required"
// or "Invalid enum value").
const NOT_ON_THE_LIST = { errorMap: () => ({ message: 'Choose one of the answers shown.' }) };
const meetKey = z.enum(keysOf(ONBOARDING_V2_MEET), NOT_ON_THE_LIST);
const findKey = z.enum(keysOf(ONBOARDING_V2_FIND), NOT_ON_THE_LIST);
const offerKey = z.enum(keysOf(ONBOARDING_V2_OFFER), NOT_ON_THE_LIST);
const selfKey = z.enum(keysOf(ONBOARDING_V2_SELF), NOT_ON_THE_LIST);

/**
 * Typed text, tidied and capped. A control character (a line break, a tab)
 * becomes a space and runs of spaces become one, so "Vienna\nor Graz" keeps
 * both places for the place parser instead of becoming "Viennaor Graz".
 */
const tidied = (max: number, count: (s: string) => number = s => s.length) =>
  z.string({ invalid_type_error: 'Type your answer as words.' })
    .transform(s => s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim())
    .refine(s => count(s) <= max, { message: `Keep this under ${max} characters.` });

/** Typed text where empty means nothing given: it becomes null. */
const line = (max: number) => tidied(max).transform(s => (s.length ? s : null)).nullable();

/**
 * Q1's own words (27 Nov 2026): up to 500 characters counted as code points, as users.meet_other (VARCHAR(500),
 * migration 163) counts them, so an emoji or a letter of any script is one. Empty is nothing given.
 */
const meetWords = tidied(L.meetWordsMaxLen, charCount).transform(s => (s.length ? s : null)).nullable();

/**
 * Q1's ticks. "Something else" was one until 27 Nov; the words box replaced it, so a list that still carries it
 * (answers saved before, a page opened before) is taken without it, and the words are kept.
 */
const meetTicks = () => uniqueKeys(meetKey).transform(v => v.filter(k => k !== ONBOARDING_V2_OTHER_KEYS.meet));

/**
 * A profile field the member can empty (the shared contract, final review of
 * 21 Oct 2026): null or left out keeps what is stored, and empty ("" once
 * tidied) is passed on as '' and clears it. The screen sends "" only when the
 * member emptied a field that had a value.
 */
const clearableLine = (max: number) => tidied(max).nullable();

/** A set, not a list: a tick twice is one answer. Held to the shared ceiling, which no question has as many answers as. */
const uniqueKeys = <T extends z.ZodTypeAny>(item: T) =>
  z.array(item, { required_error: 'Select at least one answer.', invalid_type_error: 'Choose from the answers shown.' })
    .max(L.ceiling, 'Choose from the answers shown.')
    .transform(v => [...new Set(v)] as z.infer<T>[]);

const atLeastOne = { message: 'Select at least one answer.' };

const TIMEZONE_MESSAGE = 'Choose your time zone from the list, for example Asia/Kathmandu.';

/** Optional, and a blank means "not given": a missing time zone never blanks the stored one. */
const timezone = z.string().max(200).nullable().transform((value, ctx) => {
  const given = (value ?? '').trim();
  if (!given) return null;
  const zone = canonicalTimeZone(given);
  if (!zone) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: TIMEZONE_MESSAGE });
    return z.NEVER;
  }
  return zone;
}).optional();

/** Saved as the member moves through the screens. No minimums yet, but never an unknown key. */
export const draftSchemaV2 = z.object({
  lookingToMeet: meetTicks().optional(),
  meetOther: meetWords.optional(),
  hopingToFind: uniqueKeys(findKey).optional(),
  findOther: line(L.otherMaxLen).optional(),
  findSpecific: line(L.findSpecificMaxLen).optional(),
  canOffer: uniqueKeys(offerKey).optional(),
  offerOther: line(L.otherMaxLen).optional(),
  selfKinds: uniqueKeys(selfKey).optional(),
  selfOther: line(L.otherMaxLen).optional(),
  step: z.enum(ONBOARDING_V2_STEPS).optional(),
}).strict();

export type DraftInputV2 = z.infer<typeof draftSchemaV2>;

/**
 * A name can never be cleared, so a blank one keeps the stored one; the role, company and industry can. Where they
 * are based (30 Oct review, 1.2) is never cleared either; whether what it leaves is enough is the confirm's question,
 * since it depends on what is stored (answers-v2.repo.ts).
 */
const profileSchema = z.object({
  displayName: line(L.displayNameMaxLen).optional(),
  jobTitle: clearableLine(L.jobTitleMaxLen).optional(),
  company: clearableLine(L.companyMaxLen).optional(),
  industry: clearableLine(L.industryMaxLen).optional(),
  location: line(L.locationMaxLen).optional(),
  timezone,
  useLinkedinPhoto: z.boolean().optional(),
}).strict();

/** Q2 to Q4: "Something else" ticked needs its words. Q1's words stand on their own (see confirmSchemaV2's check). */
const OWN_WORDS = [
  { keys: 'hopingToFind', key: 'find_other', text: 'findOther', message: 'Tell us what you are hoping to find.' },
  { keys: 'canOffer', key: 'offer_other', text: 'offerOther', message: 'Tell us what you can offer.' },
  { keys: 'selfKinds', key: 'self_other', text: 'selfOther', message: 'Tell us how you would describe yourself.' },
] as const;

/** The finished set, sent whole, so confirming never depends on whether a draft save landed. */
export const confirmSchemaV2 = z.object({
  // At least a tick or the words: the first check below.
  lookingToMeet: meetTicks(),
  meetOther: meetWords.optional().default(null),
  hopingToFind: uniqueKeys(findKey).refine(v => v.length >= L.findMin, atLeastOne),
  findOther: line(L.otherMaxLen).optional().default(null),
  findSpecific: line(L.findSpecificMaxLen).optional().default(null),
  canOffer: uniqueKeys(offerKey).refine(v => v.length >= L.offerMin, atLeastOne),
  offerOther: line(L.otherMaxLen).optional().default(null),
  selfKinds: uniqueKeys(selfKey).refine(v => v.length >= L.selfMin, atLeastOne),
  selfOther: line(L.otherMaxLen).optional().default(null),
  // Left out, it stays out: an answer saved in edit mode sends none, and only a confirm that sends one is held to
  // "Where are you based?" (30 Oct review, 1.2).
  profile: profileSchema.optional(),
}).strict()
  .superRefine((d, ctx) => {
    // Q1 is answered by the member's own words, a tick, or both (27 Nov 2026). Said under the words box.
    if (d.lookingToMeet.length < L.meetMin && !d.meetOther) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['meetOther'], message: ONBOARDING_V2_COPY.meet.missing });
    }
    // "Something else" with no words says nothing at all.
    for (const o of OWN_WORDS) {
      if ((d[o.keys] as readonly string[]).includes(o.key) && !d[o.text]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [o.text], message: o.message });
      }
    }
  })
  // Words left in a box whose option was unticked are not an answer. Q1's words have no option: they are kept.
  .transform(d => ({
    ...d,
    findOther: d.hopingToFind.includes('find_other') ? d.findOther : null,
    offerOther: d.canOffer.includes('offer_other') ? d.offerOther : null,
    selfOther: d.selfKinds.includes('self_other') ? d.selfOther : null,
  }));

export type ConfirmInputV2 = z.infer<typeof confirmSchemaV2>;

/** POST linkedin: the address is checked and normalised by the service, which can say why it is refused. */
const ENTER_LINKEDIN = 'Enter your LinkedIn profile link.';
export const linkedinSchemaV2 = z.object({
  url: z.string({ required_error: ENTER_LINKEDIN, invalid_type_error: ENTER_LINKEDIN })
    .trim()
    .min(1, ENTER_LINKEDIN)
    .max(L.linkedinUrlMaxLen, `Keep this under ${L.linkedinUrlMaxLen} characters.`),
}).strict();

export const skipSchemaV2 = z.object({}).strict();
