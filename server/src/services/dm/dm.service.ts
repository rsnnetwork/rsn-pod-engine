// ─── Direct Messages Service ───────────────────────────────────────────────
//
// Phase C of chat-fix-and-dm-system plan (1 May 2026). 1:1 DMs at the
// platform level. Persistent (Postgres). Independent of any session, room,
// or event. The data model lives across migrations 044, 045, 046.
//
// Authorization rules baked in:
//   1. Two users must share at least one row in encounter_history (they've
//      been matched in the same room at least once anywhere on RSN).
//   2. Neither user has blocked the other (block.service.areBlocked).
//   3. Self-DMs are forbidden.
//
// Design notes:
//   - Conversation rows store the pair sorted (user_a_id < user_b_id) so
//     UNIQUE dedupes regardless of which side initiates.
//   - Sending a message creates the conversation if it didn't exist
//     (idempotent INSERT ... ON CONFLICT).
//   - Soft-delete is per-user. Deleting only hides MY view of the
//     conversation; the other party's thread continues. A new incoming
//     message clears my deletion timestamp so the conversation
//     re-appears in my inbox.
//   - read_at is NULL until the recipient calls markRead.

import { v4 as uuid } from 'uuid';
import type { PoolClient } from 'pg';
import { query, transaction } from '../../db';
import logger from '../../config/logger';
import { AppError, NotFoundError } from '../../middleware/errors';
import { ErrorCodes, EVENT_FORMAT_KEYS, liveKindOf, type MessageReplyQuote } from '@rsn/shared';
import * as blockService from '../block/block.service';
import { BroadcastBlockedError, BroadcastGuestError } from './broadcast-errors';
import { FORMER_MEMBER_NAME, activeMemberSql } from '../users/active-member';
import { REPLY_COLUMNS, REPLY_COPY, replyQuoteFromOriginal, replyQuoteOf, type OriginalRow, type ReplyColumns } from './reply-quote';

// ─── Types ─────────────────────────────────────────────────────────────────

export interface DmConversation {
  id: string;
  userAId: string;
  userBId: string;
  lastMessageAt: Date | null;
  createdAt: Date;
}

/** Who wrote this line: a member, or the product itself (21 Sep 2026). */
export type DmMessageKind = 'user' | 'system';

/** What a system card needs to draw itself, so the client never parses text. */
export type DmSystemMeta =
  | { type: 'availability_shared' }
  | { type: 'meeting_proposal'; slots: string[] }
  | {
      type: 'meeting_confirmed'; startAt: string; durationMin: number; meetingType: 'audio' | 'video'; joinPath: string;
      /** The start it replaced, when it moved a meeting that still stood. */
      movedFrom?: string;
      /** Its meetings row (26 Oct 2026). */
      meetingId?: string;
    }
  | { type: 'meeting_cancelled'; meetingId: string; startAt: string; durationMin: number; meetingType: 'audio' | 'video' }
  /** The first line of a conversation a meeting request opened (30 Oct 2026): who asked whom, and
   *  REASON's line on why, drawn per reader. Written by connectInTx in poke.service.ts. */
  | { type: 'introduction'; requesterId: string; recipientId: string; reasonLine: string | null };

export interface DmMessage {
  id: string;
  conversationId: string;
  fromUserId: string;
  content: string;
  readAt: Date | null;
  createdAt: Date;
  /** 'system' rows are drawn as a neutral card, the same for both people, not
   *  as the triggering member's bubble. Absent on older cached clients, which
   *  fall back to a normal bubble — so the content must still read well. */
  kind?: DmMessageKind;
  systemMeta?: DmSystemMeta | null;
  // Phase E: emoji reactions, aggregated per emoji type → list of reactor userIds.
  // Optional so callers that build a DmMessage from an INSERT result (which
  // can never have reactions yet) don't have to supply an empty record.
  // listMessages always returns it as at least {}.
  reactions?: Record<string, string[]>;
  // Feature 19 (13 May spec) — Cloudinary-hosted image attachment.
  // attachmentType is 'image' for this release; reserved for 'audio' / 'file'
  // in later features. attachmentMeta carries width/height/bytes/format so
  // the client can render an aspect-correct thumbnail without an extra
  // Cloudinary transform call. All three are null for text-only messages.
  attachmentUrl?: string | null;
  attachmentType?: string | null;
  attachmentMeta?: Record<string, any> | null;
  /** The message this one answers, as the reader may see it (30 Oct 2026); null when it answers none. */
  replyTo?: MessageReplyQuote | null;
}

// ─── Reaction allow-list ───────────────────────────────────────────────────
//
// Reactions are stored as short type strings on the server so the table
// stays compact. The client picks the unicode glyph it wants to render for
// each type. Extending this list is a code-only change; no migration needed.
export const REACTION_EMOJI_ALLOWLIST: ReadonlyArray<string> = [
  'heart',
  'clap',
  'thumbs_up',
  'laugh',
  'fire',
  'wow',
] as const;

