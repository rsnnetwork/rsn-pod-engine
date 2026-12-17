// ─── "You should meet …" emails (Shradha, 11 Dec 2026): the run, against a stand-in database ───────────────────
//
// person-suggestion.service.ts with the database answering by statement. Pinned: the admin switch fails closed and the
// gate switched off runs nothing; the candidates are Tuesday and Thursday from 10:00 on the member's own clock with
// "People worth meeting" not switched off; a member online with "only when away" is not claimed (tried later the
// same day); a member at their daily maximum is claimed and skipped; the claim is the lock (another instance's claim
// sends nothing); nobody new is claimed and skipped; a sent email records the person so they are never named again;
// a failed send records nobody; the unsubscribe token is for this one purpose; the sample goes to the admin only.
// The SQL itself ran on the scratch Postgres with migration 164 applied (person-suggestion.sql.test.ts).

const mockQuery = jest.fn();
jest.mock('../../../db', () => ({ query: (...a: unknown[]) => mockQuery(...a), transaction: jest.fn(), __esModule: true }));
jest.mock('../../../config/logger', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
const mockConfig = {
  clientUrl: 'https://app.rsn.network', apiBaseUrl: 'https://api.rsn.network', jwtSecret: 'test-secret', notificationEmailGate: 'on',
};
jest.mock('../../../config', () => ({ default: mockConfig, __esModule: true }));
const mockSend = jest.fn();
const mockRoom = jest.fn(() => true);
jest.mock('../../../services/email/email.service', () => ({
  sendPersonSuggestionEmail: (...a: unknown[]) => mockSend(...a),
  isEmailTypeEnabled: async () => true,
  asBulkEmail: (run: () => Promise<unknown>) => run(),
  roomForNewsEmails: () => mockRoom(),
  __esModule: true,
}));
let mockPresence: string | null = 'offline';
jest.mock('../../../services/presence/presence.service', () => ({ presenceState: async () => mockPresence, __esModule: true }));
const mockMatches = jest.fn();
jest.mock('../../../services/matching/platform-match.service', () => ({
  getPlatformMatches: (...a: unknown[]) => mockMatches(...a),
  __esModule: true,
}));

const mockReason = jest.fn();
let mockHasKey = true;
jest.mock('../../../services/notification-email/person-reason.service', () => ({
  findPersonReason: (...a: unknown[]) => mockReason(...a),
  canFindReasons: () => mockHasKey,
  __esModule: true,
}));

import jwt from 'jsonwebtoken';
import {
  mintSuggestionUnsubscribeToken, processPersonSuggestions, readSuggestionUnsubscribeToken, sendPersonSuggestionSample,
  suggestionUnsubscribeUrlFor,
} from '../../../services/notification-email/person-suggestion.service';
import { mintUnsubscribeToken } from '../../../services/notification-email/notification-digest.service';
import type { GateMemberRow } from '../../../services/notification-email/notification-email.service';

const NOW = new Date('2026-12-15T10:30:00Z'); // a Tuesday
const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();
const WHY = { userId: 'stefan', reason: 'You want help with your first book. Stefan has published three.', theirWords: 'published three books' };
const ana: GateMemberRow = {
  id: 'ana', email: 'ana@getreason.app', display_name: 'Ana Lopez', first_name: 'Ana', status: 'active', account_kind: 'member',
  notify_email: true, notification_prefs: {}, last_seen_at: null, local_day: '2026-12-15',
};
const stefan = {
  userId: 'stefan', displayName: 'Stefan Avivson', avatarUrl: null, professionalRole: 'Author', company: 'Mister Raw',
  industry: null, theyCanBring: 'Publishing', saved: false, strength: 'strong', reason: "You're looking to meet authors — Stefan is an Author, and their profile mentions between", score: 1,
  pokeStatus: null, pokeSentByOwner: null, profileBadge: null,
};

let member: GateMemberRow;
let switchRows: unknown[];
let candidates: unknown[];
let claimFree: boolean;
let sentToday: string;
let suggestedBefore: unknown[];

beforeEach(() => {
  jest.clearAllMocks();
  mockRoom.mockReturnValue(true);
  member = { ...ana };
  switchRows = [{ enabled: true }];
  candidates = [{ user_id: 'ana', email: 'ana@getreason.app', local_day: '2026-12-15' }];
  claimFree = true;
  sentToday = '0';
  suggestedBefore = [];
  mockPresence = 'offline';
  mockSend.mockResolvedValue({ sent: true });
  mockHasKey = true;
  mockReason.mockResolvedValue(WHY);
  mockMatches.mockResolvedValue({ matches: [stefan], profileIncomplete: false });
  mockQuery.mockImplementation(async (sql: unknown) => {
    const s = flat(sql);
    if (/SELECT enabled FROM email_config/.test(s)) return { rows: switchRows };
    if (/^SELECT u\.id AS user_id, u\.email,/.test(s)) return { rows: candidates };
    if (/^INSERT INTO notification_email_deliveries/.test(s)) return { rows: claimFree ? [{ id: 'd-1' }] : [] };
    if (/FROM users u WHERE u\.id = \$1/.test(s)) return { rows: [member] };
    if (/^SELECT COUNT\(\*\)::text AS n FROM notification_email_deliveries/.test(s)) return { rows: [{ n: sentToday }] };
    if (/^SELECT suggested_user_id FROM person_suggestion_emails/.test(s)) return { rows: suggestedBefore };
    return { rows: [], rowCount: 0 };
  });
});

const calls = (re: RegExp) => mockQuery.mock.calls.filter(([sql]) => re.test(flat(sql)));
const settled = () => calls(/^UPDATE notification_email_deliveries SET status = \$2/).map(([, p]) => (p as unknown[])[1]);
const recorded = () => calls(/^INSERT INTO person_suggestion_emails/).map(([, p]) => p);
const claims = () => calls(/^INSERT INTO notification_email_deliveries/);

describe('the switches', () => {
  it('the admin switch is off unless its row says on: nobody is even looked at', async () => {
    switchRows = [];
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(calls(/^SELECT u\.id AS user_id, u\.email,/)).toHaveLength(0);
    switchRows = [{ enabled: false }];
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('with the notification gate switched off it does not run', async () => {
    mockConfig.notificationEmailGate = 'off';
    try {
      expect(await processPersonSuggestions(NOW)).toBe(0);
      expect(mockQuery).not.toHaveBeenCalled();
    } finally {
      mockConfig.notificationEmailGate = 'on';
    }
  });
});

describe('who is asked for', () => {
  it('members on Tuesday or Thursday from 10:00 on their own clock, "People worth meeting" not switched off, not claimed today', async () => {
    await processPersonSuggestions(NOW);
    const [[sql, params]] = calls(/^SELECT u\.id AS user_id, u\.email,/);
    const s = flat(sql);
    expect(s).toContain("u.status = 'active' AND u.account_kind = 'member' AND u.notify_email = TRUE");
    expect(s).toContain("(u.notification_prefs->>'person_suggestions') IS DISTINCT FROM 'false'");
    expect(s).toContain('EXTRACT(ISODOW FROM ($1::timestamptz AT TIME ZONE z.zone)) = ANY($2::int[])');
    expect(s).toContain('EXTRACT(HOUR FROM ($1::timestamptz AT TIME ZONE z.zone)) >= 10');
    expect(s).toContain("d.kind = 'suggestion'");
    expect((params as unknown[])[1]).toEqual([2, 4]);
  });
});

describe('the run', () => {
  it('claims the member\'s day, emails one person with the reason found for them, records them, and settles as sent', async () => {
    expect(await processPersonSuggestions(NOW)).toBe(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
    const [to, data] = mockSend.mock.calls[0];
    expect(to).toBe('ana@getreason.app');
    expect(data).toMatchObject({
      recipientName: 'Ana', personName: 'Stefan Avivson', reason: WHY.reason, theirWords: WHY.theirWords,
      profileUrl: 'https://app.rsn.network/people/stefan?from=For%20You',
    });
    expect(data.unsubscribeUrl).toMatch(/^https:\/\/api\.rsn\.network\/api\/email\/unsubscribe\/suggestions\?token=/);
    expect(recorded()).toEqual([['ana', 'stefan', 'd-1']]);
    expect(settled()).toEqual(['sent']);
    expect(flat(claims()[0][0])).toContain("ON CONFLICT (user_id, kind, local_day) WHERE kind = 'suggestion' DO NOTHING");
  });

  it('looks for the reason among For You\'s wider list', async () => {
    await processPersonSuggestions(NOW);
    expect(mockMatches).toHaveBeenCalledWith('ana', { browse: true, limit: 50 });
    expect(mockReason).toHaveBeenCalledWith('ana', ['stefan']);
  });

  it('a strong For You match with no reason found is not emailed (Stefan, 17 Dec 2026): claimed and skipped', async () => {
    mockReason.mockResolvedValue(null);
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(recorded()).toEqual([]);
    expect(settled()).toEqual(['skipped']);
  });

  it('when the reason cannot be looked for, nothing is sent and the day is settled as failed, not left open', async () => {
    mockReason.mockRejectedValue(new Error('credit balance is too low'));
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(settled()).toEqual(['failed']);
  });

  it('with no key for the model nobody is claimed or emailed', async () => {
    mockHasKey = false;
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(claims()).toHaveLength(0);
  });

  it('never names someone emailed before: with only them left, the day is claimed and skipped', async () => {
    suggestedBefore = [{ suggested_user_id: 'stefan' }];
    mockReason.mockImplementation(async (_id: string, ids: string[]) => (ids.length ? WHY : null));
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(settled()).toEqual(['skipped']);
  });

  it('a member on REASON right now, emailed only while away, is not claimed: tried again at a later run the same day', async () => {
    mockPresence = 'online';
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(claims()).toHaveLength(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('...but one who wants emails straight away gets it while online', async () => {
    mockPresence = 'online';
    member = { ...ana, notification_prefs: { email_away_only: false } };
    expect(await processPersonSuggestions(NOW)).toBe(1);
  });

  it('a member at their most emails a day gets none: the day is claimed and skipped', async () => {
    sentToday = '3';
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(settled()).toEqual(['skipped']);
    const [[sql]] = calls(/^SELECT COUNT\(\*\)::text AS n FROM notification_email_deliveries/);
    expect(flat(sql)).toContain("kind IN ('instant', 'suggestion')");
  });

  it('a member another instance claimed is not sent again', async () => {
    claimFree = false;
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('stops when the day has no room left for emails nobody is waiting for, and claims nobody else', async () => {
    candidates = ['ana', 'bo', 'cy'].map((id) => ({ user_id: id, email: `${id}@getreason.app`, local_day: '2026-12-15' }));
    mockRoom.mockReturnValueOnce(true).mockReturnValue(false);
    expect(await processPersonSuggestions(NOW)).toBe(1);
    expect(claims()).toHaveLength(1);
  });

  it('asks first for whoever has waited longest for one, and leaves out people named to enough members this week', async () => {
    await processPersonSuggestions(NOW);
    expect(flat(calls(/^SELECT u\.id AS user_id, u\.email,/)[0][0])).toContain("d.kind = 'suggestion' AND d.status = 'sent') ASC NULLS FIRST, u.id");
    const s = flat(calls(/^SELECT suggested_user_id FROM person_suggestion_emails/)[0][0]);
    expect(s).toContain("INTERVAL '7 days' GROUP BY suggested_user_id HAVING COUNT(*) >= 3");
  });

  it('a member who switched "People worth meeting" off since is skipped', async () => {
    member = { ...ana, notification_prefs: { person_suggestions: false } };
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(settled()).toEqual(['skipped']);
  });

  it('an address reserved for testing is claimed and skipped without reading anything else', async () => {
    candidates = [{ user_id: 'ana', email: 'someone@rsn-e2e.invalid', local_day: '2026-12-15' }];
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockMatches).not.toHaveBeenCalled();
    expect(settled()).toEqual(['skipped']);
  });

  it('a send that fails records nobody (they can still be suggested) and settles as failed, never retried', async () => {
    mockSend.mockResolvedValue({ sent: false });
    expect(await processPersonSuggestions(NOW)).toBe(0);
    expect(recorded()).toEqual([]);
    expect(settled()).toEqual(['failed']);
  });

  it('one member failing does not stop the next', async () => {
    candidates = [
      { user_id: 'ana', email: 'ana@getreason.app', local_day: '2026-12-15' },
      { user_id: 'bo', email: 'bo@getreason.app', local_day: '2026-12-15' },
    ];
    mockMatches.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ matches: [stefan], profileIncomplete: false });
    expect(await processPersonSuggestions(NOW)).toBe(1);
  });
});

describe('the one-click unsubscribe token', () => {
  it('names the member, for this purpose only: the weekly email\'s token and a sign-in token are refused', () => {
    expect(readSuggestionUnsubscribeToken(mintSuggestionUnsubscribeToken('ana'))).toBe('ana');
    expect(readSuggestionUnsubscribeToken(mintUnsubscribeToken('ana'))).toBeNull();
    expect(readSuggestionUnsubscribeToken(jwt.sign({ sub: 'ana', role: 'member' }, 'test-secret'))).toBeNull();
    expect(readSuggestionUnsubscribeToken(jwt.sign({ sub: 'ana', purpose: 'person-suggestion-unsubscribe' }, 'forged'))).toBeNull();
    expect(readSuggestionUnsubscribeToken('nonsense')).toBeNull();
    expect(readSuggestionUnsubscribeToken(undefined)).toBeNull();
  });

  it('the link is on the API, carrying the token', () => {
    expect(suggestionUnsubscribeUrlFor('ana')).toMatch(/^https:\/\/api\.rsn\.network\/api\/email\/unsubscribe\/suggestions\?token=[^&]+$/);
  });
});

describe('the admin\'s sample', () => {
  it('goes to the admin\'s own address, from their own For You, whatever the switch says, and records nobody', async () => {
    switchRows = [{ enabled: false }];
    const result = await sendPersonSuggestionSample('ana', NOW);
    expect(result).toEqual({ sent: true, to: 'ana@getreason.app', example: false });
    expect(mockSend.mock.calls[0][1].personName).toBe('Stefan Avivson');
    expect(recorded()).toEqual([]);
    expect(claims()).toHaveLength(0);
  });

  it('with a reason to meet nobody, an example clearly made up', async () => {
    mockReason.mockResolvedValue(null);
    const result = await sendPersonSuggestionSample('ana', NOW);
    expect(result.example).toBe(true);
    expect(mockSend.mock.calls[0][1].personName).toBe('Anna Example');
    expect(mockSend.mock.calls[0][1].reason).toMatch(/^Sample:/);
  });
});
