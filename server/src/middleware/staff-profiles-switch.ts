// ─── The staff People workspace's switch (21 Dec 2026) ───────────────────────────────────────────────────────────
import { Request, Response, NextFunction } from 'express';
import type { ApiResponse } from '@rsn/shared';
import config from '../config';

/** While STAFF_PROFILES is off: the same 404, word for word, as a route that does not exist. */
export function staffProfilesOn(req: Request, res: Response, next: NextFunction): void {
  if (config.staffProfiles) {
    next();
    return;
  }
  const response: ApiResponse = {
    success: false,
    error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.originalUrl.split('?')[0]} not found` },
  };
  res.status(404).json(response);
}