export interface ConversationSummary {
  conversationId: string;
  otherUserId: string;
  otherDisplayName: string | null;
  otherAvatarUrl: string | null;
  // 13 Aug 2026 overhaul (task A5) — "unclear who's messaging you". The
  // inbox now carries enough of the other person's public profile that the
  // message view can say WHO is writing, not just their name. otherBio is
  // truncated at the SQL layer (LEFT(u.bio, 180)) — the message view wants
  // a line, not an essay.
  otherJobTitle: string | null;
  otherCompany: string | null;
  otherBio: string | null;
  lastMessage: string | null;
  lastMessageAt: Date | null;
  lastMessageFromMe: boolean;
  /** 'system' → the inbox drops the "You: " prefix; the product wrote it. */
  lastMessageKind: DmMessageKind;
  unreadCount: number;
  /**
   * T2 (1 Nov 2026): the other person's account was removed, suspended or banned. The conversation and its messages
   * stay; the person reads "Former member", with no picture, title, company or bio, and cannot be written to.
   */
  otherIsFormerMember: boolean;
  /**
   * 29 Nov 2026 (pinned chats): when the reader pinned this conversation to the top of their Messages, null when they
   * have not. The reader's own side only: the other person never sees it.
   */
  pinnedAt: Date | null;
}

/** What someone writing to a removed, suspended or banned account is told (T2). */
export const FORMER_MEMBER_DM_REFUSAL = 'This person is no longer a member of REASON, so they cannot get messages.';

/** What someone writing to (or as) an event guest is told (Part 2, Task 3): messages are for members. */
export const EVENT_GUEST_DM_REFUSAL = 'Messages are for members. This person came to an event as a guest and is not a member yet.';

// ─── Internal helpers ──────────────────────────────────────────────────────

function normalizePair(userA: string, userB: string): [string, string] {
  return userA < userB ? [userA, userB] : [userB, userA];
}

// ─── Authorization ─────────────────────────────────────────────────────────

/**
 * canMessage(userA, userB) — authorization gate for 1:1 DMs.
 *
 * Evaluation order (spec #5, 26 May 2026):
 *   1. self              → {allowed:false, reason:'self'}
 *   2b. former member    → {allowed:false, reason:'former_member'} when the other account is not active (removed,
 *                          suspended or banned; T2, 1 Nov 2026). Nobody, an admin included, writes to it.
 *   2c. event guest      → {allowed:false, reason:'event_guest'} when either account is an event guest
 *                          (users.account_kind; Part 2, Task 3). Nobody, an admin included, opens a thread with one.
 *   2. blocked           → {allowed:false, reason:'blocked'}
 *   3. admin override    → {allowed:true} if userA's global role is admin/super_admin
 *                          (role read from DB — never trusted from client)
 *   4. grandfather       → {allowed:true} if a thread with ≥1 message already exists
 *                          (forward-only: don't break in-progress conversations)
 *   5. mutual gate       → {allowed:true} if encounter_history.mutual_meet_again = TRUE
 *   6. shared meeting    → {allowed:true} if both took part in the same completed video or voice meeting (live
 *                          kind 'meeting' in @rsn/shared, but not the webinar, whose audience does not see or
 *                          hear each other) and neither one's latest real rating of the other says no to
 *                          meeting again; a placeholder rating the system made does not count (X2, 26 Oct 2026)
 *   7. otherwise         → {allowed:false, reason:'not_mutual'} when they have an encounter row,
 *                          else {allowed:false, reason:'no_encounter'}
 */
