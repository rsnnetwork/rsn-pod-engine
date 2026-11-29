// ─── A rare word of the member's own reads the same on For You and on the profile (29 Nov 2026) ─────────
//
// For You weighs a word of the member's own that few cards in their pool have (wordRarity, over loadCandidates). A
// profile's match line scores one card and has no pool loaded, so the person For You showed as a strong match read as
// a close one when the member opened their profile. loadPoolRarity asks the database for the same pool's counts of
// just the viewer's words that are on that card, and must give For You's answer for every one of them.

const mockQuery = jest.fn();

jest.mock('../../../db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  transaction: (cb: Function) => cb({ query: (...a: unknown[]) => mockQuery(...a) }),
  __esModule: true,
}));
jest.mock('../../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
jest.mock('../../../services/poke/poke.service', () => ({ sendPoke: jest.fn(), __esModule: true }));
jest.mock('../../../index', () => ({ io: { to: () => ({ emit: () => {} }) }, __esModule: true }));
jest.mock('../../../services/matching/agent-matching.service', () => ({ scoreNewcomerAgainstAgents: jest.fn().mockResolvedValue([]), __esModule: true }));

import {
  scoreFit, getPlatformMatches, genericOfferTerms, wordRarity, loadPoolRarity, candidateEligibilitySql, fuseCompoundSenses,
  MATCH_THRESHOLD, type IntentProfile, type CandidateRow,
} from '../../../services/matching/platform-match.service';
import { isRelatedTerm, relatedPrefix } from '../../../services/matching/intent-signals';
import { toPublicIntentProfile } from '../../../services/user/public-card';
import { wantTextV2, intentTextV2 } from '../../../services/matching/option-signals';

const NOW = new Date('2026-11-29T10:00:00Z');

const profile = (over: Partial<IntentProfile>): IntentProfile => ({
  id: 'u-x', displayName: 'X', avatarUrl: null, professionalRole: null, jobTitle: null, company: null,
  expertiseText: null, whatICanHelpWith: null, whatICareAbout: null, goals: null, interests: null,
  myIntent: null, whoIWantToMeet: null, whyIWantToMeet: null,
  ...over,
});
const row = (over: Partial<CandidateRow>): CandidateRow => ({
  ...profile({}), pokeStatus: null, pokeSentByOwner: null, saved: null, passedOnMember: null, ...over,
});

const MAYA = profile({
  id: 'u-maya', displayName: 'Maya', professionalRole: ['Founder'],
  whoIWantToMeet: wantTextV2(['meet_founders_owners', 'meet_investors'], 'Someone who knows beekeeping, orchards or the climate, and sales development'),
  myIntent: intentTextV2(['find_funding'], null, null),
});
const TICK_WORD_CARDS: Array<[string, string]> = [
  ['Investor', 'venture debt for robotics'], ['Founder', 'venture building in logistics'], ['Investor', 'venture scouting across the Nordics'],
  ['Founder', 'capital markets for small lenders'], ['Investor', 'working capital loans'], ['Founder', 'capital allocation coaching'],
  ['Founder', 'grant funding applications'], ['Investor', 'funding strategy for SaaS'], ['Founder', 'crowd funding campaigns'],
  ['Founder', 'law firms and legal operations'], ['Investor', 'accounting firms software'], ['Founder', 'design firms and studios'],
];
// Most of them care about the climate in private: "climate" is generic in the pool, though only one card says it.
const TICK_ONLY = TICK_WORD_CARDS.map(([role, expertiseText], i) => row({
  id: `u-t${String(i).padStart(2, '0')}`, displayName: `Tick ${i + 1}`, professionalRole: [role], expertiseText,
  interests: i < 6 ? ['climate'] : null,
}));
const BEA = row({ id: 'u-bea', displayName: 'Bea', professionalRole: ['Specialist'], jobTitle: 'Beekeeper', expertiseText: 'beekeeping and wax' });
const OLA = row({ id: 'u-ola', displayName: 'Ola', professionalRole: ['Specialist'], expertiseText: 'orchard tours; orchards' });
const CAI = row({ id: 'u-cai', displayName: 'Cai', professionalRole: ['Specialist'], bio: 'climate writer' });
// "sales development" is one thing (fuseCompoundSenses): never "development" on its own.
const SAL = row({ id: 'u-sal', displayName: 'Sal', professionalRole: ['Specialist'], whatICanHelpWith: 'Sales-Development playbooks' });
const POOL = [...TICK_ONLY, BEA, OLA, CAI, SAL];

// ── The database, as the rarity query reads it ─────────────────────────────────────────────────────────
// What Postgres does with the statement's parameters: the public card as one lower-case text (the compound senses
// fused), split into words; the words that start with one of the prefixes, each with how many cards have it and the
// first few of those cards; how many cards have each asked word among all the words they offer; and the pool's size.
const lowerJoin = (parts: Array<string | null | undefined>) => parts.filter((x): x is string => x != null).join(' | ').toLowerCase();
const flat = (v: unknown) => (Array.isArray(v) ? v.join(' ') : (v as string | null));
function simulate(pool: IntentProfile[], params: unknown[]) {
  const [, patterns, idsCap, rowLimit, words] = params as [string, string[], number, number, string[]];
  const prefixes = patterns.map(p => p.replace(/%$/, ''));
  const holders = new Map<string, Set<string>>();
  for (const p of pool) {
    const card = fuseCompoundSenses(lowerJoin([flat(p.professionalRole), p.jobTitle, p.company, p.expertiseText, p.whatICanHelpWith, p.industry, p.bio]))!.toLowerCase();
    for (const t of card.split(/[^a-z0-9]+/)) {
      if (prefixes.some(pre => t.startsWith(pre))) holders.set(t, (holders.get(t) ?? new Set()).add(p.id));
    }
  }
  const tokens = [...holders].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, rowLimit)
    .map(([token, ids]) => ({ token, cards: ids.size, ids: [...ids].sort().slice(0, idsCap) }));
  const offerCounts = Object.fromEntries(words.map(w => [w, pool.filter(p => lowerJoin([
    flat(p.professionalRole), p.jobTitle, p.company, p.expertiseText, p.whatICanHelpWith, p.industry, p.bio, p.location, p.whatICareAbout, flat(p.interests),
  ]).split(/[^a-z0-9]+/).includes(w)).length]));
  return { rows: [{ poolSize: pool.length, tokens, offerCounts }] };
}
const isRarityQuery = (sql: string) => /AS "offerCounts"/.test(sql);

