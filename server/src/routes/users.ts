// ─── User Routes ─────────────────────────────────────────────────────────────
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { authenticate } from '../middleware/auth';
import { PATH_REFUSALS, uuidInPath } from '../middleware/path-ids';
import { recordAudit } from '../middleware/audit';
import { requireRole } from '../middleware/rbac';
import { guardAccountChange } from '../middleware/role-guard';
import { requireReauthForAdminRoleChange } from '../middleware/reauth';
import * as identityService from '../services/identity/identity.service';
import { readStatusChanges } from '../services/identity/account-status-change';
import { searchConnectedUsers } from '../services/invite/connected-users';
import { toPublicMember } from '../services/user/public-card';
import { searchMembers } from '../services/user/user-search.service';
import * as blockService from '../services/block/block.service';
import { endCallsOnBlock } from '../services/dm/meeting-call.service';
import logger from '../config/logger';
import { listUserEntities } from '../services/entity/entity.service';
import { SIGNUP_SOURCES } from '@rsn/shared';
import { recordSignupSource } from '../services/stats/stats-records';
import { cityVisibilityChanged } from '../services/people/city.service';
import { getAvatarBlob } from '../services/onboarding/avatar.service';
import { emailClickLimiter, entityReadLimiter } from '../middleware/rateLimit';
import {
  accountAudience,
  fanoutAccountAudience,
  fanoutAccountStatusChange,
  fanoutAdminEntities,
  fanoutCommunitiesOf,
  fanoutPodEntities,
  fanoutProfileChange,
  fanoutUserBlocks,
  fanoutUserEntity,
} from '../realtime/fanout';
import { NotFoundError, ValidationError } from '../middleware/errors';
import { query } from '../db';
import {
  ApiResponse, UserRole, canonicalTimeZone, hasRoleAtLeast, LINKEDIN_PROFILE_HELP, linkedinProfileUrl, MEET_NOTE_MAX,
  MEETING_FORMATS, PROFILE_LINE_MAX, PROFILE_LINK_HELP, PROFILE_LINK_MAX, parseProfileUrl, type MeetingFormat, type ProfileLinkKind,
} from '@rsn/shared';
import * as bannerService from '../services/user/banner.service';
import { getPictureSource, savePicture } from '../services/user/picture.service';
import { pictureBodySchema, type PictureBody } from './picture-body';
import { avatarWriteLimiter, bannerReadLimiter, bannerWriteLimiter, pictureSourceLimiter } from '../middleware/rateLimit';

const router = Router();

// ─── Validation Schemas ─────────────────────────────────────────────────────

// A link beside LinkedIn (10 Nov 2026): what is typed is checked and stored in the form shared/src/profile/links.ts
// makes (https, the platform's own host); blank clears it; anything else is refused with a sentence for the field.
const profileLink = (kind: ProfileLinkKind) => z.string().max(PROFILE_LINK_MAX).nullable().optional().transform((value, ctx) => {
  if (value === undefined) return undefined;
  const result = parseProfileUrl(kind, value);
  if (!result.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: PROFILE_LINK_HELP[kind] });
    return z.NEVER;
  }
  return result.url;
});

// LinkedIn (Shirley pilot S6, RSN 13): saved in the one form REASON stores, https://www.linkedin.com/in/<name>, whatever
// form was typed (http, no protocol, a share query, a country site), so the profile always links it the same way. A
// blank box (or null) clears it as before; anything that is not a LinkedIn profile address is refused in the sentence
// the form shows under the field.
const linkedinProfileField = z.string().max(500).nullable().optional().transform((value, ctx) => {
  if (value === undefined || value === null || !value.trim()) return value;
  const url = linkedinProfileUrl(value);
  if (!url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: LINKEDIN_PROFILE_HELP });
    return z.NEVER;
  }
  return url;
});

// Part 3 Task 1: a member's zone is a real IANA zone, as onboarding already holds it (a new event takes its host's zone,
// and a 1:1 meeting is written in each person's). Spelled as the runtime spells it; blank clears it; anything else is
// refused in a sentence. The profile form used to take any text here.
export const MEMBER_ZONE_REFUSAL = 'Choose a time zone from the list.';
const memberZone = z.string().max(50).nullable().optional().transform((value, ctx) => {
  if (value === undefined || value === null) return value;
  if (!value.trim()) return null;
  const canonical = canonicalTimeZone(value);
  if (!canonical) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: MEMBER_ZONE_REFUSAL });
    return z.NEVER;
  }
  return canonical;
});

