// ─── A search's own specific word, as For You reads it (29 Nov 2026) ─────────────────────────────────
//
// For You gives a rare word of the member's own (wordRarity) a strong match. A standing search is scored by the same
// scorer, so its own text gets the same weight: in a full rescore over its candidates, and when a newcomer joins (the
// network's rarity, handed over by the newcomer bell). A search made from a tick holds the tick's words, which are
// never rare, so it scores exactly as before.

const mockQuery = jest.fn();
const mockReplaceMatches = jest.fn();
const mockListActive = jest.fn();

jest.mock('../../../db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  transaction: (cb: Function) => cb({ query: (...a: unknown[]) => mockQuery(...a) }),
  __esModule: true,
}));
jest.mock('../../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
jest.mock('../../../services/matching/agent.repo', () => ({
  replaceMatches: (...a: unknown[]) => mockReplaceMatches(...a),
  listAgents: jest.fn(),
  listActiveAgentsForMatching: (...a: unknown[]) => mockListActive(...a),
  __esModule: true,
}));

import { recomputeAgent, scoreNewcomerAgainstAgents } from '../../../services/matching/agent-matching.service';
import {
  scoreWants, genericOfferTerms, wordRarity, MATCH_THRESHOLD, RARE_WORD_SCORE, type IntentProfile,
} from '../../../services/matching/platform-match.service';
import { MEET_V2_SIGNALS } from '../../../services/matching/option-signals';

const person = (over: Partial<IntentProfile>): IntentProfile => ({
  id: 'u-x', displayName: 'X', avatarUrl: null, professionalRole: null, jobTitle: null, company: null,
  expertiseText: null, whatICanHelpWith: null, whatICareAbout: null, goals: null, interests: null,
  myIntent: null, whoIWantToMeet: null, whyIWantToMeet: null,
  ...over,
});

const FIELDS = ['robotics', 'logistics', 'payroll', 'insurance', 'retail', 'climate', 'gaming', 'legal', 'travel', 'housing', 'dental'];
const OTHERS = FIELDS.map((f, i) => person({
  id: `u-o${String(i).padStart(2, '0')}`, displayName: `Other ${i + 1}`, professionalRole: [i % 2 ? 'Investor' : 'Founder'],
  expertiseText: i < 2 ? `venture work in ${f}` : `${f} operations`,
}));
const BEA = person({ id: 'u-bea', displayName: 'Bea', professionalRole: ['Specialist'], expertiseText: 'beekeeping cooperative' });
const POOL = [...OTHERS, BEA];

const BEE_SEARCH = { id: 'a-bee', userId: 'u-owner', wantText: 'beekeepers and apiarists', label: 'Beekeepers' };
const TICK_SEARCH = { id: 'a-inv', userId: 'u-owner', wantText: MEET_V2_SIGNALS.meet_investors.wantText, label: 'Investors' };

beforeEach(() => {
  mockQuery.mockReset(); mockReplaceMatches.mockReset(); mockListActive.mockReset();
  mockReplaceMatches.mockResolvedValue(undefined);
  mockQuery.mockResolvedValue({ rows: [] });
});

describe('a full rescore', () => {
  it('a search in the member\'s own words finds the one card with its rare word, strong and first', async () => {
    mockQuery.mockResolvedValueOnce({ rows: POOL });
    await recomputeAgent(BEE_SEARCH);
    const [, matches] = mockReplaceMatches.mock.calls[0];
    expect(matches[0]).toMatchObject({ candidateUserId: 'u-bea', score: RARE_WORD_SCORE });
    expect(matches[0].score).toBeGreaterThanOrEqual(MATCH_THRESHOLD);
    expect(matches[0].reason).toBe("What you're looking for matches their profile: beekeepers");
  });

  it('a search made from a tick scores exactly as it did: its words are the tick\'s, never rare', async () => {
    mockQuery.mockResolvedValueOnce({ rows: POOL });
    await recomputeAgent(TICK_SEARCH);
    const [, matches] = mockReplaceMatches.mock.calls[0];
    const generic = genericOfferTerms(POOL);
    for (const m of matches as Array<{ candidateUserId: string; score: number }>) {
      const c = POOL.find(p => p.id === m.candidateUserId)!;
      expect(m.score).toBe(Number(scoreWants([TICK_SEARCH.wantText], c, generic, [TICK_SEARCH.wantText]).score.toFixed(4)));
    }
  });
});

describe('a newcomer joining', () => {
  const armNewcomer = () => {
    mockListActive.mockResolvedValue([{ ...BEE_SEARCH, status: 'active', matchingTags: [] }]);
    mockQuery.mockImplementation((sql: string) => {
      if (/FROM users u WHERE u\.id = \$1/.test(sql)) return Promise.resolve({ rows: [BEA] });
      if (/SELECT TRUE AS ok/.test(sql)) return Promise.resolve({ rows: [{ ok: true }] });
      return Promise.resolve({ rows: [] });
    });
  };

  it('with the network\'s rarity, the beekeeper search gains Bea', async () => {
    armNewcomer();
    const gained = await scoreNewcomerAgainstAgents('u-bea', wordRarity(POOL));
    expect(gained).toEqual([expect.objectContaining({ agentId: 'a-bee', ownerId: 'u-owner', score: RARE_WORD_SCORE })]);
  });

  it('without it (no pool to judge by) the search keeps the old rule', async () => {
    armNewcomer();
    expect(await scoreNewcomerAgainstAgents('u-bea')).toEqual([]);
  });
});