function arm(pool: CandidateRow[]) {
  mockQuery.mockImplementation((sql: string, params: unknown[] = []) => {
    if (isRarityQuery(sql)) return Promise.resolve(simulate(pool, params));
    if (/FROM sessions/.test(sql)) return Promise.resolve({ rows: [] });
    if (/WHERE u\.id = \$1/.test(sql)) return Promise.resolve({ rows: [{ ...MAYA, onboardingCompleted: true }] });
    if (/FROM user_pokes wp/.test(sql)) return Promise.resolve({ rows: [] });
    return Promise.resolve({ rows: pool });
  });
}
const onProfile = async (c: IntentProfile) => {
  const card = toPublicIntentProfile(c);
  return scoreFit(MAYA, card, undefined, await loadPoolRarity(MAYA, card));
};

beforeEach(() => mockQuery.mockReset());

describe('the same rare-word person reads the same on both screens', () => {
  it('Bea is strong on For You and strong on her profile, for the same word', async () => {
    arm(POOL);
    const forYou = (await getPlatformMatches('u-maya', { now: NOW, limit: 50 })).matches.find(m => m.userId === 'u-bea');
    expect(forYou).toMatchObject({ strength: 'strong' });
    const fit = await onProfile(BEA);
    expect(fit.score).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
    expect(fit.reason).toMatch(/beekeeping/);
    expect(fit.specific).toBe(1);
  });

  it('a tick-only person reads exactly as before on both: no rarity query is even made for them', async () => {
    arm(POOL);
    const tick = TICK_ONLY[0];
    expect(await onProfile(tick)).toEqual(scoreFit(MAYA, toPublicIntentProfile(tick)));
    expect(mockQuery).not.toHaveBeenCalled();
    const forYou = (await getPlatformMatches('u-maya', { now: NOW, limit: 50 })).matches.find(m => m.userId === tick.id)!;
    const generic = genericOfferTerms(POOL);
    expect(forYou.strength).toBe(scoreFit(MAYA, tick, generic).score >= MATCH_THRESHOLD ? 'strong' : 'close');
  });

  it('for every person in the pool, the profile finds exactly the rare words For You finds', async () => {
    arm(POOL);
    const generic = genericOfferTerms(POOL);
    const rarity = wordRarity(POOL);
    for (const c of POOL) {
      expect({ id: c.id, specific: (await onProfile(c)).specific })
        .toEqual({ id: c.id, specific: scoreFit(MAYA, toPublicIntentProfile(c), generic, rarity).specific });
    }
    // The cases inside that: one card with two forms of a word is one card; a word on one card but generic in the
    // private fields is not rare on either screen; a fused compound never yields its second word.
    expect((await onProfile(BEA)).specific).toBe(1);
    expect((await onProfile(OLA)).specific).toBe(1);
    expect((await onProfile(CAI)).specific).toBe(0);
    expect((await onProfile(SAL)).specific).toBe(0);
  });

  it('a word on more cards than the cutoff is not rare on the profile either', async () => {
    const pool = [...POOL, row({ id: 'u-b2', displayName: 'B2', expertiseText: 'beekeeper' }), row({ id: 'u-b3', displayName: 'B3', bio: 'urban beekeeping' })];
    arm(pool);
    expect(wordRarity(pool)?.isRare('beekeeping')).toBe(false);
    expect((await onProfile(BEA)).specific).toBe(0);
  });

  it('a pool too small to judge has no rare words on the profile either', async () => {
    const pool = [BEA, OLA, CAI];
    arm(pool);
    expect(await loadPoolRarity(MAYA, toPublicIntentProfile(BEA))).toBeUndefined();
  });
});

