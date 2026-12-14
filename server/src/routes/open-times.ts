// ─── Open meeting times routes (14 Dec 2026) ───────────────────────────────────────────────────────────────────────
//
// GET /api/open-times/me  → my weekly open times and the zone they are on
// PUT /api/open-times/me  → replace them ({ timeZone, ranges: [{ weekday, startMin, endMin }] }; [] clears them)
//
// Members only (an event guest is refused by authenticate's default-deny). A save tells the member's other screens
// (user:<id>:open-times) and every conversation of theirs, whose scheduler now offers the new times.

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { ApiResponse } from '@rsn/shared';
import { validate } from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import { openTimesLimiter } from '../middleware/rateLimit';
import { OPEN_TIMES_PER_DAY } from '../services/meetings/open-times';
import * as openTimesService from '../services/meetings/open-times.service';

const router = Router();

const minute = z.number().int().min(0).max(1440);

export const openTimesBodySchema = z.object({
  timeZone: z.string().trim().min(1).max(64),
  ranges: z.array(z.object({
    weekday: z.number().int().min(0).max(6),
    startMin: minute,
    endMin: minute,
  }).strict()).max(7 * OPEN_TIMES_PER_DAY),
}).strict();

router.get('/me', authenticate, openTimesLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await openTimesService.getOpenTimes(req.user!.userId);
    res.json({ success: true, data } as ApiResponse);
  } catch (err) {
    next(err);
  }
});

router.put(
  '/me',
  authenticate,
  openTimesLimiter,
  validate(openTimesBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof openTimesBodySchema>;
      const data = await openTimesService.saveOpenTimes(req.user!.userId, body.timeZone, body.ranges);
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  },
);

export default router;
