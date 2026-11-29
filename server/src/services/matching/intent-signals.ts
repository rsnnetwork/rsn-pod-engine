// ─── Intent Signals (onboarding-data matching enhancement) ───────────────────
//
// Pure helpers that turn the onboarding intent we already capture (who you want
// to meet, who you do not want to meet, your designation) into additive scoring
// signals for the live-event matching engine. These NEVER relax an exclusion;
// they only add relevance dimensions. A participant with no onboarding data
// scores exactly as before (these functions return neutral/zero contributions).

import { MatchingParticipant } from '@rsn/shared';

// Canonical designations distilled from the RSN Matching Engine doc's list.
// Free-text job titles are normalised into one of these buckets so designation
// compatibility (e.g. founder + investor) can be scored. Returns null when the
// title does not clearly map (treated as neutral by designationAffinity).
/**
 * THE role taxonomy. One list, used for both directions:
 *   `is`    — recognising what a person IS, from their title/role
 *   `wants` — recognising what a searcher is ASKING FOR, from their own words
 *
 * There used to be two rival lists that disagreed: this one had 12 buckets and
 * filed every engineer, developer, designer and analyst under 'employee', while
 * the want-side list in platform-match.service had 8 buckets and no developer
 * at all. A member searching for "developers" could therefore never get a role
 * match, so their agent fell back to loose word overlap and surfaced a CEO
 * because the words "can" and "build" happened to appear in her profile
 * (reported live, 3 Aug 2026).
 *
 * Both directions now derive from here, so the two can never drift apart again.
 * Order matters — the first bucket that matches wins, so specific roles come
 * before the generic ones ("Marketing Manager" is a marketer, not a manager).
 */
export interface RoleBucket {
  key: string;
  /** Plain-English plural used in match reasons: "You're looking to meet …". */
  label: string;
  /** Matches a person's own title or role. */
  is: RegExp;
  /** Matches a request for this kind of person. Defaults to `is`. */
  wants?: RegExp;
}