export async function canMessage(
  userA: string,
  userB: string,
): Promise<{ allowed: boolean; reason?: string }> {
  if (userA === userB) {
    return { allowed: false, reason: 'self' };
  }

  // Block gate first — cheaper query, most common non-trivial rejection.
  if (await blockService.areBlocked(userA, userB)) {
    return { allowed: false, reason: 'blocked' };
  }

  // Admin override (step 3) — role must come from the DB, never the client. The same read says whether the other
  // account is still active (step 1b, T2): false only for an account that exists and is not active. And it says
  // whether either of the two is an event guest (Part 2, Task 3): messages are for members, so no conversation is
  // opened with or by a guest, whatever else the pair share (an admin's override, a mutual "meet again" at the event
  // they were both at, a meeting).
  const roleResult = await query<{
    role: string; recipient_active?: boolean | null; sender_kind?: string | null; recipient_kind?: string | null;
  }>(
    `SELECT role, (SELECT r.account_kind FROM users r WHERE r.id = $2) AS recipient_kind, account_kind AS sender_kind,
            (SELECT ${activeMemberSql('r')} FROM users r WHERE r.id = $2) AS recipient_active
       FROM users WHERE id = $1 LIMIT 1`,
    [userA, userB],
  );
  if (roleResult.rows[0]?.recipient_active === false) {
    return { allowed: false, reason: 'former_member' };
  }
  if (roleResult.rows[0]?.sender_kind === 'event_guest' || roleResult.rows[0]?.recipient_kind === 'event_guest') {
    return { allowed: false, reason: 'event_guest' };
  }
  const fromRole = roleResult.rows[0]?.role;
  if (fromRole === 'admin' || fromRole === 'super_admin') {
    return { allowed: true };
  }

  // Grandfather existing threads (step 4) — if a conversation with ≥1 message
  // already exists, preserve it regardless of current mutual status. This
  // is forward-only: it keeps in-progress conversations alive but does NOT
  // allow *new* first messages from non-mutual pairs.
  const [orderedA, orderedB] = normalizePair(userA, userB);
  const threadResult = await query<{ msg_count: string }>(
    `SELECT COUNT(dm.id)::text AS msg_count
     FROM dm_conversations c
     JOIN direct_messages dm ON dm.conversation_id = c.id
     WHERE c.user_a_id = $1 AND c.user_b_id = $2
     LIMIT 1`,
    [orderedA, orderedB],
  );
  const msgCount = parseInt(threadResult.rows[0]?.msg_count || '0', 10);
  if (msgCount > 0) {
    return { allowed: true };
  }

  // Mutual gate (step 5) — both users must have mutual_meet_again = TRUE.
  const encounterResult = await query<{ mutual_meet_again: boolean }>(
    `SELECT mutual_meet_again FROM encounter_history
     WHERE user_a_id = $1 AND user_b_id = $2
     LIMIT 1`,
    [orderedA, orderedB],
  );
  const encounter = encounterResult.rows[0];
  if (encounter?.mutual_meet_again) {
    return { allowed: true };
  }

  // Shared meeting (step 6, X2, 26 Oct 2026) — taking part in the same completed meeting counts as having
  // met. A meeting makes no match, so it writes no encounter row, and its people could never write to each
  // other afterwards. Took part = joined (not only registered) and not removed, the same rule as group chats
  // and "message everyone". Meeting = a format whose live kind is 'meeting' in the shared event definition,
  // so this list and the definition cannot drift, except the webinar: its audience does not see or hear
  // each other, so sharing one is not meeting. A speed-networking event does not count either.
  // Only an explicit "no" stands in the way: either person's latest real rating of the other saying they do
  // not want to meet again. An encounter row alone does not (mutual_meet_again is NOT NULL DEFAULT FALSE), so
  // a pair matched in speed networking but never rated is treated like strangers who shared the meeting.
  // A rating the system made is not a decision: "This conversation didn't work" and a no-show or cancelled
  // match store meet_again = false with excluded_from_quality_stats = true only so the match counts as
  // handled (migration 067). Those rows are left out before each person's latest rating is picked.
  const meetingFormats = EVENT_FORMAT_KEYS.filter((f) => liveKindOf(f) === 'meeting' && f !== 'webinar');
  const together = await query(
    `SELECT 1
       FROM session_participants a
       JOIN session_participants b ON b.session_id = a.session_id
       JOIN sessions s ON s.id = a.session_id
      WHERE a.user_id = $1 AND b.user_id = $2
        AND a.joined_at IS NOT NULL AND b.joined_at IS NOT NULL
        AND a.status <> 'removed' AND b.status <> 'removed'
        AND s.status = 'completed'
        AND s.event_format = ANY($3::text[])
      LIMIT 1`,
    [userA, userB, meetingFormats],
  );
  if (together.rows.length > 0) {
    const saidNo = await query(
      `SELECT 1
         FROM (SELECT DISTINCT ON (r.from_user_id) r.meet_again
                 FROM ratings r
                WHERE ((r.from_user_id = $1 AND r.to_user_id = $2)
                    OR (r.from_user_id = $2 AND r.to_user_id = $1))
                  AND NOT r.excluded_from_quality_stats
                ORDER BY r.from_user_id, r.created_at DESC, r.id DESC) latest
        WHERE latest.meet_again = FALSE
        LIMIT 1`,
      [userA, userB],
    );
    if (saidNo.rows.length === 0) {
      return { allowed: true };
    }
  }

  return encounter
    ? { allowed: false, reason: 'not_mutual' }
    : { allowed: false, reason: 'no_encounter' };
}

// ─── Sending ───────────────────────────────────────────────────────────────

/**
 * Send a DM. Creates the conversation row if it doesn't yet exist
 * (idempotent first-message). Updates last_message_at. Clears any prior
 * soft-delete on the sender's side (their own send means they want this
 * conversation back). Returns the created message + conversation id so
 * the caller can broadcast via socket.
 *
 * Authorization is re-checked here — the canMessage() guard at the UI
 * level is convenient but the source of truth is server-side.
 */
export interface SendMessageAttachment {
  url: string;
  // Feature 20 (13 May) — audio voice messages join images as a supported
  // attachment type. Both upload to Cloudinary via the same unsigned preset
  // and live on res.cloudinary.com.
  type: 'image' | 'audio';
  meta?: Record<string, any> | null;
}

