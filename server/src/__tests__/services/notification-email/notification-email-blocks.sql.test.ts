// ─── A block stops every email that names the other person (29 Nov 2026, baseline finding 10) ──────────────────────
//
// Ana is away, so an email about Bo (a meeting request, an accepted request, a message) waits ten minutes in
// notification_email_outbox, or sits held for the next morning's "Yesterday on REASON". If Ana blocks Bo in that time, or
// Bo blocks Ana, the email naming Bo must never reach Ana. This runs the services unchanged against a real Postgres,
// inside one transaction rolled back at the end, so no row is left behind:
//
//   - at send time a row whose two people are blocked, either way, is let go (dropped, reason 'blocked'), not sent;
//   - blocking lets go of the pair's waiting and held rows in both directions, and leaves everyone else's alone;
//   - a block and an unblock before the send: the row let go at the block stays let go;
//   - a block that has been removed again no longer stops the email, and no block at all still sends;
//   - the daily email leaves out what a block stands in front of;
//   - the weekly email names nobody a block stands between (new connections, the oldest unread message).
//
// Opt-in, because it needs a Postgres with migration 160 applied (a local one: it refuses anything else):
//
//   BLOCK_EMAIL_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/notification-email/notification-email-blocks.sql.test.ts

import { randomUUID } from 'crypto';
import { Client } from 'pg';

const url = process.env.BLOCK_EMAIL_SQL_TEST_DB;
const suite = url ? describe : describe.skip;

let mockClient: Client | null = null;
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params),
  transaction: async (cb: (c: unknown) => Promise<unknown>) => {
    const savepoint = `sp_${Math.random().toString(36).slice(2)}`;
    await mockClient!.query(`SAVEPOINT ${savepoint}`);
    try {
      const out = await cb(mockClient);
      await mockClient!.query(`RELEASE SAVEPOINT ${savepoint}`);
      return out;
    } catch (err) {
      await mockClient!.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      throw err;
    }
  },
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
const mockSendRequest = jest.fn();
const mockSendAccepted = jest.fn();
const mockSendDm = jest.fn();
const mockSendRoundup = jest.fn();
const mockSendDaily = jest.fn();
jest.mock('../../../services/email/email.service', () => ({
  __esModule: true,
  sendPokeReceivedEmail: (...a: unknown[]) => mockSendRequest(...a),
  sendPokeAcceptedEmail: (...a: unknown[]) => mockSendAccepted(...a),
  sendDmNotificationEmail: (...a: unknown[]) => mockSendDm(...a),
  sendNotificationRoundupEmail: (...a: unknown[]) => mockSendRoundup(...a),
  sendDailyDigestEmail: (...a: unknown[]) => mockSendDaily(...a),
  sendWeeklyDigestEmail: jest.fn(),
  isEmailTypeEnabled: async () => true,
  asBulkEmail: (run: () => Promise<unknown>) => run(),
}));
jest.mock('../../../services/presence/presence.service', () => ({ __esModule: true, presenceState: async () => 'offline' }));
jest.mock('../../../services/matching/platform-match.service', () => ({
  __esModule: true,
  getPlatformMatches: async () => ({ matches: [], profileIncomplete: false }),
}));

import { block, unblock } from '../../../services/block/block.service';
import { flushMember } from '../../../services/notification-email/notification-email.service';
import { processDailyDigests, weeklyFacts } from '../../../services/notification-email/notification-digest.service';

