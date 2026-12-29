// client/src/features/reason/human/profile-text.ts
// What the Human Profile says, and the small rules behind it. Pure on purpose (no React, axios, store or
// router), so a test can run it: server/src/__tests__/client/reason-m1-profile-text.test.ts.
import { OUTCOME_LABELS, linkedinProfileUrl, parseProfileUrl, type MatchStrength, type PersonBrief, type PersonResponse, type ProfileLinkKind } from '@rsn/shared';
import { CONNECTION_LOST, errorMessage } from '../errors';
import { personName, visibleText } from '../person';
import { STATE_LABEL } from './labels';

export interface Row { title: string; text: string }

// ---- the address -----------------------------------------------------------------------------

// ?from= is part of the address, so anyone can write anything into it. Only the places the app itself sends a
// member from are ever shown on the page. Circles, pods and events open the Human Profile too (final review, 21 Oct
// 2026); before, they opened the old /profile/:id page, which the admin links still use. Connections is For You's
// "Recent connections" card: the Introductions it was named after went on 19 Oct.
export const KNOWN_SOURCES = ['For You', 'People', 'Messages', 'Connections', 'Your path', 'Circles', 'Pods', 'Events'] as const;
export type KnownSource = (typeof KNOWN_SOURCES)[number];

export function knownSource(from: string | null): KnownSource | null {
  return KNOWN_SOURCES.find((s) => s === from) ?? null;
}

/** A member's Human Profile, saying where it was opened from. */
export const personHref = (userId: string, from: KnownSource): string =>
  `/people/${encodeURIComponent(userId)}?from=${encodeURIComponent(from)}`;

/**
 * Where Back goes from a profile that has nothing behind it in its tab (a link from an email, a name opened from the live
 * event in a new tab): the screen the link was on (CON-01, 25 Oct 2026; it used to be For You for everyone). People covers
 * Matches, Find people, the searches and the people met, whose first tab is Your connections; the rail's recent
 * connections and a path through another profile sit on For You.
 */
export const BACK_FALLBACK: Record<KnownSource, string> = {
  'For You': '/',
  People: '/connections',
  Messages: '/messages',
  Connections: '/',
  'Your path': '/',
  Circles: '/circles',
  Pods: '/pods',
  Events: '/sessions',
};

/** The screen Back falls back to; For You when the profile does not say where it was opened from. */
export const backFallback = (source: KnownSource | null): string => (source ? BACK_FALLBACK[source] : '/');

const MEMBER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A member id, in either case. Anything else (a crafted address, a typo) is no member's, and needs no request. */
export const isMemberId = (id: string) => MEMBER_ID.test(id);

// ---- what a failed request says about the person ----------------------------------------------

export const statusOf = (err: unknown): number | undefined =>
  (err as { response?: { status?: number } } | null | undefined)?.response?.status;

// 404: blocked, closed or no such member. 400: not a member id. Both are answers about this person.
// Anything else (no connection, 429, 5xx) says nothing about them, and Try again can help.
const GONE_STATUSES = [404, 400];

export const isGone = (err: unknown) => GONE_STATUSES.includes(statusOf(err) ?? 0);

export function isClientError(err: unknown): boolean {
  const status = statusOf(err);
  return status !== undefined && status >= 400 && status < 500;
}

/** A 4xx is an answer (blocked, closed, a bad id, slow down), so asking again changes nothing. A lost connection or a 5xx gets one more try. */
export const shouldRetry = (failures: number, err: unknown) => !isClientError(err) && failures < 1;

export interface LoadState {
  hasBrief: boolean;
  validId: boolean;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  fetchStatus: 'fetching' | 'paused' | 'idle';
}
export type View = 'profile' | 'unavailable' | 'loading' | 'failed';

/**
 * Which screen the page shows for the state of its one query.
 * - "not available": an id that is no member's, or a 404 or 400, even over a profile already on screen (the
 *   person is gone).
 * - the profile: any brief at all. A refetch that fails, or is held back offline, leaves it standing.
 * - the skeleton: the first answer is on its way.
 * - "could not load": the first answer failed, or the library has PAUSED the request. Offline it holds a request
 *   back instead of failing it, so a skeleton would sit there until the connection returned.
 */
export function viewFor(q: LoadState): View {
  if (!q.validId || (q.isError && isGone(q.error))) return 'unavailable';
  if (q.hasBrief) return 'profile';
  if (q.isPending && q.fetchStatus !== 'paused') return 'loading';
  return 'failed';
}