describe('the rarity query', () => {
  it('reads the very pool For You reads: the same eligibility, for the viewer', async () => {
    arm(POOL);
    await getPlatformMatches('u-maya', { now: NOW });
    await loadPoolRarity(MAYA, toPublicIntentProfile(BEA));
    const flatSql = (re: (s: string) => boolean) => String(mockQuery.mock.calls.map(c => c[0]).find(s => re(String(s)))).replace(/\s+/g, ' ');
    const eligibility = candidateEligibilitySql('$1', 'u').replace(/\s+/g, ' ');
    expect(flatSql(s => /u\.id <> \$1/.test(s) && !isRarityQuery(s))).toContain(eligibility);
    expect(flatSql(isRarityQuery)).toContain(eligibility);
    const params = mockQuery.mock.calls.find(c => isRarityQuery(String(c[0])))![1] as unknown[];
    expect(params[0]).toBe('u-maya');
    // Only the viewer's words that are on this card are asked about.
    expect(params[4]).toEqual(['beekeeping']);
  });

  it('every word related to a word starts with its prefix, so the query never misses a card', () => {
    const vocab = ['beekeeping', 'beekeeper', 'beekeepers', 'beekeep', 'company', 'companies', 'plays', 'play', 'player',
      'orchard', 'orchards', 'manufacturer', 'manufacturing', 'react', 'reactjs', 'develop', 'developer', 'development',
      'investor', 'investors', 'investment', 'strategy', 'strategies', 'climate', 'climates', 'news', 'parts', 'party', 'parties'];
    for (const w of vocab) {
      for (const t of vocab) if (isRelatedTerm(w, t)) expect({ w, t, starts: t.startsWith(relatedPrefix(w)) }).toEqual({ w, t, starts: true });
    }
  });
});
