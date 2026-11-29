// ─── A pod's chat, on a real Postgres (decision 18, 29 Nov 2026) ───────────────────────────────────────────────────────
//
// Stefan said YES to decision 18: a pod gets its own group chat for its members. This runs the real services (the pod
// writes, the account closure, the pod chat and the group chat) against a real database through a real pool, so two
// opens at once really race on two connections. Every row it makes is its own (throwaway users and pods) and is deleted
// by exact id at the end:
//
//   - two opens at once make one chat, with everyone in the pod, never a guest and never someone outside it;
//   - nobody outside the pod opens, reads or writes in it (403), and a pod that is not there is not found (404);
//   - a new member (an organiser's add, an approval) is in the chat at once and reads it from when they joined;
//   - a member who leaves or is removed is out at once: no reading, no writing, gone from their Messages;
//   - a pod role change moves the chat role; the chat's own Leave and Remove are refused (the pod decides);
//   - a pod inside a main pod has its own chat, without the main pod's other members;
//   - an archived pod's chat is read-only and none is started for an archived pod; a membership change never makes one;
//   - closing an account takes it out of every pod chat; deleting a pod for good deletes its chat;
//   - each change tells every member, and whoever it took out, the chat's tag and their own Messages tag.
//
// Opt-in, because it needs the local scratch Postgres with migrations up to 162 (it refuses anything else):
//
//   POD_CHAT_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/dm/pod-chat.sql.test.ts

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { ErrorCodes, PodMemberRole, PodMemberStatus } from '@rsn/shared';

const url = process.env.POD_CHAT_SQL_TEST_DB;
const suite = url ? describe : describe.skip;

let mockPool: Pool | null = null;
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (sql: string, params?: unknown[]) => mockPool!.query(sql, params),
  transaction: async (cb: (c: unknown) => Promise<unknown>) => {
    const client = await mockPool!.connect();
    try {
      await client.query('BEGIN');
      const out = await cb(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },
}));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
const mockEmitEntities = jest.fn(async () => undefined);
jest.mock('../../../realtime/emit', () => ({
  __esModule: true,
  emitEntities: (...a: unknown[]) => mockEmitEntities(...(a as [])),
  getRealtimeIo: () => ({ to: () => ({ emit: jest.fn() }) }),
  setRealtimeIo: jest.fn(),
}));

import { openPodChat, POD_CHAT_COPY } from '../../../services/dm/pod-chat.service';
import {
  getGroup, leaveGroup, listGroupMessages, listMyGroups, removeGroupMember, sendGroupMessage,
} from '../../../services/dm/group.service';
import {
  addMember, approveMember, deletePod, hardDeletePod, leavePod, reactivatePod, removeMember, updateMemberRole,
} from '../../../services/pod/pod.service';
import { deleteUser } from '../../../services/identity/identity.service';
import { E } from '../../../realtime/entities';