export async function sendMessage(
  fromUserId: string,
  toUserId: string,
  content: string,
  attachment?: SendMessageAttachment | null,
  /** The earlier message of this conversation it answers (30 Oct 2026); checked inside the insert. */
  replyToId?: string | null,
): Promise<{ message: DmMessage; conversationId: string }> {
  if (fromUserId === toUserId) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'You cannot DM yourself');
  }

  const trimmed = (content ?? '').trim();
  const hasText = trimmed.length > 0;
  const hasAttachment = !!attachment?.url;

  // Feature 19 (13 May spec) — a message must carry text, an attachment, or
  // both. Pure-empty submissions are still rejected.
  if (!hasText && !hasAttachment) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Message cannot be empty');
  }
  if (trimmed.length > 4000) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Message too long (max 4000 characters)');
  }
  if (hasAttachment) {
    if (attachment!.type !== 'image' && attachment!.type !== 'audio') {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Unsupported attachment type');
    }
    // Defence-in-depth: only accept Cloudinary URLs so a hostile client can't
    // smuggle an arbitrary endpoint into the timeline. The unsigned upload
    // preset already restricts file type and size on Cloudinary's side.
    if (!/^https:\/\/res\.cloudinary\.com\//.test(attachment!.url)) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Attachment URL must be hosted on Cloudinary');
    }
  }

  const auth = await canMessage(fromUserId, toUserId);
  if (!auth.allowed) {
    const message =
      auth.reason === 'former_member' ? FORMER_MEMBER_DM_REFUSAL
      : auth.reason === 'event_guest' ? EVENT_GUEST_DM_REFUSAL
      : auth.reason === 'blocked'     ? 'You can no longer message this user'
      : auth.reason === 'not_mutual'  ? "You can message once you both say 'meet again'"
      : auth.reason === 'no_encounter' ? "You can't DM someone you haven't met yet"
      : 'You cannot DM this user';
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, message);
  }

  return insertDirectMessage(fromUserId, toUserId, hasText ? trimmed : null, hasAttachment ? attachment! : null, { replyToId });
}

/**
 * The pair's conversation, made if they have none yet (1 Nov 2026). The profile's Video call knows a person,
 * not a conversation, and two people who met at an event may never have written. Same pair key as every
 * message (insertDirectMessageOn), but nothing else is touched: no message, no time stamped, and a thread
 * either side hid stays hidden until a message un-hides it. The caller decides who may have one: the call
 * route asks call-eligibility.ts first, as a conversation itself makes the two a connection.
 */
export async function findOrCreateConversation(userA: string, userB: string): Promise<string> {
  const [orderedA, orderedB] = normalizePair(userA, userB);
  const r = await query<{ id: string }>(
    `INSERT INTO dm_conversations (id, user_a_id, user_b_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_a_id, user_b_id) DO UPDATE SET user_a_id = EXCLUDED.user_a_id
     RETURNING id`,
    [uuid(), orderedA, orderedB],
  );
  return r.rows[0].id;
}

// ─── Broadcast send (no mutual gate) ──────────────────────────────────────

/**
 * Shared transaction body used by BOTH sendMessage (after auth gates pass)
 * and sendBroadcastMessage (auth enforced at job-creation time). This is
 * the single canonical place where the conversation upsert + message insert
 * SQL lives; neither caller duplicates it.
 *
 * Upserts the dm_conversations row, inserts into direct_messages, and
 * returns the same { message, conversationId } shape used throughout the
 * service. Runs inside a single Postgres transaction.
 */
async function insertDirectMessage(
  fromUserId: string,
  toUserId: string,
  content: string | null,
  attachment: SendMessageAttachment | null,
  opts: InsertMessageOpts = {},
): Promise<{ message: DmMessage; conversationId: string }> {
  return transaction(client => insertDirectMessageOn(client, fromUserId, toUserId, content, attachment, opts));
}

export interface InsertMessageOpts {
  kind?: DmMessageKind;
  systemMeta?: DmSystemMeta | null;
  /** The earlier message of this same conversation the new one answers; anything else is refused (400). */
  replyToId?: string | null;
}

/**
 * The same insert, on a client the CALLER owns. Confirming a meeting writes the
 * conversation row and its chat card in one transaction: either both land or
 * neither does, so nobody can end up with a meeting nobody was told about.
 * There is exactly one INSERT into direct_messages in this codebase, and it is
 * here.
 */