export const ROLE_TAXONOMY: RoleBucket[] = [
  { key: 'founder', label: 'founders', is: /\b(co[-\s]?founder|founder)s?\b/ },
  { key: 'investor', label: 'investors', is: /\b(investor|angel|venture capital|vc|general partner|managing partner)s?\b/ },
  { key: 'advisor', label: 'mentors and advisors', is: /\b(advisor|adviser|mentor)s?\b/ },
  { key: 'board', label: 'board members', is: /\b(board member|board director)s?\b/ },
  // "software" alone is not a developer: "owner of software company" is an
  // owner, and matching that bare word made one on 3 Aug 2026. The word has to
  // be part of an actual doing-the-work title.
  { key: 'developer', label: 'developers and engineers', is: /\b(developer|engineer|programmer|coder|full[-\s]?stack|front[-\s]?end|back[-\s]?end|devops|software (engineer|developer|architect)|architect)s?\b/ },
  { key: 'designer', label: 'designers', is: /\b(designer|ux|ui|creative director)s?\b/ },
  // "growth" and "brand" on their own are not roles: "growth-stage tech
  // startups" made a Fractional COO's profile read as a marketing search, the
  // same false positive bare "software" caused for developers. Require the
  // role-shaped forms.
  { key: 'marketer', label: 'marketing people', is: /\b(marketer|marketing|growth (marketer|marketing|lead|hacker|manager)|brand (manager|lead|strategist|director)|branding|content strategist|seo)s?\b/ },
  { key: 'sales', label: 'sales people', is: /\b(sales|business development|bizdev|account executive)s?\b/ },
  { key: 'hr', label: 'HR and people leads', is: /\b(hr|human resources|people (lead|ops|officer|partner)|recruit(er|ing|ment)?|talent)s?\b/ },
  { key: 'product_manager', label: 'product and project managers', is: /\b(product manager|project manager|programme manager|program manager|product owner|scrum master)s?\b/ },
  { key: 'manufacturer', label: 'manufacturers and suppliers', is: /\b(manufacturer|supplier|factory|fabricator|distributor)s?\b/ },
  // 21 Oct 2026: this read "freelanc" followed by a word boundary, which no
  // real word has, so "freelancer" was never a consultant. Onboarding v2 asks
  // "I am a freelancer or consultant", so each form is named.
  { key: 'consultant', label: 'consultants', is: /\b(consultant|freelancer|freelance|freelancing|contractor)s?\b/ },
  { key: 'ceo', label: 'CEOs', is: /\b(ceo|chief executive)s?\b/ },
  { key: 'executive', label: 'executives', is: /\b(cto|cfo|coo|cmo|cso|cco|chief|c[-\s]?suite|executive)s?\b/ },
  {
    key: 'owner', label: 'business owners', is: /\b(owner|proprietor)s?\b/,
    // 7 Sep 2026 (Stefan's fresh onboarding): "people who run manufacturing
    // and service businesses" names business owners in the first five words;
    // the sentence must not lose that to a later, weaker match.
    wants: /\b(owner|proprietor|owner[-\s]operator)s?\b|\b(run|runs|running|own|owns|owning|lead|leads|leading)\s+(?:\w+[\s-]){0,5}?(business|businesses|company|companies|firm|firms|shop|shops|agency|agencies|practice|practices)\b/,
  },
  // 21 Sep 2026: "Event organisers & community builders" is one of the six
  // kinds a member can ask for, and nothing here caught it — it fell through
  // to loose word overlap on "event" and "community", which on a networking
  // platform is nearly everyone. Sits BEFORE manager so "community manager"
  // reads as a community builder rather than a generic manager.
  { key: 'community', label: 'event organisers and community builders', is: /\b(community (manager|builder|lead|organi[sz]er)|event (organi[sz]er|host|producer)|organi[sz]er|meetup (host|organi[sz]er))s?\b/ },
  // H2b item 13 (26 Oct 2026): "vice-president" with a hyphen is the same person.
  { key: 'manager', label: 'managers and leads', is: /\b(manager|director|head of|team lead|vp|vice[-\s]president)s?\b/ },
  { key: 'student', label: 'students', is: /\b(student|intern|undergrad|graduate)s?\b/ },
  {
    key: 'job_seeker', label: 'candidates',
    is: /\b(job\s?seeker|candidate|between jobs|looking for (a )?(job|role|work))s?\b/,
    // As a WANT, this is someone hiring: "we are recruiting", "looking to hire".
    // 4 Sep 2026 (Ali's own run): "recruiters and hiring managers" is someone
    // who wants to BE hired, so "hiring manager(s)", "talent lead" and the like
    // must not read as a want for candidates. Those phrases name the manager,
    // which the manager bucket already catches.
    wants: /\b(recruit|hire|hiring|talent|candidate)s?\b(?!\s+(manager|lead|director|partner|head)s?\b)/,
  },
  {
    key: 'customer', label: 'customers and clients',
    is: /\b(customer|client|buyer)s?\b/,
  },
  {
    key: 'partner', label: 'partners',
    is: /\b(partner|collaborator|reseller)s?\b/,
  },
  // Catch-all: a recognisable working title that fits none of the above.
  {
    key: 'employee', label: 'specialists and analysts',
    is: /\b(analyst|employee|specialist|associate|operator|coordinator|assistant)s?\b/,
    // 7 Sep 2026 (Stefan): "businesses with more than 20 employees" is a company
    // size, not a wish to meet employees, and "owner, operator" is an owner.
    // As a WANT, neither word counts; the others still do.
    wants: /\b(analyst|specialist|associate|coordinator|assistant)s?\b/,
  },
];

/** What a person IS, from their job title or role. */
export function normalizeDesignation(title?: string | null): string | null {
  if (!title) return null;
  const t = title.toLowerCase();
  for (const bucket of ROLE_TAXONOMY) {
    if (bucket.is.test(t)) return bucket.key;
  }
  return null;
}

/**
 * What a searcher is ASKING FOR, scanned from their own words. A sentence can
 * name several ("founders and investors"), so every bucket is tested rather
 * than stopping at the first.
 */
