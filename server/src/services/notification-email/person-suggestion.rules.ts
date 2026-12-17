// ─── "You should meet …" emails: the rules (Shradha, 11 Dec 2026) ─────────────────────────────────────────────
//
// "Can the algorithm, based on the answers, send notifications to people: maybe you should meet Stefan, as he is also
// an author. We need to engage people and only messaging is not working." For You already shows the people; this
// emails one of them with For You's own reason. Pure: person-suggestion.service.ts reads the rows and sends.
//
//   who    someone from For You's wider list, never someone with a request either way, someone the member saved
//          (they have already noticed them), or someone this email has named to them before. Nor someone named to
//          SUGGESTED_PER_WEEK members in the last week, so the same few people are not sent to everybody.
//   why    something the member wrote that this person's card answers (person-reason.rules.ts). "You're looking to
//          meet founders, and X is a Founder" is no reason (Stefan, 17 Dec 2026): with nothing better, no email goes.
//   when   Tuesday and Thursday from SUGGESTION_HOUR on the member's own clock (Monday is the weekly digest). With
//          "Only email me when I'm away" on, not while they are on REASON: tried again later the same day. It counts
//          towards "Most emails a day", and a member at their limit gets none that day.

import { tidyName, type PersonReason } from './person-reason.rules';

/** ISO weekdays it may go on: Tuesday and Thursday. */
export const SUGGESTION_WEEKDAYS = [2, 4] as const;
/** From this hour on the member's own clock. */
export const SUGGESTION_HOUR = 10;

/** One For You match as the email needs it (a PlatformMatch has these and more). */
export interface SuggestionCandidate {
  userId: string;
  displayName: string | null;
  avatarUrl: string | null;
  professionalRole: string | null;
  company: string | null;
  saved: boolean;
  pokeStatus?: 'pending' | 'accepted' | null;
}

/** How many members one person may be suggested to in seven days. */
export const SUGGESTED_PER_WEEK = 3;

/** The people this email may name to the member, in For You order. */
export function maySuggest<T extends SuggestionCandidate>(matches: T[], notAgain: ReadonlySet<string>): T[] {
  return matches.filter((m) => !m.pokeStatus && !m.saved && !notAgain.has(m.userId));
}

export type SuggestionDecision = 'send' | 'later' | 'skip';

export function decideSuggestionSend(m: { awayOnly: boolean; onlineNow: boolean; sentToday: number; dailyMax: number }): SuggestionDecision {
  if (m.awayOnly && m.onlineNow) return 'later';
  return m.sentToday >= m.dailyMax ? 'skip' : 'send';
}

export interface PersonSuggestionEmailData {
  recipientName: string;
  personName: string;
  personFirstName: string;
  /** "Author · Mister Raw", or null when the card has neither. */
  roleLine: string | null;
  /** "Why you should meet": what the member wrote that this person answers. */
  reason: string;
  /** The person's own public words it rests on. */
  theirWords: string;
  /** An https photo only, else null. */
  avatarUrl: string | null;
  profileUrl: string;
  forYouUrl: string;
  settingsUrl: string;
  unsubscribeUrl: string;
}

const text = (s: string | null | undefined): string | null => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 0 ? t : null;
};

export function suggestionEmailData(
  recipientName: string,
  person: SuggestionCandidate,
  why: Pick<PersonReason, 'reason' | 'theirWords'>,
  urls: { clientUrl: string; settingsUrl: string; unsubscribeUrl: string },
): PersonSuggestionEmailData {
  const personName = tidyName(text(person.displayName) ?? 'A member');
  const roleLine = [text(person.professionalRole), text(person.company)].filter(Boolean).join(' · ');
  const avatar = text(person.avatarUrl);
  return {
    recipientName,
    personName,
    personFirstName: text(person.displayName) ? personName.split(' ')[0] : personName,
    roleLine: roleLine || null,
    reason: why.reason,
    theirWords: why.theirWords,
    avatarUrl: avatar && /^https:\/\/[^\s"'<>]+$/.test(avatar) ? avatar : null,
    profileUrl: `${urls.clientUrl}/people/${encodeURIComponent(person.userId)}?from=${encodeURIComponent('For You')}`,
    forYouUrl: `${urls.clientUrl}/`,
    settingsUrl: urls.settingsUrl,
    unsubscribeUrl: urls.unsubscribeUrl,
  };
}
