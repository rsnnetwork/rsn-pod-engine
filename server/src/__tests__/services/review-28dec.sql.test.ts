// The two reads of 28 Dec 2026 against a real Postgres, in one transaction rolled back at the end: Everyone finds people
// by the place on their card, and an account's row says who closed it.
// Opt-in, the local scratch database only:
//   REVIEW_SQL_TEST_DB=postgresql://…@127.0.0.1:54332/rsn_r1_open npx jest src/__tests__/services/review-28dec.sql.test.ts
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const url = process.env.REVIEW_SQL_TEST_DB;
const suite = url ? describe : describe.skip;
let mockClient: Client | null = null;
jest.mock('../../db', () => ({ __esModule: true, query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params), transaction: jest.fn() }));

import { listEveryone } from '../../services/people/everyone.service';
import { readStatusChanges } from '../../services/identity/account-status-change';

suite('28 Dec 2026 on a real Postgres (rolled back)', () => {
  const tag = `Zq${Date.now().toString(36)}`;
  const ids = { viewer: randomUUID(), dc: randomUUID(), london: randomUUID(), nowhere: randomUUID(), closed: randomUUID(), removed: randomUUID(), old: randomUUID() };
  const sql = (text: string, params: unknown[] = []) => mockClient!.query(text, params);
  const found = async (q: string) => (await listEveryone(ids.viewer, { q })).people.map((p) => p.id);
  const record = (action: string, actor: string, entity: string, details: unknown, at: string) =>
    sql(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, details, created_at) VALUES ($1, $2, 'user', $3, $4, $5)`, [actor, action, entity, JSON.stringify(details), at]);

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:5433[0-9]\//.test(url!)) throw new Error('Refusing: the local scratch database only');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    const place: Record<string, string | null> = { dc: `${tag}ton, DC`, london: `${tag}don, UK`, nowhere: null };
    for (const [name, id] of Object.entries(ids)) {
      await sql(`INSERT INTO users (id, email, display_name, first_name, last_name, role, status, onboarding_completed, location)
                 VALUES ($1, $2, $3, $3, 'Test', 'member', $4::user_status, TRUE, $5)`,
        [id, `${name}-${tag}@rsn-e2e.invalid`, name, ['closed', 'removed', 'old'].includes(name) ? 'deactivated' : 'active', place[name] ?? null]);
    }
    await record('user.closed_self', ids.closed, ids.closed, { reason: 'Too many emails' }, '2026-12-22T09:19:00Z');
    await record('user.status_changed', ids.viewer, ids.removed, { status: 'suspended' }, '2026-11-01T10:00:00Z');
    await record('user.status_changed', ids.viewer, ids.removed, { status: 'deactivated' }, '2026-11-13T17:09:00Z');
    await record('user.status_changed', ids.viewer, ids.london, { status: 'active' }, '2026-11-14T10:00:00Z');
  });
  afterAll(async () => { await sql('ROLLBACK').catch(() => undefined); await mockClient?.end(); });

  it('finds people by the place on their card, with or without the comma, in any case', async () => {
    expect(await found(`${tag}ton DC`)).toEqual([ids.dc]);
    expect(await found(`${tag}ton, DC`)).toEqual([ids.dc]);
    expect(await found(`${tag}don`.toLowerCase())).toEqual([ids.london]);
    expect((await found(tag)).sort()).toEqual([ids.dc, ids.london].sort());
    expect(await found(`${tag}%`)).toEqual([]);
  });
  it('says who closed each account, the latest change only, and nothing for an active or unrecorded one', async () => {
    const all = await readStatusChanges(Object.values(ids));
    expect([...all.keys()].sort()).toEqual([ids.closed, ids.removed].sort());
    expect(all.get(ids.closed)).toEqual({ at: '2026-12-22T09:19:00.000Z', bySelf: true, byName: 'closed', reason: 'Too many emails' });
    expect(all.get(ids.removed)).toEqual({ at: '2026-11-13T17:09:00.000Z', bySelf: false, byName: 'viewer', reason: null });
    expect((await readStatusChanges([])).size).toBe(0);
  });
});
