// ─── For You: a member's own specific word outranks generic tick matches (29 Nov 2026) ──────────────
//
// Found in the 29 Nov production smoke. A member writes who they want to meet in their own words (Q1) and may tick
// kinds of people too. One shared word scored 0.7 x 0.5 = 0.35, a close match, while a founder or investor whose card
// shared a tick's word ("venture", "capital") scored 1.0. The one person whose card had the specific word the member
// wrote fell out of the top 10. Now a word of the member's own that few cards in the pool have (wordRarity) makes the
// person a strong match, and they come before the people who match only the ticks. These pin that, and what must not
// change: a word most cards share, a word only a synonym or a tick brought in, and the order of the tick-only matches.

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
  scoreFit, getPlatformMatches, notifyMatchesOfNewUser, genericOfferTerms, wordRarity, MATCH_THRESHOLD,
  type IntentProfile, type CandidateRow,
} from '../../../services/matching/platform-match.service';
import { wantTextV2, intentTextV2 } from '../../../services/matching/option-signals';

const NOW = new Date('2026-11-29T10:00:00Z');

const profile = (over: Partial<IntentProfile>): IntentProfile => ({
  id: 'u-x', displayName: 'X', avatarUrl: null,
  professionalRole: null, jobTitle: null, company: null,
  expertiseText: null, whatICanHelpWith: null, whatICareAbout: null,
  goals: null, interests: null, myIntent: null,
  whoIWantToMeet: null, whyIWantToMeet: null,
  ...over,
});
const row = (over: Partial<CandidateRow>): CandidateRow => ({
  ...profile({}), pokeStatus: null, pokeSentByOwner: null, saved: null, passedOnMember: null, ...over,
});

// The 29 Nov shape, written the way confirm writes it: her own words first, then the two ticks, and why.
const OWN_WORDS = 'Someone who knows beekeeping or fintech well';
const MAYA = profile({
  id: 'u-maya', displayName: 'Maya', professionalRole: ['Founder'],
  whoIWantToMeet: wantTextV2(['meet_founders_owners', 'meet_investors'], OWN_WORDS),
  myIntent: intentTextV2(['find_funding'], null, null),
});

// Twelve founders and investors whose cards share a word of a tick ("venture", "capital", "funding", "firms"), each
// word on three cards: every one is a strong tick match, none says anything about beekeeping.
const TICK_WORD_CARDS: Array<[string, string]> = [
  ['Investor', 'venture debt for robotics'], ['Founder', 'venture building in logistics'], ['Investor', 'venture scouting across the Nordics'],
  ['Founder', 'capital markets for small lenders'], ['Investor', 'working capital loans'], ['Founder', 'capital allocation coaching'],
  ['Founder', 'grant funding applications'], ['Investor', 'funding strategy for SaaS'], ['Founder', 'crowd funding campaigns'],
  ['Founder', 'law firms and legal operations'], ['Investor', 'accounting firms software'], ['Founder', 'design firms and studios'],
];
const TICK_ONLY = TICK_WORD_CARDS.map(([role, expertiseText], i) => row({
  id: `u-t${String(i).padStart(2, '0')}`, displayName: `Tick ${i + 1}`, professionalRole: [role], expertiseText,
}));
// The exact match: a specialist (no tick fits) whose card has the one specific word Maya wrote.
const BEA = row({ id: 'u-bea', displayName: 'Bea', professionalRole: ['Specialist'], jobTitle: 'Product lead', expertiseText: 'beekeeping and wax' });
// A card that only a synonym of her words reaches: "fintech" brings in "payments" (want-synonyms).
const PIA = row({ id: 'u-pia', displayName: 'Pia', professionalRole: ['Founder'], expertiseText: 'payments infrastructure' });
// A card that only a tick's word reaches, on one card only: "raise" is in "to raise funding and capital from investors".
const RAY = row({ id: 'u-ray', displayName: 'Ray', professionalRole: ['Specialist'], expertiseText: 'helped raise a seed round' });

function arm(me: IntentProfile, candidates: CandidateRow[]) {
  mockQuery.mockImplementation((sql: string) => {
    if (/FROM sessions/.test(sql)) return Promise.resolve({ rows: [] });
    if (/WHERE u\.id = \$1/.test(sql)) return Promise.resolve({ rows: [{ ...me, onboardingCompleted: true }] });
    if (/FROM user_pokes wp/.test(sql)) return Promise.resolve({ rows: [] });
    return Promise.resolve({ rows: candidates });
  });
}
const forYou = async (me: IntentProfile, candidates: CandidateRow[], limit = 10) => {
  arm(me, candidates);
  return (await getPlatformMatches(me.id, { now: NOW, limit })).matches;
};