/** The zone refusal's sentence is the 400's message too (production's form shows a refusal's message). */
function refuseUnknownMemberZone(req: Request, _res: Response, next: NextFunction): void {
  const zone: unknown = req.body?.timezone;
  if (zone === undefined || zone === null || (typeof zone === 'string' && (!zone.trim() || canonicalTimeZone(zone)))) {
    next();
    return;
  }
  next(new ValidationError(MEMBER_ZONE_REFUSAL, { timezone: [MEMBER_ZONE_REFUSAL] }));
}

// The member's standard meeting request (Stefan, 21 Nov 2026): the note their requests start with, counted as the Meet
// sheet and the request route count it (trimmed, at most MEET_NOTE_MAX characters), and the format they propose. A
// blank note (or null) clears it, so the sheet goes back to REASON's own note. {first} is kept as typed: the sheet turns
// it into the person's first name. The words are the sentences the form shows under each field.
export const MEET_NOTE_DEFAULT_TOO_LONG = `Keep the message to ${MEET_NOTE_MAX} characters or fewer.`;
export const MEET_FORMAT_DEFAULT_REFUSAL = 'Choose one of the offered formats.';
const MEET_FORMAT_KEYS = MEETING_FORMATS.map((f) => f.key) as [MeetingFormat, ...MeetingFormat[]];
// The first cap only bounds the work on a runaway body (spaces round the note are trimmed before it is counted).
const meetNoteDefault = z.string({ invalid_type_error: 'Write the message as text.' }).max(MEET_NOTE_MAX * 4, MEET_NOTE_DEFAULT_TOO_LONG).nullable().optional()
  .transform((value) => (value === undefined || value === null ? value : value.trim() || null))
  .refine((value) => !value || !value.includes(String.fromCharCode(0)), 'The message cannot hold that character.')
  .refine((value) => !value || value.length <= MEET_NOTE_MAX, MEET_NOTE_DEFAULT_TOO_LONG);
const meetFormatDefault = z.enum(MEET_FORMAT_KEYS, { message: MEET_FORMAT_DEFAULT_REFUSAL }).nullable().optional();

// The line under the name (30 Dec 2026): one line of text, its spaces tidied; an emptied one goes back to following the
// sign-up answer. The first cap only bounds the work on a runaway body.
const PROFILE_LINE_TOO_LONG = `Keep the line under your name to ${PROFILE_LINE_MAX} characters or fewer.`;
const profileLineField = z.string({ invalid_type_error: 'Write the line as text.' }).max(PROFILE_LINE_MAX * 4, PROFILE_LINE_TOO_LONG).nullable().optional()
  .refine((value) => !value || !value.includes(String.fromCharCode(0)), 'The line cannot hold that character.')
  .transform((value) => (value === undefined || value === null ? value : value.replace(/\s+/g, ' ').trim() || null))
  .refine((value) => !value || value.length <= PROFILE_LINE_MAX, PROFILE_LINE_TOO_LONG);

const updateUserSchema = z.object({
  displayName: z.string().max(100).optional(),
  firstName: z.string().max(100).optional(),
  lastName: z.string().max(100).optional(),
  avatarUrl: z.string().max(2_000_000).nullable().optional(),
  bio: z.string().max(2000).nullable().optional(),
  company: z.string().max(200).nullable().optional(),
  jobTitle: z.string().max(200).nullable().optional(),
  profileLine: profileLineField,
  industry: z.string().max(100).nullable().optional(),
  location: z.string().max(200).nullable().optional(),
  linkedinUrl: linkedinProfileField,
  websiteUrl: profileLink('website'),
  instagramUrl: profileLink('instagram'),
  xUrl: profileLink('x'),
  facebookUrl: profileLink('facebook'),
  interests: z.array(z.string().max(50)).max(20).optional(),
  reasonsToConnect: z.array(z.string().max(100)).max(10).optional(),
  languages: z.array(z.string().max(30)).max(10).optional(),
  timezone: memberZone,
  phone: z.string().max(30).nullable().optional(),
  professionalRole: z.array(z.string().max(50)).max(10).optional(),
  currentState: z.string().max(50).nullable().optional(),
  careerStage: z.string().max(50).nullable().optional(),
  goals: z.array(z.string().max(100)).max(10).optional(),
  meetingPreferences: z.array(z.string().max(100)).max(10).optional(),
  matchingNotes: z.string().max(1000).nullable().optional(),
  expertiseText: z.string().max(5000).nullable().optional(),
  whatICareAbout: z.string().max(2000).nullable().optional(),
  whatICanHelpWith: z.string().max(2000).nullable().optional(),
  whoIWantToMeet: z.string().max(2000).nullable().optional(),
  whyIWantToMeet: z.string().max(2000).nullable().optional(),
  myIntent: z.string().max(2000).nullable().optional(),
  notifyEmail: z.boolean().optional(),
  notifyEventReminders: z.boolean().optional(),
  notifyMatches: z.boolean().optional(),
  profileVisible: z.boolean().optional(),
  inviteOptOutPublicEvents: z.boolean().optional(),
  showCommunities: z.boolean().optional(),
  meetNoteDefault,
  meetFormatDefault,
});

