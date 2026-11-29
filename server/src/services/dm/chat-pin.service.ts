// ─── Pinned chats (29 Nov 2026) ──────────────────────────────────────────────
//
// Shradha: "Pin the chat option." A member pins a conversation or a group chat to the top of their Messages
// (migration 162). The rules:
//   - A pin is private: it lives on the pinner's own side of the chat (dm_conversations.user_a_pinned_at /
//     user_b_pinned_at, dm_group_members.pinned_at), and the inbox reads only the reader's side.
//   - At most CHAT_PINS_MAX pins per member, conversations and groups together. Each pin counts the member's pins under
//     a lock per member, so two pins at once (two tabs) never make a fourth.
//   - Pinning a chat already pinned keeps the first time and is never refused; unpinning one not pinned succeeds.
//   - Only someone in the chat pins it: a conversation one is not part of, or a group one is not in, is refused the way
//     the rest of the chat routes refuse it (403), and one that does not exist is not found (404). A conversation one
//     deleted from one's own view is not there for one, so it cannot be pinned (deleting it cleared the pin).

import type { QueryResult, QueryResultRow } from 'pg';
import { query, transaction } from '../../db';
import { AppError, ConflictError, ForbiddenError, NotFoundError } from '../../middleware/errors';
import { CHAT_PINS_FULL_MESSAGE, CHAT_PINS_MAX, ErrorCodes, type ChatPinState } from '@rsn/shared';
import { DM_PATH_REFUSALS } from '../../middleware/dm-path-ids';
import { GROUP_COPY } from './group.service';

/** The pool, or the client of a transaction. */
type Db = { query: <T extends QueryResultRow>(text: string, params?: unknown[]) => Promise<QueryResult<T>> };

/** The words people read; the conversation's are the ones the rest of the /dm routes use. */
export const CHAT_PIN_COPY = {
  conversationNotFound: DM_PATH_REFUSALS.conversation,
  notInConversation: 'You are not part of this conversation',
} as const;

/** The first key of the per-member lock that every pin takes, so no other lock in the database shares its keys. */
const PIN_LOCK_SPACE = 162;

interface ConversationSide {
  pinnedColumn: 'user_a_pinned_at' | 'user_b_pinned_at';
  pinnedAt: Date | null;
  deletedAt: Date | null;
}

const asState = (pinnedAt: Date | null): ChatPinState => ({ pinnedAt: pinnedAt ? new Date(pinnedAt).toISOString() : null });

/** The member's side of the conversation; refuses one that does not exist (404) or that they are not part of (403). */
async function conversationSide(db: Db, conversationId: string, userId: string, lock: boolean): Promise<ConversationSide> {
  const r = await db.query<{
    user_a_id: string; user_b_id: string;
    user_a_pinned_at: Date | null; user_b_pinned_at: Date | null;
    user_a_deleted_at: Date | null; user_b_deleted_at: Date | null;
  }>(
    `SELECT user_a_id, user_b_id, user_a_pinned_at, user_b_pinned_at, user_a_deleted_at, user_b_deleted_at
       FROM dm_conversations WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [conversationId],
  );
  const conv = r.rows[0];
  if (!conv) throw new NotFoundError('Conversation', conversationId, CHAT_PIN_COPY.conversationNotFound);
  if (conv.user_a_id === userId) {
    return { pinnedColumn: 'user_a_pinned_at', pinnedAt: conv.user_a_pinned_at, deletedAt: conv.user_a_deleted_at };
  }
  if (conv.user_b_id === userId) {
    return { pinnedColumn: 'user_b_pinned_at', pinnedAt: conv.user_b_pinned_at, deletedAt: conv.user_b_deleted_at };
  }
  throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, CHAT_PIN_COPY.notInConversation);
}

/** The member's row in the group; refuses a group that does not exist (404) or that they are not in (403). */
async function groupSide(db: Db, groupId: string, userId: string, lock: boolean): Promise<{ pinnedAt: Date | null }> {
  const r = await db.query<{ member_id: string | null; pinned_at: Date | null }>(
    `SELECT me.id AS member_id, me.pinned_at
       FROM dm_groups g
       LEFT JOIN dm_group_members me ON me.group_id = g.id AND me.user_id = $2
      WHERE g.id = $1${lock ? ' FOR UPDATE OF g' : ''}`,
    [groupId, userId],
  );
  const row = r.rows[0];
  if (!row) throw new NotFoundError('Group', groupId, GROUP_COPY.notFound);
  if (!row.member_id) throw new ForbiddenError(GROUP_COPY.notMember);
  return { pinnedAt: row.pinned_at };
}

/**
 * Holds the member's pin lock until the transaction ends, then refuses when they already have CHAT_PINS_MAX pins. A
 * conversation they deleted from their view has no pin (deleting clears it); the check leaves such rows out anyway.
 */
async function assertRoomForAPin(db: Db, userId: string): Promise<void> {
  await db.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [PIN_LOCK_SPACE, userId]);
  const r = await db.query<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM dm_conversations
              WHERE (user_a_id = $1 AND user_a_pinned_at IS NOT NULL AND user_a_deleted_at IS NULL)
                 OR (user_b_id = $1 AND user_b_pinned_at IS NOT NULL AND user_b_deleted_at IS NULL))::int
          + (SELECT COUNT(*) FROM dm_group_members WHERE user_id = $1 AND pinned_at IS NOT NULL)::int AS n`,
    [userId],
  );
  if ((r.rows[0]?.n ?? 0) >= CHAT_PINS_MAX) throw new ConflictError(ErrorCodes.CHAT_PINS_FULL, CHAT_PINS_FULL_MESSAGE);
}

