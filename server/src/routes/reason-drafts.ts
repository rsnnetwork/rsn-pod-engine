// ─── The answer typed before signing in (services/reason-draft; 21 Dec 2026) ─────────────────────────────────────────
//
// Mounted at /api/reason-drafts, for the signed-in person only, and only while open sign-up is on (404 otherwise):
//   GET  /mine            { draft }            the newest answer waiting for them to keep or discard
//   POST /                { text } -> { draft } the tab that signed in with Google gives the words it kept
//   POST /:id/keep        { text } -> the search it became, in the words given now
//   POST /:id/discard
// Not in GUEST_ROUTES except the give (guest-scope.ts): giving one is how an event guest asks to be a member.

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { ApiResponse, ReasonDraftState } from '@rsn/shared';
import config from '../config';
import logger from '../config/logger';
import { authenticate } from '../middleware/auth';
import { NotFoundError } from '../middleware/errors';
import { reasonDraftLimiter } from '../middleware/rateLimit';
import { validate } from '../middleware/validate';
import { fanoutUserEntity } from '../realtime/fanout';
import * as agentMatching from '../services/matching/agent-matching.service';
import * as drafts from '../services/reason-draft/reason-draft.service';
import { reasonDraftText } from '../services/reason-draft/reason-draft.schema';

const router = Router();
const body = z.object({ text: reasonDraftText });
const idParams = z.object({ id: z.string().uuid('We could not find that answer.') });

router.use((_req: Request, _res: Response, next: NextFunction) => {
  next(config.openSignup ? undefined : new NotFoundError('Route', '/api/reason-drafts'));
});
router.use(authenticate, reasonDraftLimiter);

router.get('/mine', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data: ReasonDraftState = { draft: await drafts.waitingDraft(req.user!.userId) };
    res.json({ success: true, data } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

router.post('/', validate(body), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data: ReasonDraftState = { draft: await drafts.giveDraft(req.user!.userId, req.body.text) };
    res.json({ success: true, data } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/keep', validate(idParams, 'params'), validate(body), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const agent = await drafts.keepDraft(userId, req.params.id, req.body.text);
    res.status(201).json({ success: true, data: agent } satisfies ApiResponse);
    // The search runs after the answer, as POST /agents does; the member's screens read again when it is done.
    agentMatching.recomputeAgent(agent)
      .then(() => fanoutUserEntity(userId))
      .catch((err) => logger.warn({ err, agentId: agent.id }, 'reason draft: the new search could not run yet'));
  } catch (err) {
    next(err);
  }
});

router.post('/:id/discard', validate(idParams, 'params'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await drafts.discardDraft(req.user!.userId, req.params.id);
    res.json({ success: true, data: { discarded: true } } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

export default router;
