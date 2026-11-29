// ─── DM Routes ─────────────────────────────────────────────────────────────
//
// Phase C of chat-fix-and-dm-system plan (1 May 2026). 1:1 person-to-person
// messaging at the platform level. Authorization rules (encounter-gate +
// block-gate) live inside dmService — these routes are thin wrappers.

import { Router, Request, Response, NextFunction } from 'express';
import { Server as SocketServer } from 'socket.io';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import { conversationIdInPath, memberIdInPath, messageIdInPath, reactionInPath } from '../middleware/dm-path-ids';
import { chatPinLimiter } from '../middleware/rateLimit';
import * as dmService from '../services/dm/dm.service';
import * as chatPinService from '../services/dm/chat-pin.service';
import { broadcastDmMessage } from '../services/orchestration/handlers/dm-handlers';
import { fanoutDmConversation, fanoutDmRead, fanoutOwnMessagesList } from '../realtime/fanout';
import { query } from '../db';
import { ApiResponse } from '@rsn/shared';

const router = Router();

// ─── Validation schemas ────────────────────────────────────────────────────

// Feature 19 (13 May spec) — Cloudinary image attachment. Content becomes
// optional when an attachment is present; the service layer also enforces
// the same rule and rejects payloads that have neither.
// A voice note is at most 60 s; an upload may run 5 s past that (the recorder's stop lags a moment). The server cannot
// measure the file, so it checks the length the client reports with it, which is also the length every player shows
// (client features/messages/voice/voice-note.ts, VOICE_NOTE_UPLOAD_LIMIT_MS; 11 Nov 2026, RSN 06). Both are optional
// so a note sent by a client from before then is still taken; a length that is there must be a real one.
export const VOICE_NOTE_UPLOAD_LIMIT_MS = 65_000;
export const VOICE_NOTE_TOO_LONG = 'This voice note is longer than 60 seconds. Record a shorter one.';
const voiceLengthMs = z.number().finite().positive().max(VOICE_NOTE_UPLOAD_LIMIT_MS, VOICE_NOTE_TOO_LONG);
const voiceLengthSec = z.number().finite().positive().max(VOICE_NOTE_UPLOAD_LIMIT_MS / 1000, VOICE_NOTE_TOO_LONG);

const sendBodySchema = z.object({
  toUserId: z.string().uuid(),
  content: z.string().max(4000).optional().default(''),
  attachment: z.object({
    url: z.string().url(),
    type: z.enum(['image', 'audio']),
    meta: z.record(z.any()).optional().nullable(),
  }).superRefine((a, ctx) => {
    if (a.type !== 'audio' || !a.meta) return;
    for (const [key, rule] of [['durationMs', voiceLengthMs], ['durationSec', voiceLengthSec]] as const) {
      if (a.meta[key] === undefined || a.meta[key] === null) continue;
      const checked = rule.safeParse(a.meta[key]);
      if (!checked.success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['meta', key], message: checked.error.issues[0]?.message ?? VOICE_NOTE_TOO_LONG });
      }
    }
  }).optional().nullable(),
  // 30 Oct 2026: the earlier message of this conversation the new one answers (a quoted reply). Optional, so
  // production's client, which never sends it, is answered exactly as before. Lower-cased: Postgres reads either case
  // as the same row, and the quote's id is compared with the thread's own.
  replyToId: z.string().uuid('That message cannot be replied to.').transform((s) => s.toLowerCase()).optional().nullable(),
}).refine(
  v => (v.content && v.content.trim().length > 0) || !!v.attachment?.url,
  { message: 'Either content or attachment is required', path: ['content'] },
);

const listQuerySchema = z.object({
  page: z.string().regex(/^\d+$/).optional(),
  pageSize: z.string().regex(/^\d+$/).optional(),
});

// Phase E — reaction body. Service layer enforces the allow-list, this
// schema only ensures the field shape is right.
const reactionBodySchema = z.object({
  emoji: z.string().min(1).max(16),
});

// 26 Oct 2026: every id in a path is checked before it reaches the database (middleware/dm-path-ids.ts):
// an id that is not a uuid came back a 500, and is now a 400 in a member's words.

// ─── GET /dm/conversations — list my conversations ────────────────────────

