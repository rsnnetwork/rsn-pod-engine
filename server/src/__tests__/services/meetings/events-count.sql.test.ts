// ─── The Events count against a real Postgres (17 Dec 2026), in one transaction rolled back at the end ───────────────
// A meeting counts until its planned end; not once both people, having met, have left; again when one comes back. One
// person alone in the room ends nothing. Needs the local scratch database with migration 168 applied:
//   MEETING_COUNT_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/meetings/events-count.sql.test.ts
import { randomUUID } from 'crypto';
import { Client, type PoolClient } from 'pg';

const url = process.env.MEETING_COUNT_SQL_TEST_DB;
const suite = url ? describe : describe.skip;
let mockClient: Client | null = null;
jest.mock('../../../db', () => ({ __esModule: true, query: (s: string, p?: unknown[]) => mockClient!.query(s, p), transaction: jest.fn() }));
jest.mock('../../../config/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
const mockEmit = jest.fn();
jest.mock('../../../services/meetings/meeting-tags', () => ({ __esModule: true, emitMeetingChanged: async (...a: unknown[]) => { mockEmit(...a); } }));

import { backInMeeting, bothLeftMeeting, getMeetingSummary } from '../../../services/meetings/meeting.service';

suite('the Events count on a real Postgres', () => {
  const [a, b] = [randomUUID(), randomUUID()].sort();
  const conv = randomUUID();
  const meeting = randomUUID();
  const sql = (s: string, p: unknown[] = []) => mockClient!.query(s, p);
  const count = async () => Promise.all([a, b].map(async (u) => (await getMeetingSummary(u)).upcomingCount));
  const startedAgo = (min: number) => sql(`UPDATE meetings SET start_at = NOW() - $2 * INTERVAL '1 minute', both_left_at = NULL WHERE id = $1`, [meeting, min]);

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: MEETING_COUNT_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    for (const id of [a, b]) await sql(`INSERT INTO users (id, email, display_name, first_name, last_name, role, status) VALUES ($1, $2, 'Count', 'Count', 'Test', 'member', 'active')`, [id, `${id}@getreason.app`]);
    await sql(`INSERT INTO dm_conversations (id, user_a_id, user_b_id) VALUES ($1, $2, $3)`, [conv, a, b]);
    await sql(`INSERT INTO meetings (id, conversation_id, user_a_id, user_b_id, start_at, duration_min, status, kind, source, confirmed_by) VALUES ($1, $2, $3, $4, NOW(), 30, 'scheduled', 'video', 'scheduled', $3)`, [meeting, conv, a, b]);
  });
  afterAll(async () => { await mockClient?.query('ROLLBACK'); await mockClient?.end(); });

  it('counts it while it is on, and not from its planned end, though its room is open another 30 minutes', async () => {
    await startedAgo(29);
    expect(await count()).toEqual([1, 1]);
    await startedAgo(31);
    expect(await count()).toEqual([0, 0]);
  });

  it('one person who came and went ends nothing; both having met and left ends it for both; coming back counts again', async () => {
    await startedAgo(10);
    await sql(`UPDATE meetings SET joined_a_at = NOW() WHERE id = $1`, [meeting]);
    await bothLeftMeeting(conv);
    expect(await count()).toEqual([1, 1]);
    expect(mockEmit).not.toHaveBeenCalled();
    await sql(`UPDATE meetings SET joined_b_at = NOW() WHERE id = $1`, [meeting]);
    await bothLeftMeeting(conv);
    expect(await count()).toEqual([0, 0]);
    expect(mockEmit).toHaveBeenCalledWith(meeting, [a, b]);
    await bothLeftMeeting(conv);
    expect(mockEmit).toHaveBeenCalledTimes(1);
    expect(await backInMeeting(mockClient as unknown as PoolClient, meeting)).toBe(true);
    expect(await count()).toEqual([1, 1]);
    expect(await backInMeeting(mockClient as unknown as PoolClient, meeting)).toBe(false);
  });
});
