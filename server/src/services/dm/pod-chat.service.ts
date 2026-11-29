// ─── Pod chat (decision 18, 29 Nov 2026) ─────────────────────────────────────
//
// Stefan, 22 Nov: "no Groups, use pods". 29 Nov, decision 18: a pod gets its own group chat for its members. It is a
// dm_groups row of type 'pod' (one per pod, migration 050's unique index), so the thread, the bells, blocks, reports,
// replies and pins are the group chat's own (group.service.ts, chat-pin.service.ts, report.service.ts). What is the pod
// chat's own lives here:
//
//   - It is made the first time an active member opens it (openPodChat), with everyone who is in the pod then. Never
//     by a change to who is in the pod: syncPodChat only follows a chat that is there.
//   - Who is in it is exactly the pod's active members with a member's account (an event guest never is), every
//     director and host as its admin. Every write to pod_members runs syncPodChat in its own transaction, after the
//     write, so a member who leaves or is removed is out of the chat in the same commit: no read, no message, no bell,
//     and it leaves their Messages. A member who joins comes in with joined_at now, and the group chat's own rule
//     (a member sees what was written since they last joined) shows them the chat from then on, as WhatsApp does.
//   - A pod inside a main pod has its own chat with its own members: nobody is in it for being in the main pod.
//   - Nobody leaves it, is removed from it or is added to it in Messages: that is the pod's own Leave, Remove and
//     Invite (group.service.ts refuses the chat's own).
//   - It holds every member of the pod: the 50-person cap is the event chat's.
//   - A pod that is archived or suspended keeps its chat to read and nobody writes in it (group.service.ts reads the
//     pod's status on every message); none is started for one. Deleting a pod for good deletes its chat (the cascade).
//
// One lock decides the races: a transaction-scoped advisory lock on the pod, taken by the open and by every sync. A
// member removed while the chat is being made is either read as removed by the open, or taken out by the sync that
// waited for the open to commit. Two opens at once take turns, and the second finds the chat the first made.

import type { PoolClient } from 'pg';
import { ErrorCodes } from '@rsn/shared';
import { query, transaction } from '../../db';
import logger from '../../config/logger';
import { ConflictError, ForbiddenError, NotFoundError } from '../../middleware/errors';
import { fanoutGroupEntities } from '../../realtime/fanout';

type Db = Pick<PoolClient, 'query'>;

/** The first key of the two-key advisory lock on a pod's chat ("pod chat", the migration-free twin of 162's). */
const POD_CHAT_LOCK_SPACE = 18_029_112;
const NAME_MAX = 200;

/** The words people read, for the routes, the group service and the tests. */
export const POD_CHAT_COPY = {
  podNotFound: 'This pod could not be found.',
  notMember: 'Only the members of this pod can open its chat.',
  archived: 'This pod is archived, so its chat cannot be started.',
  readOnly: 'This pod is archived, so its chat is read-only.',
  leaveThePod: 'To leave the pod chat, leave the pod.',
  followsPod: "Who is in a pod chat follows the pod's members.",
} as const;

/** What a sync changed in a pod's chat, for the screens to be told once it has committed. */
export interface PodChatChange {
  groupId: string;
  added: string[];
  removed: string[];
  /** Whose admin role moved with their pod role. */
  roleChanged: string[];
}

export interface OpenedPodChat {
  id: string;
  name: string;
  podId: string;
  created: boolean;
}