export async function insertDirectMessageOn(
  client: PoolClient,
  fromUserId: string,
  toUserId: string,
  content: string | null,
  attachment: SendMessageAttachment | null,
  opts: InsertMessageOpts = {},
): Promise<{ message: DmMessage; conversationId: string }> {
  {
    const [orderedA, orderedB] = normalizePair(fromUserId, toUserId);

    // 7 Sep 2026 (Stefan's test): clear BOTH soft-delete columns, not just the
    // sender's. A new message must un-hide the thread for whoever deleted it —
    // above all the RECIPIENT, or the message is stored but never resurfaces in
    // their inbox. Mirrors acceptPoke's both-sides clear on this table.
    const convResult = await client.query<{ id: string }>(
      `INSERT INTO dm_conversations (id, user_a_id, user_b_id, last_message_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_a_id, user_b_id) DO UPDATE
         SET last_message_at = NOW(),
             user_a_deleted_at = NULL,
             user_b_deleted_at = NULL
       RETURNING id`,
      [uuid(), orderedA, orderedB],
    );
    const conversationId = convResult.rows[0].id;

    // A reply answers a message of this very conversation (30 Oct 2026). The id came from the writer's screen, so it
    // is looked up here, in the transaction: an id of another conversation, or of none, is refused and nothing is kept.
    let replyTo: MessageReplyQuote | null = null;
    if (opts.replyToId) {
      const original = await client.query<OriginalRow>(
        `SELECT o.id, o.content, o.kind, o.attachment_type, ou.display_name, ou.status
           FROM direct_messages o
           JOIN users ou ON ou.id = o.from_user_id
          WHERE o.id = $1 AND o.conversation_id = $2`,
        [opts.replyToId, conversationId],
      );
      if (original.rows.length === 0) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, REPLY_COPY.notInConversation);
      }
      replyTo = replyQuoteFromOriginal(original.rows[0]);
    }

    const hasText = content !== null && content.length > 0;
    const hasAttachment = !!attachment?.url;

    const msgResult = await client.query<{
      id: string; conversation_id: string; from_user_id: string;
      content: string; read_at: Date | null; created_at: Date;
      attachment_url: string | null; attachment_type: string | null;
      attachment_meta: Record<string, any> | null;
      kind: string | null; system_meta: DmSystemMeta | null;
    }>(
      `INSERT INTO direct_messages (
         id, conversation_id, from_user_id, content,
         attachment_url, attachment_type, attachment_meta, kind, system_meta, reply_to_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, conversation_id, from_user_id, content, read_at, created_at,
                 attachment_url, attachment_type, attachment_meta, kind, system_meta`,
      [
        uuid(), conversationId, fromUserId,
        hasText ? content : null,
        hasAttachment ? attachment!.url : null,
        hasAttachment ? attachment!.type : null,
        hasAttachment ? (attachment!.meta ?? null) : null,
        opts.kind ?? 'user',
        opts.systemMeta ? JSON.stringify(opts.systemMeta) : null,
        replyTo ? replyTo.id : null,
      ],
    );

    const m = msgResult.rows[0];
    logger.info({ fromUserId, toUserId, conversationId, messageId: m.id, attachment: hasAttachment, kind: opts.kind ?? 'user' }, 'DM sent');

    return {
      conversationId,
      message: {
        id: m.id,
        conversationId: m.conversation_id,
        fromUserId: m.from_user_id,
        content: m.content,
        readAt: m.read_at,
        createdAt: m.created_at,
        attachmentUrl: m.attachment_url,
        attachmentType: m.attachment_type,
        attachmentMeta: m.attachment_meta,
        kind: (m.kind ?? 'user') as DmMessageKind,
        systemMeta: (m.system_meta ?? null) as DmSystemMeta | null,
        replyTo,
      },
    };
  }
}

/**
 * Send a DM as part of an authorized broadcast. Skips the "have you met" gate of
 * canMessage() because the caller (post-event-message job creation) has already
 * authorized the sender for this audience, but never skips a block: a block, in
 * either direction, is the one thing a person says to stop hearing from someone. Nor does it ever write to an event
 * guest (BroadcastGuestError).
 * Still validates content length. Returns the same shape as sendMessage so the
 * caller can broadcast via broadcastDmMessage().
 */
export async function sendBroadcastMessage(
  fromUserId: string,
  toUserId: string,
  content: string,
): Promise<{ message: DmMessage; conversationId: string }> {
  if (fromUserId === toUserId) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'You cannot DM yourself');
  }
  const trimmed = (content ?? '').trim();
  if (trimmed.length === 0) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Message cannot be empty');
  }
  if (trimmed.length > 4000) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Message too long (max 4000 characters)');
  }
  if (await blockService.areBlocked(fromUserId, toUserId)) {
    throw new BroadcastBlockedError();
  }
  // Part 2, Task 3 (fix round 1): a broadcast never opens a thread with an event guest, as no message does.
  const recipient = await query<{ account_kind: string }>(`SELECT account_kind FROM users WHERE id = $1`, [toUserId]);
  if (recipient.rows[0]?.account_kind !== 'member') throw new BroadcastGuestError();
  return insertDirectMessage(fromUserId, toUserId, trimmed, null);
}

// ─── Reading ───────────────────────────────────────────────────────────────

/**
 * List conversations for me. Most recent first. Includes other user's
 * display name + avatar, last message snippet, unread count, who sent
 * the last message. Soft-deleted conversations (from MY side) are
 * filtered out — but they re-appear when the other user sends a new
 * message via the deleted-clear logic in sendMessage().
 */
