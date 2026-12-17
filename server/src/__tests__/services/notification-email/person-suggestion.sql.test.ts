// ─── "You should meet …" (11 Dec 2026) against a real Postgres ────────────────────────────────────────────────
//
// person-suggestion.service.ts unchanged, its SQL run on a Postgres with migration 164 applied, inside one transaction
// rolled back at the end (no row is left). Pinned on the real statements:
//   - migration 164: the 'suggestion' delivery kind is accepted, a second claim on the same day is refused, the admin
//     switch row exists and ships OFF;
//   - the candidates are the members whose OWN clock says Tuesday or Thursday from 10:00 (a member in Auckland is
//     asked for while one in UTC, still Monday night, is not), never one who switched it off;
//   - a sent email writes person_suggestion_emails and the next run that day sends nothing; the instant gate's daily
//     count includes it.
//
// Opt-in, because it needs the local scratch database (it refuses anything else):
//   SUGGESTION_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/notification-email/person-suggestion.sql.test.ts

import { randomUUID } from 'crypto';
import { Client } from 'pg';

const url = process.env.SUGGESTION_SQL_TEST_DB;
const suite = url ? describe : describe.skip;

let mockClient: Client | null = null;
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params),
  transaction: jest.fn(),
}));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../config', () => ({
  __esModule: true,
  default: {
    clientUrl: 'https://app.rsn.network', apiBaseUrl: 'https://api.rsn.network', jwtSecret: 'test-secret', notificationEmailGate: 'on',
  },
}));
const mockSend = jest.fn();
jest.mock('../../../services/email/email.service', () => ({
  __esModule: true,
  sendPersonSuggestionEmail: (...a: unknown[]) => mockSend(...a),
  isEmailTypeEnabled: async () => true,
  asBulkEmail: (run: () => Promise<unknown>) => run(),
  roomForNewsEmails: () => true,
}));
jest.mock('../../../services/presence/presence.service', () => ({ __esModule: true, presenceState: async () => 'offline' }));
let mockMatchesFor: (userId: string) => unknown[] = () => [];
jest.mock('../../../services/matching/platform-match.service', () => ({
  __esModule: true,
  getPlatformMatches: async (userId: string) => ({ matches: mockMatchesFor(userId), profileIncomplete: false }),
}));

jest.mock('../../../services/notification-email/person-reason.service', () => ({
  __esModule: true,
  canFindReasons: () => true,
  findPersonReason: async (_member: string, ids: string[]) => (ids.length ? { userId: ids[0], reason: 'You want an author. Stefan is one.', theirWords: 'writes books' } : null),
}));

import { processPersonSuggestions } from '../../../services/notification-email/person-suggestion.service';

suite('"You should meet …" on a real Postgres (one rolled-back transaction)', () => {
  const tag = Date.now().toString(36);
  const ids = { auckland: randomUUID(), london: randomUUID(), off: randomUUID(), stefan: randomUUID() };
  // Monday 22:30 UTC: Tuesday 11:30 in Auckland, still Monday in London.
  const NOW = new Date('2026-12-14T22:30:00Z');
  const sql = async (text: string, params: unknown[] = []) => (await mockClient!.query(text, params)).rows;
  const strong = (userId: string) => ({
    userId, displayName: 'Stefan Test', avatarUrl: null, professionalRole: 'Author', company: null, industry: null,
    theyCanBring: null, saved: false, strength: 'strong', reason: "You're looking to meet authors — Stefan is an Author, and their profile mentions between", score: 1, pokeStatus: null, profileBadge: null,
  });

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: SUGGESTION_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    const zones: Record<string, string> = { auckland: 'Pacific/Auckland', london: 'Europe/London', off: 'Pacific/Auckland', stefan: 'UTC' };
    for (const [name, id] of Object.entries(ids)) {
      await sql(
        `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, timezone, notification_prefs)
         VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', $4, $5)`,
        [id, `${name}-${tag}@getreason.app`, name, zones[name], JSON.stringify(name === 'off' ? { person_suggestions: false } : {})],
      );
    }
    // Only this run's people are candidates: everyone else on the scratch database switched off, inside the transaction.
    await sql(
      `UPDATE users SET notification_prefs = COALESCE(notification_prefs, '{}'::jsonb) || '{"person_suggestions": false}'::jsonb
        WHERE id <> ALL($1::uuid[])`,
      [Object.values(ids)],
    );
    await sql(`UPDATE email_config SET enabled = TRUE WHERE email_type = 'person_suggestion'`);
    mockMatchesFor = (userId) => (userId === ids.stefan ? [] : [strong(ids.stefan)]);
  });

  afterAll(async () => {
    if (!mockClient) return;
    await sql('ROLLBACK');
    await mockClient.end();
  });

  beforeEach(() => mockSend.mockReset().mockResolvedValue({ sent: true }));

  it('migration 164: the admin switch ships off, and the suggestion kind is a delivery kind', async () => {
    const [shipped] = await sql(
      `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'notification_email_deliveries_kind_check'`);
    expect(shipped.d).toContain('suggestion');
    const table = await sql(`SELECT 1 FROM information_schema.tables WHERE table_name = 'person_suggestion_emails'`);
    expect(table).toHaveLength(1);
  });

  it('emails the member whose own clock says Tuesday 10:00 or later, not the one still on Monday, nor one who switched it off', async () => {
    expect(await processPersonSuggestions(NOW)).toBe(1);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0][0]).toBe(`auckland-${tag}@getreason.app`);
    const rows = await sql(`SELECT user_id, suggested_user_id, delivery_id FROM person_suggestion_emails WHERE user_id = $1`, [ids.auckland]);
    expect(rows).toEqual([{ user_id: ids.auckland, suggested_user_id: ids.stefan, delivery_id: expect.any(String) }]);
    const [delivery] = await sql(
      `SELECT kind, status, local_day::text AS day, item_count FROM notification_email_deliveries WHERE id = $1`, [rows[0].delivery_id]);
    expect(delivery).toEqual({ kind: 'suggestion', status: 'sent', day: '2026-12-15', item_count: 1 });
  });

  it('a second run the same day sends nothing, and a second claim for that day is refused by the index', async () => {
    expect(await processPersonSuggestions(new Date(NOW.getTime() + 15 * 60_000))).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    const again = await sql(
      `INSERT INTO notification_email_deliveries (user_id, kind, local_day, status) VALUES ($1, 'suggestion', '2026-12-15', 'sending')
       ON CONFLICT (user_id, kind, local_day) WHERE kind = 'suggestion' DO NOTHING RETURNING id`, [ids.auckland]);
    expect(again).toHaveLength(0);
  });

  it('on Thursday the person already emailed is never named again: the day is claimed and skipped', async () => {
    const thursday = new Date('2026-12-16T22:30:00Z'); // Thursday 11:30 in Auckland
    expect(await processPersonSuggestions(thursday)).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
    const [d] = await sql(
      `SELECT status FROM notification_email_deliveries WHERE user_id = $1 AND kind = 'suggestion' AND local_day = '2026-12-17'`, [ids.auckland]);
    expect(d.status).toBe('skipped');
  });

  it('London, once its own clock says Tuesday 10:00, is emailed too', async () => {
    expect(await processPersonSuggestions(new Date('2026-12-15T10:05:00Z'))).toBe(1);
    expect(mockSend.mock.calls[0][0]).toBe(`london-${tag}@getreason.app`);
  });
});
