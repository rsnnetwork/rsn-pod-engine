// ─── The staff People workspace (release 1, 21 Dec 2026) ─────────────────────────────────────────────────────────
//
// Mounted at /api/admin/people. Platform admins only; every route answers the 404 of a route that does not exist until
// STAFF_PROFILES is on.
//   GET    /                                     the list: ?view=&search=&page=  StaffPeopleList
//   GET    /staff                                who can own a follow-up         StaffOption[]
//   POST   /prepared                             { ...PreparedInput, confirmDuplicates? }   409 POSSIBLE_DUPLICATE lists who it may be
//   GET    /prepared/:id                         PreparedProfileDetail
//   PUT    /prepared/:id                         { ...PreparedInput, version, reason?, confirmDuplicates? }
//   POST   /prepared/:id/archive, /restore       { reason? }
//   GET    /members/:id                          StaffMemberDetail
//   PUT    /members/:id/facts                    { changes: [{ field, seen, value }], source, reason }   applied, member told
//   POST   /members/:id/suggestions              { field, value, source, reason }   changes nothing until the member accepts
//   DELETE /members/:id/suggestions/:changeId    take a suggestion back
//   PUT    /members/:id/follow-up                { version, ownerId, nextAction, reviewOn, staffNote }
// Nothing here can change the email a member signs in with, and nothing here sends an email.

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  PERSON_FACT_FIELDS, PERSON_INTENTION_FIELDS, UserRole, cleanPersonValue,
  type ApiResponse, type PersonFactField, type PersonField, type PersonIntentionField,
} from '@rsn/shared';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/rbac';
import { validate } from '../middleware/validate';
import { PATH_REFUSALS, uuidInPath } from '../middleware/path-ids';
import { staffPeopleReadLimiter, staffPeopleWriteLimiter } from '../middleware/rateLimit';
import { staffProfilesOn } from '../middleware/staff-profiles-switch';
import * as members from '../services/staff-people/members.service';
import * as prepared from '../services/staff-people/prepared.service';

const router = Router();
router.use(staffProfilesOn, authenticate, requireRole(UserRole.ADMIN));

const CHECK_INPUT = 'Check the fields marked below.';

/** One person field, cleaned by the shared rule; blank is null. */
const personValue = (field: PersonField, on: 'member' | 'prepared') => z.string().max(5000).nullable().optional().transform((raw, ctx) => {
  const result = cleanPersonValue(field, raw, on);
  if (result.ok) return result.value;
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: result.message });
  return z.NEVER;
});
const line = (max: number) => z.string().max(max, `Keep this to ${max} characters.`).nullable().optional()
  .transform((v) => (v ?? '').replace(/\u0000/g, '').trim() || null);
const needed = (max: number, message: string) => z.string({ required_error: message }).max(max, `Keep this to ${max} characters.`)
  .transform((v) => v.replace(/\u0000/g, '').trim()).refine((v) => v.length > 0, message);
const day = z.string().nullable().optional().transform((v) => v || null)
  .refine((v) => v === null || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)), 'Choose a date.');
const staffId = z.string().uuid('Choose someone on the staff.').nullable().optional().transform((v) => v ?? null);
const SOURCE = 'Say where this came from.';
const REASON = 'Say why you are changing it.';

const followUp = { ownerId: staffId, nextAction: line(300), reviewOn: day, staffNote: line(2000) };

const preparedShape = z.object({
  displayName: z.string({ required_error: 'A name is needed.' }).max(5000).transform((v) => v.replace(/\u0000/g, '').replace(/\s+/g, ' ').trim())
    .refine((v) => v.length > 0, 'A name is needed.').refine((v) => v.length <= 100, 'Keep this to 100 characters.'),
  email: z.string().max(255).nullable().optional().transform((v) => (v ?? '').trim().toLowerCase() || null)
    .refine((v) => v === null || z.string().email().safeParse(v).success, 'Enter a valid email address.'),
  linkedinUrl: personValue('linkedinUrl', 'prepared'),
  company: personValue('company', 'prepared'),
  jobTitle: personValue('jobTitle', 'prepared'),
  location: personValue('location', 'prepared'),
  experience: personValue('experience', 'prepared'),
  meet: personValue('meet', 'prepared'),
  offer: personValue('offer', 'prepared'),
  conditions: personValue('conditions', 'prepared'),
  source: needed(300, SOURCE),
  ...followUp,
  confirmDuplicates: z.boolean().optional(),
});
const createSchema = preparedShape.strict();
const updateSchema = preparedShape.extend({ version: z.number().int().positive(), reason: line(300) }).strict();
const reasonSchema = z.object({ reason: line(300) }).strict();