export function designationsWanted(text: string): Array<{ key: string; label: string }> {
  const t = text.toLowerCase();
  const out: Array<{ key: string; label: string }> = [];
  for (const bucket of ROLE_TAXONOMY) {
    if ((bucket.wants ?? bucket.is).test(t)) out.push({ key: bucket.key, label: bucket.label });
  }
  return out;
}

// Complementarity affinity, 0..1, symmetric. Higher = a more useful pairing.
// Cross-role complementary pairs (founder+investor, candidate+leader) score
// high; identical designations score lower (event diversity, per the doc's
// "avoid same designation repeatedly"); unknown designations are neutral.
const AFFINITY_PAIRS: Array<[string, string, number]> = [
  ['founder', 'investor', 1.0],
  ['founder', 'advisor', 0.9],
  ['founder', 'consultant', 0.7],
  ['ceo', 'investor', 0.95],
  ['owner', 'investor', 0.9],
  ['ceo', 'advisor', 0.85],
  ['student', 'advisor', 0.9],
  ['student', 'founder', 0.8],
  ['student', 'ceo', 0.85],
  ['job_seeker', 'ceo', 0.9],
  ['job_seeker', 'founder', 0.85],
  ['job_seeker', 'manager', 0.9],
  ['job_seeker', 'owner', 0.85],
  ['employee', 'investor', 0.7],
];
const AFFINITY = new Map<string, number>();
for (const [a, b, v] of AFFINITY_PAIRS) AFFINITY.set([a, b].sort().join('|'), v);
const SAME_DESIGNATION_SCORE: Record<string, number> = {
  founder: 0.4,
  investor: 0.3,
  job_seeker: 0.2,
};

export function designationAffinity(a?: string | null, b?: string | null): number {
  if (!a || !b) return 0.5; // unknown -> neutral
  if (a === b) return SAME_DESIGNATION_SCORE[a] ?? 0.45; // same -> mild diversity penalty
  return AFFINITY.get([a, b].sort().join('|')) ?? 0.6; // different, unlisted -> slightly positive
}

