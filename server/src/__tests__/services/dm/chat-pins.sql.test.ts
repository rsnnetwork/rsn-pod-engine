// ─── Pinned chats, on a real Postgres (29 Nov 2026) ─────────────────────────────────────────────────────────────────────
//
// Shradha: "Pin the chat option." A member pins up to 3 chats (conversations and group chats together) to the top of
// their Messages. This runs the services unchanged against a real database, inside one transaction rolled back at the
// end, so no row is left behind:
//
//   - pinning twice keeps the first time; unpinning what is not pinned succeeds;
//   - a 4th pin, counted across conversations and groups, is refused with a 409 and nothing changes;
//   - a chat one is not in is refused (403), a chat that does not exist is not found (404);
//   - the other person never sees one's pin, in a conversation or a group;
//   - the inbox lists pinned chats first, the most recently pinned first, even on a short page, and a pinned chat that
//     gets a new message stays pinned;
//   - deleting a conversation from one's own view clears one's own pin, not the other person's; a deleted conversation
//     cannot be pinned.
//
// Opt-in, because it needs a Postgres with migration 162 applied (a local one: it refuses anything else):
//
//   CHAT_PIN_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/dm/chat-pins.sql.test.ts

import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { CHAT_PINS_FULL_MESSAGE, CHAT_PINS_MAX, ErrorCodes } from '@rsn/shared';

const url = process.env.CHAT_PIN_SQL_TEST_DB;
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
jest.mock('../../../realtime/emit', () => ({ __esModule: true, emitEntities: jest.fn(), getRealtimeIo: () => null, setRealtimeIo: jest.fn() }));

import { deleteConversation, listConversations } from '../../../services/dm/dm.service';
import { listMyGroups } from '../../../services/dm/group.service';
import { pinConversation, pinGroup, unpinConversation, unpinGroup } from '../../../services/dm/chat-pin.service';

