// POST /api/email-clicks { id }: a link in one of our emails was opened (28 Dec 2026). Public, because most are opened
// signed out; it answers the same whether or not the mark is one of ours, and says nothing about anyone.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ApiResponse } from '@rsn/shared';
import { emailClickLimiter } from '../middleware/rateLimit';
import { validate } from '../middleware/validate';
import { recordEmailClick } from '../services/stats/stats-records';

const router = Router();

router.post('/', emailClickLimiter, validate(z.object({ id: z.string().uuid() })), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await recordEmailClick(req.body.id);
    res.json({ success: true, data: { noted: true } } satisfies ApiResponse);
  } catch (err) {
    next(err);
  }
});

export default router;