const factsSchema = z.object({
  changes: z.array(z.object({
    field: z.enum(PERSON_FACT_FIELDS as [PersonFactField, ...PersonFactField[]]),
    seen: z.string().max(5000).nullable(),
    value: z.string().max(5000).nullable(),
  }).strict()).min(1, 'Change something first.').max(PERSON_FACT_FIELDS.length),
  source: needed(300, SOURCE),
  reason: needed(300, REASON),
}).strict().superRefine((body, ctx) => {
  const seen = new Set<string>();
  body.changes.forEach((c) => {
    const result = cleanPersonValue(c.field, c.value, 'member');
    if (!result.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [c.field], message: result.message });
    if (seen.has(c.field)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [c.field], message: 'Send each field once.' });
    seen.add(c.field);
  });
}).transform((body) => ({
  ...body,
  changes: body.changes.map((c) => {
    const result = cleanPersonValue(c.field, c.value, 'member');
    return { ...c, value: result.ok ? result.value : null };
  }),
}));

const suggestSchema = z.object({
  field: z.enum(PERSON_INTENTION_FIELDS as [PersonIntentionField, ...PersonIntentionField[]]),
  value: z.string().max(5000),
  source: needed(300, SOURCE),
  reason: needed(300, 'Say why you suggest it.'),
}).strict().superRefine((body, ctx) => {
  const result = cleanPersonValue(body.field, body.value, 'member');
  if (!result.ok || !result.value) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['value'], message: result.ok ? 'Write the suggestion.' : result.message });
}).transform((body) => {
  const result = cleanPersonValue(body.field, body.value, 'member');
  return { ...body, value: (result.ok && result.value) || '' };
});

const careSchema = z.object({ version: z.number().int().min(0), ...followUp }).strict();
const listSchema = z.object({
  view: z.enum(members.PEOPLE_VIEWS as [string, ...string[]]).default('all'),
  search: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const preparedId = uuidInPath('id', PATH_REFUSALS.preparedProfile);
const memberId = uuidInPath('id', PATH_REFUSALS.member);
const changeId = uuidInPath('changeId', 'They have already answered this, or it was taken back.');

/** Run it, answer `{ success, data }`, hand any refusal to the error handler. */
const answer = (work: (req: Request) => Promise<unknown>, status = 200) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const response: ApiResponse = { success: true, data: await work(req) };
    res.status(status).json(response);
  } catch (err) {
    next(err);
  }
};
const me = (req: Request) => req.user!.userId;

router.get('/', staffPeopleReadLimiter, validate(listSchema, 'query'), answer((req) => {
  const q = req.query as unknown as { view: Parameters<typeof members.listPeople>[1]['view']; search?: string; page: number };
  return members.listPeople(me(req), q);
}));
router.get('/staff', staffPeopleReadLimiter, answer(() => members.listStaff()));

router.post('/prepared', staffPeopleWriteLimiter, validate(createSchema, 'body', CHECK_INPUT), answer((req) => {
  const { confirmDuplicates, ...input } = req.body as z.infer<typeof createSchema>;
  return prepared.createPrepared(me(req), input, confirmDuplicates === true);
}, 201));
router.get('/prepared/:id', staffPeopleReadLimiter, preparedId, answer((req) => prepared.getPreparedDetail(req.params.id)));
router.put('/prepared/:id', staffPeopleWriteLimiter, preparedId, validate(updateSchema, 'body', CHECK_INPUT), answer((req) => {
  const { confirmDuplicates, version, reason, ...input } = req.body as z.infer<typeof updateSchema>;
  return prepared.updatePrepared(me(req), req.params.id, version, input, reason, confirmDuplicates === true);
}));
router.post('/prepared/:id/archive', staffPeopleWriteLimiter, preparedId, validate(reasonSchema), answer((req) =>
  prepared.setPreparedArchived(me(req), req.params.id, true, req.body.reason)));
router.post('/prepared/:id/restore', staffPeopleWriteLimiter, preparedId, validate(reasonSchema), answer((req) =>
  prepared.setPreparedArchived(me(req), req.params.id, false, req.body.reason)));

router.get('/members/:id', staffPeopleReadLimiter, memberId, answer((req) => members.getMemberDetail(req.params.id)));
router.put('/members/:id/facts', staffPeopleWriteLimiter, memberId, validate(factsSchema, 'body', CHECK_INPUT), answer((req) => {
  const body = req.body as z.infer<typeof factsSchema>;
  return members.correctFacts(me(req), req.params.id, body.changes, body.source, body.reason);
}));
router.post('/members/:id/suggestions', staffPeopleWriteLimiter, memberId, validate(suggestSchema, 'body', CHECK_INPUT), answer((req) => {
  const body = req.body as z.infer<typeof suggestSchema>;
  return members.suggest(me(req), req.params.id, body.field, body.value, body.source, body.reason);
}, 201));
router.delete('/members/:id/suggestions/:changeId', staffPeopleWriteLimiter, memberId, changeId, answer((req) =>
  members.withdrawSuggestion(me(req), req.params.id, req.params.changeId)));
router.put('/members/:id/follow-up', staffPeopleWriteLimiter, memberId, validate(careSchema, 'body', CHECK_INPUT), answer((req) => {
  const { version, ...input } = req.body as z.infer<typeof careSchema>;
  return members.saveCare(me(req), req.params.id, version, input);
}));

export default router;
