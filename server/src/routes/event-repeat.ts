// ─── A monthly event's repeating, for admins (22 Dec 2026) ───────────────────
// GET    /sessions/:id/repeat   what the event's series does, or null
// DELETE /sessions/:id/repeat   no new dates; the ones on the calendar stay
import { Router, Request, Response, NextFunction } from 'express';
import type { ApiResponse } from '@rsn/shared';
import { authenticate } from '../middleware/auth';
import { PATH_REFUSALS, uuidInPath } from '../middleware/path-ids';
import { eventRepeatReadLimiter, lifecycleWriteLimiter } from '../middleware/rateLimit';
import { readRepeat, stopRepeat } from '../services/session/event-series.service';

const router = Router();

router.get('/:id/repeat', authenticate, eventRepeatReadLimiter, uuidInPath('id', PATH_REFUSALS.event), async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await readRepeat(req.params.id, req.user!.role) } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

router.delete('/:id/repeat', authenticate, lifecycleWriteLimiter, uuidInPath('id', PATH_REFUSALS.event), async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await stopRepeat(req.params.id, req.user!.role) } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

export default router;