// Words that appear in almost any profile and therefore carry no matching
// signal. Two of them agreeing is not a reason to introduce two strangers: on
// 3 Aug 2026 a "react developer who can build my product" search surfaced a
// CEO because "can" and "build" both hit her profile, scoring 0.467 against a
// 0.45 bar. Specific terms (react, saas, sourdough) and role designations are
// what should carry a match, so only genuinely generic language belongs here.
const STOP = new Set([
  // articles, pronouns, connectives
  'the', 'and', 'a', 'an', 'to', 'of', 'for', 'in', 'with', 'my', 'me', 'our',
  'we', 'us', 'you', 'your', 'their', 'they', 'them', 'his', 'her', 'its',
  'this', 'that', 'these', 'those', 'who', 'whom', 'which', 'what', 'when',
  'where', 'why', 'how', 'are', 'is', 'was', 'were', 'be', 'been', 'being',
  'at', 'on', 'or', 'but', 'not', 'from', 'by', 'as', 'it', 'into', 'over',
  'out', 'up', 'down', 'about', 'than', 'then', 'so', 'if', 'all', 'any',
  'some', 'one', 'two', 'each', 'both', 'via',
  // generic people words
  'people', 'person', 'someone', 'somebody', 'anyone', 'everyone', 'other',
  'others', 'guy', 'guys', 'folks', 'member', 'members', 'individual',
  // generic intent verbs
  'want', 'wants', 'wanting', 'meet', 'meeting', 'looking', 'look', 'seek',
  'seeking', 'find', 'finding', 'need', 'needs', 'needing', 'like', 'love',
  'can', 'could', 'would', 'should', 'will', 'have', 'has', 'had', 'get',
  'getting', 'make', 'making', 'build', 'building', 'built', 'help', 'helps',
  'helping', 'work', 'works', 'working', 'join', 'joining', 'share', 'sharing',
  'learn', 'learning', 'grow', 'growing', 'connect', 'connecting', 'bring',
  'take', 'use', 'using', 'do', 'does', 'doing', 'go', 'going', 'come',
  'start', 'starting', 'run', 'running', 'give', 'know', 'knowing',
  // generic business nouns
  'product', 'products', 'business', 'businesses', 'company', 'companies',
  'thing', 'things', 'way', 'ways', 'time', 'idea', 'ideas', 'project',
  'projects', 'team', 'teams', 'network', 'networking', 'opportunity',
  'opportunities', 'experience', 'skills', 'service', 'services', 'solution',
  'solutions', 'value', 'world', 'life', 'stuff', 'lot', 'lots', 'level',
  'space', 'area', 'field', 'sector', 'side', 'part', 'kind', 'type',
  // generic qualifiers
  'more', 'most', 'new', 'good', 'great', 'best', 'better', 'big', 'small',
  'also', 'just', 'very', 'really', 'much', 'many', 'well', 'own', 'next',
  'first', 'last', 'same', 'right', 'able', 'interested', 'interesting',
  // 11 Sep 2026 (Ali): "hands" (from "hands-on") was the only word three
  // profiles shared with a fish-farming agent, and it made them close matches.
  'hands', 'hand', 'based', 'passionate', 'currently', 'focus', 'focused',
  'expertise', 'professional', 'professionals', 'years', 'year',
  // 29 Nov 2026: Q1 takes the member's own sentence (up to 500 characters), and a For You card on production read
  // "matches their profile: because". Sentence filler: connectives, adverbs, conversation verbs and contractions.
  'because', 'since', 'while', 'though', 'although', 'unless', 'until', 'after', 'before', 'again', 'still',
  'even', 'such', 'there', 'here', 'whether', 'either', 'neither', 'whenever', 'wherever', 'whoever', 'whatever',
  'through', 'during', 'without', 'within', 'across', 'among', 'around', 'along', 'towards', 'toward', 'upon',
  'another', 'every', 'few', 'several', 'maybe', 'perhaps', 'please', 'thanks', 'thank', 'etc', 'yes', 'yet',
  'ago', 'too', 'only', 'per', 'now', 'soon', 'today', 'already', 'always', 'never', 'often', 'sometimes',
  'together', 'especially', 'hopefully', 'ideally', 'actually', 'probably', 'definitely', 'simply', 'quite',
  'something', 'anything', 'everything', 'nothing', 'somewhere', 'anywhere', 'everywhere',
  'done', 'did', 'said', 'say', 'says', 'tell', 'telling', 'talk', 'talking', 'chat', 'ask', 'asking', 'hear',
  'see', 'seeing', 'think', 'thinking', 'feel', 'try', 'trying', 'keep', 'put', 'set', 'got', 'went', 'made',
  'found', 'met', 'wanted', 'needed', 'looked', 'liked', 'loved', 'wish', 'hope', 'hoping', 'suits', 'suit',
  'possible', 'similar', 'different', 'various', 'certain', 'specific', 'specifically', 'particular',
  'particularly', 'general', 'generally', 'whose', 'myself', 'yourself', 'themselves',
  'him', 'she', 'mine', 'yours', 'ours', 'theirs', 'let', 'lets', 'don', 'doesn', 'didn', 'isn', 'aren',
  'wasn', 'cannot', 'ive',
]);

/**
 * The verbs among the stop words, in their base form (29 Nov 2026). The stop list holds some of their forms ("run",
 * "running") but not every one, so "runs" or "knows" from a member's own sentence still reads as a word. For the
 * scorer's overlap that stays as it is; a scorer that gives a member's own rare words extra weight (platform-match's
 * wordRarity) asks isVerbForm, so "Someone who runs a cooperative" never makes "runs" the reason two people should meet.
 */
const STOP_VERBS = new Set([
  'want', 'meet', 'look', 'seek', 'find', 'need', 'like', 'love', 'have', 'get', 'make', 'build', 'help', 'work',
  'join', 'share', 'learn', 'grow', 'connect', 'bring', 'take', 'use', 'do', 'go', 'come', 'start', 'run', 'give',
  'know', 'own', 'say', 'tell', 'talk', 'chat', 'ask', 'hear', 'see', 'think', 'feel', 'try', 'keep', 'put', 'set',
  'wish', 'hope', 'suit', 'focus',
]);