// The member banner (21 Oct 2026) and photo (30 Oct review, T3a): `{ image?, crop? }` (picture-body.ts, shared with an
// entity's logo and banner since T15). The banner's old body, { image }, is still this.
const memberPictureBody = (name: 'banner' | 'photo') =>
  pictureBodySchema({ choose: `Choose a picture for your ${name}.`, tooBig: `Your ${name} must be 3 MB or smaller.` });
const bannerBodySchema = memberPictureBody('banner');
const avatarBodySchema = memberPictureBody('photo');
const memberIdParams = z.object({ id: z.string().uuid('Not a member id') });
// The member a route names (26 Oct 2026): a malformed id is a 400 in a member's words, not a Postgres 500, and an id
// in capitals is lower-cased, so the services' string compares and the tags they send match.
const memberIdInPath = uuidInPath('id', PATH_REFUSALS.member);

const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  role: z.enum(['member', 'host', 'admin', 'super_admin', 'free', 'pro', 'founding_member']).optional(),
  status: z.enum(['active', 'suspended', 'banned', 'deactivated']).optional(),
  search: z.string().max(100).optional(),
});

// ─── GET /users/me ──────────────────────────────────────────────────────────

router.get(
  '/me',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await identityService.getUserById(req.user!.userId);

      const response: ApiResponse = { success: true, data: user };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── PUT /users/me ──────────────────────────────────────────────────────────

// Production's form sends a new photo here as a data URL, and since 30 Oct (T3a) each one is opened and cut on the
// server, so it counts against the same limit as the pencil's (10 a minute per member). A save without one is not held.
const photoInBodyLimit = (req: Request, res: Response, next: NextFunction) => {
  const avatarUrl: unknown = req.body?.avatarUrl;
  if (typeof avatarUrl === 'string' && avatarUrl.startsWith('data:')) return avatarWriteLimiter(req, res, next);
  return next();
};

// Where a new member came from, told once by the browser that brought them (28 Dec 2026).
router.post(
  '/me/came-from',
  authenticate,
  emailClickLimiter,
  validate(z.object({ source: z.enum(SIGNUP_SOURCES) })),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await recordSignupSource(req.user!.userId, req.body.source);
      res.json({ success: true, data: { noted: true } } satisfies ApiResponse);
    } catch (err) {
      next(err);
    }
  },
);