/** Holds the pod's chat for the rest of this transaction: the open and every sync take it first. */
async function lockPodChat(db: Db, podId: string): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock($1, hashtext($2::text))`, [POD_CHAT_LOCK_SPACE, podId]);
}

const POD_CHAT_ID_SQL = `SELECT id FROM dm_groups WHERE pod_id = $1 AND type = 'pod'`;

/** The pod's chat id, or null when nobody has opened it yet. */
async function podChatIdOf(db: Db, podId: string): Promise<string | null> {
  const r = await db.query<{ id: string }>(POD_CHAT_ID_SQL, [podId]);
  return r.rows[0]?.id ?? null;
}

/**
 * Makes the chat's members match the pod's: every active member with a member's account is in it (a director or host
 * as its admin), nobody else. `only` narrows it to these people (the ones a write just touched); without it the whole
 * pod is matched. Runs under the pod chat's lock, which the caller holds.
 */
async function matchPod(db: Db, groupId: string, podId: string, only?: string[]): Promise<PodChatChange> {
  const narrowed = only !== undefined;
  const want = await db.query<{ user_id: string; role: 'admin' | 'member' }>(
    `SELECT pm.user_id, CASE WHEN pm.role IN ('director', 'host') THEN 'admin' ELSE 'member' END AS role
       FROM pod_members pm
       JOIN users u ON u.id = pm.user_id
      WHERE pm.pod_id = $1 AND pm.status = 'active' AND u.account_kind = 'member'${narrowed ? `
        AND pm.user_id = ANY($2::uuid[])` : ''}`,
    narrowed ? [podId, only] : [podId],
  );
  const have = await db.query<{ user_id: string; role: 'admin' | 'member' }>(
    `SELECT user_id, role FROM dm_group_members WHERE group_id = $1${narrowed ? ' AND user_id = ANY($2::uuid[])' : ''}`,
    narrowed ? [groupId, only] : [groupId],
  );
  const wanted = new Map(want.rows.map((r) => [r.user_id, r.role]));
  const held = new Map(have.rows.map((r) => [r.user_id, r.role]));

  const leaving = [...held.keys()].filter((id) => !wanted.has(id));
  const coming = want.rows.filter((r) => !held.has(r.user_id));
  const moving = want.rows.filter((r) => held.has(r.user_id) && held.get(r.user_id) !== r.role);

  if (leaving.length > 0) {
    await db.query(`DELETE FROM dm_group_members WHERE group_id = $1 AND user_id = ANY($2::uuid[])`, [groupId, leaving]);
  }
  if (coming.length > 0) {
    await db.query(
      `INSERT INTO dm_group_members (group_id, user_id, role)
       SELECT $1, p.user_id, p.role FROM unnest($2::uuid[], $3::text[]) AS p(user_id, role)
       ON CONFLICT (group_id, user_id) DO NOTHING`,
      [groupId, coming.map((r) => r.user_id), coming.map((r) => r.role)],
    );
  }
  for (const r of moving) {
    await db.query(`UPDATE dm_group_members SET role = $3 WHERE group_id = $1 AND user_id = $2`, [groupId, r.user_id, r.role]);
  }
  return { groupId, added: coming.map((r) => r.user_id), removed: leaving, roleChanged: moving.map((r) => r.user_id) };
}

/**
 * After a write to pod_members, in the same transaction: the pod's chat, if it has one, follows the pod for `userIds`
 * (all its members when left out). Never makes the chat. Answers what changed, or null when the pod has no chat.
 */
export async function syncPodChat(db: Db, podId: string, userIds?: string[]): Promise<PodChatChange | null> {
  await lockPodChat(db, podId);
  const groupId = await podChatIdOf(db, podId);
  if (!groupId) return null;
  const change = await matchPod(db, groupId, podId, userIds);
  if (change.added.length + change.removed.length + change.roleChanged.length > 0) {
    logger.info({ podId, ...change }, 'Pod chat follows its pod');
  }
  return change;
}

/** syncPodChat for each pod in turn, in one order (by id) so two transactions never wait on each other's locks. */
export async function syncPodChats(db: Db, podIds: string[], userIds?: string[]): Promise<PodChatChange[]> {
  const changes: PodChatChange[] = [];
  for (const podId of [...new Set(podIds)].sort()) {
    const change = await syncPodChat(db, podId, userIds);
    if (change) changes.push(change);
  }
  return changes;
}

/**
 * Tells the screens what a committed sync changed: every member of the chat as it is now, and whoever it took out (so
 * the chat leaves their Messages and an open thread says they are no longer in it). Never throws.
 */
export function tellPodChatChange(change: PodChatChange | null | undefined): void {
  if (!change) return;
  if (change.added.length + change.removed.length + change.roleChanged.length === 0) return;
  void fanoutGroupEntities(change.groupId, change.removed);
}

/**
 * Something about the pod itself changed that its chat shows (its name, archived or active again): every member of
 * its chat is told, and `alsoTell` too (the people a hard delete took out with the chat). Never throws.
 */
export async function tellPodChatOf(podId: string, alsoTell: string[] = []): Promise<void> {
  try {
    const r = await query<{ id: string }>(POD_CHAT_ID_SQL, [podId]);
    const groupId = r.rows[0]?.id;
    if (groupId) await fanoutGroupEntities(groupId, alsoTell);
  } catch (err) {
    logger.warn({ err, podId }, 'tellPodChatOf: the pod chat was not told (non-fatal)');
  }
}

/** Who is in the pod's chat now, with its id: read before a hard delete takes the chat with the pod. */
export async function podChatMembersOf(podId: string): Promise<{ groupId: string; memberIds: string[] } | null> {
  const r = await query<{ group_id: string; user_id: string | null }>(
    `SELECT g.id AS group_id, m.user_id
       FROM dm_groups g LEFT JOIN dm_group_members m ON m.group_id = g.id
      WHERE g.pod_id = $1 AND g.type = 'pod'`,
    [podId],
  );
  if (r.rows.length === 0) return null;
  return { groupId: r.rows[0].group_id, memberIds: r.rows.flatMap((row) => (row.user_id ? [row.user_id] : [])) };
}

/** Tells the people a hard delete took out with the chat (read by podChatMembersOf before it). Never throws. */
export function tellPodChatGone(gone: { groupId: string; memberIds: string[] } | null): void {
  if (!gone) return;
  void fanoutGroupEntities(gone.groupId, gone.memberIds);
}

/**
 * An active member opens the pod's chat: made with everyone in the pod the first time, the same chat every time after.
 * Someone who is not an active member of the pod (or is an event guest) is refused (403); a pod that does not exist is
 * not found (404). An archived or suspended pod's chat opens to be read, and none is started for one (409).
 */
export async function openPodChat(podId: string, userId: string): Promise<{ chat: OpenedPodChat; change: PodChatChange | null }> {
  return transaction(async (client) => {
    await lockPodChat(client, podId);
    const pod = await client.query<{ name: string; status: string; created_by: string | null; is_member: boolean }>(
      `SELECT p.name, p.status, p.created_by,
              EXISTS (SELECT 1 FROM pod_members pm JOIN users u ON u.id = pm.user_id
                       WHERE pm.pod_id = p.id AND pm.user_id = $2 AND pm.status = 'active'
                         AND u.account_kind = 'member') AS is_member
         FROM pods p
        WHERE p.id = $1`,
      [podId, userId],
    );
    const row = pod.rows[0];
    if (!row) throw new NotFoundError('Pod', podId, POD_CHAT_COPY.podNotFound);
    if (!row.is_member) throw new ForbiddenError(POD_CHAT_COPY.notMember);
    const name = Array.from(row.name.trim() || 'Pod chat').slice(0, NAME_MAX).join('');

    const existing = await podChatIdOf(client, podId);
    if (existing) {
      // The opener is put right if a write ever missed them; nobody else is touched by an open.
      const change = await matchPod(client, existing, podId, [userId]);
      return { chat: { id: existing, name, podId, created: false }, change };
    }
    if (row.status !== 'active') throw new ConflictError(ErrorCodes.POD_CHAT_READ_ONLY, POD_CHAT_COPY.archived);

    const made = await client.query<{ id: string }>(
      `INSERT INTO dm_groups (name, type, pod_id, created_by) VALUES ($1, 'pod', $2, $3) RETURNING id`,
      [name, podId, row.created_by],
    );
    const groupId = made.rows[0].id;
    const change = await matchPod(client, groupId, podId);
    logger.info({ podId, groupId, openedBy: userId, memberCount: change.added.length }, 'Pod chat started');
    return { chat: { id: groupId, name, podId, created: true }, change };
  });
}