/** A stop-list verb in any form: "runs", "knows", "owned", "makes", "tries" ("news" and "parts" are not). */
export function isVerbForm(w: string): boolean {
  if (STOP_VERBS.has(w)) return true;
  const bases = [
    w.replace(/s$/, ''), w.replace(/es$/, ''), w.replace(/ies$/, 'y'),
    w.replace(/d$/, ''), w.replace(/ed$/, ''), w.replace(/ing$/, ''), w.replace(/ing$/, 'e'),
  ];
  return bases.some(b => b !== w && STOP_VERBS.has(b));
}

/** Lowercased, de-duped word tokens (length >= 3, stopwords dropped). */
export function tokenizeTerms(items: Array<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const it of items) {
    if (!it) continue;
    for (const w of String(it).toLowerCase().split(/[^a-z0-9]+/)) {
      if (w.length >= 3 && !STOP.has(w)) out.add(w);
    }
  }
  return [...out];
}

/** Smooth overlap 0..1: 0,0.5,0.67,0.75… for 0,1,2,3 token matches. */
export function termOverlap(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  let matches = 0;
  for (const a of aTokens) {
    if (
      bTokens.some(
        (b) => b === a || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b))
      )
    ) {
      matches++;
    }
  }
  return matches === 0 ? 0 : 1 - 1 / (1 + matches);
}

/**
 * Overlap that also counts RELATED word forms (9 Sep 2026, Stefan: "the agent
 * should be intelligent enough to find that company even if its name is a
 * little bit different"): two long words sharing their first 7 letters count
 * as the same term — manufacturer/manufacturing, developer/development — on
 * top of the exact/substring rule. Only used by platform/agent matching; the
 * live-event matcher keeps `termOverlap`.
 */
/**
 * 15 Sep 2026 (Raja's react-developer agent matched "reactive tactics" and
 * "sales development"): a word inside another word is not the same word.
 * Related now means the same stem (developer / developers / development,
 * programmer / programming, investor / investors / investment), the same
 * word with a short ending (react / reactjs), or, for long words, the same
 * first seven letters (manufacturer / manufacturing). "react" inside
 * "reactive" no longer counts.
 */
const SUFFIXES = ['ments', 'ment', 'ists', 'ist', 'ings', 'ing', 'ers', 'er', 'ors', 'or', 'ies', 'es', 's'];
export function stemTerm(w: string): string {
  for (const s of SUFFIXES) {
    if (w.length - s.length >= 4 && w.endsWith(s)) return s === 'ies' ? w.slice(0, -3) + 'y' : w.slice(0, -s.length);
  }
  return w;
}
export function isRelatedTerm(a: string, b: string): boolean {
  if (a === b) return true;
  const sa = stemTerm(a);
  const sb = stemTerm(b);
  return sa === sb
    || (a.length >= 4 && b.startsWith(a) && b.length - a.length <= 2)
    || (b.length >= 4 && a.startsWith(b) && a.length - b.length <= 2)
    || (a.length >= 8 && b.length >= 8 && a.slice(0, 7) === b.slice(0, 7));
}

/**
 * The start every word related to `w` shares with it (29 Nov 2026), so a database can be asked for just the words that
 * could be related: four letters, or the stem without a final "y" when that is shorter ("pla" for "plays", which
 * "player" shares). Each rule of isRelatedTerm keeps it: the same word or a longer one starts with all of `w`; a
 * shorter one is at least four letters of it; the same first seven letters start with these four; and the same stem
 * starts with the stem, or with the stem but its "y" ("companies" and "company").
 */
export function relatedPrefix(w: string): string {
  const stem = stemTerm(w);
  const shared = stem.endsWith('y') ? stem.slice(0, -1) : stem;
  return w.slice(0, Math.min(4, shared.length));
}

export function termOverlapRelated(aTokens: string[], bTokens: string[]): number {
  if (!aTokens.length || !bTokens.length) return 0;
  let matches = 0;
  for (const a of aTokens) {
    if (bTokens.some((b) => isRelatedTerm(a, b))) matches++;
  }
  return matches === 0 ? 0 : 1 - 1 / (1 + matches);
}