export async function listConversations(
  userId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<{ conversations: ConversationSummary[]; total: number }> {
  const page = options.page || 1;
  const pageSize = Math.min(options.pageSize || 20, 100);
  const offset = (page - 1) * pageSize;

  // Count for pagination.
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM dm_conversations
     WHERE (user_a_id = $1 AND user_a_deleted_at IS NULL)
        OR (user_b_id = $1 AND user_b_deleted_at IS NULL)`,
    [userId],
  );
  const total = parseInt(countResult.rows[0]?.count || '0', 10);

  // Main query: includes the other user's profile + last message snippet
  // + unread count in a single round-trip.
  const result = await query<{
    conversation_id: string;
    other_user_id: string;
    other_display_name: string | null;
    other_avatar_url: string | null;
    other_job_title: string | null;
    other_company: string | null;
    other_bio: string | null;
    other_former: boolean;
    last_message: string | null;
    last_message_at: Date | null;
    last_message_from: string | null;
    last_attachment_type: string | null;
    last_message_kind: string | null;
    unread_count: string;
    pinned_at: Date | null;
  }>(
    // Feature 19 (13 May spec) — also surface the last message's attachment
    // type so the inbox can render "📷 Photo" when an image was the most
    // recent send and there's no text caption.
    //
    // 13 Aug 2026 overhaul (task A5) — also surface job title, company, and
    // a truncated bio so the message view can say WHO is writing, not just
    // their name. LEFT(u.bio, 180) keeps the payload small — the inbox
    // wants a line, not an essay.
    `SELECT
        c.id AS conversation_id,
        CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END AS other_user_id,
        u.display_name AS other_display_name,
        u.avatar_url   AS other_avatar_url,
        u.job_title    AS other_job_title,
        u.company      AS other_company,
        LEFT(u.bio, 180) AS other_bio,
        (NOT ${activeMemberSql('u')}) AS other_former,
        last_msg.content    AS last_message,
        c.last_message_at,
        last_msg.from_user_id AS last_message_from,
        last_msg.attachment_type AS last_attachment_type,
        last_msg.kind AS last_message_kind,
        COALESCE(unread.cnt, '0')::text AS unread_count,
        CASE WHEN c.user_a_id = $1 THEN c.user_a_pinned_at ELSE c.user_b_pinned_at END AS pinned_at
     FROM dm_conversations c
     JOIN users u ON u.id = (CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END)
     LEFT JOIN LATERAL (
       SELECT content, from_user_id, attachment_type, kind
       FROM direct_messages
       WHERE conversation_id = c.id
       ORDER BY created_at DESC
       LIMIT 1
     ) last_msg ON TRUE
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::text AS cnt
       FROM direct_messages
       WHERE conversation_id = c.id
         AND from_user_id != $1
         AND read_at IS NULL
     ) unread ON TRUE
     WHERE (c.user_a_id = $1 AND c.user_a_deleted_at IS NULL)
        OR (c.user_b_id = $1 AND c.user_b_deleted_at IS NULL)
     ORDER BY pinned_at DESC NULLS LAST, c.last_message_at DESC NULLS LAST
     LIMIT $2 OFFSET $3`,
    [userId, pageSize, offset],
  );

  return {
    conversations: result.rows.map(r => {
      // Feature 19 — inbox preview falls back to a small icon-text when the
      // last message is an attachment with no caption, so the recipient
      // doesn't see an empty preview row.
      const hasText = !!(r.last_message && r.last_message.trim().length > 0);
      const previewText = hasText
        ? r.last_message
        : r.last_attachment_type === 'image'
          ? '📷 Photo'
          : r.last_attachment_type === 'audio'
            ? '🎤 Voice message'
            : null;
      return {
        conversationId: r.conversation_id,
        otherUserId: r.other_user_id,
        // T2: a former member's old conversation stays, without their name, picture or card.
        otherDisplayName: r.other_former ? FORMER_MEMBER_NAME : r.other_display_name,
        otherAvatarUrl: r.other_former ? null : r.other_avatar_url,
        otherJobTitle: r.other_former ? null : r.other_job_title,
        otherCompany: r.other_former ? null : r.other_company,
        otherBio: r.other_former ? null : r.other_bio,
        otherIsFormerMember: !!r.other_former,
        lastMessage: previewText,
        lastMessageAt: r.last_message_at,
        // A system card was not written BY anyone, so the inbox never says
        // "You: you are both free…" — see the preview in MessagesPage.
        lastMessageFromMe: r.last_message_kind !== 'system' && r.last_message_from === userId,
        lastMessageKind: (r.last_message_kind ?? 'user') as DmMessageKind,
        unreadCount: parseInt(r.unread_count, 10),
        pinnedAt: r.pinned_at,
      };
    }),
    total,
  };
}

/**
 * List messages in a conversation. Caller must be one of the two users.
 * Soft-deleted conversations (from MY side) return 404 — once you delete
 * a conversation it's gone for you until the other side sends again.
 */
export async function listMessages(
  conversationId: string,
  userId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<{ messages: DmMessage[]; total: number }> {
  const page = options.page || 1;
  const pageSize = Math.min(options.pageSize || 50, 200);
  const offset = (page - 1) * pageSize;

  // Authorize + check soft-delete state.
  const convResult = await query<{
    user_a_id: string; user_b_id: string;
    user_a_deleted_at: Date | null; user_b_deleted_at: Date | null;
  }>(
    `SELECT user_a_id, user_b_id, user_a_deleted_at, user_b_deleted_at
     FROM dm_conversations WHERE id = $1`,
    [conversationId],
  );
  if (convResult.rows.length === 0) {
    throw new NotFoundError('Conversation', conversationId);
  }
  const conv = convResult.rows[0];
  if (conv.user_a_id !== userId && conv.user_b_id !== userId) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'You are not part of this conversation');
  }
  const myDeletedAt = conv.user_a_id === userId ? conv.user_a_deleted_at : conv.user_b_deleted_at;
  if (myDeletedAt !== null) {
    throw new NotFoundError('Conversation', conversationId);
  }

  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM direct_messages WHERE conversation_id = $1`,
    [conversationId],
  );
  const total = parseInt(countResult.rows[0]?.count || '0', 10);

  // Phase E: aggregate reactions per message in a single round-trip.
  // The LATERAL subquery groups dm_message_reactions by emoji and returns
  // a jsonb object shaped { [emoji_type]: [userId, userId, ...] }.
  const messagesResult = await query<{
    id: string; conversation_id: string; from_user_id: string;
    content: string; read_at: Date | null; created_at: Date;
    reactions: Record<string, string[]> | null;
    attachment_url: string | null;
    attachment_type: string | null;
    attachment_meta: Record<string, any> | null;
    kind: string | null;
    system_meta: DmSystemMeta | null;
  } & ReplyColumns>(
    // 30 Oct 2026: each message also reads the one it answers, if any (REPLY_COLUMNS), so the thread can quote it.
    `SELECT
        m.id, m.conversation_id, m.from_user_id,
        m.content, m.read_at, m.created_at,
        m.attachment_url, m.attachment_type, m.attachment_meta,
        m.kind, m.system_meta,
        COALESCE(r.reactions, '{}'::jsonb) AS reactions,
        m.reply_to_id, ${REPLY_COLUMNS}
     FROM direct_messages m
     LEFT JOIN direct_messages o ON o.id = m.reply_to_id
     LEFT JOIN users ou ON ou.id = o.from_user_id
     LEFT JOIN LATERAL (
       SELECT jsonb_object_agg(emoji, users) AS reactions
       FROM (
         SELECT emoji, jsonb_agg(user_id::text ORDER BY created_at) AS users
         FROM dm_message_reactions
         WHERE message_id = m.id
         GROUP BY emoji
       ) g
     ) r ON TRUE
     WHERE m.conversation_id = $1
     ORDER BY m.created_at DESC
     LIMIT $2 OFFSET $3`,
    [conversationId, pageSize, offset],
  );

  return {
    messages: messagesResult.rows.map(r => ({
      id: r.id,
      conversationId: r.conversation_id,
      fromUserId: r.from_user_id,
      content: r.content,
      readAt: r.read_at,
      createdAt: r.created_at,
      reactions: r.reactions || {},
      attachmentUrl: r.attachment_url,
      attachmentType: r.attachment_type,
      attachmentMeta: r.attachment_meta,
      kind: (r.kind ?? 'user') as DmMessageKind,
      systemMeta: r.system_meta ?? null,
      replyTo: replyQuoteOf(r),
    })),
    total,
  };
}

