// ─── Q1's own words drive For You (27 Nov 2026) ──────────────────────────────
//
// Stefan: "I should free text style, write WHOM I want to meet". A member whose only answer to Q1 is their own words,
// no tick at all, is confirmed through the real schema and repo, and what that confirm writes as their want is what
// For You is then given as the member's profile. For You suggests the people whose offers match those words, and
// not the others, and no standing search is made for the words.

jest.mock('../../../config', () => ({
  __esModule: true,
  default: { enrichProvider: 'scrapingdog', scrapingdogApiKey: '', anthropicApiKey: '', onboardingChatModel: 'x' },
}));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const mockQuery = jest.fn();
const mockTx = jest.fn();
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (...a: unknown[]) => mockQuery(...a),
  transaction: (cb: (c: { query: typeof mockTx }) => unknown) => cb({ query: mockTx }),
}));
jest.mock('../../../services/onboarding/linkedin-v2', () => ({
  __esModule: true,
  ...jest.requireActual('../../../services/onboarding/linkedin-v2'),
  shownPrefill: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../../services/poke/poke.service', () => ({ __esModule: true, sendPoke: jest.fn() }));
jest.mock('../../../index', () => ({ __esModule: true, io: { to: () => ({ emit: () => undefined }) } }));

import { confirm } from '../../../services/onboarding/answers-v2.repo';
import { confirmSchemaV2 } from '../../../services/onboarding/answers-v2.schema';
import { planSearchesFromV2Answers } from '../../../services/matching/first-agent.service';
import { getPlatformMatches, type IntentProfile } from '../../../services/matching/platform-match.service';

const WORDS = 'People who run oat milk dairies or plant based cheese brands. I can share how I raised my first round.';

const person = (over: Partial<IntentProfile>): IntentProfile => ({
  id: 'u-x', displayName: 'X', avatarUrl: null, professionalRole: null, jobTitle: null, company: null,
  expertiseText: null, whatICanHelpWith: null, whatICareAbout: null, goals: null, interests: null,
  myIntent: null, whoIWantToMeet: null, whyIWantToMeet: null,
  ...over,
});

const OAT = person({ id: 'u-oat', displayName: 'Oona', jobTitle: 'Head of Product', expertiseText: 'oat milk dairy and plant based cheese' });
const CHEESE = person({ id: 'u-cheese', displayName: 'Carl', whatICanHelpWith: 'running a plant based cheese brand' });
const LAWYER = person({ id: 'u-law', displayName: 'Lena', jobTitle: 'Tax Lawyer', expertiseText: 'shipping tax law and customs audits' });

/** Confirm Q1 with words alone; return what the confirm wrote as the member's want and why. */
async function confirmWordsOnly(): Promise<{ who: string; intent: string | null; params: unknown[] }> {
  mockTx.mockImplementation((sql: string) => Promise.resolve({
    rows: /FOR UPDATE/.test(sql)
      ? [{ onboarding_status: 'in_progress', onboarding_version: null, looking_to_meet: [], meet_other: null, location: 'Oslo, Norway' }]
      : [],
  }));
  await confirm('u-me', confirmSchemaV2.parse({
    lookingToMeet: [], meetOther: WORDS,
    hopingToFind: ['find_friends_conversations'], canOffer: ['offer_friends_conversations'], selfKinds: ['self_founder_owner'],
  }));
  const call = mockTx.mock.calls.find(c => /UPDATE users SET\s+looking_to_meet/.test(c[0] as string))!;
  const params = call[1] as unknown[];
  return { who: params[11] as string, intent: params[12] as string | null, params };
}

describe("a member whose only Q1 answer is their own words", () => {
  beforeEach(() => { mockQuery.mockReset(); mockTx.mockReset(); });

  it('is given For You suggestions of the people whose offers match those words, and no one else', async () => {
    const { who, intent, params } = await confirmWordsOnly();
    expect(params[1]).toEqual([]);
    expect(params[2]).toBe(WORDS);
    expect(who).toBe(WORDS);

    const me = person({ id: 'u-me', displayName: 'Me', professionalRole: ['Founder'], whoIWantToMeet: who, myIntent: intent });
    mockQuery.mockImplementation((sql: string) => {
      if (/FROM sessions/.test(sql)) return Promise.resolve({ rows: [] });
      if (/WHERE u\.id = \$1/.test(sql)) return Promise.resolve({ rows: [{ ...me, onboardingCompleted: true }] });
      if (/FROM user_pokes wp/.test(sql)) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [LAWYER, OAT, CHEESE] });
    });
    const res = await getPlatformMatches('u-me');
    expect(res.profileIncomplete).toBe(false);
    expect(res.matches.map(m => m.userId).sort()).toEqual(['u-cheese', 'u-oat']);
    expect(res.matches.every(m => m.strength === 'strong')).toBe(true);
    expect(res.matches.map(m => m.reason).join(' ')).toMatch(/oat milk|plant based|cheese/i);
    // What For You shows back to them is their own words.
    expect(res.youAreLookingFor).toMatch(/^People who run oat milk dairies/);
  });

  it('makes no standing search: For You matches on the words, so a search would be the same search twice', () => {
    expect(planSearchesFromV2Answers([], WORDS, [])).toEqual({ create: [], resume: [], reword: [], pause: [] });
  });
});