/**
 * The line under "We could not load this profile just now."
 * A request the library has PAUSED (the browser is offline) has no error to word, and the connection is what it is
 * waiting for: the line says so, in the one sentence errors.ts keeps for it. Any other failure is worded by
 * errorMessage, with `hint` for one that has nothing more specific to say.
 */
export function loadFailedText(q: Pick<LoadState, 'error' | 'fetchStatus'>, hint: string): string {
  return q.fetchStatus === 'paused' ? CONNECTION_LOST : errorMessage(q.error, hint);
}

// ---- the person ------------------------------------------------------------------------------

/** What the page shows about a person. Every text is trimmed and a blank one is null, so nothing blank is drawn. */
export interface PersonFacts {
  /** The heading. "Member" when the account has no name. */
  name: string;
  /** What a sentence calls them. */
  first: string;
  role: string | null;
  company: string | null;
  bio: string | null;
  tags: string[];
  /** Their LinkedIn, for the hero to link to: only ever an https address on LinkedIn. */
  linkedin: string | null;
  /** Every link the hero shows, in its order: LinkedIn, Website, Instagram, X, Facebook, only those given. */
  links: ProfileLinkItem[];
}

/** One button in the hero's links row. */
export interface ProfileLinkItem {
  kind: 'linkedin' | ProfileLinkKind;
  label: string;
  href: string;
}

const LINK_LABEL: Record<ProfileLinkKind, string> = { website: 'Website', instagram: 'Instagram', x: 'X', facebook: 'Facebook' };

/**
 * The links under a name (10 Nov 2026): LinkedIn as before, then the website and the social profiles. A stored address is
 * read again by the same rule that stored it, so a row written some other way (an import, an old edit) that is not an
 * http(s) address on the right site is no button at all.
 */
export function profileLinks(p: PersonBrief['person']): ProfileLinkItem[] {
  const links: ProfileLinkItem[] = [];
  const linkedin = linkedinLink(p.linkedinUrl);
  if (linkedin) links.push({ kind: 'linkedin', label: 'LinkedIn', href: linkedin });
  const others: Array<[ProfileLinkKind, string | null | undefined]> = [
    ['website', p.websiteUrl], ['instagram', p.instagramUrl], ['x', p.xUrl], ['facebook', p.facebookUrl],
  ];
  for (const [kind, stored] of others) {
    const result = parseProfileUrl(kind, stored);
    if (result.ok && result.url) links.push({ kind, label: LINK_LABEL[kind], href: result.url });
  }
  return links;
}

/**
 * A stored LinkedIn as a link that is safe to open. A LinkedIn profile address in any form (http, no protocol, a country
 * site, a share query: rows saved before the server stored one form) opens as https://www.linkedin.com/in/<name>
 * (Shirley pilot S6, RSN 13: shown "visibly and predictably"). Otherwise an https address on linkedin.com or one of its
 * country sites with no user name in it (a company page) opens as it is. Anything else is no link at all.
 */