beforeEach(() => mockQuery.mockReset());

describe('the 29 Nov case: one rare word of her own among many tick matches', () => {
  it('the person whose card has it is in the top 3, strong, and the reason names the word', async () => {
    const matches = await forYou(MAYA, [...TICK_ONLY, BEA, PIA, RAY]);
    const rank = matches.findIndex(m => m.userId === 'u-bea');
    expect(rank).toBeGreaterThanOrEqual(0);
    expect(rank).toBeLessThan(3);
    expect(matches[rank]).toMatchObject({ strength: 'strong', score: 1 });
    expect(matches[rank].reason).toBe("What you're looking for matches their profile: beekeeping");
  });

  it('the tick matches are still strong and still shown after her', async () => {
    const matches = await forYou(MAYA, [...TICK_ONLY, BEA, PIA, RAY]);
    expect(matches.filter(m => m.userId.startsWith('u-t')).every(m => m.strength === 'strong')).toBe(true);
    expect(matches.filter(m => m.userId.startsWith('u-t'))).toHaveLength(9);
  });
});

describe('what gets no boost', () => {
  const beeOn = (n: number) => TICK_ONLY.map((c, i) => (i < n ? { ...c, professionalRole: ['Specialist'], expertiseText: 'beekeeping courses' } : c));

  it('a word most cards have: it is generic, and nobody it reaches is lifted', async () => {
    const pool = [...beeOn(10), BEA];
    expect(genericOfferTerms(pool).has('beekeeping')).toBe(true);
    const matches = await forYou(MAYA, pool, 50);
    expect(matches.find(m => m.userId === 'u-bea')).toBeUndefined();
  });

  it('a word on more cards than the rarity cutoff (3 of 13, not generic): nobody it reaches is lifted', async () => {
    const pool = [...beeOn(2), BEA];
    expect(genericOfferTerms(pool).has('beekeeping')).toBe(false);
    const rarity = wordRarity(pool);
    expect(rarity?.isRare('beekeeping')).toBe(false);
    for (const c of pool.filter(x => /beekeeping/.test(String(x.expertiseText)))) {
      expect(scoreFit(MAYA, c, genericOfferTerms(pool), rarity).score).toBeLessThan(MATCH_THRESHOLD);
    }
  });

  it('a word only a synonym of hers brought in ("payments" from "fintech"), however rare', async () => {
    const pool = [...TICK_ONLY, BEA, PIA, RAY];
    const generic = genericOfferTerms(pool);
    expect(scoreFit(MAYA, PIA, generic, wordRarity(pool))).toEqual(scoreFit(MAYA, PIA, generic));
    const matches = await forYou(MAYA, pool, 50);
    expect(matches.find(m => m.userId === 'u-pia')).toBeUndefined();
  });

  it('a word only a tick brought in ("raise"), however rare', async () => {
    const pool = [...TICK_ONLY, BEA, PIA, RAY];
    const generic = genericOfferTerms(pool);
    expect(scoreFit(MAYA, RAY, generic, wordRarity(pool))).toEqual(scoreFit(MAYA, RAY, generic));
    expect(scoreFit(MAYA, RAY, generic, wordRarity(pool)).score).toBeLessThan(MATCH_THRESHOLD);
  });

  it('a word that names a kind of person, or a short word, is never rare', () => {
    const pool = [...TICK_ONLY, BEA];
    const rarity = wordRarity(pool);
    const want = profile({ id: 'u-w', whoIWantToMeet: 'a beekeeper or a cfo' });
    const cfo = row({ id: 'u-cfo', displayName: 'Cy', jobTitle: 'CFO', expertiseText: 'cfo services' });
    expect(scoreFit(want, cfo, genericOfferTerms([...pool, cfo]), wordRarity([...pool, cfo])))
      .toEqual(scoreFit(want, cfo, genericOfferTerms([...pool, cfo])));
    // "wax" is on Bea's card only, and three letters long: rare in the pool, too short to count.
    expect(rarity?.isRare('wax')).toBe(true);
    const waxWant = profile({ id: 'u-w', whoIWantToMeet: 'wax' });
    expect(scoreFit(waxWant, BEA, genericOfferTerms(pool), rarity)).toEqual(scoreFit(waxWant, BEA, genericOfferTerms(pool)));
    expect(scoreFit(waxWant, BEA, genericOfferTerms(pool), rarity).score).toBeLessThan(MATCH_THRESHOLD);
  });

  it('a verb of the stop list in another form ("runs", "knows", "owns") is filler, however rare (local smoke, 29 Nov)', () => {
    const pool = [...TICK_ONLY, BEA];
    const want = profile({ id: 'u-w', whoIWantToMeet: 'someone who runs, knows and owns things' });
    for (const expertiseText of ['runs a studio', 'knows retail', 'owns two cafes']) {
      const card = row({ id: 'u-v', displayName: 'Vi', professionalRole: ['Specialist'], expertiseText });
      const all = [...pool, card];
      expect(scoreFit(want, card, genericOfferTerms(all), wordRarity(all))).toEqual(scoreFit(want, card, genericOfferTerms(all)));
    }
  });

  it('a noun that only looks like one ("news", "parts") can still be rare', () => {
    const want = profile({ id: 'u-w', whoIWantToMeet: 'people in news or auto parts' });
    const card = row({ id: 'u-n', displayName: 'Nell', professionalRole: ['Specialist'], expertiseText: 'news desk' });
    const all = [...TICK_ONLY, card];
    expect(scoreFit(want, card, genericOfferTerms(all), wordRarity(all)).specific).toBeGreaterThan(0);
  });

  it('a pool too small to judge (fewer than 8 people) has no rare words at all', () => {
    expect(wordRarity([BEA, PIA, RAY])).toBeUndefined();
  });
});