/**
 * Mark all unread messages in this conversation that the recipient (me)
 * hasn't seen yet as read. Returns the timestamp used. Sender of the
 * messages should get a `dm:read_receipt` socket event from the caller.
 */
export async function markRead(
  conversationId: string,
  userId: string,
): Promise<{ readAt: Date | null; markedCount: number }> {
  const convResult = await query<{ user_a_id: string; user_b_id: string }>(
    `SELECT user_a_id, user_b_id FROM dm_conversations WHERE id = $1`,
    [conversationId],
  );
  if (convResult.rows.length === 0) {
    throw new NotFoundError('Conversation', conversationId);
  }
  if (convResult.rows[0].user_a_id !== userId && convResult.rows[0].user_b_id !== userId) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'You are not part of this conversation');
  }

  const result = await query<{ now: Date }>(
    `UPDATE direct_messages
     SET read_at = NOW()
     WHERE conversation_id = $1
       AND from_user_id != $2
       AND read_at IS NULL
     RETURNING NOW() AS now`,
    [conversationId, userId],
  );

  return {
    readAt: result.rows[0]?.now || null,
    markedCount: result.rowCount || 0,
  };
}

/**
 * Soft-delete the conversation from the user's view. The other party's
 * view is unaffected. A new incoming message clears the deleter's
 * timestamp (handled in sendMessage). Idempotent.
 */
export async function deleteConversation(
  conversationId: string,
  userId: string,
): Promise<void> {
  const convResult = await query<{ user_a_id: string; user_b_id: string }>(
    `SELECT user_a_id, user_b_id FROM dm_conversations WHERE id = $1`,
    [conversationId],
  );
  if (convResult.rows.length === 0) {
    throw new NotFoundError('Conversation', conversationId);
  }
  const conv = convResult.rows[0];
  if (conv.user_a_id !== userId && conv.user_b_id !== userId) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'You are not part of this conversation');
  }

  // Deleting it from one's view also clears one's own pin (29 Nov 2026): if they write again it comes back unpinned.
  const [deletedColumn, pinnedColumn] = conv.user_a_id === userId
    ? ['user_a_deleted_at', 'user_a_pinned_at']
    : ['user_b_deleted_at', 'user_b_pinned_at'];
  await query(
    `UPDATE dm_conversations SET ${deletedColumn} = NOW(), ${pinnedColumn} = NULL WHERE id = $1`,
    [conversationId],
  );

  logger.info({ conversationId, userId }, 'DM conversation soft-deleted');
}

