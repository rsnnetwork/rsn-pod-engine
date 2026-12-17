// ─── Finding the reason for "You should meet …" (17 Dec 2026), with the database and the model standing in ────────
// Pinned: no call for a member who typed nothing or when nobody's card says anything; the stronger model is asked only
// where the small one found somebody, and its answer counts; nothing private of the other people is ever selected or
// sent; a made-up quote or an unfinished answer is nobody; a failed call throws.

const mockQuery = jest.fn();
jest.mock('../../../db', () => ({ query: (...a: unknown[]) => mockQuery(...a), __esModule: true }));
jest.mock('../../../config/logger', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }, __esModule: true }));
const mockConfig = { anthropicApiKey: 'k', personReasonModel: 'small', personReasonFinalModel: 'final' };
jest.mock('../../../config', () => ({ default: mockConfig, __esModule: true }));
jest.mock('../../../services/onboarding/llm-balance-alert', () => ({ withBalanceAlert: (c: unknown) => c, __esModule: true }));
const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({ __esModule: true, default: jest.fn(() => ({ messages: { create: (...a: unknown[]) => mockCreate(...a) } })) }));

import { canFindReasons, findPersonReason } from '../../../services/notification-email/person-reason.service';

const card = (userId: string, expertiseText: string | null) => ({
  userId, displayName: `Kim ${userId}`, professionalRole: ['Founder'], jobTitle: null, company: null, industry: null, bio: null, expertiseText, whatICanHelpWith: null,
});
let member: Record<string, string | null>;
let cards: unknown[];
const answer = (over: object = {}, stop = 'end_turn') => ({
  stop_reason: stop,
  content: [{ type: 'text', text: JSON.stringify({ person: 1, member_words: 'help with B2B sales', person_words: 'B2B sales teams', reason: 'You want help with B2B sales. Kim builds B2B sales teams.', ...over }) }],
});
const NOBODY = { person: 0, member_words: '', person_words: '', reason: '' };
const models = () => mockCreate.mock.calls.map(([r]) => r.model);

beforeEach(() => {
  jest.clearAllMocks();
  member = { whoIWantToMeet: 'People who can help with B2B sales', myIntent: null, whyIWantToMeet: null };
  cards = [card('b', 'I build B2B sales teams'), card('a', 'Pottery classes')];
  mockQuery.mockImplementation(async (sql: string) => ({ rows: /WHERE id = \$1/.test(sql) ? [member] : cards }));
  mockCreate.mockResolvedValue(answer());
});

it('the small model finds somebody, the final one decides, and its answer is the one used', async () => {
  mockCreate.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer({ reason: 'The final line.' }));
  expect(await findPersonReason('me', ['a', 'b'].reverse())).toEqual({ userId: 'b', reason: 'The final line.', theirWords: 'B2B sales teams' });
  expect(models()).toEqual(['small', 'final']);
});

it('nobody from the small model ends it there; nobody from the final one is nobody', async () => {
  mockCreate.mockResolvedValueOnce(answer(NOBODY));
  expect(await findPersonReason('me', ['b', 'a'])).toBeNull();
  expect(models()).toEqual(['small']);
  mockCreate.mockResolvedValueOnce(answer()).mockResolvedValueOnce(answer(NOBODY));
  expect(await findPersonReason('me', ['b', 'a'])).toBeNull();
});

it('a member who typed nothing, no people, or only bare cards: no call at all', async () => {
  expect(await findPersonReason('me', [])).toBeNull();
  cards = [card('b', null)];
  expect(await findPersonReason('me', ['b'])).toBeNull();
  member = { whoIWantToMeet: 'founders, co-founders and business owners', myIntent: null, whyIWantToMeet: null };
  cards = [card('b', 'I build B2B sales teams')];
  expect(await findPersonReason('me', ['b'])).toBeNull();
  expect(mockCreate).not.toHaveBeenCalled();
});

it('the other people are read by their public columns only: what they want stays private', async () => {
  await findPersonReason('me', ['b', 'a']);
  const sql = mockQuery.mock.calls.map(([s]) => String(s)).find((s) => /ANY\(\$1::uuid\[\]\)/.test(s))!;
  expect(sql).not.toMatch(/want_to_meet|my_intent|meet_other|find_|goals|interests|care_about|reasons_to_connect|email/);
});

it('a quote nobody wrote, or an answer cut short, is nobody', async () => {
  mockCreate.mockResolvedValue(answer({ person_words: 'sold three companies' }));
  expect(await findPersonReason('me', ['b', 'a'])).toBeNull();
  mockCreate.mockResolvedValue(answer({}, 'max_tokens'));
  expect(await findPersonReason('me', ['b', 'a'])).toBeNull();
});

it('a failed call throws, so the run can settle the day as failed', async () => {
  mockCreate.mockRejectedValue(new Error('overloaded'));
  await expect(findPersonReason('me', ['b'])).rejects.toThrow('overloaded');
});

it('no key, no reasons', () => {
  expect(canFindReasons()).toBe(true);
  mockConfig.anthropicApiKey = '';
  expect(canFindReasons()).toBe(false);
  mockConfig.anthropicApiKey = 'k';
});
