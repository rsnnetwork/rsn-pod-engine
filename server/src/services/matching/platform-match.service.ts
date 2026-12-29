// ─── Platform Match Service ──────────────────────────────────────────────────
//
// REASON platform v1 Phase 1 (17 Jul 2026) — the STANDING match check.
// Until now matching only existed inside a live event. This is the platform
// layer Stefan described: after onboarding the system looks in the database
// for people who fit you and shows you "we matched you with this profile".
//
// The v1 rule is Stefan's, verbatim ("Yes" on 17 Jul): if what A WANTS
// matches what B IS or OFFERS, we show A the suggestion. One-way fit is
// enough to SHOW; nobody is introduced until BOTH say yes. The double-opt-in
// itself rides the existing poke rails (send interest → notified → accept
// unlocks the DM + conversation), so this service only computes suggestions
// and composes the introduction.
//
// 21 Oct 2026: the one-way rule still decides WHO is shown and how many. Among
// them, people who would also want to meet the member come first (the onboarding
// brief's "people you want to meet, who also want to meet you"). Their wants
// stay private, so that changes the order and nothing else. The order must not
// be readable either: a card's score is its band (1 strong, 0.5 close), never
// the fit, because a fit that fell down the list, or a run of equal fits out of
// their id order, would mark the lifted card as someone whose wants fit you.
//
// Deliberately no AI (June 19 doc: "No AI required initially. Just
// matching."): designation buckets + token overlap over the intent columns
// the chatbot onboarding already fills.

import { createHash } from 'crypto';
import { query } from '../../db';
import logger from '../../config/logger';
import { E } from '../../realtime/entities';
import { emitEntities } from '../../realtime/emit';
import { normalizeDesignation, tokenizeTerms, termOverlapRelated, isRelatedTerm, designationsWanted, isVerbForm, relatedPrefix } from './intent-signals';
import { expandWantTags } from './want-synonyms';
import { TICK_WANT_WORDS } from './option-signals';
import { extractConstraints, checkConstraints, matchedPlace } from './want-constraints';
import { placeLabel } from './want-regions';
import * as pokeService from '../poke/poke.service';
import { UserPoke } from '../poke/poke.service';
import { clip } from '../people/text';
import { REQUEST_MESSAGE_MAX } from '../poke/request-message';
import { fitToUnits } from '../poke/request-text';
import { isReservedTestAddress } from '../identity/reserved-address';
import { activeMemberSql } from '../users/active-member';
import { visibleEventsSql } from '../session/event-access';
import { eventImageColumns, eventImageUrlOf } from '../session/event-image-url';
import { canBring, eventZone, type MatchStrength, type MeetingFormat, type ProfileBadgeKind } from '@rsn/shared';

// ── Types ────────────────────────────────────────────────────────────────────

export interface IntentProfile {
  id: string;
  displayName: string | null;
  /** users.first_name: how REASON's line on an introduction names them (30 Oct 2026). Optional: not every reader loads it. */
  firstName?: string | null;
  avatarUrl: string | null;
  professionalRole: unknown;  // text[] in DB (e.g. {Founder}) — never assume string
  jobTitle: string | null;
  /** The line they wrote under their name (30 Dec 2026): what a card shows, never what the scorer reads. */
  profileLine?: string | null;
  /** 13 Aug (B1): stated = the member's own; inferred = enrichment's proposal, accepted unchanged; null = pre-089. */
  jobTitleSource?: 'stated' | 'inferred' | null;
  company: string | null;
  expertiseText: string | null;
  whatICanHelpWith: string | null;
  whatICareAbout: string | null;
  goals: unknown;             // text[] in DB
  interests: unknown;         // text[] in DB
  myIntent: string | null;
  whoIWantToMeet: string | null;
  whyIWantToMeet: string | null;
  // 7 Sep 2026 (W4): the recall gap. A candidate's industry/bio/location were
  // never loaded or scored, so "manufacturing founders" could not find someone
  // whose industry is literally "Manufacturing".
  industry?: string | null;
  bio?: string | null;
  location?: string | null;
}

export interface PlatformMatch {
  userId: string;
  displayName: string | null;
  avatarUrl: string | null;
  professionalRole: string | null;
  company: string | null;
  industry: string | null;
  /** Their own public offer (what they can help with). Never their wants. */
  theyCanBring: string | null;
  /** True when this member pressed Save on them ("maybe later"). */
  saved: boolean;
  /** strong clears MATCH_THRESHOLD; close is a near fit, shown labelled so a page is never empty. */
  strength: MatchStrength;
  reason: string;
  /** The band, never the fit: 1 for strong, 0.5 for close (see SCORE_SHOWN). */
  score: number;
  /** Where a meeting request between the two stands; null when there is none. */
  pokeStatus?: 'pending' | 'accepted' | null;
  /** True when this member sent it, false when they received it. */
  pokeSentByOwner?: boolean | null;
  /** The badge an admin gave them (display only, migration 159), or null. Public: it is on their card. */
  profileBadge: ProfileBadgeKind | null;
}

/**
 * Someone the member asked to meet who has not answered yet (22 Nov 2026, Stefan: "Why are these 5 people suggested
 * to me?"). They are not suggestions any more, so they no longer take For You's places; For You lists them apart, in
 * "Waiting for their answer". Only what their public card shows, and when the member asked.
 */
export interface WaitingRequest {
  userId: string;
  displayName: string | null;
  avatarUrl: string | null;
  professionalRole: string | null;
  company: string | null;
  profileBadge: ProfileBadgeKind | null;
  sentAt: Date;
}

export interface PlatformMatchesResult {
  matches: PlatformMatch[];
  profileIncomplete: boolean;
  /** Part 3 Task 1 (additive): the event's IANA zone (its time reads on that clock) and its image (null: none). */
  nextEvent: { id: string; title: string; scheduledAt: Date; timezone: string; imageUrl: string | null } | null;
  /** The viewer's OWN want, shown back to them on each card. */
  youAreLookingFor: string | null;
  /** The member's own requests still waiting for an answer, newest first, at most WAITING_LIMIT of them (22 Nov 2026). */
  waiting: WaitingRequest[];
  /** How many requests are waiting in all, which can be more than `waiting` holds. */
  waitingCount: number;
  /** True when the member asks for so many kinds of people that For You suggests narrowing it (BROAD_WANTS). */
  wantsBroad: boolean;
}

// A suggestion must clear this. Strong token overlap qualifies on its own; a
// designation hit (0.6) does for a matching agent, but on For You it needs a
// second signal (DESIGNATION_ALONE_SCORE). Browse mode ("find other people based
// on profiling", the no-match option) relaxes to BROWSE_THRESHOLD.
export const MATCH_THRESHOLD = 0.45;
export const BROWSE_THRESHOLD = 0.12;

/**
 * 22 Nov 2026 (Stefan, on For You: "Why are these 5 people suggested to me? makes no sense"). Every card read
 * "You're looking to meet founders, X is a Founder": a designation hit alone scored 0.6, most members are founders,
 * and a member who ticks many kinds of people hits nearly everyone. On a profile-level fit (For You, a profile's
 * match line, the new-member bell) a designation alone is now a close match: strong needs a second signal on their
 * card besides the role (a word of the want in what they do, their industry or company, or the place the want names).
 * A matching agent's want is one focused search ("developers"), so there a designation alone is still strong.
 */
export const DESIGNATION_ALONE_SCORE = 0.4;

/** This many kinds of people asked for (of the ~22 in ROLE_TAXONOMY) is broad: For You suggests narrowing it. */
export const BROAD_WANTS = 8;

/** The most waiting requests one For You answer carries; waitingCount says how many there are in all. */
export const WAITING_LIMIT = 100;

// ── The fit rule (pure — unit-tested directly) ───────────────────────────────

// What A wants, as free text. who_i_want_to_meet is the primary signal; intent
// and goals often carry the same information phrased differently.
function wantSources(p: IntentProfile): Array<string | null | undefined> {
  return [p.whoIWantToMeet, p.myIntent, p.whyIWantToMeet, flatten(p.goals)];
}

// What B is / offers. Stefan: "what B is or offers".
function offerSources(p: IntentProfile): Array<string | null | undefined> {
  return [...strongOfferSources(p), ...curiositySources(p)];
}

/** Who they are and what they can do: counts always. */
function strongOfferSources(p: IntentProfile): Array<string | null | undefined> {
  return [
    flatten(p.professionalRole), p.jobTitle, p.company,
    p.expertiseText, p.whatICanHelpWith,
    // W4 recall: who they are also lives in these fields — an industry match
    // ("manufacturing") or a self-description in the bio should count.
    p.industry, p.bio, p.location,
  ];
}

/**
 * What they do, beyond their title: the public fields a second signal is read from (22 Nov 2026). The role and job
 * title are left out: they are what the designation already matched, so they cannot also be the second reason.
 */
function doesSources(p: IntentProfile): Array<string | null | undefined> {
  return [p.company, p.expertiseText, p.whatICanHelpWith, p.industry, p.bio, p.location];
}

/**
 * Words for a kind of person that no designation bucket holds ("business leaders", "serial entrepreneurs"), and the
 * words that only describe one ("experienced", "seasoned"). Neither says what someone does.
 */
const PERSON_KIND = /^(entrepreneur|leader|expert|specialist|businessm[ae]n|businesswom[ae]n)s?$|^(experienced|seasoned|successful|serial|aspiring|established)$/;

/** A word that names or describes a kind of person ("founders", "ceo", "marketing"): the designation's business, never a second signal. */
function isRoleWord(w: string): boolean {
  return PERSON_KIND.test(w) || normalizeDesignation(w) !== null || designationsWanted(w).length > 0;
}

/**
 * The matched words as their card has them, in the order it has them, words that stand side by side kept together
 * ("early stage", "lead generation"): read word by word, "early, stage" said nothing. Lower case, as tokens are.
 */