suite('pinned chats (real Postgres, one rolled-back transaction)', () => {
  const tag = Date.now().toString(36);
  const ids = { ana: randomUUID(), ben: randomUUID(), cleo: randomUUID(), dev: randomUUID(), eve: randomUUID(), fay: randomUUID() };
  const db = () => mockClient!;
  const sql = async (text: string, params: unknown[] = []) => (await db().query(text, params)).rows;
  /** Ana's conversations with Ben, Cleo, Dev and Eve; Fay's with Ben (Ana is not in it). */
  const conv: Record<string, string> = {};
  let group = '';
  let fayGroup = '';

  const makeConversation = async (x: string, y: string, minutesAgo: number) => {
    const [a, b] = [x, y].sort();
    const [row] = await sql(
      `INSERT INTO dm_conversations (user_a_id, user_b_id, last_message_at) VALUES ($1, $2, NOW() - make_interval(mins => $3)) RETURNING id`,
      [a, b, minutesAgo],
    );
    return row.id as string;
  };
  const makeGroup = async (name: string, members: string[]) => {
    const [row] = await sql(`INSERT INTO dm_groups (name, type) VALUES ($1, 'custom') RETURNING id`, [name]);
    for (const m of members) await sql(`INSERT INTO dm_group_members (group_id, user_id) VALUES ($1, $2)`, [row.id, m]);
    return row.id as string;
  };
  const unpinAll = async () => {
    for (const id of Object.values(conv)) await sql(`UPDATE dm_conversations SET user_a_pinned_at = NULL, user_b_pinned_at = NULL, user_a_deleted_at = NULL, user_b_deleted_at = NULL WHERE id = $1`, [id]);
    await sql(`UPDATE dm_group_members SET pinned_at = NULL WHERE group_id = ANY($1::uuid[])`, [[group, fayGroup]]);
  };
  const ordered = async (userId: string, pageSize = 20) =>
    (await listConversations(userId, { pageSize })).conversations.map((c) => c.conversationId);

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: CHAT_PIN_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    const column = await sql(`SELECT 1 FROM information_schema.columns WHERE table_name = 'dm_group_members' AND column_name = 'pinned_at'`);
    if (column.length === 0) throw new Error('Migration 162 is not applied on this database');
    for (const [name, id] of Object.entries(ids)) {
      await sql(
        `INSERT INTO users (id, email, display_name, first_name, last_name, role, status)
         VALUES ($1, $2, $3, $3, 'Pin', 'member', 'active')`,
        [id, `pinsql-${name}-${tag}@rsn-e2e.invalid`, name[0].toUpperCase() + name.slice(1)],
      );
    }
    // Newest activity first: Ben, Cleo, Dev, Eve.
    conv.ben = await makeConversation(ids.ana, ids.ben, 1);
    conv.cleo = await makeConversation(ids.ana, ids.cleo, 2);
    conv.dev = await makeConversation(ids.ana, ids.dev, 3);
    conv.eve = await makeConversation(ids.ana, ids.eve, 4);
    conv.fayBen = await makeConversation(ids.fay, ids.ben, 5);
    group = await makeGroup(`Pin group ${tag}`, [ids.ana, ids.ben, ids.cleo]);
    fayGroup = await makeGroup(`Fay group ${tag}`, [ids.fay, ids.ben, ids.cleo]);
  });

  afterAll(async () => {
    if (!mockClient) return;
    await sql('ROLLBACK');
    await mockClient.end();
  });

  beforeEach(unpinAll);

  it('pinning twice keeps the first time, and unpinning what is not pinned succeeds', async () => {
    expect(await unpinConversation(conv.ben, ids.ana)).toEqual({ pinnedAt: null });
    const first = await pinConversation(conv.ben, ids.ana);
    expect(first.pinnedAt).toEqual(expect.any(String));
    await sql(`SELECT pg_sleep(0.01)`);
    const again = await pinConversation(conv.ben, ids.ana);
    expect(again.pinnedAt).toBe(first.pinnedAt);
    expect(await unpinConversation(conv.ben, ids.ana)).toEqual({ pinnedAt: null });
    expect(await unpinConversation(conv.ben, ids.ana)).toEqual({ pinnedAt: null });

    expect(await unpinGroup(group, ids.ana)).toEqual({ pinnedAt: null });
    const g1 = await pinGroup(group, ids.ana);
    expect((await pinGroup(group, ids.ana)).pinnedAt).toBe(g1.pinnedAt);
    expect(await unpinGroup(group, ids.ana)).toEqual({ pinnedAt: null });
  });

  it(`a ${CHAT_PINS_MAX + 1}th pin, conversations and groups together, is refused and nothing changes; unpinning one makes room`, async () => {
    expect(CHAT_PINS_MAX).toBe(3);
    await pinConversation(conv.ben, ids.ana);
    await pinGroup(group, ids.ana);
    await pinConversation(conv.cleo, ids.ana);
    await expect(pinConversation(conv.dev, ids.ana)).rejects.toMatchObject({
      statusCode: 409, code: ErrorCodes.CHAT_PINS_FULL, message: CHAT_PINS_FULL_MESSAGE,
    });
    await sql(`UPDATE dm_group_members SET pinned_at = NULL WHERE group_id = $1 AND user_id = $2`, [group, ids.ana]);
    await pinConversation(conv.dev, ids.ana);
    await expect(pinGroup(group, ids.ana)).rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.CHAT_PINS_FULL });
    const pinned = (await listConversations(ids.ana)).conversations.filter((c) => c.pinnedAt).map((c) => c.conversationId);
    expect(pinned.sort()).toEqual([conv.ben, conv.cleo, conv.dev].sort());
    expect((await listMyGroups(ids.ana)).find((g) => g.id === group)!.pinnedAt).toBeNull();
    // Pinning one already pinned is never refused by the cap.
    await expect(pinConversation(conv.ben, ids.ana)).resolves.toEqual({ pinnedAt: expect.any(String) });
  });

  it('a chat one is not in is refused, and one that does not exist is not found', async () => {
    await expect(pinConversation(conv.fayBen, ids.ana)).rejects.toMatchObject({ statusCode: 403 });
    await expect(unpinConversation(conv.fayBen, ids.ana)).rejects.toMatchObject({ statusCode: 403 });
    await expect(pinConversation(randomUUID(), ids.ana)).rejects.toMatchObject({ statusCode: 404 });
    await expect(pinGroup(fayGroup, ids.ana)).rejects.toMatchObject({ statusCode: 403 });
    await expect(unpinGroup(fayGroup, ids.ana)).rejects.toMatchObject({ statusCode: 403 });
    await expect(pinGroup(randomUUID(), ids.ana)).rejects.toMatchObject({ statusCode: 404 });
    const [row] = await sql(`SELECT user_a_pinned_at, user_b_pinned_at FROM dm_conversations WHERE id = $1`, [conv.fayBen]);
    expect(row).toEqual({ user_a_pinned_at: null, user_b_pinned_at: null });
  });

  it('the other person never sees the pin, in a conversation or a group', async () => {
    await pinConversation(conv.ben, ids.ana);
    await pinGroup(group, ids.ana);
    const mine = (await listConversations(ids.ana)).conversations.find((c) => c.conversationId === conv.ben)!;
    const theirs = (await listConversations(ids.ben)).conversations.find((c) => c.conversationId === conv.ben)!;
    expect(mine.pinnedAt).not.toBeNull();
    expect(theirs.pinnedAt).toBeNull();
    expect((await listMyGroups(ids.ana)).find((g) => g.id === group)!.pinnedAt).not.toBeNull();
    expect((await listMyGroups(ids.ben)).find((g) => g.id === group)!.pinnedAt).toBeNull();
    // Ben's own pin of the same conversation is his, and does not touch Ana's.
    await pinConversation(conv.ben, ids.ben);
    await unpinConversation(conv.ben, ids.ana);
    expect((await listConversations(ids.ben)).conversations.find((c) => c.conversationId === conv.ben)!.pinnedAt).not.toBeNull();
  });

  it('the inbox lists pinned chats first, the most recently pinned first, even on a short page; a new message keeps the pin', async () => {
    expect(await ordered(ids.ana)).toEqual([conv.ben, conv.cleo, conv.dev, conv.eve]);
    await pinConversation(conv.eve, ids.ana);
    await sql(`SELECT pg_sleep(0.01)`);
    await pinConversation(conv.dev, ids.ana);
    expect(await ordered(ids.ana)).toEqual([conv.dev, conv.eve, conv.ben, conv.cleo]);
    // The oldest conversation, pinned, is on a first page of two.
    expect(await ordered(ids.ana, 2)).toEqual([conv.dev, conv.eve]);
    // A new message in a pinned conversation: it is still pinned, and the pinned order is still by pin time.
    await sql(`UPDATE dm_conversations SET last_message_at = NOW() + interval '1 minute' WHERE id = $1`, [conv.eve]);
    expect(await ordered(ids.ana)).toEqual([conv.dev, conv.eve, conv.ben, conv.cleo]);

    await pinGroup(group, ids.ana);
    const groups = await listMyGroups(ids.ana);
    expect(groups[0].id).toBe(group);
  });

  it('deleting a conversation from one\'s own view clears one\'s own pin, not the other\'s; a deleted conversation cannot be pinned', async () => {
    await pinConversation(conv.ben, ids.ana);
    await pinConversation(conv.ben, ids.ben);
    await deleteConversation(conv.ben, ids.ana);
    const [row] = await sql(
      `SELECT CASE WHEN user_a_id = $2 THEN user_a_pinned_at ELSE user_b_pinned_at END AS mine,
              CASE WHEN user_a_id = $2 THEN user_b_pinned_at ELSE user_a_pinned_at END AS theirs
         FROM dm_conversations WHERE id = $1`,
      [conv.ben, ids.ana],
    );
    expect(row.mine).toBeNull();
    expect(row.theirs).not.toBeNull();
    await expect(pinConversation(conv.ben, ids.ana)).rejects.toMatchObject({ statusCode: 404 });
    // Unpinning it is still fine (nothing to do).
    await expect(unpinConversation(conv.ben, ids.ana)).resolves.toEqual({ pinnedAt: null });
    // A deleted conversation does not count toward the cap: three more fit.
    await pinConversation(conv.cleo, ids.ana);
    await pinConversation(conv.dev, ids.ana);
    await pinConversation(conv.eve, ids.ana);
  });
});
