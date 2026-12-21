// ─── The member's side of the staff People workspace (21 Dec 2026) ───────────────────────────────────────────────
//
// Mounted at /api/me; 404 until STAFF_PROFILES is on. Members only (an event guest is refused by authenticate).
//   GET  /prepared-profile              MyPreparedProfile | null: the one profile prepared for this member's verified email
//   POST /prepared-profile/accept       { id, version, fields: [{ field, seen, value }] }  only these fields change
//   POST /prepared-profile/discard      { id }
//   GET  /profile-changes               MyProfileChange[]: corrections that can be undone, suggestions waiting
//   POST /profile-changes/:id/undo      put a correction back
//   POST /profile-changes/:id/keep      leave it, and stop showing it
//   POST /profile-changes/:id/accept    { seen, value }  take a suggestion, in the member's own words if they changed it
//   POST /profile-changes/:id/decline
// No answer here carries a staff note, a staff owner or a next action.

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { PERSON_FIELDS, cleanPersonValue, type ApiResponse, type PersonField } from '@rsn/shared';
import { authenticate } from '../middleware/auth';
import { ValidationError } from '../middleware/errors';
import { validate } from '../middleware/validate';
import { PATH_REFUSALS, uuidInPath } from '../middleware/path-ids';
import { myProfileReviewReadLimiter, myProfileReviewWriteLimiter } from '../middleware/rateLimit';
import { staffProfilesOn } from '../middleware/staff-profiles-switch';
import { OFFERED_FIELDS } from '../services/staff-people/prepared.service';
import * as review from '../services/staff-people/my-review.service';

const router = Router();
const changeId = uuidInPath('id', PATH_REFUSALS.profileChange);
const signedIn = [staffProfilesOn, authenticate];

type Offered = (typeof OFFERED_FIELDS)[number];
const acceptSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().positive(),
  fields: z.array(z.object({
    field: z.enum(OFFERED_FIELDS as unknown as [Offered, ...Offered[]]),
    seen: z.string().max(5000).nullable(),
    value: z.string().max(5000),
  }).strict()).max(OFFERED_FIELDS.length),
}).strict();
const discardSchema = z.object({ id: z.string().uuid() }).strict();
const suggestionSchema = z.object({ seen: z.string().max(5000).nullable(), value: z.string().max(5000) }).strict();

/** The member's own words for a field, held to the field's rule. Blank is refused: leaving a field out is how to skip it. */
function ownWords(field: PersonField, raw: string): string {
  const result = cleanPersonValue(field, raw, 'member');
  if (!result.ok) throw new ValidationError(result.message, { [field]: [result.message] });
  if (!result.value) {
    const message = `Write something for ${PERSON_FIELDS[field].yourLabel.toLowerCase()}, or leave it out.`;
    throw new ValidationError(message, { [field]: [message] });
  }
  return result.value;
}

const answer = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const data = await work(req);
    const response: ApiResponse = { success: true, data: data === undefined ? { done: true } : data };
    res.json(response);
  } catch (err) {
    next(err);
  }
};
const me = (req: Request) => req.user!.userId;

router.get('/prepared-profile', signedIn, myProfileReviewReadLimiter, answer((req) => review.getMyPreparedProfile(me(req))));
router.post('/prepared-profile/accept', signedIn, myProfileReviewWriteLimiter, validate(acceptSchema), answer(async (req) => {
  const body = req.body as z.infer<typeof acceptSchema>;
  if (new Set(body.fields.map((f) => f.field)).size !== body.fields.length) throw new ValidationError('Send each field once.');
  await review.acceptMyPreparedProfile(me(req), { ...body, fields: body.fields.map((f) => ({ ...f, value: ownWords(f.field, f.value) })) });
}));
router.post('/prepared-profile/discard', signedIn, myProfileReviewWriteLimiter, validate(discardSchema), answer((req) =>
  review.discardMyPreparedProfile(me(req), req.body.id)));

router.get('/profile-changes', signedIn, myProfileReviewReadLimiter, answer((req) => review.listMyProfileChanges(me(req))));
router.post('/profile-changes/:id/undo', signedIn, myProfileReviewWriteLimiter, changeId, answer((req) => review.undoCorrection(me(req), req.params.id)));
router.post('/profile-changes/:id/keep', signedIn, myProfileReviewWriteLimiter, changeId, answer((req) => review.keepCorrection(me(req), req.params.id)));
router.post('/profile-changes/:id/decline', signedIn, myProfileReviewWriteLimiter, changeId, answer((req) => review.declineSuggestion(me(req), req.params.id)));
router.post('/profile-changes/:id/accept', signedIn, myProfileReviewWriteLimiter, changeId, validate(suggestionSchema), answer(async (req) => {
  const { seen, value } = req.body as z.infer<typeof suggestionSchema>;
  const field = await review.suggestionField(me(req), req.params.id);
  await review.acceptSuggestion(me(req), req.params.id, seen, ownWords(field, value));
}));

export default router;