router.get(
  '/conversations',
  authenticate,
  validate(listQuerySchema, 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.query.page ? parseInt(req.query.page as string, 10) : undefined;
      const pageSize = req.query.pageSize ? parseInt(req.query.pageSize as string, 10) : undefined;
      const result = await dmService.listConversations(req.user!.userId, { page, pageSize });
      const response: ApiResponse = {
        success: true,
        data: result.conversations,
        meta: {
          page: page || 1,
          pageSize: pageSize || 20,
          totalCount: result.total,
          totalPages: Math.ceil(result.total / (pageSize || 20)),
          hasNext: (page || 1) * (pageSize || 20) < result.total,
          hasPrev: (page || 1) > 1,
        },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /dm/conversations/:id/messages — list messages in a thread ───────

router.get(
  '/conversations/:id/messages',
  authenticate,
  conversationIdInPath,
  validate(listQuerySchema, 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const page = req.query.page ? parseInt(req.query.page as string, 10) : undefined;
      const pageSize = req.query.pageSize ? parseInt(req.query.pageSize as string, 10) : undefined;
      const result = await dmService.listMessages(req.params.id, req.user!.userId, { page, pageSize });
      const response: ApiResponse = {
        success: true,
        data: result.messages,
        meta: {
          page: page || 1,
          pageSize: pageSize || 50,
          totalCount: result.total,
          totalPages: Math.ceil(result.total / (pageSize || 50)),
          hasNext: (page || 1) * (pageSize || 50) < result.total,
          hasPrev: (page || 1) > 1,
        },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /dm/messages — send a DM ─────────────────────────────────────────

router.post(
  '/messages',
  authenticate,
  validate(sendBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await dmService.sendMessage(
        req.user!.userId,
        req.body.toUserId,
        req.body.content || '',
        req.body.attachment || null,
        req.body.replyToId ?? null,
      );
      // Real-time fan-out (15 May fix) — pre-refactor only the socket
      // handler emitted dm:message, so REST-path sends (which is what
      // the MessagesPage composer actually uses) sat silently in the DB
      // until the recipient refreshed. broadcastDmMessage now ships the
      // same events from both transports.
      const io = req.app.get('io') as SocketServer | null;
      if (io) {
        await broadcastDmMessage(
          io,
          req.user!.userId,
          req.body.toUserId,
          result.conversationId,
          result.message,
        );
      }
      const response: ApiResponse = { success: true, data: result };
      res.status(201).json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /dm/conversations/:id/read — mark conversation as read ──────────

router.post(
  '/conversations/:id/read',
  authenticate,
  conversationIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await dmService.markRead(req.params.id, req.user!.userId);
      // Phase May-19 realtime — REST-path mark-read must mirror the
      // socket-path handleDmRead fan-out so the original sender's open
      // thread sees the read receipt without a refresh. Look up the
      // other party from the conversation row.
      if (result.markedCount > 0 && result.readAt) {
        try {
          const convResult = await query<{ user_a_id: string; user_b_id: string }>(
            `SELECT user_a_id, user_b_id FROM dm_conversations WHERE id = $1`,
            [req.params.id],
          );
          const conv = convResult.rows[0];
          if (conv) {
            const otherUserId = conv.user_a_id === req.user!.userId
              ? conv.user_b_id
              : conv.user_a_id;
            // The same tags as dm:read: the conversation, and both people's Messages counts (1 Nov 2026).
            fanoutDmRead(req.params.id, req.user!.userId, otherUserId).catch(() => {});
          }
        } catch { /* non-fatal */ }
      }
      const response: ApiResponse = { success: true, data: result };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── DELETE /dm/conversations/:id — soft-delete (for me only) ─────────────

router.delete(
  '/conversations/:id',
  authenticate,
  conversationIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await dmService.deleteConversation(req.params.id, req.user!.userId);
      // 29 Nov 2026: the member's other tabs drop it (and the pin deleting it cleared) without a refresh.
      void fanoutOwnMessagesList(req.user!.userId);
      const response: ApiResponse = { success: true, data: { message: 'Conversation deleted from your view' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── PUT / DELETE /dm/conversations/:id/pin — pin to the top of my Messages ─
//
// 29 Nov 2026 (Shradha: "Pin the chat option"). Private to the pinner, at most 3 chats with the group chats, and both
// idempotent: pinning again keeps the first time, unpinning what is not pinned succeeds. Answers { pinnedAt }.

router.put(
  '/conversations/:id/pin',
  authenticate,
  chatPinLimiter,
  conversationIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await chatPinService.pinConversation(req.params.id, req.user!.userId);
      void fanoutOwnMessagesList(req.user!.userId);
      res.json({ success: true, data } satisfies ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/conversations/:id/pin',
  authenticate,
  chatPinLimiter,
  conversationIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await chatPinService.unpinConversation(req.params.id, req.user!.userId);
      void fanoutOwnMessagesList(req.user!.userId);
      res.json({ success: true, data } satisfies ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /dm/can-message/:userId — gate for the profile Message button ────

router.get(
  '/can-message/:userId',
  authenticate,
  memberIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await dmService.canMessage(req.user!.userId, req.params.userId);
      const response: ApiResponse = { success: true, data: result };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /dm/unread-count — bell badge integer ────────────────────────────

router.get(
  '/unread-count',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const count = await dmService.getUnreadCount(req.user!.userId);
      const response: ApiResponse = { success: true, data: { count } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── POST /dm/messages/:id/reactions — add an emoji reaction (Phase E) ────
//
// Body: { emoji: 'heart' | 'clap' | 'thumbs_up' | 'laugh' | 'fire' | 'wow' }
// Idempotent: same user + same emoji + same message is a no-op.

router.post(
  '/messages/:id/reactions',
  authenticate,
  messageIdInPath,
  validate(reactionBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await dmService.addReaction(
        req.params.id,
        req.user!.userId,
        req.body.emoji,
      );
      // Phase May-19 realtime — fan out the dm-conversation entity to
      // both participants so the sender's other tab and the recipient's
      // open thread refetch the message list (with new reaction) without
      // a refresh. Mirrors handleDmReact in dm-handlers.ts.
      fanoutDmConversation(result.conversationId, [req.user!.userId, result.otherUserId]).catch(() => {});
      const response: ApiResponse = { success: true, data: result };
      res.status(201).json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── DELETE /dm/messages/:id/reactions/:emoji — remove a reaction ─────────

router.delete(
  '/messages/:id/reactions/:emoji',
  authenticate,
  messageIdInPath,
  reactionInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await dmService.removeReaction(
        req.params.id,
        req.user!.userId,
        req.params.emoji,
      );
      // Phase May-19 realtime — fan out the dm-conversation entity to
      // both participants. Mirrors handleDmUnreact in dm-handlers.ts.
      fanoutDmConversation(result.conversationId, [req.user!.userId, result.otherUserId]).catch(() => {});
      const response: ApiResponse = { success: true, data: result };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