/** Pins a conversation to the top of the member's Messages. Pinned already: the first time stays. */
export async function pinConversation(conversationId: string, userId: string): Promise<ChatPinState> {
  return transaction(async (client) => {
    const side = await conversationSide(client, conversationId, userId, true);
    if (side.deletedAt) throw new NotFoundError('Conversation', conversationId, CHAT_PIN_COPY.conversationNotFound);
    if (side.pinnedAt) return asState(side.pinnedAt);
    await assertRoomForAPin(client, userId);
    // clock_timestamp, not NOW(): two pins in one transaction still read in the order they were made.
    const r = await client.query<{ pinned_at: Date }>(
      `UPDATE dm_conversations SET ${side.pinnedColumn} = clock_timestamp() WHERE id = $1 RETURNING ${side.pinnedColumn} AS pinned_at`,
      [conversationId],
    );
    return asState(r.rows[0].pinned_at);
  });
}

/** Unpins a conversation from the member's Messages. Not pinned (or deleted from their view): nothing to do. */
export async function unpinConversation(conversationId: string, userId: string): Promise<ChatPinState> {
  const side = await conversationSide({ query }, conversationId, userId, false);
  if (side.pinnedAt) {
    await query(`UPDATE dm_conversations SET ${side.pinnedColumn} = NULL WHERE id = $1`, [conversationId]);
  }
  return { pinnedAt: null };
}

/** Pins a group chat to the top of the member's Messages. Pinned already: the first time stays. */
export async function pinGroup(groupId: string, userId: string): Promise<ChatPinState> {
  return transaction(async (client) => {
    const side = await groupSide(client, groupId, userId, true);
    if (side.pinnedAt) return asState(side.pinnedAt);
    await assertRoomForAPin(client, userId);
    const r = await client.query<{ pinned_at: Date }>(
      `UPDATE dm_group_members SET pinned_at = clock_timestamp() WHERE group_id = $1 AND user_id = $2 RETURNING pinned_at`,
      [groupId, userId],
    );
    // Removed from the group between the read and the write: they are not in it any more.
    if (r.rows.length === 0) throw new ForbiddenError(GROUP_COPY.notMember);
    return asState(r.rows[0].pinned_at);
  });
}

/** Unpins a group chat from the member's Messages. Not pinned: nothing to do. */
export async function unpinGroup(groupId: string, userId: string): Promise<ChatPinState> {
  const side = await groupSide({ query }, groupId, userId, false);
  if (side.pinnedAt) {
    await query(`UPDATE dm_group_members SET pinned_at = NULL WHERE group_id = $1 AND user_id = $2`, [groupId, userId]);
  }
  return { pinnedAt: null };
}