export function cardPhrases(sources: Array<string | null | undefined>, matched: Set<string>, max: number): string[] {
  const phrases: string[] = [];
  // A comma, a full stop or a slash ends a phrase: "Strategy, Lead Generation" is two things, not one.
  const clauses = sources.map(fuseCompoundSenses).flatMap(t => (t ? t.toLowerCase().split(/[^a-z0-9\s-]+/) : []));
  for (const clause of clauses) {
    let run: string[] = [];
    for (const w of [...clause.split(/[^a-z0-9]+/), '']) {
      if (matched.has(w)) { run.push(w); continue; }
      if (run.length) phrases.push(run.join(' '));
      run = [];
    }
  }
  return [...new Set(phrases)].slice(0, max);
}

/** "growth", "growth and strategy", "growth, strategy and fintech". */
function wordList(words: string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** What they are curious about: counts unless it repeats their own want (15 Sep 2026). */
function curiositySources(p: IntentProfile): Array<string | null | undefined> {
  return [p.whatICareAbout, flatten(p.interests)];
}

/**
 * 15 Sep 2026: compounds whose second word means something else on its own.
 * "business development" is sales, not software; fused so its "development"
 * never reads as a developer. "software development", "product development"
 * and "web development" are left alone: those are developers.
 */
const COMPOUND_SENSES = /\b(business|sales|biz|leadership|personal|professional|organi[sz]ational|talent|career|community|partnership|market|team|people|self)[\s-]+(development|developer|developers)\b/gi;
export function fuseCompoundSenses(text: string | null | undefined): string | null | undefined {
  if (!text) return text;
  return text.replace(COMPOUND_SENSES, (_m, a: string, b: string) => `${a}${b}`.toLowerCase());
}

function flatten(v: unknown, sep = ' '): string | null {
  if (v == null) return null;
  if (Array.isArray(v)) return v.filter(Boolean).join(sep) || null;
  return String(v);
}

/** The role as shown to humans (cards, reasons): "Founder, Investor". */
export function displayRole(p: IntentProfile): string | null {
  return flatten(p.professionalRole, ', ') || p.jobTitle;
}

// The want side reads the SAME taxonomy the person side does (ROLE_TAXONOMY in
// intent-signals). A second, rival list lived here until 3 Aug 2026: it had 8
// buckets to that one's 12 and no developer bucket at all, so "find me
// developers" could never score a role match and fell through to loose word
// overlap — which is how a Developers agent surfaced a CEO.

export function wantedDesignations(p: IntentProfile): Array<{ key: string; label: string }> {
  return wantedDesignationsFrom(wantSources(p));
}

/** Same scan over raw want-text, so a matching agent can use it (Wave 2). */
export function wantedDesignationsFrom(
  wants: Array<string | null | undefined>,
): Array<{ key: string; label: string }> {
  return designationsWanted(wants.filter(Boolean).join(' '));
}

/**
 * Stefan's one-way rule, scored. Returns 0 when there is no fit; the reason is
 * human-readable and shown on the match card, to the member whose want it states.
 * It never goes into a meeting request: the other member reads that. The reason
 * names only what is on the other member's public card: their private interests
 * can raise the score, and are never quoted.
 */
export function scoreFit(
  me: IntentProfile,
  other: IntentProfile,
  generic?: Set<string>,
  /** The pool's word rarity (29 Nov 2026); without it no word counts as rare, as before. */
  rarity?: WordRarity,
): ScoredFit {
  // A member's profile wants are usually many kinds of people at once, so a designation alone is a close match here
  // (22 Nov 2026, DESIGNATION_ALONE_SCORE). Every profile-level reader goes through this: For You, the mutual-fit
  // order, a profile's match line and the new-member bell, so they all agree on what is strong.
  const f = analyzeWants(wantSources(me), other, generic, undefined, { designationAloneIsClose: true, rarity, viewerId: me.id });
  return scored(f, formatForSeeker);
}

/**
 * A fit as its readers get it. `specific` is how many rare words of the member's own their card has (wordRarity): For
 * You puts people with more of them first, before the score.
 */
export interface ScoredFit {
  score: number;
  reason: string;
  specific: number;
}

function scored(f: WantFit, format: (f: WantFit) => string): ScoredFit {
  return { score: f.score, reason: f.score <= 0 ? '' : format(f), specific: f.specificWords.length };
}

/** How one want is judged. */
interface FitRules {
  /** A designation with no second signal scores DESIGNATION_ALONE_SCORE, a close match (profile-level wants only). */
  designationAloneIsClose?: boolean;
  /** The pool's word rarity: a rare word of the member's own makes a strong match (RARE_WORD_SCORE). */
  rarity?: WordRarity;
  /** The member whose want this is, never counted on the cards a rare word is on. */
  viewerId?: string;
}

/**
 * Words that most profiles on the network share (11 Sep 2026, Ali: three
 * consultants were "close matches" for a fish-farming agent because "hands",
 * from "hands-on", was the one word they had in common). A term present in a
 * quarter or more of the candidates says nothing about a fit, so the scorer
 * ignores it. Needs a real sample (8+ candidates) before it judges anything.
 */
/** A word on this share of the pool's cards or more says nothing about a fit (genericOfferTerms). */
export const GENERIC_SHARE = 0.25;

export function genericOfferTerms(candidates: IntentProfile[], minShare = GENERIC_SHARE, minCount = 8): Set<string> {
  const generic = new Set<string>();
  if (candidates.length < minCount) return generic;
  const df = new Map<string, number>();
  for (const c of candidates) {
    for (const t of tokenizeTerms(offerSources(c))) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const cutoff = Math.ceil(candidates.length * minShare);
  for (const [t, n] of df) if (n >= cutoff) generic.add(t);
  return generic;
}

// ── The member's own specific words (29 Nov 2026) ────────────────────────────
//
// Found in the 29 Nov production smoke. Q1 is the member's own sentence and the tick boxes are optional, and Stefan's
// point is that the ticks are "non specific": what someone writes about who they want to meet is what should count.
// Yet one shared word scored 0.7 x 0.5 = 0.35, a close match, while a founder whose card shared a tick's word
// ("venture", "capital") scored 1.0, so the one person whose card had the specific word the member wrote fell out of
// the top 10. Now a word of the member's own that is RARE in the pool makes the person a strong match
// (RARE_WORD_SCORE), and For You puts them before everyone who matches only on ticks and common words.
//
// Rarity is document frequency over the pool the request already loaded (For You's candidates, an agent's
// candidates, the members the newcomer bell reads): how many cards have the word or a related form of it. The
// cutoff, from the numbers we have: production holds about 100 members and For You shows 10 cards. A word on one
// card in twenty (RARE_SHARE, 5 of 100) still names a niche; genericOfferTerms already calls a word on one card in
// four generic, and the words in between keep the score they had. At least RARE_MIN_CARDS (2), so a small pool can
// have a word two people share; at most RARE_MAX_CARDS (10, one For You page), so a word that reaches more people
// than fit on the page is never rare, however big the network grows. Below RARE_MIN_POOL (8, the sample
// genericOfferTerms needs) every word would look rare, so nothing is. Counting, never sampling: deterministic.
//
// Never rare: a word a tick box wrote (TICK_WANT_WORDS), a word that names a kind of person (isRoleWord), a word of
// fewer than RARE_MIN_LENGTH letters, a filler word (tokenizeTerms' stop list, and its verbs in any form: "runs",
// "knows", found in the local smoke) or a generic one. The hit must be on their public card (role, title, company,
// expertise, what they can help with, industry, bio), never in their private curiosity fields (15 Sep, 5 Oct 2026),
// and never their location: a place the want names is a strict constraint with its own note (want-constraints). A
// word that only a synonym brought in is not the member's own word, so it is never rare either (15 Sep 2026).

export const RARE_SHARE = 0.05;
export const RARE_MIN_CARDS = 2;
export const RARE_MAX_CARDS = 10;
export const RARE_MIN_POOL = 8;
export const RARE_MIN_LENGTH = 4;
/** A rare word of their own is a strong match on its own, above a designation alone for an agent (0.6). */
export const RARE_WORD_SCORE = 0.75;

/** How rare each word is on the cards of one pool of people. */
export interface WordRarity {
  /** On at least one card and at most rareCutoff of them. `exceptId`, the member when the pool holds them, is not counted. */
  isRare(word: string, exceptId?: string): boolean;
}

/** The most cards a rare word may be on, in a pool of `poolSize` people. */
export function rareCutoff(poolSize: number): number {
  return Math.min(RARE_MAX_CARDS, Math.max(RARE_MIN_CARDS, Math.floor(poolSize * RARE_SHARE)));
}

/** Their public card, as rarity reads it: strongOfferSources without the location. */
function rarityCardSources(p: IntentProfile): Array<string | null | undefined> {
  return [flatten(p.professionalRole), p.jobTitle, p.company, p.expertiseText, p.whatICanHelpWith, p.industry, p.bio];
}

const cardTokens = (p: IntentProfile): string[] => tokenizeTerms(rarityCardSources(p).map(fuseCompoundSenses));

/** A word of the member's own that can be rare: not a tick's, not a kind of person, not a stop-list verb in any form, not short. */
function canBeRare(w: string): boolean {
  return w.length >= RARE_MIN_LENGTH && !TICK_WANT_WORDS.has(w) && !isRoleWord(w) && !isVerbForm(w);
}

/**
 * The rarity of words over one pool. Two related words always share their first three letters (isRelatedTerm: the
 * same stem, a short ending, or the same first seven), so the cards are indexed by those and a word is only compared
 * with the tokens that could be related to it; each word's count is worked out once. Undefined for a pool too small
 * to judge (RARE_MIN_POOL): no word is rare there, and every reader scores as it did before.
 */
export function wordRarity(pool: IntentProfile[]): WordRarity | undefined {
  if (pool.length < RARE_MIN_POOL) return undefined;
  const ids = new Set(pool.map(p => p.id));
  const byPrefix = new Map<string, Map<string, Set<string>>>();
  for (const p of pool) {
    for (const t of cardTokens(p)) {
      const tokens = byPrefix.get(t.slice(0, 3)) ?? new Map<string, Set<string>>();
      tokens.set(t, (tokens.get(t) ?? new Set<string>()).add(p.id));
      byPrefix.set(t.slice(0, 3), tokens);
    }
  }
  const holders = new Map<string, Set<string>>();
  const cardsWith = (w: string): Set<string> => {
    const known = holders.get(w);
    if (known) return known;
    const found = new Set<string>();
    for (const [t, holding] of byPrefix.get(w.slice(0, 3)) ?? []) {
      if (isRelatedTerm(w, t)) for (const id of holding) found.add(id);
    }
    holders.set(w, found);
    return found;
  };
  return {
    isRare(word: string, exceptId?: string): boolean {
      const has = cardsWith(word);
      const cards = has.size - (exceptId && has.has(exceptId) ? 1 : 0);
      const poolSize = ids.size - (exceptId && ids.has(exceptId) ? 1 : 0);
      return cards >= 1 && cards <= rareCutoff(poolSize);
    },
  };
}

// ── The same rarity for one profile (29 Nov 2026) ────────────────────────────
//
// A profile's match line scores one card and has no pool loaded, so a person For You showed as a strong match read
// as a close one on their profile. loadPoolRarity asks the database for the counts For You's wordRarity would make
// over the same pool (candidateEligibilitySql), for the viewer's words that are on this card only: none on the card,
// no query. The query sends back only the card words that start like one of those words (relatedPrefix: every related
// word does), each with how many cards have it and the first few of them, plus how many cards offer each word at all
// (for the generic cut). The exact relatedness, the generic cut and the rarity cut are then the same code as For You's.

/** A word on more cards than this is not rare whatever else is true, so no more of its cards are needed. */
const RARITY_IDS_PER_WORD = RARE_MAX_CARDS + 1;
/** A guard on the rows the rarity query sends back; never reached by the few words of one want. */
const RARITY_ROWS_MAX = 2000;
/** COMPOUND_SENSES as Postgres writes a word boundary. */
const COMPOUND_SENSES_PG = COMPOUND_SENSES.source.replace(/\\b/g, '\\y');

interface PoolCounts {
  poolSize: number;
  tokens: Array<{ token: string; cards: number; ids: string[] }>;
  offerCounts: Record<string, number>;
}

/** wordRarity's answer, from the pool's counts: the same cuts, the same relatedness. Undefined below RARE_MIN_POOL. */
function rarityFromCounts(c: PoolCounts): WordRarity | undefined {
  if (c.poolSize < RARE_MIN_POOL) return undefined;
  const genericAt = Math.ceil(c.poolSize * GENERIC_SHARE);
  const cutoff = rareCutoff(c.poolSize);
  // Only what tokenizeTerms would keep as a word of the card ("network" is a stop word, "ab" too short).
  const cardWords = c.tokens.filter(t => tokenizeTerms([t.token])[0] === t.token);
  return {
    isRare(word: string): boolean {
      const offered = c.offerCounts[word];
      // Not asked about, or generic in the pool (genericOfferTerms): For You never weighs it.
      if (offered === undefined || offered >= genericAt) return false;
      const related = cardWords.filter(t => isRelatedTerm(word, t.token));
      if (related.some(t => t.cards > cutoff)) return false;
      const cards = new Set(related.flatMap(t => t.ids)).size;
      return cards >= 1 && cards <= cutoff;
    },
  };
}

/**
 * The rarity For You would read for `viewer`'s words on `card` (a public card): one bounded query, made only when one
 * of the viewer's own words is on the card. A failed read is logged and the line is scored as before.
 */
export async function loadPoolRarity(viewer: IntentProfile, card: IntentProfile): Promise<WordRarity | undefined> {
  const onCard = cardTokens(card);
  const words = tokenizeTerms(wantSources(viewer)).filter(w => canBeRare(w) && onCard.some(o => isRelatedTerm(w, o)));
  if (!words.length) return undefined;
  const patterns = [...new Set(words.map(w => `${relatedPrefix(w)}%`))];
  try {
    const r = await query<PoolCounts>(
      `WITH pool AS (
         SELECT u.id,
                regexp_replace(lower(concat_ws(' | ', array_to_string(u.professional_role, ' '), u.job_title, u.company,
                  u.expertise_text, u.what_i_can_help_with, u.industry, u.bio)), $6, '\\1\\2', 'g') AS card,
                lower(concat_ws(' | ', array_to_string(u.professional_role, ' '), u.job_title, u.company, u.expertise_text,
                  u.what_i_can_help_with, u.industry, u.bio, u.location, u.what_i_care_about, array_to_string(u.interests, ' '))) AS offer
           FROM users u
           LEFT JOIN person_responses pr ON pr.user_id = $1 AND pr.target_user_id = u.id
          WHERE u.id <> $1
       AND u.status = 'active'
       AND u.onboarding_completed = true
       AND u.profile_visible = true
       -- Part 2, Task 3: members only; an event guest is never listed.
       AND u.account_kind = 'member'
       -- 5 Oct 2026: Pass means "not relevant" and hides the person from the
       -- member's own suggestions until it is undone. Only the member's OWN
       -- response counts (pr is joined on the member's id), so being passed on
       -- by someone never hides that someone from you. Save keeps the person.
       AND (pr.response IS NULL OR pr.response <> 'passed')
       -- 10 Nov 2026 (spec item 5): people the member is already in touch with are not
       -- introduced again. See notAlreadyInTouchSql for the exact rule.
       AND ${notAlreadyInTouchSql('$1', 'u')}
       -- 10 Nov 2026: someone the member marked "Already met" (outside the platform) is not suggested either.
       AND ${notMarkedMetSql('$1', 'u')}
       -- 22 Sep 2026: a DECLINED request hides someone. This used to drop
       -- anyone with a request in either direction at any status, so pressing
       -- "I want to meet" made that person vanish off the page — the member
       -- got no lasting sign that anything had happened, which is the whole of
       -- Shradha's "nothing happened" complaint.
       -- 22 Nov 2026: a request the member SENT that is still waiting takes the
       -- person off the suggestions too, into For You's "Waiting for their answer"
       -- row (loadWaiting), the lasting sign. The searches keep them, badged.
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes ws
         WHERE ws.status = 'pending' AND ws.sender_id = $1 AND ws.recipient_id = u.id)
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes p
         WHERE p.status = 'declined'
           AND ((p.sender_id = $1 AND p.recipient_id = u.id)
             OR (p.sender_id = u.id AND p.recipient_id = $1)))
       AND NOT EXISTS (
         SELECT 1 FROM user_blocks b
         WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
            OR (b.blocker_id = u.id AND b.blocked_id = $1))
       ),
       card_words AS (
         SELECT DISTINCT p.id, w.word
           FROM pool p CROSS JOIN LATERAL regexp_split_to_table(p.card, '[^a-z0-9]+') AS w(word)
          WHERE w.word LIKE ANY ($2::text[])
       )
       SELECT (SELECT count(*) FROM pool)::int AS "poolSize",
              COALESCE((SELECT json_agg(t ORDER BY t.token) FROM (
                SELECT word AS token, count(*)::int AS cards, (array_agg(id::text ORDER BY id))[1:$3] AS ids
                  FROM card_words GROUP BY word ORDER BY word LIMIT $4) t), '[]'::json) AS tokens,
              COALESCE((SELECT json_object_agg(a.word, a.n) FROM (
                SELECT q.word, count(p.id)::int AS n
                  FROM unnest($5::text[]) AS q(word)
                  LEFT JOIN pool p ON p.offer ~ ('(^|[^a-z0-9])' || q.word || '([^a-z0-9]|$)')
                 GROUP BY q.word) a), '{}'::json) AS "offerCounts"`,
      [viewer.id, patterns, RARITY_IDS_PER_WORD, RARITY_ROWS_MAX, words, COMPOUND_SENSES_PG],
    );
    const counts = r.rows[0];
    if (!counts) return undefined;
    if (counts.tokens.length >= RARITY_ROWS_MAX) {
      logger.warn({ viewerId: viewer.id, words: words.length }, 'Rarity query reached its row guard; the profile line is scored without rarity');
      return undefined;
    }
    return rarityFromCounts(counts);
  } catch (err) {
    logger.warn({ err, viewerId: viewer.id }, 'Reading the pool rarity failed (non-fatal); the profile line is scored without it');
    return undefined;
  }
}

/**
 * The same rule, with the want side supplied directly instead of read off a
 * user row. Wave 2 (matching agents): a member holds several concurrent wants,
 * each its own agent, so the thing being matched is a want-text — not a person.
 * `scoreFit` is now a thin wrapper, keeping the profile-level behaviour and its
 * tests exactly as they were.
 */
export function scoreWants(
  wants: Array<string | null | undefined>,
  other: IntentProfile,
  generic?: Set<string>,
  own?: Array<string | null | undefined>,
  /** The pool's word rarity and the owner of the want (29 Nov 2026). A search's own text is the member's words. */
  specificity?: { rarity?: WordRarity; viewerId?: string },
): ScoredFit {
  const f = analyzeWants(wants, other, generic, own, { ...specificity });
  return scored(f, formatForSeeker);
}

/**
 * The SAME fit, as REASON's line on an introduction: the sender is the one doing
 * the looking, and the person found is named in the third person:
 *
 *   seeker:       "You're looking to meet developers — jack rajaa is a frontend engineer"
 *   introduction: "Raja Ali King is looking to meet developers, and jack is a frontend engineer"
 *
 * Until 5 Aug the introduction scored the RECIPIENT's wants instead, which reads
 * fine but states the wrong cause: jack was told "you're looking to meet founders"
 * when what actually reached him was Ali's Developers agent. Same facts, wrong
 * reason — so the flip is done in the wording, not by swapping whose want it is.
 *
 * 30 Oct 2026 (Stefan: "It looks like the sender wrote it"): the line is REASON's
 * own, kept apart from the member's note, and read by BOTH people, on the request
 * and in the conversation once it is accepted. Addressed to the recipient ("you're
 * a Founder") it told the sender they were a Founder, so it names both people,
 * with no em dash. The recipient is named by their first name.
 */
export function scoreWantsForRecipient(
  wants: Array<string | null | undefined>,
  recipient: IntentProfile,
  senderName: string,
  own?: Array<string | null | undefined>,
): { score: number; reason: string } {
  const f = analyzeWants(wants, recipient, undefined, own);
  const recipientName = recipient.firstName?.trim() || f.name;
  return { score: f.score, reason: f.score <= 0 ? '' : formatForIntroduction(f, senderName, recipientName) };
}

interface WantFit {
  score: number;
  /** "developers and engineers" — the bucket that matched, if any. */
  designationLabel: string | null;
  /** The title that actually produced the hit ("frontend engineer"). */
  matchedTitle: string | null;
  sharedTerms: string[];
  /**
   * With a designation: the words on their card, beyond the title, that the want also reached ("growth", "fintech"),
   * so the reason names what fits and not only the kind of person (22 Nov 2026). Public fields only.
   */
  alsoTerms: string[];
  name: string;
  /** The explicit place in the want that this person satisfies: a country ("united states"), a city or a region's key ("europe"). */
  placeMatched: string | null;
  /** The want asked for N+ years but this profile doesn't state its years. */
  yearsUnknown: boolean;
  /** The member's own words that are rare in the pool and on their public card (29 Nov 2026). */
  specificWords: string[];
}

const article = (w: string) => (/^[aeiou]/i.test(w) ? 'an' : 'a');

/** Append what the explicit constraints contributed, so the card is honest
 *  about WHY someone is here (and about what we couldn't verify). */
function withConstraintNotes(base: string, f: WantFit, unstated = `they don't state their years of experience`): string {
  const notes: string[] = [];
  // A region says what the member wrote ("in DACH", "in the Nordics"), a country or city is capitalised properly.
  if (f.placeMatched) notes.push(`in ${placeLabel(f.placeMatched)}`);
  if (f.yearsUnknown) notes.push(unstated);
  return notes.length ? `${base} (${notes.join('; ')})` : base;
}

function formatForSeeker(f: WantFit): string {
  let base: string;
  if (f.designationLabel && f.matchedTitle) {
    base = `You're looking to meet ${f.designationLabel} — ${f.name} is ${article(f.matchedTitle)} ${f.matchedTitle}`;
    if (f.alsoTerms.length) base += `, and their profile mentions ${wordList(f.alsoTerms)}`;
  } else if (f.designationLabel) {
    base = `You're looking to meet ${f.designationLabel} — ${f.name} fits`;
  } else {
    base = f.sharedTerms.length
      ? `What you're looking for matches their profile: ${f.sharedTerms.join(', ')}`
      : `Their profile matches what you're looking for`;
  }
  return withConstraintNotes(base, f);
}

function formatForIntroduction(f: WantFit, senderName: string, recipientName: string): string {
  let base: string;
  if (f.designationLabel && f.matchedTitle) {
    base = `${senderName} is looking to meet ${f.designationLabel}, and ${recipientName} is ${article(f.matchedTitle)} ${f.matchedTitle}`;
  } else if (f.designationLabel) {
    base = `${senderName} is looking to meet ${f.designationLabel}, and ${recipientName} fits`;
  } else {
    base = f.sharedTerms.length
      ? `What ${senderName} is looking for matches ${recipientName}'s profile: ${f.sharedTerms.join(', ')}`
      : `${recipientName}'s profile matches what ${senderName} is looking for`;
  }
  // The note on unstated years is about the recipient, so it names them too (it said "they" to them).
  return withConstraintNotes(base, f, `${recipientName} does not state their years of experience`);
}

/**
 * `own`, when given, is the member's OWN want text; everything else in
 * `wants` (an agent's stored tags, which hold the synonym expansion made at
 * creation) counts as expansion. 15 Sep 2026: without this, a rescore fed the
 * stored tags back as the member's words, and "production" and "industrial"
 * counted as things Ali had asked for.
 */
function analyzeWants(
  wants: Array<string | null | undefined>,
  other: IntentProfile,
  generic?: Set<string>,
  own?: Array<string | null | undefined>,
  rules: FitRules = {},
): WantFit {
  const name = other.displayName || 'They';
  const none: WantFit = { score: 0, designationLabel: null, matchedTitle: null, sharedTerms: [], alsoTerms: [], name, placeMatched: null, yearsUnknown: false, specificWords: [] };

  // Explicit constraints (Stefan, 9 Sep 2026): a place or a minimum experience
  // named in the want is STRICT and never widened — "manufacturer in US with 20
  // years experience" must not surface someone in Germany, or someone who
  // states 5 years. (Unstated years can't be verified: kept, demoted, flagged.)
  const constraints = extractConstraints(wants);
  const check = checkConstraints(constraints, other);
  if (check.locationOk === false || check.yearsOk === false) return none;

  // The CATEGORY is matched by meaning: synonyms applied at score time (not
  // only when an agent was created) and related word forms, so "manufacturer"
  // reaches "industrial fabrication" and "developers" reaches "development".
  // 15 Sep 2026 (Ali's "Manufacturers and suppliers" agent): the expansion
  // brought in "production" and "industrial", and one of those words alone
  // made a podcast strategist ("podcast production") and a climate investor
  // (interest: "industrial disruptors") close matches. A word only a synonym
  // brought in, hitting one word of a profile, is not a match on its own: it
  // needs company, a hit on the member's own words, a second synonym, or a
  // designation. The member's own words and multi-word synonym hits
  // ("industrial fabrication, machining") score exactly as before.
  const ownTokens = tokenizeTerms(own ?? wants).filter(t => !generic?.has(t));
  const expandedTokens = tokenizeTerms([...wants, ...expandWantTags(wants)]).filter(t => !generic?.has(t) && !ownTokens.includes(t));
  const wantTokens = [...ownTokens, ...expandedTokens];
  // 15 Sep 2026 (Raja's "manufacturing" agent found Ali Hamzaa, an AWS
  // engineer who wants to LEARN about manufacturing): the extractor writes
  // what a member is curious about into interests and what_i_care_about, and
  // for a member whose curiosity is the very thing they came to find, those
  // fields repeat their want. A word the member is looking for is not
  // something they are. Curiosity fields count only where the word is not
  // also in their own wants; the strong identity fields (title, roles,
  // company, industry, expertise, what they can help with, bio) count always,
  // so a manufacturer who also wants to meet manufacturers still matches.
  // "business development", "sales development", "leadership development"
  // are one thing each, and none of them is a developer: fused into a single
  // token before tokenizing, so the bare word never reaches the developer want.
  const strongOffer = tokenizeTerms(strongOfferSources(other).map(fuseCompoundSenses));
  const curiosity = tokenizeTerms(curiositySources(other).map(fuseCompoundSenses));
  const theirWants = new Set(tokenizeTerms(wantSources(other)));
  const offerTokens = [...new Set([...strongOffer, ...curiosity.filter(t => !theirWants.has(t))])];
  const overlap = termOverlapRelated(wantTokens, offerTokens);
  const ownHits = ownTokens.filter(w => offerTokens.some(o => isRelatedTerm(w, o))).length;
  const expandedHits = expandedTokens.filter(w => offerTokens.some(o => isRelatedTerm(w, o))).length;

  // Designation direction: I want founders + they are a founder. A person can
  // hold SEVERAL roles (professional_role is text[]), and they count as each
  // of them — so bucket every role separately, not the concatenated string
  // (where the first rule in the list would always win).
  const roleValues = Array.isArray(other.professionalRole)
    ? other.professionalRole
    : [flatten(other.professionalRole)];
  // Keep the TITLE that produced each designation, not just the bucket. The
  // reason below names it, so "you want developers, X is a Manager" (matched on
  // a job title of "frontend engineer" while displaying a role of "Manager")
  // can no longer contradict itself.
  const titleByDesignation = new Map<string, string>();
  // 13 Aug (B1): a title the member STATED is the most specific thing we know,
  // so it names the introduction ahead of a generic role bucket. An inferred
  // one (enrichment's proposal, accepted unchanged) or an unknown provenance
  // keeps roles first, so a guess never becomes the reason we give when a
  // stated role covers the same bucket. Scoring is unchanged either way.
  const ordered = other.jobTitleSource === 'stated'
    ? [other.jobTitle, ...roleValues]
    : [...roleValues, other.jobTitle];
  for (const r of ordered) {
    const title = typeof r === 'string' ? r.trim() : null;
    if (!title) continue;
    const key = normalizeDesignation(title);
    if (key && !titleByDesignation.has(key)) titleByDesignation.set(key, title);
  }
  const wanted = wantedDesignationsFrom(wants);
  const designationHit = wanted.find(w => titleByDesignation.has(w.key)) ?? null;
  const matchedTitle = designationHit ? titleByDesignation.get(designationHit.key)! : null;

  // 22 Nov 2026: the second signal a designation needs on a profile-level fit (DESIGNATION_ALONE_SCORE). A word of
  // the want that is not itself a kind of person, found in what they do beyond their title (doesSources), read with
  // the same rule as above: one of the member's own words, or two that only a synonym brought in. Or the place the
  // want names. Each is on their public card, so the reason can name it.
  // Neither side of a hit may be a kind of person ("advisors" reaching "advisor", "management" reaching "managers"),
  // nor a word of the title the reason already names.
  const titleTokens = new Set(tokenizeTerms([matchedTitle]));
  const doesTokens = tokenizeTerms(doesSources(other).map(fuseCompoundSenses)).filter(o => !isRoleWord(o) && !titleTokens.has(o));
  const cardWordFor = (w: string) => (isRoleWord(w) ? undefined : doesTokens.find(o => isRelatedTerm(w, o)));
  const ownAlso = ownTokens.map(cardWordFor).filter((o): o is string => !!o);
  const expandedAlso = expandedTokens.map(cardWordFor).filter((o): o is string => !!o);
  const placeMatched = check.locationOk ? matchedPlace(constraints, other) : null;
  const secondSignal = ownAlso.length > 0 || expandedAlso.length >= 2 || placeMatched !== null;

  // 29 Nov 2026: the member's own words that few cards in the pool have, found on this card (see wordRarity). Only
  // ownTokens, so never a word a synonym brought in; only the public card, so the reason below can name it.
  const { rarity } = rules;
  const publicTokens = rarity ? cardTokens(other) : [];
  const specificWords = rarity
    ? ownTokens.filter(w => canBeRare(w) && publicTokens.some(o => isRelatedTerm(w, o)) && rarity.isRare(w, rules.viewerId))
    : [];

  let score = 0.7 * overlap + (designationHit ? 0.6 : 0);
  if (!designationHit && ownHits === 0 && expandedHits === 1) return none;
  if (designationHit && rules.designationAloneIsClose && !secondSignal) score = Math.min(score, DESIGNATION_ALONE_SCORE);
  if (specificWords.length) score = Math.max(score, RARE_WORD_SCORE);
  // A required experience the profile doesn't state: keep them, but below
  // anyone who does state it, and say so on the card.
  if (check.yearsUnknown) score *= 0.85;
  // Name the title that actually matched; fall back to their headline role.
  const role = matchedTitle || displayRole(other);
  // 5 Oct 2026: the words the reason NAMES come from the public card only (the strong
  // sources), never from the curiosity fields. Those are private to their owner, and the
  // want is matched on its synonyms too ("manufacturers" reaches "production" and
  // "industrial"), so naming a synonym that only an interest contained spelled that
  // interest out to whoever read the reason. The interests still count towards the score
  // above, so nobody loses a match; with no public word to name, the reason is the
  // general sentence.
  // The member's rare words, which made the match, are named first (29 Nov 2026); they are on the public card.
  const shared = designationHit
    ? []
    : [...specificWords, ...wantTokens.filter(w => !specificWords.includes(w) && strongOffer.some(o => isRelatedTerm(w, o)))].slice(0, 3);

  return {
    score: Math.min(1, score),
    designationLabel: designationHit ? designationHit.label : null,
    matchedTitle: designationHit && role ? role : null,
    sharedTerms: shared,
    // Their own words, as their card has them, the member's own words first; none when they did not count.
    // A place the want names is said by its own note ("(in Germany)"), so their location is not named twice.
    alsoTerms: designationHit && secondSignal
      ? cardPhrases(doesSources(other).filter(s => !placeMatched || s !== other.location), new Set([...ownAlso, ...expandedAlso]), 3)
      : [],
    name,
    // The place THIS person satisfies, not merely the first the want names: "Germany or the Nordics"
    // says "the Nordics" for someone in Stockholm.
    placeMatched,
    yearsUnknown: check.yearsUnknown,
    specificWords,
  };
}

/**
 * A strong fit both ways. One way is the score the candidate was chosen by: what the member
 * wants, against who the candidate is and offers. The other way is the same scorer turned round:
 * what the candidate wants, read off the row already loaded, against who the member is and
 * offers. The candidate's wants are private (9 Sep 2026), so the answer only orders the list:
 * it is never worded and never put on a card.
 *
 * Someone who passed on the member ("not relevant") is not a mutual fit, whatever their wants
 * say: they are not lifted, and they keep the place today's order gives them.
 */
function isMutualFit(
  member: IntentProfile,
  candidate: IntentProfile & { passedOnMember?: boolean | null },
  oneWayScore: number,
  generic: Set<string>,
): boolean {
  if (candidate.passedOnMember === true) return false;
  return oneWayScore >= MATCH_THRESHOLD && scoreFit(candidate, member, generic).score >= MATCH_THRESHOLD;
}

/**
 * The people already chosen, mutual fits first. Nobody is added or dropped, and within each
 * group the order is the one they came in, best one-way score first.
 *
 * 29 Nov 2026: the lift works inside each run of people with the same number of the member's
 * rare words (`chosen` comes sorted by it), so it never puts someone who fits only the ticks
 * above someone whose card has the specific thing the member wrote.
 */
function mutualFitsFirst<T extends { c: IntentProfile & { passedOnMember?: boolean | null }; fit: { score: number; specific: number } }>(
  chosen: T[],
  member: IntentProfile,
  generic: Set<string>,
): T[] {
  const out: T[] = [];
  for (let start = 0; start < chosen.length;) {
    let end = start;
    while (end < chosen.length && chosen[end].fit.specific === chosen[start].fit.specific) end++;
    const mutual: T[] = [];
    const oneWay: T[] = [];
    for (const x of chosen.slice(start, end)) {
      if (isMutualFit(member, x.c, x.fit.score, generic)) mutual.push(x);
      else oneWay.push(x);
    }
    out.push(...mutual, ...oneWay);
    start = end;
  }
  return out;
}

/**
 * The score a card carries: its band, never its fit (final review, 21 Oct 2026). A lifted card can
 * fit less than the card below it, and inside a run of equal fits the order is by id, so any number
 * that follows the fit (even one masked to never rise down the list) marks a lifted card as someone
 * whose private wants fit the member (ruling R8). No screen reads the number; the band keeps the field.
 */
const SCORE_SHOWN: Record<MatchStrength, number> = { strong: 1, close: 0.5 };

/** Strong clears MATCH_THRESHOLD; anything shown below it is a close match. */
const strengthOf = (score: number): MatchStrength => (score >= MATCH_THRESHOLD ? 'strong' : 'close');

// ── Data access ──────────────────────────────────────────────────────────────

const PROFILE_COLUMNS = `
  u.id, u.display_name AS "displayName", u.first_name AS "firstName", u.avatar_url AS "avatarUrl",
  u.professional_role AS "professionalRole", u.job_title AS "jobTitle", u.profile_line AS "profileLine",
  u.job_title_source AS "jobTitleSource",
  u.company, u.expertise_text AS "expertiseText",
  u.what_i_can_help_with AS "whatICanHelpWith",
  u.what_i_care_about AS "whatICareAbout",
  u.goals, u.interests, u.my_intent AS "myIntent",
  u.who_i_want_to_meet AS "whoIWantToMeet",
  u.why_i_want_to_meet AS "whyIWantToMeet",
  u.industry, u.bio, u.location`;

export async function loadProfile(userId: string): Promise<(IntentProfile & { onboardingCompleted: boolean }) | null> {
  const r = await query<IntentProfile & { onboardingCompleted: boolean }>(
    `SELECT ${PROFILE_COLUMNS}, u.onboarding_completed AS "onboardingCompleted"
     FROM users u WHERE u.id = $1`,
    [userId],
  );
  return r.rows[0] ?? null;
}

/** A candidate as loadCandidates reads them. */
export type CandidateRow = IntentProfile & {
  pokeStatus: 'pending' | 'accepted' | null;
  pokeSentByOwner: boolean | null;
  saved: boolean | null;
  /** They passed on the member. Only keeps them from being lifted as a mutual fit; never on a card. */
  passedOnMember: boolean | null;
  profileBadge?: ProfileBadgeKind | null;
  /** Pods, circles and events the two share (22 Nov 2026). Orders equal fits only; never on a card. */
  sharedContext?: number | null;
  /** users.last_active_at. Orders equal fits only, in coarse steps (activityStep); never on a card. */
  lastActiveAt?: Date | string | null;
};

// ── The order of equal fits (22 Nov 2026) ────────────────────────────────────
//
// Among people with the same fit the order used to be their ids, which reads as random to a person and made the
// same founders take the first places for everyone, every day. Now, in turn: what the two already share (pods,
// circles, events), how complete the person's card is (a photo, something they can bring), how lately they were
// active, and last a rotation that is the same all day for one member and moves on the next (a hash of the member,
// the person and the UTC date). It decides ties only, so a better fit always comes first, and none of it is shown:
// a card's score stays its band.

/** 2 when active this week, 1 this month, 0 before or never. Coarse, so a minute's difference never reorders anyone. */
export function activityStep(lastActiveAt: Date | string | null | undefined, now: Date): number {
  if (!lastActiveAt) return 0;
  const days = (now.getTime() - new Date(lastActiveAt).getTime()) / 86_400_000;
  return days <= 7 ? 2 : days <= 30 ? 1 : 0;
}

/** A photo, and something they can bring: 0 to 2. */
export function cardCompleteness(c: IntentProfile): number {
  return (c.avatarUrl?.trim() ? 1 : 0) + (canBring(c) ? 1 : 0);
}

/** The same number all UTC day for this member and this person, a different one the next day. */
export function dailyRotation(memberId: string, candidateId: string, now: Date): number {
  return createHash('sha256').update(`${memberId}:${candidateId}:${now.toISOString().slice(0, 10)}`).digest().readUInt32BE(0);
}

/** Negative when `a` goes first: shared context, then card completeness, then recent activity, then the day's rotation. */
export function compareEqualFits(memberId: string, now: Date, a: CandidateRow, b: CandidateRow): number {
  return ((b.sharedContext ?? 0) - (a.sharedContext ?? 0))
    || (cardCompleteness(b) - cardCompleteness(a))
    || (activityStep(b.lastActiveAt, now) - activityStep(a.lastActiveAt, now))
    || (dailyRotation(memberId, a.id, now) - dailyRotation(memberId, b.id, now));
}

/**
 * SQL boolean expression (no leading AND): true when the member and `otherAlias` are NOT
 * already in touch, so For You has no reason to introduce them. 10 Nov 2026, spec item 5.
 * The member is already in touch with someone when any of these holds:
 *  - a direct-message conversation exists for the pair, whichever side deleted it
 *    (dm_conversations stores the pair with user_a_id < user_b_id);
 *  - a request between them, in either direction, was ACCEPTED;
 *  - they have an encounter (met in an event or accepted a request) and no request
 *    between them is still PENDING.
 * A PENDING request, in either direction, does not count as being in touch (the 22 Sep 2026
 * rule). One the member received keeps the person on For You with its Respond state; one
 * the member SENT is a separate rule in loadCandidates (22 Nov 2026): the person leaves the
 * suggestions for For You's "Waiting for their answer" row (loadWaiting), and searches keep
 * showing them as "Request sent". Accepting writes an encounter row and ends the pending state,
 * so an accepted person leaves the page; before this the encounter check was
 * overridden by any non-declined request, which kept accepted people on it.
 * Declined requests and blocks are separate rules in loadCandidates.
 */
export function notAlreadyInTouchSql(memberParam: string, otherAlias: string): string {
  return `(
         NOT EXISTS (
           SELECT 1 FROM dm_conversations dmc
           WHERE dmc.user_a_id = LEAST(${memberParam}, ${otherAlias}.id)
             AND dmc.user_b_id = GREATEST(${memberParam}, ${otherAlias}.id))
         AND NOT EXISTS (
           SELECT 1 FROM user_pokes ap
           WHERE ap.status = 'accepted'
             AND ((ap.sender_id = ${memberParam} AND ap.recipient_id = ${otherAlias}.id)
               OR (ap.sender_id = ${otherAlias}.id AND ap.recipient_id = ${memberParam})))
         AND (
           NOT EXISTS (
             SELECT 1 FROM encounter_history e
             WHERE e.user_a_id = LEAST(${memberParam}, ${otherAlias}.id)
               AND e.user_b_id = GREATEST(${memberParam}, ${otherAlias}.id))
           OR EXISTS (
             SELECT 1 FROM user_pokes pp
             WHERE pp.status = 'pending'
               AND ((pp.sender_id = ${memberParam} AND pp.recipient_id = ${otherAlias}.id)
                 OR (pp.sender_id = ${otherAlias}.id AND pp.recipient_id = ${memberParam}))))
       )`;
}

/**
 * SQL boolean expression (no leading AND): true when the member has NOT marked `otherAlias` as someone they
 * already met outside the platform (already_met, 10 Nov 2026). One-sided: only the marker's own suggestions and
 * searches skip the person; the person's own are untouched.
 */
export function notMarkedMetSql(memberParam: string, otherAlias: string): string {
  return `NOT EXISTS (
           SELECT 1 FROM already_met am
           WHERE am.user_id = ${memberParam} AND am.target_user_id = ${otherAlias}.id)`;
}

/**
 * SQL boolean expression (no leading AND): `alias` is someone the member (`memberParam`) can be suggested (29 Nov 2026),
 * word for word the rules loadCandidates' WHERE writes out (they stay written out there, where the source tests read
 * them), so the rarity loadPoolRarity counts is over the very same pool. profile-rare-words.test pins the two as the
 * same text. The query must LEFT JOIN person_responses pr ON pr.user_id = <member> AND pr.target_user_id = <alias>.id.
 */
export function candidateEligibilitySql(memberParam: string, otherAlias: string): string {
  const m = memberParam;
  const u = otherAlias;
  return `${u}.id <> ${m}
       AND ${u}.status = 'active'
       AND ${u}.onboarding_completed = true
       AND ${u}.profile_visible = true
       -- Part 2, Task 3: members only; an event guest is never listed.
       AND ${u}.account_kind = 'member'
       -- 5 Oct 2026: Pass means "not relevant" and hides the person from the
       -- member's own suggestions until it is undone. Only the member's OWN
       -- response counts (pr is joined on the member's id), so being passed on
       -- by someone never hides that someone from you. Save keeps the person.
       AND (pr.response IS NULL OR pr.response <> 'passed')
       -- 10 Nov 2026 (spec item 5): people the member is already in touch with are not
       -- introduced again. See notAlreadyInTouchSql for the exact rule.
       AND ${notAlreadyInTouchSql(m, u)}
       -- 10 Nov 2026: someone the member marked "Already met" (outside the platform) is not suggested either.
       AND ${notMarkedMetSql(m, u)}
       -- 22 Sep 2026: a DECLINED request hides someone. This used to drop
       -- anyone with a request in either direction at any status, so pressing
       -- "I want to meet" made that person vanish off the page — the member
       -- got no lasting sign that anything had happened, which is the whole of
       -- Shradha's "nothing happened" complaint.
       -- 22 Nov 2026: a request the member SENT that is still waiting takes the
       -- person off the suggestions too, into For You's "Waiting for their answer"
       -- row (loadWaiting), the lasting sign. The searches keep them, badged.
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes ws
         WHERE ws.status = 'pending' AND ws.sender_id = ${m} AND ws.recipient_id = ${u}.id)
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes p
         WHERE p.status = 'declined'
           AND ((p.sender_id = ${m} AND p.recipient_id = ${u}.id)
             OR (p.sender_id = ${u}.id AND p.recipient_id = ${m})))
       AND NOT EXISTS (
         SELECT 1 FROM user_blocks b
         WHERE (b.blocker_id = ${m} AND b.blocked_id = ${u}.id)
            OR (b.blocker_id = ${u}.id AND b.blocked_id = ${m}))
`;
}

/**
 * Candidates someone can be matched with: active, onboarded, not blocked, not
 * already in touch (notAlreadyInTouchSql), not turned down, and not passed on.
 * Someone they have ASKED and who has not answered yet is not a candidate (22 Nov
 * 2026): from 22 Sep they stayed, badged "Request sent", so the member saw that
 * something had happened, but a member who asks many people found every place on
 * For You taken by people already asked (Stefan: 27 of 27 suggestions). They are
 * listed apart now (loadWaiting), which is where the member sees it happened.
 * Someone who asked the MEMBER stays, carrying the request, so the card offers Respond.
 * Someone they SAVED stays too, carrying that, so the card can show it (5 Oct 2026).
 * A withdrawn request (cancelled) is as if it had never been sent, so the person is
 * back to "I want to meet" (10 Nov 2026).
 */
async function loadCandidates(userId: string): Promise<CandidateRow[]> {
  const r = await query<CandidateRow>(
    `SELECT ${PROFILE_COLUMNS},
            u.profile_badge AS "profileBadge",
            u.last_active_at AS "lastActiveAt",
            pk.status AS "pokeStatus",
            (pk.sender_id = $1) AS "pokeSentByOwner",
            (pr.response = 'saved') AS "saved",
            (prb.response = 'passed') AS "passedOnMember",
            -- 22 Nov 2026: what the two share, to order equal fits (compareEqualFits). Never shown.
            ((SELECT count(*) FROM pod_members mp JOIN pod_members tp ON tp.pod_id = mp.pod_id
               WHERE mp.user_id = $1 AND mp.status = 'active' AND tp.user_id = u.id AND tp.status = 'active')
             + (SELECT count(*) FROM circle_members mc JOIN circle_members tc ON tc.circle_id = mc.circle_id
               WHERE mc.user_id = $1 AND tc.user_id = u.id)
             + (SELECT count(*) FROM session_participants ms JOIN session_participants ts ON ts.session_id = ms.session_id
               WHERE ms.user_id = $1 AND ts.user_id = u.id))::int AS "sharedContext"
     FROM users u
     LEFT JOIN LATERAL (
       SELECT p2.status, p2.sender_id
         FROM user_pokes p2
        WHERE p2.status IN ('pending', 'accepted')
          AND ((p2.sender_id = $1 AND p2.recipient_id = u.id)
            OR (p2.sender_id = u.id AND p2.recipient_id = $1))
        ORDER BY p2.created_at DESC
        LIMIT 1
     ) pk ON TRUE
     LEFT JOIN person_responses pr ON pr.user_id = $1 AND pr.target_user_id = u.id
     -- 21 Oct 2026: their own response to the member. A Pass there only stops them from
     -- being lifted as someone who would also want to meet the member; it hides nobody.
     LEFT JOIN person_responses prb ON prb.user_id = u.id AND prb.target_user_id = $1
     WHERE u.id <> $1
       AND u.status = 'active'
       AND u.onboarding_completed = true
       AND u.profile_visible = true
       -- Part 2, Task 3: members only; an event guest is never listed.
       AND u.account_kind = 'member'
       -- 5 Oct 2026: Pass means "not relevant" and hides the person from the
       -- member's own suggestions until it is undone. Only the member's OWN
       -- response counts (pr is joined on the member's id), so being passed on
       -- by someone never hides that someone from you. Save keeps the person.
       AND (pr.response IS NULL OR pr.response <> 'passed')
       -- 10 Nov 2026 (spec item 5): people the member is already in touch with are not
       -- introduced again. See notAlreadyInTouchSql for the exact rule.
       AND ${notAlreadyInTouchSql('$1', 'u')}
       -- 10 Nov 2026: someone the member marked "Already met" (outside the platform) is not suggested either.
       AND ${notMarkedMetSql('$1', 'u')}
       -- 22 Sep 2026: a DECLINED request hides someone. This used to drop
       -- anyone with a request in either direction at any status, so pressing
       -- "I want to meet" made that person vanish off the page — the member
       -- got no lasting sign that anything had happened, which is the whole of
       -- Shradha's "nothing happened" complaint.
       -- 22 Nov 2026: a request the member SENT that is still waiting takes the
       -- person off the suggestions too, into For You's "Waiting for their answer"
       -- row (loadWaiting), the lasting sign. The searches keep them, badged.
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes ws
         WHERE ws.status = 'pending' AND ws.sender_id = $1 AND ws.recipient_id = u.id)
       AND NOT EXISTS (
         SELECT 1 FROM user_pokes p
         WHERE p.status = 'declined'
           AND ((p.sender_id = $1 AND p.recipient_id = u.id)
             OR (p.sender_id = u.id AND p.recipient_id = $1)))
       AND NOT EXISTS (
         SELECT 1 FROM user_blocks b
         WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
            OR (b.blocker_id = u.id AND b.blocked_id = $1))
     -- A fixed order in, so the same rows always score in the same order. Equal fits are
     -- ordered by compareEqualFits, not by this (22 Nov 2026).
     ORDER BY u.id`,
    [userId],
  );
  return r.rows;
}

/** A waiting request as loadWaiting reads it. */
interface WaitingRow extends WaitingRequest {
  professionalRoleRaw: unknown;
  jobTitle: string | null;
  profileLine: string | null;
  total: number;
}

/**
 * The member's own requests still waiting for an answer (22 Nov 2026), newest first: For You's "Waiting for their
 * answer" row and the list on Matches. Every pending request they sent to a member others may see, whether or not
 * that person fits their wants today, since it is the member's own request. One per person (the unique index allows
 * one pending request per direction), a blocked pair never, and at most WAITING_LIMIT rows with the full count.
 */
async function loadWaiting(userId: string): Promise<{ waiting: WaitingRequest[]; waitingCount: number }> {
  const r = await query<WaitingRow>(
    `SELECT w.*, COUNT(*) OVER ()::int AS total
       FROM (
         SELECT DISTINCT ON (wp.recipient_id)
                wu.id AS "userId", wu.display_name AS "displayName", wu.avatar_url AS "avatarUrl",
                wu.professional_role AS "professionalRoleRaw", wu.job_title AS "jobTitle", wu.profile_line AS "profileLine", wu.company,
                wu.profile_badge AS "profileBadge", wp.created_at AS "sentAt"
           FROM user_pokes wp
           JOIN users wu ON wu.id = wp.recipient_id
          WHERE wp.sender_id = $1 AND wp.status = 'pending'
            AND ${activeMemberSql('wu')}
            AND NOT EXISTS (
              SELECT 1 FROM user_blocks wb
              WHERE (wb.blocker_id = $1 AND wb.blocked_id = wu.id)
                 OR (wb.blocker_id = wu.id AND wb.blocked_id = $1))
          ORDER BY wp.recipient_id, wp.created_at DESC
       ) w
      ORDER BY w."sentAt" DESC, w."userId"
      LIMIT $2`,
    [userId, WAITING_LIMIT],
  );
  return {
    waiting: r.rows.map((w) => ({
      userId: w.userId,
      displayName: w.displayName,
      avatarUrl: w.avatarUrl,
      professionalRole: w.profileLine || flatten(w.professionalRoleRaw, ', ') || w.jobTitle,
      company: w.company,
      profileBadge: w.profileBadge ?? null,
      sentAt: w.sentAt,
    })),
    waitingCount: r.rows[0]?.total ?? 0,
  };
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function getPlatformMatches(
  userId: string,
  /** `now` only for tests: the day the rotation of equal fits is for, and how lately "recently active" is. */
  opts: { browse?: boolean; limit?: number; now?: Date } = {},
): Promise<PlatformMatchesResult> {
  const limit = Math.min(opts.limit ?? 10, 50);
  const now = opts.now ?? new Date();
  const [me, { waiting, waitingCount }] = await Promise.all([loadProfile(userId), loadWaiting(userId)]);

  // 5 Oct 2026: the same visibility rule as the events list (listSessions). This used to
  // take the next event of ANY pod, so a private pod's event was named to people outside
  // it. T2 (1 Nov 2026), D1: the rule is the events the member may open (visibleEventSql),
  // so an invite-only pod's event is no longer named to people it would then refuse. T11: visibleEventsSql (an event's own visibility; NULL as T2).
  const nextEventRes = await query<{
    id: string; title: string; scheduledAt: Date; timezone: string | null; has_image: boolean | null; image_updated_at: Date | null;
  }>(
    `SELECT s.id, s.title, s.scheduled_at AS "scheduledAt", s.timezone, ${eventImageColumns('s')}
       FROM sessions s
      WHERE s.status = 'scheduled' AND s.scheduled_at > NOW()
        AND ${visibleEventsSql('s', '$1')}
      ORDER BY s.scheduled_at ASC LIMIT 1`,
    [userId],
  );
  const next = nextEventRes.rows[0];
  const nextEvent = next
    ? { id: next.id, title: next.title, scheduledAt: next.scheduledAt, timezone: eventZone(next.timezone), imageUrl: eventImageUrlOf(next.id, next) }
    : null;

  if (!me || !me.onboardingCompleted) {
    return { matches: [], profileIncomplete: true, nextEvent, youAreLookingFor: null, waiting, waitingCount, wantsBroad: false };
  }

  const threshold = opts.browse ? BROWSE_THRESHOLD : MATCH_THRESHOLD;
  const candidates = await loadCandidates(userId);
  const generic = genericOfferTerms(candidates);
  const rarity = wordRarity(candidates);
  const scoredAll = candidates.map(c => ({ c, fit: scoreFit(me, c, generic, rarity) }));
  let picked = scoredAll.filter(x => x.fit.score >= threshold);
  // Never empty (Stefan, 9 Sep 2026): fewer than 3 strong matches → also show
  // the closest people, labelled. Explicit constraints are enforced inside the
  // scorer (score 0), so this widens only the category, never place/years.
  if (!opts.browse && picked.length < 3) {
    const close = scoredAll
      .filter(x => x.fit.score >= BROWSE_THRESHOLD && x.fit.score < MATCH_THRESHOLD)
      .map(x => ({ ...x, fit: { ...x.fit, reason: `Close match — ${x.fit.reason}` } }));
    picked = [...picked, ...close];
  }
  // Who is shown, and how many, is settled here by what the member wants, as before; among equal fits by
  // compareEqualFits (22 Nov 2026), which used to be their ids. First of all (29 Nov 2026), the people whose card has
  // more of the member's own rare words: the specific thing they wrote outranks a tick, whatever the tick scores.
  // With none of those words anywhere, every `specific` is 0 and the order is exactly what it was.
  const chosen = picked
    .sort((a, b) => (b.fit.specific - a.fit.specific) || (b.fit.score - a.fit.score) || compareEqualFits(userId, now, a.c, b.c))
    .slice(0, limit);
  // Only then the other direction: it moves people up the list, never onto it or off it.
  const ordered = mutualFitsFirst(chosen, me, generic);
  const matches = ordered
    .map((x): PlatformMatch => ({
      userId: x.c.id,
      displayName: x.c.displayName,
      avatarUrl: x.c.avatarUrl,
      professionalRole: x.c.profileLine || displayRole(x.c),
      company: x.c.company,
      industry: x.c.industry ?? null,
      // Only what the person chose to offer. Their wants (who they want to meet, their
      // intent, their goals) stay private: Stefan's approved point 1. Read by the Human
      // Profile's own rule (canBring), so a card and the profile it opens agree: an offer
      // with no letter or digit in it falls through to their expertise, or to null.
      theyCanBring: canBring(x.c),
      saved: x.c.saved === true,
      strength: strengthOf(x.fit.score),
      reason: x.fit.reason,
      score: SCORE_SHOWN[strengthOf(x.fit.score)],
      // Where a request between the two of you got to, so the card can show it
      // rather than offering a button that would be refused.
      pokeStatus: (x.c as { pokeStatus?: 'pending' | 'accepted' | null }).pokeStatus ?? null,
      pokeSentByOwner: (x.c as { pokeSentByOwner?: boolean | null }).pokeSentByOwner ?? null,
      profileBadge: x.c.profileBadge ?? null,
    }));

  // The member's OWN want, shown back to them on each card. A blank answer falls through
  // to their intent, as it does for the offer above.
  return {
    matches,
    profileIncomplete: false,
    nextEvent,
    youAreLookingFor: clip(me.whoIWantToMeet) ?? clip(me.myIntent),
    waiting,
    waitingCount,
    wantsBroad: wantedDesignations(me).length >= BROAD_WANTS,
  };
}

/**
 * "I want to meet" — the platform introduces on A's behalf. Rides the poke
 * rails: the recipient gets notified, accepts or declines, and a mutual accept
 * unlocks the DM + creates the conversation (existing acceptPoke behaviour).
 * The poke message carries the introduction (why these two fit).
 */
export async function expressInterest(
  userId: string,
  targetUserId: string,
  /** Which matching agent produced this introduction, when it came from one.
   *  Recorded on the poke so the exclusion it creates is scoped to that agent
   *  (Wave 2, decision D3) rather than hiding the person everywhere. */
  agentId?: string,
  /** Milestone 1 (29 Sep 2026): the Meet sheet's "Why now?" note and preferred format. */
  opts: { note?: string; format?: MeetingFormat } = {},
): Promise<UserPoke> {
  const [me, target] = await Promise.all([loadProfile(userId), loadProfile(targetUserId)]);
  // 30 Oct 2026 (migration 120): the member's note and REASON's line are stored apart. The note is
  // the request's message, exactly as written (or nothing); the line is REASON's own, read by both
  // people, so it names both in the third person. With no reason there is no line: a request is never
  // given a sentence that only sounds like one.
  const note = opts.note?.trim() || null;
  let reasonLine: string | null = null;
  if (me && target) {
    const senderName = me.firstName?.trim() || me.displayName || 'This member';
    // Say WHY this introduction exists, strongest known cause first, using only
    // what the SENDER chose to share.
    //
    // 1. An agent sent it → that agent is the cause, and nothing else may
    //    stand in for it. Reading the recipient's own wants instead (what this
    //    did until 5 Aug) yields a true sentence about the wrong thing: jack
    //    rajaa was told "you're looking to meet founders" when what actually
    //    reached him was Ali's Developers agent.
    // 2. No agent, but the sender stated who they want → that is the cause.
    // 3. Nothing to say → no line at all, never an invented reason.
    //
    // Never the recipient's own want (a fallback to it was removed on 5 Oct
    // 2026): the sender reads this line in the response and, after Accept, in the
    // conversation, so it showed them what the recipient privately wants to meet.
    // Stefan's approved point 1.
    const agentWant = agentId ? await agentWantText(agentId, userId) : null;
    const { reason } = scoreWantsForRecipient(
      agentWant ? [agentWant] : wantSources(me), target, senderName,
    );
    reasonLine = reason ? fitToUnits(`${reason}.`, REQUEST_MESSAGE_MAX) : null;
  }
  return pokeService.sendPoke(userId, targetUserId, note ?? undefined, agentId, opts.format, reasonLine ?? undefined);
}

/**
 * The want-text of one agent, for wording the introduction it produced. An
 * agent's want is its owner's private search, so it is read for the owner only:
 * an id that belongs to someone else finds nothing. Failing to read it never
 * fails the request, which is simply worded without it, but it is logged.
 */
async function agentWantText(agentId: string, ownerId: string): Promise<string | null> {
  try {
    const r = await query<{ want_text: string | null }>(
      `SELECT want_text FROM matching_agents WHERE id = $1 AND user_id = $2`,
      [agentId, ownerId],
    );
    return r.rows[0]?.want_text ?? null;
  } catch (err) {
    logger.warn({ err, agentId }, 'Reading an agent\'s want failed (non-fatal), the request is worded without it');
    return null;
  }
}

/**
 * New-batch trigger (fire-and-forget after onboarding completes): existing
 * members whose "want" fits the NEW user get one bell notification pointing at
 * /matches — Stefan's "he will get notified when there is a new batch".
 * Deduped per-recipient per-24h so a signup wave can't spam anyone.
 *
 * Wave 2: agents run FIRST and own the notification when one of them wanted
 * this person, because "your Developer agent found someone" says far more than
 * "someone new matches what you're looking for". This profile-level pass then
 * covers members who have no agent yet, and skips anyone an agent already told.
 */
export async function notifyMatchesOfNewUser(newUserId: string): Promise<number> {
  try {
    const newcomer = await loadProfile(newUserId);
    if (!newcomer || !newcomer.onboardingCompleted) return 0;

    // 29 Sep 2026: a member who chose not to appear in suggestions must not be
    // announced to others as "someone new matches" either.
    const visibility = await query<{ profile_visible: boolean; email: string | null }>(
      `SELECT profile_visible, email FROM users WHERE id = $1`,
      [newUserId],
    );
    if (visibility.rows[0]?.profile_visible === false) return 0;
    // 21 Oct 2026: nor is an account on an address no person can have. Production
    // end-to-end runs finish onboarding as throwaway members on reserved domains,
    // and real members were belled about accounts deleted minutes later. Agents
    // are not run for them either, so no one's search holds them.
    if (isReservedTestAddress(visibility.rows[0]?.email)) return 0;

    const existing = await query<IntentProfile>(
      `SELECT ${PROFILE_COLUMNS}
       FROM users u
       WHERE u.id <> $1 AND u.status = 'active' AND u.onboarding_completed = true
         AND u.account_kind = 'member'
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = $1))`,
      [newUserId],
    );
    // 29 Nov 2026: how rare a word is, read over the network's cards, the newcomer's among them, so a member whose own
    // words name what the newcomer does is told, as For You would show them strong. Each member's own card is not
    // counted for their own want (scoreFit passes their id). The same rarity reaches the agents' fan-out.
    const rarity = wordRarity([...existing.rows, newcomer]);
    const notifiedByAgent = await notifyAgentsOfNewUser(newUserId, rarity);

    let notified = 0;
    for (const member of existing.rows) {
      if (notified >= 25) break; // signup-wave guard
      // An agent already told this member, with a better reason. Don't repeat.
      if (notifiedByAgent.has(member.id)) continue;
      const fit = scoreFit(member, newcomer, undefined, rarity);
      if (fit.score < MATCH_THRESHOLD) continue;

      const dedupe = await query<{ id: string }>(
        `SELECT id FROM notifications
         WHERE user_id = $1 AND type = 'platform_match'
           AND created_at > NOW() - INTERVAL '24 hours' LIMIT 1`,
        [member.id],
      );
      if (dedupe.rows.length > 0) continue;

      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO notifications (id, user_id, type, title, body, link)
         VALUES (gen_random_uuid(), $1, 'platform_match', $2, $3, '/matches')
         RETURNING id, created_at`,
        [member.id, 'Someone new matches what you\'re looking for', fit.reason],
      );
      notified++;
      try {
        const { io } = await import('../../index');
        // The member's bell learns of the row through its tag too (H2b item 6, 26 Oct 2026).
        await emitEntities(io, [member.id], [E.userNotifications(member.id)]);
        io.to(`user:${member.id}`).emit('notification:new', {
          id: inserted.rows[0].id,
          type: 'platform_match',
          title: 'Someone new matches what you\'re looking for',
          body: fit.reason,
          link: '/matches',
          isRead: false,
          createdAt: inserted.rows[0].created_at,
        });
      } catch { /* socket push is non-fatal */ }
    }
    if (notified > 0) {
      logger.info({ newUserId, notified }, 'Platform-match notifications sent for new user');
    }
    return notified + notifiedByAgent.size;
  } catch (err) {
    logger.warn({ err, newUserId }, 'notifyMatchesOfNewUser failed (non-fatal)');
    return 0;
  }
}

/** One agent that gained a newcomer, as scoreNewcomerAgainstAgents reports it. */
interface NewcomerHit {
  agentId: string;
  ownerId: string;
  label: string;
  score: number;
  reason: string;
}

/** Each owner's agents that gained the newcomer, the best fit first; owners in the order they were found. */
function byOwnerBestFirst(gained: NewcomerHit[]): NewcomerHit[][] {
  const byOwner = new Map<string, NewcomerHit[]>();
  for (const g of gained) byOwner.set(g.ownerId, [...(byOwner.get(g.ownerId) ?? []), g]);
  // A stable sort: two searches that fit equally well keep the order they were found in.
  return [...byOwner.values()].map(hits => [...hits].sort((a, b) => b.score - a.score));
}

/**
 * Wave 2 continuous matching: a member who joins today is scored against every
 * ACTIVE agent in the network, and each owner whose agent wanted them is told
 * by that agent's name. Stefan's brief: "if Stefan is searching for a developer
 * and Ali joins tomorrow, Ali should automatically become a potential match."
 *
 * Dedupe is per (owner, agent) rather than the blanket 24h window the profile
 * pass uses, so a member running three agents can hear about three different
 * people on the same day — one notification each, not one in total.
 *
 * One bell per member for one newcomer (25 Oct 2026): with no limit on the
 * kinds a member ticks, several of their searches can want the same newcomer,
 * and each used to ring. Now the search that fits the newcomer best rings,
 * once, and the others still hold the newcomer among their matches. When the
 * best one already rang today, the next one that has not rings instead.
 *
 * Returns the owners it notified so the profile-level pass can skip them.
 */
async function notifyAgentsOfNewUser(newUserId: string, rarity: WordRarity | undefined): Promise<Set<string>> {
  const owners = new Set<string>();
  try {
    // Imported lazily: agent-matching imports this module for the scorer, and a
    // static import both ways would be a cycle.
    const { scoreNewcomerAgainstAgents } = await import('./agent-matching.service');
    // With no pool to judge rarity by, the fan-out is called exactly as before.
    const gained = rarity ? await scoreNewcomerAgainstAgents(newUserId, rarity) : await scoreNewcomerAgainstAgents(newUserId);

    for (const searches of byOwnerBestFirst(gained)) {
      for (const g of searches) {
        const dedupe = await query<{ id: string }>(
          `SELECT id FROM notifications
            WHERE user_id = $1 AND type = 'platform_match'
              AND link = $2
              AND created_at > NOW() - INTERVAL '24 hours' LIMIT 1`,
          [g.ownerId, `/agents/${g.agentId}`],
        );
        if (dedupe.rows.length > 0) continue;

        // Shirley pilot S7 (item 21): one word for it everywhere a member reads it, "search".
        const title = `Your ${g.label} search found someone`;
        const inserted = await query<{ id: string; created_at: Date }>(
          `INSERT INTO notifications (id, user_id, type, title, body, link)
           VALUES (gen_random_uuid(), $1, 'platform_match', $2, $3, $4)
           RETURNING id, created_at`,
          [g.ownerId, title, g.reason, `/agents/${g.agentId}`],
        );
        owners.add(g.ownerId);
        try {
          const { io } = await import('../../index');
          // The owner's bell learns of the row through its tag too (H2b item 6, 26 Oct 2026).
          await emitEntities(io, [g.ownerId], [E.userNotifications(g.ownerId)]);
          io.to(`user:${g.ownerId}`).emit('notification:new', {
            id: inserted.rows[0].id,
            type: 'platform_match',
            title,
            body: g.reason,
            link: `/agents/${g.agentId}`,
            isRead: false,
            createdAt: inserted.rows[0].created_at,
          });
        } catch { /* socket push is non-fatal */ }
        // Told once: their other searches that want this newcomer stay quiet.
        break;
      }
    }
    if (owners.size > 0) {
      logger.info({ newUserId, agents: gained.length, owners: owners.size }, 'Agent match notifications sent');
    }
  } catch (err) {
    logger.warn({ err, newUserId }, 'notifyAgentsOfNewUser failed (non-fatal)');
  }
  return owners;
}