suite('a pod chat (real Postgres, real pool)', () => {
  const tag = Date.now().toString(36);
  const ids = {
    dir: randomUUID(), ana: randomUUID(), ben: randomUUID(), cy: randomUUID(), out: randomUUID(), gus: randomUUID(), dee: randomUUID(),
  };
  const pods = { main: randomUUID(), kid: randomUUID(), quiet: randomUUID(), shut: randomUUID() };
  let chat = '';
  let kidChat = '';
  const sql = async (text: string, params: unknown[] = []) => (await mockPool!.query(text, params)).rows;
  const memberIds = async (groupId: string) =>
    (await sql(`SELECT user_id FROM dm_group_members WHERE group_id = $1`, [groupId])).map((r) => r.user_id as string).sort();
  const settle = () => new Promise((r) => setTimeout(r, 80));
  /** Everyone told the chat's tag, each with their own Messages tag beside it. */
  const told = (groupId: string) => new Set(
    mockEmitEntities.mock.calls
      .map((c) => c as unknown as [unknown, string[], string[]])
      .filter(([, users, tags]) => tags.includes(E.dmGroup(groupId)) && users.length === 1 && tags.includes(E.userDms(users[0])))
      .map(([, users]) => users[0]),
  );
  const refused = (status: number) => expect.objectContaining({ statusCode: status });
  const addPerson = async (key: keyof typeof ids, kind: 'member' | 'event_guest' = 'member') => sql(
    `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, account_kind)
     VALUES ($1, $2, $3, $3, 'Podchat', 'member', 'active', $4)`,
    [ids[key], `podchatsql-${key}-${tag}@rsn-e2e.invalid`, key[0].toUpperCase() + key.slice(1), kind],
  );
  const addPod = async (id: string, name: string, parent: string | null = null) => sql(
    `INSERT INTO pods (id, name, created_by, status, visibility, parent_pod_id) VALUES ($1, $2, $3, 'active', 'private', $4)`,
    [id, name, ids.dir, parent],
  );
  const putIn = async (podId: string, userId: string, role = 'member', status = 'active') => sql(
    `INSERT INTO pod_members (pod_id, user_id, role, status) VALUES ($1, $2, $3, $4)`, [podId, userId, role, status],
  );

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: POD_CHAT_SQL_TEST_DB must be the local scratch database');
    mockPool = new Pool({ connectionString: url, max: 8 });
    for (const key of Object.keys(ids) as Array<keyof typeof ids>) await addPerson(key, key === 'gus' ? 'event_guest' : 'member');
    await addPod(pods.main, `Podchat main ${tag}`);
    await addPod(pods.kid, `Podchat inner ${tag}`, pods.main);
    await addPod(pods.quiet, `Podchat quiet ${tag}`);
    await addPod(pods.shut, `Podchat shut ${tag}`);
    await putIn(pods.main, ids.dir, 'director');
    await putIn(pods.main, ids.ana);
    await putIn(pods.main, ids.ben);
    await putIn(pods.main, ids.cy);
    // A guest's row, as no path writes one any more: the chat must still never take them in.
    await putIn(pods.main, ids.gus);
    await putIn(pods.kid, ids.dir, 'director');
    await putIn(pods.kid, ids.ana);
    await putIn(pods.quiet, ids.dir, 'director');
    await putIn(pods.shut, ids.dir, 'director');
    await sql(`UPDATE pods SET status = 'archived' WHERE id = $1`, [pods.shut]);
  });

  afterAll(async () => {
    if (!mockPool) return;
    const podIds = Object.values(pods);
    const userIds = Object.values(ids);
    await sql(`DELETE FROM direct_messages WHERE group_id IN (SELECT id FROM dm_groups WHERE pod_id = ANY($1::uuid[]))`, [podIds]);
    await sql(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await sql(`DELETE FROM invites WHERE pod_id = ANY($1::uuid[])`, [podIds]);
    await sql(`DELETE FROM pods WHERE id = ANY($1::uuid[]) AND parent_pod_id IS NOT NULL`, [podIds]);
    await sql(`DELETE FROM pods WHERE id = ANY($1::uuid[])`, [podIds]);
    await sql(`DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await sql(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [userIds]);
    await mockPool.end();
  });

  beforeEach(() => mockEmitEntities.mockClear());

  it('opens at once make one chat, with everyone in the pod: never a guest, never someone outside it', async () => {
    // Eight opens on eight connections, so they truly overlap: exactly one makes the chat, every one answers it.
    const openers = [ids.ana, ids.ben, ids.cy, ids.dir, ids.ana, ids.ben, ids.cy, ids.dir];
    // Every connection is made first, so no open waits for one while another runs its whole transaction.
    const warm = await Promise.all(openers.map(() => mockPool!.connect()));
    warm.forEach((c) => c.release());
    const opened = await Promise.all(openers.map((who) => openPodChat(pods.main, who)));
    expect(new Set(opened.map((o) => o.chat.id)).size).toBe(1);
    expect(opened.filter((o) => o.chat.created)).toHaveLength(1);
    chat = opened[0].chat.id;
    expect(await sql(`SELECT id FROM dm_groups WHERE pod_id = $1`, [pods.main])).toHaveLength(1);
    expect(await memberIds(chat)).toEqual([ids.dir, ids.ana, ids.ben, ids.cy].sort());
    const roles = await sql(`SELECT user_id, role FROM dm_group_members WHERE group_id = $1`, [chat]);
    expect(roles.find((r) => r.user_id === ids.dir)!.role).toBe('admin');
    expect(roles.find((r) => r.user_id === ids.ana)!.role).toBe('member');
    // Opened again later: the same chat, and nothing changes.
    const again = await openPodChat(pods.main, ids.cy);
    expect(again.chat).toMatchObject({ id: chat, created: false, podId: pods.main });
    expect(again.change).toMatchObject({ added: [], removed: [], roleChanged: [] });
  });

  it('the first open tells everyone in the pod, so the chat appears in their Messages', async () => {
    const fresh = randomUUID();
    await addPod(fresh, `Podchat told ${tag}`);
    await putIn(fresh, ids.dir, 'director');
    await putIn(fresh, ids.cy);
    const { tellPodChatChange } = await import('../../../services/dm/pod-chat.service');
    const opened = await openPodChat(fresh, ids.cy);
    tellPodChatChange(opened.change);
    await settle();
    expect(told(opened.chat.id)).toEqual(new Set([ids.dir, ids.cy]));
    await sql(`DELETE FROM pods WHERE id = $1`, [fresh]);
  });

  it('nobody outside the pod opens, reads or writes in its chat, a guest included; a pod that is not there is not found', async () => {
    await expect(openPodChat(pods.main, ids.out)).rejects.toEqual(refused(403));
    await expect(openPodChat(pods.main, ids.gus)).rejects.toMatchObject({ statusCode: 403, message: POD_CHAT_COPY.notMember });
    await expect(getGroup(chat, ids.out)).rejects.toEqual(refused(403));
    await expect(listGroupMessages(chat, ids.out, {})).rejects.toEqual(refused(403));
    await expect(sendGroupMessage(chat, ids.out, 'Let me in')).rejects.toEqual(refused(403));
    await expect(listGroupMessages(chat, ids.gus, {})).rejects.toEqual(refused(403));
    expect((await listMyGroups(ids.out)).map((g) => g.id)).not.toContain(chat);
    await expect(openPodChat(randomUUID(), ids.ana)).rejects.toEqual(refused(404));
  });

  it('members write both ways; the inbox names the pod chat after the pod', async () => {
    await sendGroupMessage(chat, ids.ana, 'Hello pod');
    await sendGroupMessage(chat, ids.ben, 'Hi Ana');
    const page = await listGroupMessages(chat, ids.cy, {});
    expect(page.messages.map((m) => m.content)).toEqual(['Hi Ana', 'Hello pod']);
    const row = (await listMyGroups(ids.ana)).find((g) => g.id === chat)!;
    expect(row).toMatchObject({ type: 'pod', podId: pods.main, name: `Podchat main ${tag}`, readOnly: false, memberCount: 4 });
    // Renamed pod: the chat follows its name.
    await sql(`UPDATE pods SET name = $2 WHERE id = $1`, [pods.main, `Podchat renamed ${tag}`]);
    expect((await getGroup(chat, ids.ana)).name).toBe(`Podchat renamed ${tag}`);
  });

  it("an organiser's add puts a new member in the chat at once; they read it from when they joined, and everyone is told", async () => {
    await addMember(pods.main, ids.out);
    await settle();
    expect(await memberIds(chat)).toContain(ids.out);
    expect((await listGroupMessages(chat, ids.out, {})).messages).toEqual([]);
    expect(told(chat)).toEqual(new Set([ids.dir, ids.ana, ids.ben, ids.cy, ids.out]));
    await sendGroupMessage(chat, ids.out, 'Glad to be here');
    expect((await listGroupMessages(chat, ids.ana, {})).messages[0].content).toBe('Glad to be here');
  });

  it('a member who leaves the pod is out of its chat at once: no reading, no writing, gone from their Messages, and told', async () => {
    await leavePod(pods.main, ids.ben);
    await settle();
    expect(await memberIds(chat)).not.toContain(ids.ben);
    await expect(listGroupMessages(chat, ids.ben, {})).rejects.toEqual(refused(403));
    await expect(sendGroupMessage(chat, ids.ben, 'Still here?')).rejects.toEqual(refused(403));
    expect((await listMyGroups(ids.ben)).map((g) => g.id)).not.toContain(chat);
    expect(told(chat)).toEqual(new Set([ids.dir, ids.ana, ids.cy, ids.out, ids.ben]));
  });

  it("a member the organiser removes is out at once too; asking again and being approved brings them back from then on", async () => {
    await removeMember(pods.main, ids.cy, ids.dir);
    await settle();
    expect(told(chat)).toContain(ids.cy);
    await expect(getGroup(chat, ids.cy)).rejects.toEqual(refused(403));
    await expect(sendGroupMessage(chat, ids.cy, 'Hello?')).rejects.toEqual(refused(403));

    await addMember(pods.main, ids.cy, PodMemberRole.MEMBER, PodMemberStatus.PENDING_APPROVAL);
    expect(await memberIds(chat)).not.toContain(ids.cy);
    await approveMember(pods.main, ids.cy, ids.dir);
    expect(await memberIds(chat)).toContain(ids.cy);
    expect((await listGroupMessages(chat, ids.cy, {})).messages).toEqual([]);
  });

  it("a pod role moves the chat role, and the chat's own Leave and Remove are refused: the pod decides", async () => {
    await updateMemberRole(pods.main, ids.ana, PodMemberRole.HOST, ids.dir);
    expect((await getGroup(chat, ids.ana)).myRole).toBe('admin');
    await expect(leaveGroup(chat, ids.ana)).rejects.toMatchObject({ statusCode: 403, message: POD_CHAT_COPY.leaveThePod });
    await expect(removeGroupMember(chat, ids.dir, ids.cy)).rejects.toMatchObject({ statusCode: 403, message: POD_CHAT_COPY.followsPod });
    expect(await memberIds(chat)).toEqual(expect.arrayContaining([ids.ana, ids.cy]));
  });

  it("a pod inside a main pod has its own chat with its own members, without the main pod's other members", async () => {
    const opened = await openPodChat(pods.kid, ids.ana);
    kidChat = opened.chat.id;
    expect(kidChat).not.toBe(chat);
    expect(await memberIds(kidChat)).toEqual([ids.dir, ids.ana].sort());
    await expect(openPodChat(pods.kid, ids.cy)).rejects.toEqual(refused(403));
    await expect(listGroupMessages(kidChat, ids.cy, {})).rejects.toEqual(refused(403));
  });

  it('a change to who is in a pod never makes its chat', async () => {
    await addMember(pods.quiet, ids.ana);
    await leavePod(pods.quiet, ids.ana);
    expect(await sql(`SELECT id FROM dm_groups WHERE pod_id = $1`, [pods.quiet])).toEqual([]);
  });

  it('an archived pod keeps its chat to read and nobody writes in it; none is started for an archived pod', async () => {
    await expect(openPodChat(pods.shut, ids.dir)).rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.POD_CHAT_READ_ONLY });
    expect(await sql(`SELECT id FROM dm_groups WHERE pod_id = $1`, [pods.shut])).toEqual([]);

    await deletePod(pods.main, ids.dir);
    await settle();
    expect(told(chat)).toContain(ids.ana);
    expect((await listMyGroups(ids.ana)).find((g) => g.id === chat)!.readOnly).toBe(true);
    expect((await listGroupMessages(chat, ids.ana, {})).messages.length).toBeGreaterThan(0);
    await expect(sendGroupMessage(chat, ids.ana, 'Anyone?')).rejects.toMatchObject({
      statusCode: 409, code: ErrorCodes.POD_CHAT_READ_ONLY, message: POD_CHAT_COPY.readOnly,
    });
    expect((await openPodChat(pods.main, ids.ana)).chat.id).toBe(chat);

    await reactivatePod(pods.main, ids.dir);
    expect((await listMyGroups(ids.ana)).find((g) => g.id === chat)!.readOnly).toBe(false);
    await sendGroupMessage(chat, ids.ana, 'We are back');
  });

  it('closing an account takes it out of every pod chat it was in, each told', async () => {
    await deleteUser(ids.ana);
    await settle();
    expect(await memberIds(chat)).not.toContain(ids.ana);
    expect(await memberIds(kidChat)).not.toContain(ids.ana);
    expect(told(chat)).toContain(ids.ana);
    expect(told(kidChat)).toEqual(new Set([ids.dir, ids.ana]));
  });

  it('deleting a pod for good deletes its chat and tells everyone who was in it', async () => {
    await hardDeletePod(pods.kid);
    await settle();
    expect(await sql(`SELECT id FROM dm_groups WHERE id = $1`, [kidChat])).toEqual([]);
    expect(told(kidChat)).toEqual(new Set([ids.dir]));
  });

  it("a guest's pod row is never synced into the chat, while a member added beside them is", async () => {
    const { syncPodChat } = await import('../../../services/dm/pod-chat.service');
    await addMember(pods.main, ids.dee);
    const client = await mockPool!.connect();
    try {
      const change = await syncPodChat(client, pods.main);
      expect(change!.added).toEqual([]);
    } finally {
      client.release();
    }
    expect(await memberIds(chat)).toContain(ids.dee);
    expect(await memberIds(chat)).not.toContain(ids.gus);
  });
});
