// GET /api/public/events: the upcoming events anyone may see, signed out (services/session/public-events.service.ts).
// 404 while open sign-up is off: nothing about events is public before then.
import { Router, Request, Response, NextFunction } from 'express';
import type { ApiResponse } from '@rsn/shared';
import config from '../config';
import { NotFoundError } from '../middleware/errors';
import { publicEventsLimiter } from '../middleware/rateLimit';
import { listPublicEvents } from '../services/session/public-events.service';

const router = Router();

router.get('/', publicEventsLimiter, async (_req: Request, res: Response, next: NextFunction) => {
  try {
    if (!config.openSignup) throw new NotFoundError('Route', '/api/public/events');
    res.json({ success: true, data: { events: await listPublicEvents() } } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

export default router;