/**
 * Total unread DM count for the user. Used by the bell badge.
 */
export async function getUnreadCount(userId: string): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM direct_messages dm
     JOIN dm_conversations c ON c.id = dm.conversation_id
     WHERE dm.from_user_id != $1
       AND dm.read_at IS NULL
       AND ((c.user_a_id = $1 AND c.user_a_deleted_at IS NULL)
            OR (c.user_b_id = $1 AND c.user_b_deleted_at IS NULL))`,
    [userId],
  );
  return parseInt(result.rows[0]?.count || '0', 10);
}

// ─── Reactions (Phase E) ───────────────────────────────────────────────────

/**
 * Look up the message + its conversation participants. Throws NotFound if
 * the message has no conversation row (it could be a group message — those
 * are out-of-scope for this phase).
 */
async function loadMessageContext(messageId: string): Promise<{
  conversationId: string;
  userAId: string;
  userBId: string;
}> {
  const result = await query<{
    conversation_id: string | null;
    user_a_id: string;
    user_b_id: string;
  }>(
    `SELECT m.conversation_id, c.user_a_id, c.user_b_id
       FROM direct_messages m
       JOIN dm_conversations c ON c.id = m.conversation_id
      WHERE m.id = $1`,
    [messageId],
  );
  if (result.rows.length === 0 || !result.rows[0].conversation_id) {
    throw new NotFoundError('Message', messageId);
  }
  return {
    conversationId: result.rows[0].conversation_id,
    userAId: result.rows[0].user_a_id,
    userBId: result.rows[0].user_b_id,
  };
}

/**
 * Who may react, or take a reaction back: one of the two people, and never across a block in either direction (11 Nov
 * 2026, Shirley Palmer's item 16). Blocks always win, so a reaction cannot reach the person who blocked, nor come from
 * them into a thread they see read-only; REST and the socket both come through here.
 */
async function assertMayReact(ctx: { userAId: string; userBId: string }, userId: string): Promise<void> {
  if (ctx.userAId !== userId && ctx.userBId !== userId) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'You cannot react in this conversation');
  }
  const otherUserId = ctx.userAId === userId ? ctx.userBId : ctx.userAId;
  if (await blockService.areBlocked(userId, otherUserId)) throw new BroadcastBlockedError();
}

/**
 * Add an emoji reaction to a DM. Idempotent — adding the same emoji twice
 * by the same user is a no-op (ON CONFLICT DO NOTHING). Authorization is
 * conversation-participant: only the two users in the conversation can
 * react. Emoji must be in the REACTION_EMOJI_ALLOWLIST.
 *
 * Returns the conversation id + the *other* participant's user id so the
 * caller (socket handler) can fan-out the broadcast without a second query.
 */
export async function addReaction(
  messageId: string,
  userId: string,
  emoji: string,
): Promise<{ conversationId: string; otherUserId: string }> {
  if (!REACTION_EMOJI_ALLOWLIST.includes(emoji)) {
    throw new AppError(
      400,
      ErrorCodes.VALIDATION_ERROR,
      `Reaction must be one of: ${REACTION_EMOJI_ALLOWLIST.join(', ')}`,
    );
  }

  const ctx = await loadMessageContext(messageId);
  await assertMayReact(ctx, userId);

  await query(
    `INSERT INTO dm_message_reactions (message_id, user_id, emoji)
     VALUES ($1, $2, $3)
     ON CONFLICT (message_id, user_id, emoji) DO NOTHING`,
    [messageId, userId, emoji],
  );

  const otherUserId = ctx.userAId === userId ? ctx.userBId : ctx.userAId;
  logger.info({ messageId, userId, emoji, conversationId: ctx.conversationId }, 'DM reaction added');
  return { conversationId: ctx.conversationId, otherUserId };
}

/**
 * Remove an emoji reaction. Idempotent — removing one that doesn't exist
 * is a no-op. Authorization mirrors addReaction.
 */
export async function removeReaction(
  messageId: string,
  userId: string,
  emoji: string,
): Promise<{ conversationId: string; otherUserId: string }> {
  if (!REACTION_EMOJI_ALLOWLIST.includes(emoji)) {
    throw new AppError(
      400,
      ErrorCodes.VALIDATION_ERROR,
      `Reaction must be one of: ${REACTION_EMOJI_ALLOWLIST.join(', ')}`,
    );
  }

  const ctx = await loadMessageContext(messageId);
  await assertMayReact(ctx, userId);

  await query(
    `DELETE FROM dm_message_reactions
      WHERE message_id = $1 AND user_id = $2 AND emoji = $3`,
    [messageId, userId, emoji],
  );

  const otherUserId = ctx.userAId === userId ? ctx.userBId : ctx.userAId;
  logger.info({ messageId, userId, emoji, conversationId: ctx.conversationId }, 'DM reaction removed');
  return { conversationId: ctx.conversationId, otherUserId };
}