describe('the tick-only matches keep their order and their scores', () => {
  it('ranked with and without the exact match in the pool, the tick matches come in the same order', async () => {
    const withBea = (await forYou(MAYA, [...TICK_ONLY, BEA, PIA, RAY], 50)).filter(m => m.userId.startsWith('u-t')).map(m => m.userId);
    const without = (await forYou(MAYA, [...TICK_ONLY, PIA, RAY], 50)).filter(m => m.userId.startsWith('u-t')).map(m => m.userId);
    expect(withBea).toEqual(without);
    expect(withBea).toHaveLength(12);
  });

  it('every tick-only score is what it was without the rarity weight', () => {
    const pool = [...TICK_ONLY, BEA, PIA, RAY];
    const generic = genericOfferTerms(pool);
    const rarity = wordRarity(pool);
    for (const c of TICK_ONLY) expect(scoreFit(MAYA, c, generic, rarity)).toEqual(scoreFit(MAYA, c, generic));
  });
});

describe('the "someone new matches" bell reads the same weight', () => {
  function armBell(newcomer: IntentProfile, members: IntentProfile[]) {
    mockQuery.mockImplementation((sql: string) => {
      if (/WHERE u\.id = \$1/.test(sql)) return Promise.resolve({ rows: [{ ...newcomer, onboardingCompleted: true }] });
      if (/SELECT profile_visible, email/.test(sql)) return Promise.resolve({ rows: [{ profile_visible: true, email: 'bea@gmail.com' }] });
      if (/u\.id <> \$1 AND u\.status = 'active'/.test(sql)) return Promise.resolve({ rows: members });
      if (/SELECT id FROM notifications/.test(sql)) return Promise.resolve({ rows: [] });
      if (/INSERT INTO notifications/.test(sql)) return Promise.resolve({ rows: [{ id: 'n1', created_at: new Date() }] });
      return Promise.resolve({ rows: [] });
    });
  }
  const bells = () => mockQuery.mock.calls.filter(c => /INSERT INTO notifications/.test(String(c[0]))).map(c => c[1] as unknown[]);

  it('Bea joining rings Maya, whose own words name what Bea does, and says why', async () => {
    armBell(BEA, [MAYA, ...TICK_ONLY]);
    expect(await notifyMatchesOfNewUser('u-bea')).toBe(1);
    expect(bells()).toEqual([['u-maya', "Someone new matches what you're looking for", "What you're looking for matches their profile: beekeeping"]]);
  });

  it('with too few members to judge rarity, the bell keeps the old rule and stays quiet', async () => {
    armBell(BEA, [MAYA, ...TICK_ONLY.slice(0, 3)]);
    expect(await notifyMatchesOfNewUser('u-bea')).toBe(0);
  });
});