router.put(
  '/me',
  authenticate,
  photoInBodyLimit,
  refuseUnknownMemberZone,
  validate(updateUserSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await identityService.updateUser(req.user!.userId, req.body);

      // Phase May-19 realtime — fan out to every pod the user is an
      // active member of so the pod member list everywhere sees the
      // new display name / avatar / bio without a refresh. Bounded by
      // pod count (typically <10 per user), cheap.
      try {
        const podsResult = await query<{ pod_id: string }>(
          `SELECT pod_id FROM pod_members WHERE user_id = $1 AND status = 'active'`,
          [req.user!.userId],
        );
        for (const row of podsResult.rows) {
          fanoutPodEntities(row.pod_id).catch(() => {});
        }
      } catch { /* non-fatal */ }
      // Also ping the user's own room so other tabs / devices update
      // their profile-settings surfaces.
      fanoutUserEntity(req.user!.userId).catch(() => {});
      // Shirley pilot S3: either switch changes what their profile's Communities section lists, for the people who share
      // a space with them.
      if ('showCommunities' in req.body || 'profileVisible' in req.body) void fanoutCommunitiesOf(req.user!.userId);
      // "Your city" lists only members shown in search: the others there gain or lose them at once (16 Dec 2026).
      if ('profileVisible' in req.body) void cityVisibilityChanged(req.user!.userId);
      // Where they are based and their time zone are on the admin inspector's
      // onboarding card, and their name on the admin user list.
      fanoutAdminEntities('users').catch(() => {});

      const response: ApiResponse = { success: true, data: user };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── PUT / DELETE /users/me/banner (21 Oct 2026) ────────────────────────────
// The member's own banner, changed from their profile. It is shown only on profile pages, so the one screen
// to tell is the member's own (their profile, in other tabs and on other devices). Other members see the new
// banner the next time they open the profile: its address changes with every change.

router.put(
  '/me/banner',
  authenticate,
  bannerWriteLimiter,
  validate(bannerBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { image, crop }: PictureBody = req.body;
      const { url } = await savePicture('banner', req.user!.userId, { image, crop });
      fanoutUserEntity(req.user!.userId).catch(() => {});
      res.json({ success: true, data: { bannerUrl: url } } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/me/banner',
  authenticate,
  bannerWriteLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await bannerService.removeBanner(req.user!.userId);
      fanoutUserEntity(req.user!.userId).catch(() => {});
      res.json({ success: true, data: { bannerUrl: null } } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// ─── PUT /users/me/avatar, GET /users/me/{avatar,banner}/source (30 Oct review, T3a) ─────────────────────────
// The photo placed with the pencil: a new picture with where it was placed, or only a new crop for the kept one. It
// is the photo every list shows, so it tells the same screens a profile save does. The source is what the editor
// opens on, and only ever the member's own.

router.put(
  '/me/avatar',
  authenticate,
  avatarWriteLimiter,
  validate(avatarBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { image, crop }: PictureBody = req.body;
      const { url } = await savePicture('avatar', req.user!.userId, { image, crop });
      fanoutProfileChange(req.user!.userId).catch(() => {});
      res.json({ success: true, data: { avatarUrl: url } } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

for (const kind of ['avatar', 'banner'] as const) {
  router.get(
    `/me/${kind}/source`,
    authenticate,
    pictureSourceLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const data = await getPictureSource(kind, req.user!.userId);
        res.json({ success: true, data } as ApiResponse);
      } catch (err) {
        next(err);
      }
    }
  );
}

// ─── GET /users/connected ───────────────────────────────────────────────────
// Returns users the requester has previously interacted with (shared at least one
// row in encounter_history). This is the search endpoint used by pod/session invite
// modals — inviters can only invite people they've actually met at past events.

router.get(
  '/connected',
  authenticate,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = (req.query.q as string || '').trim();
      const limit = Math.min(parseInt(String(req.query.limit || '20'), 10) || 20, 50);
      if (q.length < 1) {
        res.json({ success: true, data: [] });
        return;
      }
      // Bug 21 (April 19) — admins/super_admins bypass the encounter-history
      // filter. They can see ALL platform users in the search (same logic
      // as /users/search), since admins are explicitly trusted to invite
      // anyone. Regular users still see only their connected (previously-
      // met) users. Single endpoint keeps the client simple.
      // 26 Oct 2026 (fix round 2): an admin can invite anyone, but not someone blocked either way with them, as for
      // a member's own search; and only active accounts.
      if (hasRoleAtLeast(req.user!.role, UserRole.ADMIN)) {
        const result = await identityService.getUsers({
          search: q,
          pageSize: limit,
          status: 'active',
          notBlockedWith: req.user!.userId,
        });
        const data = result.users.map(u => ({
          id: u.id,
          displayName: u.displayName,
          email: u.email,
          company: u.company,
          jobTitle: u.jobTitle,
          industry: u.industry,
          avatarUrl: u.avatarUrl,
        }));
        res.json({ success: true, data } as ApiResponse);
        return;
      }
      const rows = await searchConnectedUsers(req.user!.userId, q, limit);
      // Map snake_case DB fields to camelCase for client consistency with
      // /users/search. No email for normal members (9 Sep 2026): invites
      // from this list are sent by user id, not by address.
      const data = rows.map(u => ({
        id: u.id,
        displayName: u.display_name,
        company: u.company,
        jobTitle: u.job_title,
        industry: u.industry,
        avatarUrl: u.avatar_url,
      }));
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/find — find anyone on the platform by name, title or company ─
// 13 Aug 2026 (C1). Distinct from /connected, which only searches people you
// have already met, and from /search below, which is admin moderation and
// returns emails. This one is for members and returns a thin card only.
router.get(
  '/find',
  authenticate,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = String(req.query.q || '');
      const limit = parseInt(String(req.query.limit || '20'), 10) || 20;
      const data = await searchMembers(req.user!.userId, q, limit);
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/search (admin only — moderation use) ────────────────────────
// Non-admin invite flows must use /users/connected instead. Global user search
// is reserved for admin moderation/lookup so regular users cannot enumerate
// or invite strangers from the platform roster.

router.get(
  '/search',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = (req.query.q as string || '').trim();
      const industry = (req.query.industry as string || '').trim();
      if (q.length < 1 && !industry) {
        res.json({ success: true, data: [] });
        return;
      }
      const result = await identityService.getUsers({
        search: q || undefined,
        industry: industry || undefined,
        pageSize: 20,
        status: 'active',
      });
      // Return only public profile fields
      const data = result.users.map(u => ({
        id: u.id,
        displayName: u.displayName,
        email: u.email,
        company: u.company,
        jobTitle: u.jobTitle,
        industry: u.industry,
        avatarUrl: u.avatarUrl,
      }));
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// GET /users/blocked — list users I have blocked (for the Settings UI).
// Note: this must come BEFORE /:id routes to avoid being shadowed (it sat below GET /:id, which read
// "blocked" as a member id, until 26 Oct 2026).
router.get(
  '/blocked',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const blocked = await blockService.listBlocked(req.user!.userId);
      const response: ApiResponse = { success: true, data: blocked };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/:id ─────────────────────────────────────────────────────────

router.get(
  '/:id',
  authenticate,
  memberIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Shirley pilot S6: a block in either direction closes the profile, to admins as much as to members (blocks always
      // win; the admin inspector is the moderation view). The answer is the very 404 an unknown id gets, so it tells
      // nobody that a block stands, nor that the account exists.
      const viewerId = req.user!.userId;
      if (viewerId !== req.params.id && await blockService.areBlocked(viewerId, req.params.id)) {
        throw new NotFoundError('User', req.params.id);
      }
      const user = await identityService.getUserById(req.params.id);

      // Two cards (Stefan, 9 Sep 2026): the owner and admins get the full
      // profile; anyone else gets the public card — who they are and what
      // they offer, never why they're here.
      const isOwnerOrAdmin = req.user!.userId === user.id || hasRoleAtLeast(req.user!.role, UserRole.ADMIN);
      // T2 (1 Nov 2026): a removed, suspended or banned account's card no longer opens for other members (the person
      // brief already answered so); admins still see it.
      if (!isOwnerOrAdmin && user.status !== 'active') {
        throw new NotFoundError('User', undefined, 'This person is no longer a member of REASON.');
      }
      const data = isOwnerOrAdmin ? user : toPublicMember(user);

      const response: ApiResponse = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users (admin only) ────────────────────────────────────────────────

router.get(
  '/',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(listUsersQuerySchema, 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, pageSize, role, status, search } = req.query as Record<string, string>;
      const result = await identityService.getUsers({
        page: page ? parseInt(page) : undefined,
        pageSize: pageSize ? parseInt(pageSize) : undefined,
        role: role as UserRole | undefined,
        status: status as 'active' | 'suspended' | 'banned' | 'deactivated' | undefined,
        search,
        withStatusCounts: true,
      });
      const changes = await readStatusChanges(result.users.filter((u) => u.status !== 'active').map((u) => u.id));

      const pg = parseInt(page || '1');
      const ps = parseInt(pageSize || '20');
      const totalPages = Math.ceil(result.total / ps);

      // T2 (1 Nov 2026): `statusCounts` (additive) is how many accounts each status tab holds for the same search and
      // role, whichever tab is asked for.
      const response: ApiResponse = {
        success: true,
        // Who removed, suspended or banned each account, for the tabs that list them (28 Dec 2026).
        data: result.users.map((u) => (u.status === 'active' ? u : { ...u, statusChange: changes.get(u.id) ?? null })),
        meta: {
          page: pg,
          pageSize: ps,
          totalCount: result.total,
          totalPages,
          hasNext: pg < totalPages,
          hasPrev: pg > 1,
          statusCounts: result.statusCounts,
        },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── PUT /users/:id/role (admin only) ───────────────────────────────────────

// The role is checked first; then who may make the change (only a super admin grants or removes admin or super_admin,
// or changes a super admin: middleware/role-guard.ts); then, for an admin role, a fresh proof from an emailed code
// (`reauthToken` in the body, scope admin_role). Every change is on record with the role before and after.
const roleInBody = (req: Request, res: Response, next: NextFunction) => {
  const { role } = req.body ?? {};
  if (!role || !Object.values(UserRole).includes(role)) {
    res.status(400).json({ success: false, error: { message: 'Invalid role' } });
    return;
  }
  next();
};

router.put(
  '/:id/role',
  authenticate,
  requireRole(UserRole.ADMIN),
  roleInBody,
  guardAccountChange({ targets: (req) => [req.params.id], newRole: (req) => req.body.role }),
  requireReauthForAdminRoleChange,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role } = req.body;
      const from = (res.locals.targetRoles as Map<string, string>).get(req.params.id.toLowerCase()) ?? null;
      const user = await identityService.updateUserRole(req.params.id, role);
      await recordAudit({
        actorId: req.user!.userId, action: 'user.role_changed', entityType: 'user', entityId: req.params.id,
        details: { from, to: role }, ipAddress: req.ip,
      });
      // Phase May-19 realtime — admin-users list refresh + per-user
      // entity tag so the target's user-scoped queries refetch.
      fanoutAdminEntities('users').catch(() => {});
      fanoutUserEntity(req.params.id).catch(() => {});
      const response: ApiResponse = { success: true, data: user };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── PUT /users/:id/status (admin only) ─────────────────────────────────────

router.put(
  '/:id/status',
  authenticate,
  requireRole(UserRole.ADMIN),
  // Only a super admin suspends, bans, removes or reactivates a super admin (middleware/role-guard.ts).
  guardAccountChange({ targets: (req) => [req.params.id] }),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { status } = req.body;
      if (!status || !['active', 'suspended', 'banned', 'deactivated'].includes(status)) {
        return res.status(400).json({ success: false, error: { message: 'Invalid status' } });
      }

      const user = await identityService.updateUserStatus(req.params.id, status);
      // Who closed or suspended an account is on record (23 Sep 2026: nobody could tell).
      await recordAudit({ actorId: req.user!.userId, action: 'user.status_changed', entityType: 'user', entityId: req.params.id, details: { status }, ipAddress: req.ip });
      // Phase May-19 realtime — admin-users list refresh + per-user
      // entity tag so a suspended/banned user's UI reacts immediately
      // (the auth-cache invalidation happens server-side already).
      fanoutAdminEntities('users').catch(() => {});
      fanoutUserEntity(req.params.id).catch(() => {});
      // T2 (1 Nov 2026): and everyone who could be looking at them, so they leave (or come back to) open lists live.
      fanoutAccountStatusChange(req.params.id).catch(() => {});
      const response: ApiResponse = { success: true, data: user };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── DELETE /users/:id (super_admin only) ───────────────────────────────────

router.delete(
  '/:id',
  authenticate,
  requireRole(UserRole.SUPER_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Phase May-19 realtime — admin-users list refresh + per-user
      // entity tag BEFORE the delete so the affected user's own session
      // sees the change even if it later disconnects.
      fanoutAdminEntities('users').catch(() => {});
      fanoutUserEntity(req.params.id).catch(() => {});
      // T2: the people around them, read before the delete leaves their pods and events.
      const around = await accountAudience(req.params.id).catch(() => null);
      await identityService.deleteUser(req.params.id);
      await recordAudit({ actorId: req.user!.userId, action: 'user.deleted', entityType: 'user', entityId: req.params.id, ipAddress: req.ip });
      if (around) fanoutAccountAudience(around, req.params.id).catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'User deleted' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── Block Routes (Phase B of chat-fix-and-dm-system, 1 May 2026) ────────────
//
// User-to-user blocking. The block table is shared between the upcoming DM
// system and the matching engine — blocked pairs are excluded from matching
// via a hard constraint and DMs are rejected if either side has blocked the
// other. See server/src/services/block/block.service.ts.

const blockBodySchema = z.object({
  reason: z.string().max(500).optional(),
});

// POST /users/:id/block — block another user. The id is checked and lower-cased first (26 Oct 2026), so the tags
// fanoutUserBlocks sends (user:<id>:blocks) are the ones the screens listen for.
router.post(
  '/:id/block',
  authenticate,
  memberIdInPath,
  validate(blockBodySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await blockService.block(
        req.user!.userId,
        req.params.id,
        req.body.reason,
      );
      // Phase May-19 realtime — fan out to BOTH parties so the
      // blocker's other tabs flip the Block button label and the
      // blocked user's profile-page Message button disappears.
      fanoutUserBlocks(req.user!.userId, req.params.id).catch(() => {});
      // 11 Nov 2026 (item 16): a call ringing between them is withdrawn, the pair moves to a new call room and the old
      // one is closed for both, so a block in the middle of a call ends it for both and an old token reaches nobody.
      // Best-effort: the block is saved already.
      endCallsOnBlock(req.user!.userId, req.params.id).catch((err) => logger.warn({ err }, 'ending calls on block failed (non-fatal)'));
      const response: ApiResponse = { success: true, data: result };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /users/:id/block — unblock (the id checked and lower-cased, as for block)
router.delete(
  '/:id/block',
  authenticate,
  memberIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await blockService.unblock(req.user!.userId, req.params.id);
      // Phase May-19 realtime — same fan-out shape as block: both
      // parties' UIs flip immediately on unblock.
      fanoutUserBlocks(req.user!.userId, req.params.id).catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'User unblocked' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// GET /users/:id/block-status — has the current user blocked this profile?
// Used by the public profile page to render Block vs Unblock button.
router.get(
  '/:id/block-status',
  authenticate,
  memberIdInPath,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const hasBlocked = await blockService.hasBlocked(req.user!.userId, req.params.id);
      const response: ApiResponse = { success: true, data: { hasBlocked } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/:id/entities ────────────────────────────────────────────────
// That person's entities (21 Oct 2026): [{ id, name, kind, role, title }]. Blocked (either way), closed
// and unknown people are a 404 in the same words, as the person brief is. Two segments, so it never
// collides with /:id. Limited like the brief, since it can be aimed at any member by id.

// Postgres reads an upper-case uuid as the same member, but the service compares ids as plain strings.
const memberParams = z.object({ id: z.string().uuid('Not a member id').transform((s) => s.toLowerCase()) });

router.get(
  '/:id/entities',
  authenticate,
  entityReadLimiter,
  validate(memberParams, 'params'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await listUserEntities(req.user!.userId, req.params.id);
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/:id/avatar (public — no auth) ───────────────────────────────
// A7: serves the LinkedIn photo captureAvatar() downloaded, from our own
// storage rather than LinkedIn's expiring CDN URL. Deliberately public
// (no `authenticate`) — avatars render in public profile contexts (search
// results, cards, other members' event rosters) where the viewer may not be
// signed in. This route has its own 2-segment path (`/:id/avatar`), so it
// never collides with the single-segment `/:id` route above regardless of
// declaration order — but it's kept unauthenticated deliberately: don't add
// `authenticate` here without re-checking that public profile surfaces can
// still render this image for logged-out/other-session viewers.
//
// Cache-Control is a flat 24h — the URL is stable per user (userId never
// changes), so a coarse max-age is enough; no ETag/If-None-Match machinery
// (accepted staleness up to 24h rather than building one, per A7 spec).
router.get(
  '/:id/avatar',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const avatar = await getAvatarBlob(req.params.id);
      if (!avatar) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', avatar.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      // Since 30 Oct (T3a) a member's own upload is served here too: a browser must never read the bytes as
      // anything but the picture type they were kept as.
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(avatar.blob);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /users/:id/banner (public — no auth) (21 Oct 2026) ─────────────────
// The banner across the top of a profile, public for the same reason the photo above is: an <img> sends no
// token. The address members are given carries ?v=<when it changed>, so a day-long cache never shows an old
// banner after a new one. 404 with nothing in it when the member has no banner (the page draws the default).
router.get(
  '/:id/banner',
  bannerReadLimiter,
  validate(memberIdParams, 'params'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const banner = await bannerService.getBannerBlob(req.params.id);
      if (!banner) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', banner.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      // Said here, not left to the app-wide helmet: these bytes come from a member, so a browser must never read them
      // as anything but the picture type they were checked as.
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(banner.blob);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