/** Tokens describing who a participant IS (for the other side's "wants" to match against). */
export function identityTokens(p: MatchingParticipant): string[] {
  return tokenizeTerms([
    p.designation,
    p.industry,
    ...(p.interests || []),
    ...(p.reasonsToConnect || []),
  ]);
}

/**
 * Directional intent alignment: does a want to meet someone like b, and the
 * reverse? Mutual want gets a bonus. Returns the blended score plus the raw
 * directional pieces (for reason tags).
 */
export function intentAlignmentScore(
  a: MatchingParticipant,
  b: MatchingParticipant
): { score: number; aWantsB: number; bWantsA: number } {
  const aWants = tokenizeTerms(a.wantsToMeet || []);
  const bWants = tokenizeTerms(b.wantsToMeet || []);
  const aWantsB = termOverlap(aWants, identityTokens(b));
  const bWantsA = termOverlap(bWants, identityTokens(a));
  let score = 0.6 * aWantsB + 0.4 * bWantsA;
  if (aWantsB > 0 && bWantsA > 0) score = Math.min(1, score + 0.2); // mutual want bonus
  return { score, aWantsB, bWantsA };
}

/** True if either side's "do not want to meet" terms match the other's identity. */
export function avoidConflict(a: MatchingParticipant, b: MatchingParticipant): boolean {
  const aAvoid = tokenizeTerms(a.avoid || []);
  const bAvoid = tokenizeTerms(b.avoid || []);
  return termOverlap(aAvoid, identityTokens(b)) > 0 || termOverlap(bAvoid, identityTokens(a)) > 0;
}

/**
 * Phase 2 — pair confidence 0..1: the normalized score tempered by how far down
 * the fallback ladder the round landed (fresh = full confidence; each relaxed
 * level shaves 15%). Pure; stored on each persisted match for analytics.
 */
export function pairConfidence(score: number, fallbackLevel = 0): number {
  const v = score * (1 - 0.15 * (fallbackLevel || 0));
  return Math.max(0, Math.min(1, Number(v.toFixed(4))));
}

// ─── Phase 2: cooldown window ────────────────────────────────────────────────
// True if a pair last met within the cooldown window (so they should NOT be
// re-matched yet). Older pairs fall through to the freshness penalty. ~30-day
// months. `now` is injectable for tests.
export function withinCooldown(lastMetAt: Date | string, months: number, now = Date.now()): boolean {
  const cutoff = now - months * 30 * 24 * 60 * 60 * 1000;
  return new Date(lastMetAt).getTime() >= cutoff;
}

// ─── Phase 2: profile completeness (tiered scoring) ──────────────────────────
// A 0..1 score of how filled a participant's matchable profile is. Thin profiles
// get safer matching (the engine dampens sparse-data signals) without exclusion.
export function profileCompleteness(p: MatchingParticipant): number {
  const has = (v: unknown) =>
    Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim().length > 0 : !!v;
  const checks = [
    has(p.designation),
    has(p.industry),
    has(p.interests),
    has(p.reasonsToConnect),
    has(p.wantsToMeet),
    has(p.company),
  ];
  return checks.filter(Boolean).length / checks.length;
}

// ─── Phase 2: per-event intention overlay ────────────────────────────────────
// The member's stated intention for THIS event (captured at check-in) acts like
// a high-priority "wantsToMeet" term against the other person's identity.
export function eventIntentionScore(a: MatchingParticipant, b: MatchingParticipant): number {
  const aInt = tokenizeTerms(a.eventIntention ? [a.eventIntention] : []);
  const bInt = tokenizeTerms(b.eventIntention ? [b.eventIntention] : []);
  const aToB = termOverlap(aInt, identityTokens(b));
  const bToA = termOverlap(bInt, identityTokens(a));
  return Math.max(aToB, bToA);
}

// openness-to-unexpected dial: 'only_relevant' leans harder on relevance, 'very_open'
// softens it. Average of the pair; absent openness is neutral (1.0) → backward safe.
export function pairOpennessFactor(a: MatchingParticipant, b: MatchingParticipant): number {
  const f = (o?: string | null) => (o === 'only_relevant' ? 1.25 : o === 'very_open' ? 0.8 : 1.0);
  return (f(a.openness) + f(b.openness)) / 2;
}