suite('a block stops the emails that name the other person (real Postgres, one rolled-back transaction)', () => {
  const tag = Date.now().toString(36);
  const ids = { ana: randomUUID(), bo: randomUUID(), cleo: randomUUID() };
  /** Every time is given to the services, never read from the clock: the machine clock may run ahead. */
  const NOW = new Date('2026-11-23T10:00:00Z');
  const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
  const nameOf = (id: string) => {
    const name = Object.keys(ids).find((k) => ids[k as keyof typeof ids] === id) ?? 'someone';
    return name[0].toUpperCase() + name.slice(1);
  };
  const db = () => mockClient!;
  const sql = async (text: string, params: unknown[] = []) => (await db().query(text, params)).rows;

  let conversation = '';

  const request = async (from: string, to: string, status = 'pending') => {
    const [row] = await sql(
      `INSERT INTO user_pokes (sender_id, recipient_id, status, responded_at, created_at)
       VALUES ($1, $2, $3, CASE WHEN $3 = 'pending' THEN NULL ELSE $4::timestamptz END, $4) RETURNING id`,
      [from, to, status, ago(12)],
    );
    return row.id as string;
  };
  const message = async (from: string) => {
    const [row] = await sql(
      `INSERT INTO direct_messages (conversation_id, from_user_id, content, created_at) VALUES ($1, $2, 'Hi there', $3) RETURNING id`,
      [conversation, from, ago(12)],
    );
    return row.id as string;
  };
  /** One outbox row, written as the gate writes it, due a minute ago (or held since yesterday). */
  const queue = async (
    to: string, actor: string, kind: 'meeting_request' | 'meeting_accepted' | 'direct_message', sourceId: string,
    opts: { status?: 'queued' | 'held'; createdAt?: Date } = {},
  ) => {
    const name = `${nameOf(actor)} Test`;
    const payload = kind === 'meeting_request' ? { senderName: name, note: null, reasonLine: null }
      : kind === 'meeting_accepted' ? { accepterName: name, conversationId: conversation }
        : { senderName: name, snippet: 'Hi there', conversationId: conversation };
    const createdAt = opts.createdAt ?? ago(11);
    const [row] = await sql(
      `INSERT INTO notification_email_outbox (user_id, kind, source_id, actor_id, payload, status, send_after, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [to, kind, sourceId, actor, JSON.stringify(payload), opts.status ?? 'queued', new Date(createdAt.getTime() + 10 * 60_000), createdAt],
    );
    return row.id as string;
  };
  const rowState = async (id: string) =>
    (await sql(`SELECT status, reason FROM notification_email_outbox WHERE id = $1`, [id]))[0] as { status: string; reason: string | null };
  const emailsSent = () =>
    mockSendRequest.mock.calls.length + mockSendAccepted.mock.calls.length + mockSendDm.mock.calls.length + mockSendRoundup.mock.calls.length;

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: BLOCK_EMAIL_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    const table = await sql(`SELECT 1 FROM information_schema.tables WHERE table_name = 'notification_email_outbox'`);
    if (table.length === 0) throw new Error('Migration 160 is not applied on this database');
    for (const [name, id] of Object.entries(ids)) {
      await sql(
        `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, timezone, last_seen_at)
         VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', 'UTC', $4)`,
        [id, `delivered+blocksql-${name}-${tag}@resend.dev`, name[0].toUpperCase() + name.slice(1), ago(60 * 24 * 3)],
      );
    }
    const [a, b] = [ids.ana, ids.bo].sort();
    conversation = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, [a, b]))[0].id;
  });

  afterAll(async () => {
    if (!mockClient) return;
    await sql('ROLLBACK');
    await mockClient.end();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    for (const m of [mockSendRequest, mockSendAccepted, mockSendDm, mockSendRoundup, mockSendDaily]) m.mockResolvedValue({ sent: true });
    await sql(`DELETE FROM user_blocks WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])`, [Object.values(ids)]);
    await sql(`DELETE FROM notification_email_outbox WHERE user_id = ANY($1::uuid[])`, [Object.values(ids)]);
    await sql(`DELETE FROM notification_email_deliveries WHERE user_id = ANY($1::uuid[])`, [Object.values(ids)]);
    await sql(`DELETE FROM user_pokes WHERE sender_id = ANY($1::uuid[]) OR recipient_id = ANY($1::uuid[])`, [Object.values(ids)]);
    await sql(`DELETE FROM direct_messages WHERE conversation_id = $1`, [conversation]);
  });

  describe('at send time', () => {
    it.each([
      ['Ana blocked Bo', () => ids.ana, () => ids.bo],
      ['Bo blocked Ana', () => ids.bo, () => ids.ana],
    ])('%s while Bo\'s meeting request waited: no email, the row let go as blocked', async (_who, blocker, blocked) => {
      const row = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana));
      // Written straight to the table, as a block that lands between the request's own check and its row would be.
      await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [blocker(), blocked()]);
      await flushMember(ids.ana, NOW);
      expect(mockSendRequest).not.toHaveBeenCalled();
      expect(emailsSent()).toBe(0);
      expect(await rowState(row)).toEqual({ status: 'dropped', reason: 'blocked' });
    });

    it('a message and an accepted request from someone blocked are not emailed either; one from someone else still is', async () => {
      const dm = await queue(ids.ana, ids.bo, 'direct_message', await message(ids.bo));
      const accepted = await queue(ids.ana, ids.bo, 'meeting_accepted', await request(ids.ana, ids.bo, 'accepted'));
      const fromCleo = await queue(ids.ana, ids.cleo, 'meeting_request', await request(ids.cleo, ids.ana));
      await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [ids.ana, ids.bo]);
      await flushMember(ids.ana, NOW);
      expect(mockSendDm).not.toHaveBeenCalled();
      expect(mockSendAccepted).not.toHaveBeenCalled();
      expect(mockSendRoundup).not.toHaveBeenCalled();
      expect(mockSendRequest).toHaveBeenCalledTimes(1);
      expect(await rowState(dm)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect(await rowState(accepted)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect((await rowState(fromCleo)).status).toBe('sent');
    });

    it('a block removed again before the send no longer stops the email', async () => {
      const row = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana));
      await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [ids.ana, ids.bo]);
      await sql(`DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2`, [ids.ana, ids.bo]);
      await flushMember(ids.ana, NOW);
      expect(mockSendRequest).toHaveBeenCalledTimes(1);
      expect((await rowState(row)).status).toBe('sent');
    });

    it('no block: Bo\'s meeting request is emailed, naming Bo', async () => {
      const row = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana));
      await flushMember(ids.ana, NOW);
      expect(mockSendRequest).toHaveBeenCalledTimes(1);
      expect(mockSendRequest.mock.calls[0][2]).toMatchObject({ senderName: 'Bo Test' });
      expect((await rowState(row)).status).toBe('sent');
    });
  });

  describe('blocking', () => {
    it('lets go of the pair\'s waiting and held rows both ways, and leaves everyone else\'s alone', async () => {
      const toAna = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana));
      const heldForAna = await queue(ids.ana, ids.bo, 'direct_message', await message(ids.bo), { status: 'held', createdAt: ago(60 * 20) });
      const toBo = await queue(ids.bo, ids.ana, 'direct_message', await message(ids.ana));
      const fromCleo = await queue(ids.ana, ids.cleo, 'meeting_request', await request(ids.cleo, ids.ana));
      const sentEarlier = await queue(ids.ana, ids.bo, 'meeting_accepted', await request(ids.ana, ids.bo, 'accepted'));
      await sql(`UPDATE notification_email_outbox SET status = 'sent' WHERE id = $1`, [sentEarlier]);

      await block(ids.ana, ids.bo);

      expect(await rowState(toAna)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect(await rowState(heldForAna)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect(await rowState(toBo)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect(await rowState(fromCleo)).toEqual({ status: 'queued', reason: null });
      expect((await rowState(sentEarlier)).status).toBe('sent');
    });

    it('a block and an unblock before the send: the email that was let go at the block stays let go', async () => {
      const row = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana));
      await block(ids.ana, ids.bo);
      await unblock(ids.ana, ids.bo);
      await flushMember(ids.ana, NOW);
      expect(emailsSent()).toBe(0);
      expect(await rowState(row)).toEqual({ status: 'dropped', reason: 'blocked' });
    });
  });

  describe('the daily email', () => {
    it('"Yesterday on REASON" leaves out what a block stands in front of, and lists the rest', async () => {
      const yesterday = ago(60 * 20);
      const fromBo = await queue(ids.ana, ids.bo, 'meeting_request', await request(ids.bo, ids.ana), { status: 'held', createdAt: yesterday });
      const fromCleo = await queue(ids.ana, ids.cleo, 'meeting_request', await request(ids.cleo, ids.ana), { status: 'held', createdAt: yesterday });
      await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [ids.bo, ids.ana]);
      await processDailyDigests(NOW);
      const toAna = mockSendDaily.mock.calls.filter(([to]) => String(to).includes(`blocksql-ana-${tag}`));
      expect(toAna).toHaveLength(1);
      expect(toAna[0][1].meetingRequests.map((r: { name: string }) => r.name)).toEqual(['Cleo Test']);
      expect(await rowState(fromBo)).toEqual({ status: 'dropped', reason: 'blocked' });
      expect((await rowState(fromCleo)).status).toBe('digested');
    });
  });

  describe('the weekly email', () => {
    it('names nobody a block stands between: no new connection, no "Reply to", no request waiting', async () => {
      await request(ids.bo, ids.ana, 'accepted');
      await request(ids.cleo, ids.ana);
      await message(ids.bo);
      const before = await weeklyFacts(ids.ana, NOW);
      expect(before.newConnections.map((c) => c.userId)).toEqual([ids.bo]);
      expect(before.oldestUnreadFrom?.name).toBe('Bo');

      await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [ids.ana, ids.bo]);
      const after = await weeklyFacts(ids.ana, NOW);
      expect(after.newConnections).toEqual([]);
      expect(after.oldestUnreadFrom).toBeNull();
      expect(after.waitingForYou.map((w) => w.userId)).toEqual([ids.cleo]);
    });
  });
});