export function linkedinLink(stored: string | null | undefined): string | null {
  const text = visibleText(stored);
  if (!text) return null;
  const profile = linkedinProfileUrl(text);
  if (profile) return profile;
  if (!/^https:\/\//i.test(text)) return null;
  let address: URL;
  try {
    address = new URL(text);
  } catch {
    return null;
  }
  const host = address.hostname.toLowerCase();
  const onLinkedin = host === 'linkedin.com' || host.endsWith('.linkedin.com');
  return address.protocol === 'https:' && onLinkedin && !address.username && !address.password ? address.href : null;
}

export function personFacts(p: PersonBrief['person']): PersonFacts {
  const name = personName(p.displayName);
  const roles = p.professionalRole.map(visibleText).filter((r): r is string => r !== null);
  const ownLine = visibleText(p.profileLine);
  return {
    name,
    first: visibleText(p.firstName) ?? name.split(' ')[0],
    // The line they wrote themselves (30 Dec 2026) takes the place of their sign-up answer, here and in the tags below.
    role: ownLine ?? (roles.join(', ') || visibleText(p.jobTitle)),
    company: visibleText(p.company),
    bio: visibleText(p.bio),
    // The location is on the public card, and your own profile shows it (21 Oct 2026), so everyone else's does too.
    tags: [visibleText(p.industry), visibleText(p.location), ...(ownLine ? [] : roles)].filter((t): t is string => t !== null).slice(0, 4),
    linkedin: linkedinLink(p.linkedinUrl),
    links: profileLinks(p),
  };
}

// ---- the reason, and where you found them -------------------------------------------------------

export const SIGNAL: Record<MatchStrength, string> = { strong: 'Strong reason', close: 'Worth exploring' };

/**
 * The dark panel's text. The brief scores the person's public card only, so someone For You listed for a
 * private interest can have no match here. The panel then says neither that there is a reason nor that there
 * is none.
 */
export function reasonText(brief: Pick<PersonBrief, 'match' | 'theyCanBring'>, first: string): string {
  const matched = visibleText(brief.match?.reason);
  if (matched) return matched;
  return visibleText(brief.theyCanBring)
    ? `Start with what ${first} can bring, and see whether there is a reason to meet.`
    : 'See what you have in common, and whether there is a reason to meet.';
}

const GENERIC_LINE = 'REASON explains why this person may matter to you right now.';

/** The small box under the name: the prototype's own "where you found them" copy, by source. */
export function foundThrough(source: KnownSource | null, first: string): { title: string; line: string } {
  switch (source) {
    case 'For You':
      return { title: `You found ${first} through For You`, line: `REASON surfaced ${first} because this relationship looks unusually relevant to what you are trying to make happen now.` };
    case 'People':
      return { title: `You found ${first} through People`, line: `You found ${first} while exploring the wider network. REASON still explains why this person may matter, rather than leaving you with a directory result.` };
    case 'Messages':
      return { title: `You found ${first} through Messages`, line: 'This profile is the relationship layer behind your conversation. The history, reason and next useful move travel with the message thread.' };
    // A recent connection: a meeting request one of them sent and the other accepted.
    case 'Connections':
      return { title: `You and ${first} are connected`, line: 'One of you asked to meet and the other said yes. Your meetings, and what you note after them, stay on this page.' };
    case 'Your path':
      return { title: `You found ${first} on your path`, line: GENERIC_LINE };
    case 'Circles':
    case 'Pods':
    case 'Events':
      return { title: `You found ${first} through ${source}`, line: GENERIC_LINE };
    default:
      return { title: `About ${first}`, line: GENERIC_LINE };
  }
}

/** "Why now": the strength (only with a match), the source (only a known one) and the first shared event. */
export function whyNowRows(brief: Pick<PersonBrief, 'match' | 'shared'>, source: KnownSource | null): Row[] {
  const event = brief.shared.upcomingEvents[0];
  return [
    ...(brief.match ? [{ title: SIGNAL[brief.match.strength], text: 'REASON believes this is currently relevant.' }] : []),
    ...(source ? [{ title: source, text: 'This is the context where you encountered each other.' }] : []),
    ...(event ? [{ title: event.title, text: 'You will both be there.' }] : []),
  ];
}

// ---- relationship memory ----------------------------------------------------------------------

const WORTH_LABEL = { yes: 'Worth continuing', maybe: 'Maybe worth continuing', no: 'Not worth continuing' } as const;

export const metTitle = (timesMet: number) =>
  timesMet > 0 ? `You have met ${timesMet} time${timesMet === 1 ? '' : 's'}.` : 'You have not met yet.';

// A meeting can be on record without a date (a one to one meeting from Messages), so "no meeting recorded" is
// only said when there is none.
export function lastMetText(r: Pick<PersonBrief['relationship'], 'lastMetAt' | 'timesMet'>): string {
  if (r.lastMetAt) return `Last met ${new Date(r.lastMetAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}.`;
  return r.timesMet > 0 ? 'The date of your last meeting is not recorded.' : 'No meeting recorded yet.';
}

/** Where the relationship stands, then the newest recorded outcome (the brief lists them newest first). */
export function memoryRows(r: PersonBrief['relationship']): Row[] {
  const last = r.outcomes[0];
  return [
    { title: STATE_LABEL[r.state], text: lastMetText(r) },
    ...(last ? [{ title: WORTH_LABEL[last.worthContinuing], text: last.outcomes.length ? last.outcomes.map((k) => OUTCOME_LABELS[k]).join(', ') : 'Nothing noted.' }] : []),
  ];
}

// ---- Save and Remove (called Pass until 30 Oct 2026; the response stored is still 'passed') --------------

// What each press does. Clearing is the same request for "remove from saved" and "undo pass", so the move, not
// the response, decides the sentence.
export type Move = 'save' | 'unsave' | 'pass' | 'unpass';
export const MOVE_RESPONSE: Record<Move, PersonResponse | null> = { save: 'saved', unsave: null, pass: 'passed', unpass: null };

export function moveToast(move: Move, name: string): { message: string; type: 'success' | 'info' } {
  switch (move) {
    case 'save': return { message: `${name} saved`, type: 'success' };
    case 'unsave': return { message: `${name} removed from saved`, type: 'success' };
    case 'pass': return { message: `${name} is removed from your For You. You can undo this here.`, type: 'info' };
    case 'unpass': return { message: `${name} can be suggested in For You again.`, type: 'info' };
  }
}
