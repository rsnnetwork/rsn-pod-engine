// ─── Admin Routes ────────────────────────────────────────────────────────────
import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { authenticate, invalidateUserStatusCache } from '../middleware/auth';
import { recordAudit } from '../middleware/audit';
import { adminOnboardingExportLimiter, clientIp, profileBadgeLimiter } from '../middleware/rateLimit';
import { csvRow } from '../lib/csv';
import type { CsvValue } from '../lib/csv';
import { ONBOARDING_CSV_COLUMNS, onboardingReportRows } from '../services/onboarding/onboarding-report';
import { requireRole } from '../middleware/rbac';
import { accountChangeRefusal, guardAccountChange, readTargetRoles } from '../middleware/role-guard';
import { requireReauthForAdminRoleChange } from '../middleware/reauth';
import { query } from '../db';
import { ApiResponse, ErrorCodes, PROFILE_BADGES, STATS_PERIODS, UserRole, type PlatformStats } from '@rsn/shared';
import { readPlatformStats } from '../services/stats/platform-stats.service';
import { PROFILE_BADGE_BULK_MAX, setProfileBadge } from '../services/user/profile-badge.service';
import { ConflictError, NotFoundError } from '../middleware/errors';
import * as joinRequestService from '../services/join-request/join-request.service';
import * as reportService from '../services/report/report.service';
import { fanoutAccountStatusChange, fanoutAdminEntities, fanoutUserEntity } from '../realtime/fanout';
import { eventsHeldByActiveAccounts, moveWaitlistsOn } from '../services/session/event-waitlist.service';

const router = Router();

// ─── GET /admin/stats ────────────────────────────────────────────────────────

router.get(
  '/stats',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      // Run all counts in parallel
      const [
        usersResult,
        activeUsersResult,
        podsResult,
        activePodsResult,
        eventsResult,
        completedEventsResult,
        matchesResult,
        avgRatingResult,
        growthResult,
      ] = await Promise.all([
        query<{ count: string }>(`SELECT COUNT(*) as count FROM users`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM users WHERE last_active_at > NOW() - INTERVAL '7 days'`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM pods`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM pods WHERE status = 'active'`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM sessions`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM sessions WHERE status = 'completed'`),
        query<{ count: string }>(`SELECT COUNT(*) as count FROM matches`),
        query<{ avg: string | null }>(`SELECT ROUND(AVG(quality_score), 1) as avg FROM ratings WHERE quality_score IS NOT NULL AND NOT excluded_from_quality_stats`),
        query<{ date: string; count: string }>(
          `SELECT TO_CHAR(created_at::date, 'YYYY-MM-DD') as date, COUNT(*) as count
           FROM users
           WHERE created_at > NOW() - INTERVAL '30 days'
           GROUP BY created_at::date
           ORDER BY date`
        ),
      ]);

      const stats = {
        totalUsers: parseInt(usersResult.rows[0].count, 10),
        activeUsers7d: parseInt(activeUsersResult.rows[0].count, 10),
        totalPods: parseInt(podsResult.rows[0].count, 10),
        activePods: parseInt(activePodsResult.rows[0].count, 10),
        totalEvents: parseInt(eventsResult.rows[0].count, 10),
        completedEvents: parseInt(completedEventsResult.rows[0].count, 10),
        totalMatches: parseInt(matchesResult.rows[0].count, 10),
        avgRating: avgRatingResult.rows[0].avg ? parseFloat(avgRatingResult.rows[0].avg) : null,
        userGrowth: growthResult.rows.map(r => ({ date: r.date, count: parseInt(r.count, 10) })),
      };

      const response: ApiResponse = { success: true, data: stats };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ─── GET /admin/users/:id/entitlements ───────────────────────────────────────

router.get(
  '/users/:id/entitlements',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, user_id AS "userId",
                max_pods_owned AS "maxPodsOwned", max_sessions_per_month AS "maxSessionsPerMonth",
                max_invites_per_day AS "maxInvitesPerDay", can_host_sessions AS "canHostSessions",
                can_create_pods AS "canCreatePods", access_level AS "accessLevel", overrides
         FROM user_entitlements WHERE user_id = $1`,
        [req.params.id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: { message: 'No entitlements found for user' } });
      }
      const response: ApiResponse = { success: true, data: result.rows[0] };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── PUT /admin/users/:id/entitlements ───────────────────────────────────────

const updateEntitlementsSchema = z.object({
  maxPodsOwned: z.number().int().min(0).max(100).optional(),
  maxSessionsPerMonth: z.number().int().min(0).max(500).optional(),
  maxInvitesPerDay: z.number().int().min(0).max(1000).optional(),
  canHostSessions: z.boolean().optional(),
  canCreatePods: z.boolean().optional(),
  accessLevel: z.string().max(50).optional(),
});

router.put(
  '/users/:id/entitlements',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(updateEntitlementsSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const fieldMap: Record<string, string> = {
        maxPodsOwned: 'max_pods_owned',
        maxSessionsPerMonth: 'max_sessions_per_month',
        maxInvitesPerDay: 'max_invites_per_day',
        canHostSessions: 'can_host_sessions',
        canCreatePods: 'can_create_pods',
        accessLevel: 'access_level',
      };

      const setClauses: string[] = [];
      const values: unknown[] = [];
      let idx = 1;

      for (const [key, col] of Object.entries(fieldMap)) {
        if (key in req.body) {
          setClauses.push(`${col} = $${idx}`);
          values.push(req.body[key]);
          idx++;
        }
      }

      if (setClauses.length === 0) {
        return res.json({ success: true, data: {} });
      }

      setClauses.push(`updated_at = NOW()`);
      values.push(req.params.id);

      await query(
        `UPDATE user_entitlements SET ${setClauses.join(', ')} WHERE user_id = $${idx}`,
        values
      );

      // Return updated entitlements
      const result = await query(
        `SELECT id, user_id AS "userId",
                max_pods_owned AS "maxPodsOwned", max_sessions_per_month AS "maxSessionsPerMonth",
                max_invites_per_day AS "maxInvitesPerDay", can_host_sessions AS "canHostSessions",
                can_create_pods AS "canCreatePods", access_level AS "accessLevel", overrides
         FROM user_entitlements WHERE user_id = $1`,
        [req.params.id]
      );
      // Phase May-19 realtime — fanout for the admin-users surface plus
      // the affected user's own room so their account-settings page
      // refetches entitlements without a refresh.
      fanoutAdminEntities('users').catch(() => {});
      fanoutUserEntity(req.params.id).catch(() => {});
      const response: ApiResponse = { success: true, data: result.rows[0] };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── POST /admin/users/bulk-action ───────────────────────────────────────────

const bulkUserActionSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(100),
  action: z.enum(['suspend', 'ban', 'activate', 'delete', 'change_role']),
  value: z.string().optional(),
  // The fresh proof a change to or from an admin role needs (middleware/reauth.ts). Kept here: validation drops what
  // the schema does not name.
  reauthToken: z.string().max(4096).optional(),
});

const BULK_ROLES = ['member', 'admin', 'super_admin'];
const bulkRoleInBody = (req: Request, res: Response, next: NextFunction) => {
  if (req.body.action === 'change_role' && (!req.body.value || !BULK_ROLES.includes(req.body.value))) {
    res.status(400).json({ success: false, error: { message: 'Invalid role' } });
    return;
  }
  next();
};

// Who may do what (middleware/role-guard.ts): only a super admin acts on a super admin, or moves anyone to or from admin
// or super_admin; such a role change also needs a fresh admin_role proof. Every role change is on record.
router.post(
  '/users/bulk-action',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(bulkUserActionSchema),
  bulkRoleInBody,
  guardAccountChange({
    targets: (req) => req.body.userIds,
    newRole: (req) => (req.body.action === 'change_role' ? req.body.value : undefined),
  }),
  requireReauthForAdminRoleChange,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userIds, action, value } = req.body;

      if (action === 'change_role') {
        const before = res.locals.targetRoles as Map<string, string>;
        const result = await query<{ id: string }>(
          `UPDATE users SET role = $1, updated_at = NOW() WHERE id = ANY($2::uuid[]) RETURNING id`,
          [value, userIds]
        );
        await Promise.all(result.rows.map(row => recordAudit({
          actorId: req.user!.userId, action: 'user.role_changed', entityType: 'user', entityId: row.id,
          details: { from: before.get(row.id) ?? null, to: value, bulk: true }, ipAddress: req.ip,
        })));
        // Phase May-19 realtime — admin-users list refresh + per-user
        // entity tag so each affected user's role badge updates immediately.
        fanoutAdminEntities('users').catch(() => {});
        for (const row of result.rows) {
          fanoutUserEntity(row.id).catch(() => {});
        }
        const response: ApiResponse = { success: true, data: { affected: result.rowCount } };
        return res.json(response);
      }

      let statusUpdate: string;
      switch (action) {
        case 'suspend': statusUpdate = 'suspended'; break;
        case 'ban': statusUpdate = 'banned'; break;
        case 'activate': statusUpdate = 'active'; break;
        case 'delete': statusUpdate = 'deactivated'; break;
        default: return res.status(400).json({ success: false, error: { message: 'Invalid action' } });
      }

      // Part 3 Task 3, fix round 1 (review I-2): a suspended, banned or closed account holds no place, so the events the
      // active ones held a place in move their waiting list on once the write is done.
      const freedEvents = statusUpdate === 'active' ? [] : await eventsHeldByActiveAccounts(userIds);
      const result = await query<{ id: string }>(
        `UPDATE users SET status = $1, updated_at = NOW() WHERE id = ANY($2::uuid[]) RETURNING id`,
        [statusUpdate, userIds]
      );
      moveWaitlistsOn(freedEvents);

      // Who closed or suspended an account is on record (23 Sep 2026: nobody could tell).
      await Promise.all(result.rows.map(row => recordAudit({
        actorId: req.user!.userId, action: 'user.status_changed', entityType: 'user', entityId: row.id,
        details: { status: statusUpdate, bulk: true }, ipAddress: req.ip,
      })));

      // Invalidate auth cache for every affected user so status change takes
      // effect immediately (no 60s stale window on reactivation/deactivation).
      for (const row of result.rows) {
        invalidateUserStatusCache(row.id);
      }

      // Phase May-19 realtime — admin-users list + per-user entity tag so
      // any currently-suspended/banned user's session-state listeners can
      // react immediately.
      fanoutAdminEntities('users').catch(() => {});
      for (const row of result.rows) {
        fanoutUserEntity(row.id).catch(() => {});
      }
      // T2 (1 Nov 2026): and the people around each account, so open lists drop or regain them live. One account at a
      // time, after the answer (up to 100 accounts would otherwise run their reads at once against the pool).
      void (async () => {
        for (const row of result.rows) await fanoutAccountStatusChange(row.id).catch(() => {});
      })();

      const response: ApiResponse = { success: true, data: { affected: result.rowCount } };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── PUT /admin/users/profile-badge (21 Nov 2026) ────────────────────────────
// Shradha: "once it's done, can we update a premium badge to them?" Gives the badge to every member named (badge null
// takes it away): one row's button, or the selected rows from the bulk bar. Display only (users.profile_badge, never
// is_premium). Each change is on record with what it was before. Then everyone who could be looking at those members is
// told: the member's own screens, every admin's Users list and inspector, and the people around each member (their
// pods' member lists, their events, their connections' People lists and Messages, their group chats and circles).

const profileBadgeSchema = z.object({
  userIds: z.array(z.string().uuid('Not a member id')).min(1, 'Choose at least one member.')
    .max(PROFILE_BADGE_BULK_MAX, `Choose at most ${PROFILE_BADGE_BULK_MAX} members at a time.`),
  badge: z.enum(PROFILE_BADGES, { message: 'Choose one of the offered badges.' }).nullable(),
});

router.put(
  '/users/profile-badge',
  authenticate,
  requireRole(UserRole.ADMIN),
  profileBadgeLimiter,
  validate(profileBadgeSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { userIds, badge } = req.body as z.infer<typeof profileBadgeSchema>;
      const result = await setProfileBadge(req.user!.userId, userIds, badge, req.ip);
      // Not one of them is a member: a 404 in words. Some missing among real members is answered, with them listed.
      if (result.found === 0) {
        throw new NotFoundError('User', undefined, 'We could not find those members.');
      }
      if (result.changed.length > 0) {
        fanoutAdminEntities('users').catch(() => {});
        for (const c of result.changed) fanoutUserEntity(c.userId).catch(() => {});
        // One member at a time, after the answer, as the bulk status change does: up to 100 audiences read at once
        // would crowd the pool.
        void (async () => {
          for (const c of result.changed) await fanoutAccountStatusChange(c.userId).catch(() => {});
        })();
      }
      const response: ApiResponse = {
        success: true,
        data: { badge, changed: result.changed.map((c) => c.userId), missing: result.missing },
      };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ─── POST /admin/join-requests/bulk-action ───────────────────────────────────

const bulkJoinRequestActionSchema = z.object({
  requestIds: z.array(z.string().uuid()).min(1).max(100),
  action: z.enum(['approve', 'decline']),
  notes: z.string().max(500).optional(),
});

router.post(
  '/join-requests/bulk-action',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(bulkJoinRequestActionSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { requestIds, action, notes } = req.body;
      const decision = action === 'approve' ? 'approved' : 'declined';

      // Process each request through the service so emails + notifications are sent
      let affected = 0;
      for (const id of requestIds) {
        try {
          await joinRequestService.reviewJoinRequest(id, decision, req.user!.userId, notes);
          affected++;
        } catch (err: any) {
          // Skip a request that is gone (404) or that someone already reviewed
          // the other way (409); a same-decision repeat returns quietly.
          if (err?.statusCode !== 404 && err?.statusCode !== 409) throw err;
        }
      }

      // Phase May-19 realtime — every admin dashboard viewing the
      // join-requests queue refetches as a batch after a bulk review.
      if (affected > 0) {
        fanoutAdminEntities('join-requests').catch(() => {});
      }

      const response: ApiResponse = { success: true, data: { affected } };
      return res.json(response);
    } catch (err) {
      return next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// VIOLATIONS / MODERATION
// ═══════════════════════════════════════════════════════════════════════════════

// GET /admin/violations
router.get(
  '/violations',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = (req.query.status as string) || 'open';
      // 8 Sep 2026 (Ali): the moderation queue must show member reports too.
      // Reports filed from the app land in `user_reports` (via /api/reports);
      // legacy/admin reports live in `violations`. They were never joined, so
      // member reports never reached this queue. UNION both into one shape with
      // a `source` discriminator; user_reports also carries the conversation the
      // report came from so an admin can open the chat behind it. Statuses are
      // normalised to text so the two enums coexist ('actioned'/'reviewed' from
      // violations, 'resolved' from user_reports; both share 'open'/'dismissed').
      // 11 Nov 2026: a member report of one message or post also carries what was reported and the copy of its words
      // taken when it was reported (migration 150), which outlives the message or post being deleted.
      const result = await query(
        `SELECT * FROM (
           SELECT 'violation' AS source, v.id, v.reason, v.details, v.status::text AS status,
                  v.admin_notes AS "adminNotes",
                  v.created_at AS "createdAt", v.resolved_at AS "resolvedAt",
                  reporter.display_name AS "reporterName", reporter.email AS "reporterEmail",
                  reported.display_name AS "reportedName", reported.email AS "reportedEmail",
                  reported.id AS "reportedUserId",
                  resolver.display_name AS "resolverName",
                  NULL::uuid AS "conversationId",
                  NULL::text AS "subjectKind", NULL::text AS "subjectExcerpt"
           FROM violations v
           LEFT JOIN users reporter ON reporter.id = v.reporter_id
           JOIN users reported ON reported.id = v.reported_user_id
           LEFT JOIN users resolver ON resolver.id = v.resolved_by
           UNION ALL
           SELECT 'report' AS source, r.id, r.reason, r.description AS details, r.status::text AS status,
                  r.resolution_notes AS "adminNotes",
                  r.created_at AS "createdAt", r.resolved_at AS "resolvedAt",
                  reporter.display_name AS "reporterName", reporter.email AS "reporterEmail",
                  reported.display_name AS "reportedName", reported.email AS "reportedEmail",
                  reported.id AS "reportedUserId",
                  resolver.display_name AS "resolverName",
                  r.conversation_id AS "conversationId",
                  r.subject_kind::text AS "subjectKind", r.subject_excerpt AS "subjectExcerpt"
           FROM user_reports r
           JOIN users reporter ON reporter.id = r.reporter_id
           JOIN users reported ON reported.id = r.reported_id
           LEFT JOIN users resolver ON resolver.id = r.resolved_by
         ) q
         WHERE ($1 = '' OR q.status = $1)
         ORDER BY q."createdAt" DESC
         LIMIT 100`,
        [status]
      );
      const response: ApiResponse = { success: true, data: result.rows };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// POST /admin/violations/:id/resolve
const resolveViolationSchema = z.object({
  action: z.enum(['dismiss', 'warn', 'suspend', 'ban']),
  adminNotes: z.string().max(2000).optional(),
  // 8 Sep 2026: the queue now mixes legacy `violations` and member `user_reports`
  // rows. The client sends which table this row came from so we resolve the right
  // one; default 'violation' keeps older callers working.
  source: z.enum(['violation', 'report']).optional(),
});

router.post(
  '/violations/:id/resolve',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(resolveViolationSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { action, adminNotes, source } = req.body;

      // Find the reported user so a suspend/ban can act on them, from whichever
      // table this row lives in. Read first: only a super admin suspends or bans a
      // super admin (middleware/role-guard.ts), and a refused resolve writes nothing.
      const reported = source === 'report'
        ? await query<{ user_id: string }>(`SELECT reported_id AS user_id FROM user_reports WHERE id = $1`, [req.params.id])
        : await query<{ user_id: string }>(`SELECT reported_user_id AS user_id FROM violations WHERE id = $1`, [req.params.id]);
      const reportedUserId: string | null = reported.rows[0]?.user_id ?? null;
      if ((action === 'suspend' || action === 'ban') && reportedUserId) {
        const roles = await readTargetRoles([reportedUserId]);
        const refusal = accountChangeRefusal(req.user!.role, [...roles.values()]);
        if (refusal) throw refusal;
      }

      if (source === 'report') {
        // Member report (user_reports): dismiss = no action, anything else = resolved.
        if (action === 'dismiss') {
          await reportService.dismissReport(req.params.id, req.user!.userId, adminNotes);
        } else {
          await reportService.resolveReport(req.params.id, req.user!.userId, adminNotes);
        }
      } else {
        const newStatus = action === 'dismiss' ? 'dismissed' : 'actioned';
        await query(
          `UPDATE violations SET status = $1, admin_notes = $2, resolved_by = $3, resolved_at = NOW(), updated_at = NOW()
           WHERE id = $4`,
          [newStatus, adminNotes || null, req.user!.userId, req.params.id]
        );
      }

      // Suspend/ban acts on the reported user regardless of which table it came from.
      if ((action === 'suspend' || action === 'ban') && reportedUserId) {
        const userStatus = action === 'suspend' ? 'suspended' : 'banned';
        // Part 3 Task 3, fix round 1 (review I-2): their places free once the status is written: the lines move on.
        const freedEvents = await eventsHeldByActiveAccounts([reportedUserId]);
        await query(`UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2`, [userStatus, reportedUserId]);
        moveWaitlistsOn(freedEvents);
        invalidateUserStatusCache(reportedUserId);
        // Phase May-19 realtime — also flip the target user's UI so
        // their session-state listeners react immediately.
        fanoutUserEntity(reportedUserId).catch(() => {});
        fanoutAdminEntities('users').catch(() => {});
      }

      // Phase May-19 realtime — admin-violations list refresh for every
      // open moderation dashboard.
      fanoutAdminEntities('violations').catch(() => {});

      const response: ApiResponse = { success: true, data: { message: 'Report resolved' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// POST /violations/report (any authenticated user can report)
const reportSchema = z.object({
  reportedUserId: z.string().uuid(),
  reason: z.string().min(1).max(500),
  details: z.string().max(2000).optional(),
});

router.post(
  '/violations/report',
  authenticate,
  validate(reportSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { reportedUserId, reason, details } = req.body;
      await query(
        `INSERT INTO violations (reporter_id, reported_user_id, reason, details)
         VALUES ($1, $2, $3, $4)`,
        [req.user!.userId, reportedUserId, reason, details || null]
      );
      // Phase May-19 realtime — every open admin moderation queue
      // refetches so the new violation appears without a refresh.
      fanoutAdminEntities('violations').catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'Report submitted' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// MATCHING TEMPLATES
// ═══════════════════════════════════════════════════════════════════════════════

// GET /admin/templates
router.get(
  '/templates',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, name, description, is_default AS "isDefault",
                weight_industry AS "weightIndustry", weight_interests AS "weightInterests",
                weight_intent AS "weightIntent", weight_experience AS "weightExperience",
                weight_location AS "weightLocation",
                weights, matching_policy AS "matchingPolicy", cooldown_months AS "cooldownMonths",
                rematch_cooldown_rounds AS "rematchCooldownRounds",
                exploration_level AS "explorationLevel",
                same_company_allowed AS "sameCompanyAllowed",
                fallback_strategy AS "fallbackStrategy",
                is_preset AS "isPreset",
                created_at AS "createdAt"
         FROM matching_templates ORDER BY is_default DESC, created_at DESC`
      );
      const response: ApiResponse = { success: true, data: result.rows };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// POST /admin/templates
const createTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  // Phase 3 — full engine weight set (preferred). Legacy weight* fields below still accepted.
  weights: z.record(z.string(), z.number().min(0).max(1)).optional(),
  matchingPolicy: z.enum(['platform_wide', 'within_event', 'none', 'cooldown']).optional(),
  cooldownMonths: z.number().int().min(1).max(60).optional(),
  isDefault: z.boolean().optional(),
  weightIndustry: z.number().min(0).max(1).optional(),
  weightInterests: z.number().min(0).max(1).optional(),
  weightIntent: z.number().min(0).max(1).optional(),
  weightExperience: z.number().min(0).max(1).optional(),
  weightLocation: z.number().min(0).max(1).optional(),
  rematchCooldownRounds: z.number().int().min(0).max(50).optional(),
  explorationLevel: z.number().min(0).max(1).optional(),
  sameCompanyAllowed: z.boolean().optional(),
  fallbackStrategy: z.string().max(50).optional(),
});

router.post(
  '/templates',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(createTemplateSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const b = req.body;
      const result = await query(
        `INSERT INTO matching_templates (name, description, weight_industry, weight_interests, weight_intent,
         weight_experience, weight_location, rematch_cooldown_rounds, exploration_level,
         same_company_allowed, fallback_strategy, created_by, weights, matching_policy, cooldown_months)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [b.name, b.description || null, b.weightIndustry ?? 0.3, b.weightInterests ?? 0.3,
         b.weightIntent ?? 0.2, b.weightExperience ?? 0.1, b.weightLocation ?? 0.1,
         b.rematchCooldownRounds ?? 3, b.explorationLevel ?? 0.2,
         b.sameCompanyAllowed ?? false, b.fallbackStrategy ?? 'random', req.user!.userId,
         b.weights ? JSON.stringify(b.weights) : null, b.matchingPolicy || null, b.cooldownMonths ?? null]
      );
      // Phase May-19 realtime — admin-templates list refresh.
      fanoutAdminEntities('templates').catch(() => {});
      const response: ApiResponse = { success: true, data: result.rows[0] };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// PUT /admin/templates/:id
router.put(
  '/templates/:id',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(createTemplateSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const b = req.body;
      await query(
        `UPDATE matching_templates SET name=$1, description=$2, weight_industry=$3, weight_interests=$4,
         weight_intent=$5, weight_experience=$6, weight_location=$7, rematch_cooldown_rounds=$8,
         exploration_level=$9, same_company_allowed=$10, fallback_strategy=$11,
         weights = COALESCE($12, weights), matching_policy = COALESCE($13, matching_policy),
         cooldown_months = COALESCE($14, cooldown_months), updated_at=NOW()
         WHERE id=$15`,
        [b.name, b.description || null, b.weightIndustry ?? 0.3, b.weightInterests ?? 0.3,
         b.weightIntent ?? 0.2, b.weightExperience ?? 0.1, b.weightLocation ?? 0.1,
         b.rematchCooldownRounds ?? 3, b.explorationLevel ?? 0.2,
         b.sameCompanyAllowed ?? false, b.fallbackStrategy ?? 'random',
         b.weights ? JSON.stringify(b.weights) : null, b.matchingPolicy || null, b.cooldownMonths ?? null,
         req.params.id]
      );
      // Phase May-19 realtime — admin-templates list refresh.
      fanoutAdminEntities('templates').catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'Template updated' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /admin/templates/:id
router.delete(
  '/templates/:id',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // 30 Oct 2026 — a speed-networking preset is what organisers' events pair with, so it stays. Its weights can
      // still be changed (PUT). Any other template is deleted as before.
      const preset = await query(`SELECT 1 FROM matching_templates WHERE id::text = $1 AND is_preset = TRUE`, [req.params.id]);
      if (preset.rows.length > 0) {
        throw new ConflictError(
          ErrorCodes.TEMPLATE_IS_PRESET,
          "This is one of REASON's speed-networking presets, so it can't be deleted. You can change its weights.",
        );
      }
      await query(`DELETE FROM matching_templates WHERE id = $1 AND is_default = FALSE`, [req.params.id]);
      // Phase May-19 realtime — admin-templates list refresh.
      fanoutAdminEntities('templates').catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'Template deleted' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// EMAIL CONTROLS
// ═══════════════════════════════════════════════════════════════════════════════

// GET /admin/email-config
router.get(
  '/email-config',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, email_type AS "emailType", enabled, subject, updated_at AS "updatedAt"
         FROM email_config ORDER BY email_type`
      );
      const response: ApiResponse = { success: true, data: result.rows };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// PUT /admin/email-config/:id
const updateEmailConfigSchema = z.object({
  enabled: z.boolean(),
});

router.put(
  '/email-config/:id',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(updateEmailConfigSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      await query(
        `UPDATE email_config SET enabled = $1, updated_by = $2, updated_at = NOW() WHERE id = $3`,
        [req.body.enabled, req.user!.userId, req.params.id]
      );
      // Phase May-19 realtime — admin-email-config list refresh.
      fanoutAdminEntities('email-config').catch(() => {});
      const response: ApiResponse = { success: true, data: { message: 'Email config updated' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// SUPPORT TICKETS
// ═══════════════════════════════════════════════════════════════════════════════

// GET /admin/support-tickets
router.get(
  '/support-tickets',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const status = (req.query.status as string) || '';
      const page = Math.max(1, parseInt((req.query.page as string) || '1', 10));
      const pageSize = 20;
      const offset = (page - 1) * pageSize;

      const whereClause = status ? `WHERE st.status = $1` : '';
      const params = status ? [status, pageSize, offset] : [pageSize, offset];
      const countParams = status ? [status] : [];

      const [ticketsResult, countResult] = await Promise.all([
        query(
          `SELECT st.id, st.subject, st.message, st.status, st.admin_notes AS "adminNotes",
                  st.created_at AS "createdAt", st.updated_at AS "updatedAt",
                  u.display_name AS "userName", u.email AS "userEmail", u.avatar_url AS "userAvatarUrl",
                  a.display_name AS "assignedToName"
           FROM support_tickets st
           JOIN users u ON u.id = st.user_id
           LEFT JOIN users a ON a.id = st.assigned_to
           ${whereClause}
           ORDER BY CASE st.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, st.created_at DESC
           LIMIT $${status ? 2 : 1} OFFSET $${status ? 3 : 2}`,
          params
        ),
        query(`SELECT COUNT(*) as count FROM support_tickets st ${whereClause}`, countParams),
      ]);

      const total = parseInt(countResult.rows[0].count as string, 10);
      const response: ApiResponse = {
        success: true,
        data: ticketsResult.rows,
        meta: { page, pageSize, totalCount: total, totalPages: Math.ceil(total / pageSize), hasPrev: page > 1, hasNext: page * pageSize < total },
      };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /admin/support-tickets/:id
const updateTicketSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
  adminNotes: z.string().max(5000).nullable().optional(),
  assignedTo: z.string().uuid().nullable().optional(),
});

router.patch(
  '/support-tickets/:id',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(updateTicketSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const setClauses: string[] = ['updated_at = NOW()'];
      const values: unknown[] = [];
      let idx = 1;

      if (req.body.status !== undefined) {
        setClauses.push(`status = $${idx}`); values.push(req.body.status); idx++;
      }
      if (req.body.adminNotes !== undefined) {
        setClauses.push(`admin_notes = $${idx}`); values.push(req.body.adminNotes); idx++;
      }
      if (req.body.assignedTo !== undefined) {
        setClauses.push(`assigned_to = $${idx}`); values.push(req.body.assignedTo); idx++;
      }

      values.push(req.params.id);
      await query(`UPDATE support_tickets SET ${setClauses.join(', ')} WHERE id = $${idx}`, values);

      // Phase May-19 realtime — admin-support-tickets list refresh +
      // ping the ticket owner's room so their /support/my-tickets page
      // reflects status changes without a refresh.
      fanoutAdminEntities('support-tickets').catch(() => {});
      try {
        const ownerResult = await query<{ user_id: string }>(
          `SELECT user_id FROM support_tickets WHERE id = $1`,
          [req.params.id],
        );
        if (ownerResult.rows[0]?.user_id) {
          fanoutUserEntity(ownerResult.rows[0].user_id).catch(() => {});
        }
      } catch { /* non-fatal */ }

      const response: ApiResponse = { success: true, data: { message: 'Ticket updated' } };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// POST /support-tickets (any authenticated user)
const createTicketSchema = z.object({
  subject: z.string().min(1).max(200),
  message: z.string().min(1).max(5000),
});

router.post(
  '/support-tickets',
  authenticate,
  validate(createTicketSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { subject, message } = req.body;
      const result = await query(
        `INSERT INTO support_tickets (user_id, subject, message) VALUES ($1, $2, $3) RETURNING id`,
        [req.user!.userId, subject, message]
      );
      // Phase May-19 realtime — admin-support-tickets queue refresh so a
      // newly-filed ticket appears for every admin without a refresh.
      fanoutAdminEntities('support-tickets').catch(() => {});
      const response: ApiResponse = { success: true, data: result.rows[0] };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// GET /support-tickets/mine (user's own tickets)
router.get(
  '/support-tickets/mine',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await query(
        `SELECT id, subject, status, created_at AS "createdAt", updated_at AS "updatedAt"
         FROM support_tickets WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.user!.userId]
      );
      const response: ApiResponse = { success: true, data: result.rows };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ═══════════════════════════════════════════════════════════════════════════════
// RECENT MATCHES (admin view with user details)
// ═══════════════════════════════════════════════════════════════════════════════

router.get(
  '/matches',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(parseInt((req.query.limit as string) || '20', 10), 100);
      const result = await query(
        `SELECT m.id, m.round_number AS "roundNumber", m.status, m.score,
                m.started_at AS "startedAt", m.ended_at AS "endedAt", m.created_at AS "createdAt",
                s.title AS "sessionTitle", s.scheduled_at AS "sessionDate",
                ua.display_name AS "participantAName", ua.email AS "participantAEmail",
                ua.avatar_url AS "participantAAvatarUrl", ua.id AS "participantAId",
                ub.display_name AS "participantBName", ub.email AS "participantBEmail",
                ub.avatar_url AS "participantBAvatarUrl", ub.id AS "participantBId",
                uc.display_name AS "participantCName", uc.email AS "participantCEmail",
                uc.avatar_url AS "participantCAvatarUrl", uc.id AS "participantCId"
         FROM matches m
         JOIN sessions s ON s.id = m.session_id
         JOIN users ua ON ua.id = m.participant_a_id
         JOIN users ub ON ub.id = m.participant_b_id
         LEFT JOIN users uc ON uc.id = m.participant_c_id
         ORDER BY m.created_at DESC
         LIMIT $1`,
        [limit]
      );
      const response: ApiResponse = { success: true, data: result.rows };
      res.json(response);
    } catch (err) {
      next(err);
    }
  }
);

// ═════════════════════════════════════════════════════════════════════════════
// Phase 7C.4 — Admin analytics dashboard (Stefan #6)
// ═════════════════════════════════════════════════════════════════════════════
//
// Cross-event aggregates the admin uses to evaluate event quality, user
// satisfaction, match success, dropoff. Five endpoints:
//   GET /analytics/overview         — top-line numbers
//   GET /analytics/events           — per-event scores + 30-day trend
//   GET /analytics/users            — per-user composite + most-liked
//   GET /analytics/connections      — graph data (nodes + edges)
//   GET /analytics/export/:type.csv — CSV download for any of the above
//
// Cache: 60s in-memory TTL. Charts page reload doesn't slam the DB.
// Single instance for now; when Phase 4 (multi-instance) lands this will
// move to Redis (one cache key per analytics shape).

const ANALYTICS_CACHE_TTL_MS = 60_000;
type AnalyticsCacheKey = 'overview' | 'events' | 'users' | 'connections' | 'matching';
const analyticsCache = new Map<AnalyticsCacheKey, { fetchedAt: number; data: any }>();

async function getAnalytics(key: AnalyticsCacheKey, compute: () => Promise<any>): Promise<any> {
  const cached = analyticsCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < ANALYTICS_CACHE_TTL_MS) {
    return cached.data;
  }
  const data = await compute();
  analyticsCache.set(key, { fetchedAt: Date.now(), data });
  return data;
}

// ─── /analytics/matching ──────────────────────────────────────────────────
// Phase 2 (matching engine) — engine quality: per-template performance, fallback
// rate, confidence, and the most-common pairing reasons. Reads matches (+ the new
// matching_template_id / confidence), tolerating pre-migration null rows.
async function computeMatching() {
  const [agg, byTemplate, reasons] = await Promise.all([
    query<{ total: string; avg_confidence: string | null; fallback_count: string; override_count: string }>(
      `SELECT COUNT(*)::text AS total,
              ROUND(AVG(confidence)::numeric, 3)::text AS avg_confidence,
              COUNT(*) FILTER (WHERE fallback_used)::text AS fallback_count,
              COUNT(*) FILTER (WHERE COALESCE(is_override, FALSE))::text AS override_count
         FROM matches
        WHERE created_at > NOW() - INTERVAL '30 days' AND status <> 'cancelled'
          AND COALESCE(is_manual, FALSE) = FALSE`,
    ),
    query<{ template: string; matches: string; avg_confidence: string | null; avg_rating: string | null }>(
      `SELECT COALESCE(t.name, '(default engine)') AS template,
              COUNT(m.*)::text AS matches,
              ROUND(AVG(m.confidence)::numeric, 3)::text AS avg_confidence,
              ROUND(AVG(r.quality_score)::numeric, 2)::text AS avg_rating
         FROM matches m
         LEFT JOIN matching_templates t ON t.id = m.matching_template_id
         LEFT JOIN ratings r ON r.match_id = m.id AND NOT r.excluded_from_quality_stats
        WHERE m.created_at > NOW() - INTERVAL '30 days' AND m.status <> 'cancelled'
          AND COALESCE(m.is_manual, FALSE) = FALSE
        GROUP BY t.name
        ORDER BY COUNT(m.*) DESC`,
    ),
    query<{ reason: string; c: string }>(
      `SELECT COALESCE(match_reason, '(scored)') AS reason, COUNT(*)::text AS c
         FROM matches
        WHERE created_at > NOW() - INTERVAL '30 days' AND status <> 'cancelled'
          AND COALESCE(is_manual, FALSE) = FALSE
        GROUP BY match_reason
        ORDER BY COUNT(*) DESC
        LIMIT 20`,
    ),
  ]);
  const total = parseInt(agg.rows[0]?.total || '0', 10);
  const fallbackCount = parseInt(agg.rows[0]?.fallback_count || '0', 10);
  return {
    windowDays: 30,
    totalMatches: total,
    avgConfidence: agg.rows[0]?.avg_confidence ? parseFloat(agg.rows[0].avg_confidence) : null,
    fallbackCount,
    fallbackRate: total > 0 ? fallbackCount / total : 0,
    // Host overrides (reassign/move/swap of algorithm pairs) — surfaced so the
    // algorithm-quality numbers above can be read net of host hand-edits.
    overrideCount: parseInt(agg.rows[0]?.override_count || '0', 10),
    byTemplate: byTemplate.rows.map((r) => ({
      template: r.template,
      matches: parseInt(r.matches, 10),
      avgConfidence: r.avg_confidence ? parseFloat(r.avg_confidence) : null,
      avgRating: r.avg_rating ? parseFloat(r.avg_rating) : null,
    })),
    reasonBreakdown: reasons.rows.map((r) => ({ reason: r.reason, count: parseInt(r.c, 10) })),
  };
}

router.get(
  '/analytics/matching',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAnalytics('matching', computeMatching);
      res.json({ success: true, data } as ApiResponse);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/platform ──────────────────────────────────────────────────
//
// Shradha's review of 28 Dec 2026, part 2. Not cached: the page reads again when someone registers or signs in.

router.get(
  '/analytics/platform',
  authenticate,
  requireRole(UserRole.ADMIN),
  validate(z.object({ period: z.enum(STATS_PERIODS).default('30') }), 'query'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const period = z.enum(STATS_PERIODS).catch('30').parse(req.query.period);
      const response: ApiResponse<PlatformStats> = { success: true, data: await readPlatformStats(period) };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/overview ──────────────────────────────────────────────────
//
// Top-line: total events / total participants / total mutual matches /
// avg quality score / dropoff rate. Last 30 days unless noted.

async function computeOverview() {
  const [eventsTotal, eventsCompleted, ratingsAgg, mutualAgg, dropoffAgg] = await Promise.all([
    query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM sessions WHERE created_at > NOW() - INTERVAL '30 days'`),
    query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM sessions WHERE status = 'completed' AND created_at > NOW() - INTERVAL '30 days'`),
    query<{ avg: string | null; n: string }>(
      `SELECT ROUND(AVG(quality_score)::numeric, 2)::text AS avg, COUNT(*)::text AS n
         FROM ratings
        WHERE quality_score IS NOT NULL AND NOT excluded_from_quality_stats
          AND created_at > NOW() - INTERVAL '30 days'`,
    ),
    query<{ mutual: string; total: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE is_mutual = TRUE)::text AS mutual,
         COUNT(*)::text AS total
       FROM meeting_records
       WHERE recorded_at > NOW() - INTERVAL '30 days'`,
    ),
    query<{ dropped: string; total: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE sp.status IN ('left','no_show','disconnected'))::text AS dropped,
         COUNT(*)::text AS total
       FROM session_participants sp
       JOIN sessions s ON s.id = sp.session_id
       WHERE s.created_at > NOW() - INTERVAL '30 days'`,
    ),
  ]);

  const totalEvents = parseInt(eventsTotal.rows[0]?.c || '0', 10);
  const completedEvents = parseInt(eventsCompleted.rows[0]?.c || '0', 10);
  const totalRatings = parseInt(ratingsAgg.rows[0]?.n || '0', 10);
  const avgQuality = ratingsAgg.rows[0]?.avg ? parseFloat(ratingsAgg.rows[0].avg) : null;
  const mutualCount = parseInt(mutualAgg.rows[0]?.mutual || '0', 10);
  const meetingTotal = parseInt(mutualAgg.rows[0]?.total || '0', 10);
  const droppedCount = parseInt(dropoffAgg.rows[0]?.dropped || '0', 10);
  const totalParticipations = parseInt(dropoffAgg.rows[0]?.total || '0', 10);

  return {
    windowDays: 30,
    totalEvents,
    completedEvents,
    completionRate: totalEvents > 0 ? completedEvents / totalEvents : 0,
    totalRatings,
    avgQuality,
    mutualCount,
    meetingTotal,
    mutualRate: meetingTotal > 0 ? mutualCount / meetingTotal : 0,
    droppedCount,
    totalParticipations,
    dropoffRate: totalParticipations > 0 ? droppedCount / totalParticipations : 0,
  };
}

router.get(
  '/analytics/overview',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAnalytics('overview', computeOverview);
      const response: ApiResponse<typeof data> = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/events ────────────────────────────────────────────────────
//
// Per-event row: id / name / scheduled_at / participants / completed / avg
// quality / mutual rate / dropoff. Last 90 days, ordered newest first.

async function computeEvents() {
  const result = await query<{
    id: string;
    name: string;
    scheduled_at: Date | null;
    status: string;
    participants: string;
    completed: string;
    avg_quality: string | null;
    mutual_count: string;
    meeting_total: string;
    dropped: string;
  }>(
    `SELECT
       s.id,
       s.title AS name,
       s.scheduled_at,
       s.status,
       (SELECT COUNT(*)::text FROM session_participants sp WHERE sp.session_id = s.id) AS participants,
       (SELECT COUNT(*)::text FROM session_participants sp WHERE sp.session_id = s.id AND sp.status NOT IN ('left','no_show','disconnected','removed')) AS completed,
       (SELECT ROUND(AVG(r.quality_score)::numeric, 2)::text FROM ratings r JOIN matches m ON m.id = r.match_id WHERE m.session_id = s.id AND NOT r.excluded_from_quality_stats) AS avg_quality,
       (SELECT COUNT(*) FILTER (WHERE is_mutual = TRUE)::text FROM meeting_records WHERE session_id = s.id) AS mutual_count,
       (SELECT COUNT(*)::text FROM meeting_records WHERE session_id = s.id) AS meeting_total,
       (SELECT COUNT(*)::text FROM session_participants sp WHERE sp.session_id = s.id AND sp.status IN ('left','no_show','disconnected')) AS dropped
     FROM sessions s
     WHERE s.created_at > NOW() - INTERVAL '90 days'
     ORDER BY s.scheduled_at DESC NULLS LAST, s.created_at DESC
     LIMIT 200`,
  );

  return result.rows.map(r => {
    const meetingTotal = parseInt(r.meeting_total || '0', 10);
    const mutualCount = parseInt(r.mutual_count || '0', 10);
    const participants = parseInt(r.participants || '0', 10);
    const dropped = parseInt(r.dropped || '0', 10);
    return {
      id: r.id,
      name: r.name,
      scheduledAt: r.scheduled_at ? r.scheduled_at.toISOString() : null,
      status: r.status,
      participants,
      completedParticipants: parseInt(r.completed || '0', 10),
      avgQuality: r.avg_quality ? parseFloat(r.avg_quality) : null,
      mutualCount,
      meetingTotal,
      mutualRate: meetingTotal > 0 ? mutualCount / meetingTotal : 0,
      dropoffRate: participants > 0 ? dropped / participants : 0,
    };
  });
}

router.get(
  '/analytics/events',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAnalytics('events', computeEvents);
      const response: ApiResponse<typeof data> = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/users ─────────────────────────────────────────────────────
//
// Top users by composite score (50% avg quality + 50% meet-again rate).
// Min 5 meetings to qualify (otherwise small-sample noise dominates).
// Last 90 days.

async function computeUsers() {
  // Each meeting_records row is "user_id rated partner_id". So to compute
  // the avg quality RECEIVED by user X, aggregate rating_given GROUP BY
  // partner_id (= X). Simpler than joining ratings — meeting_records
  // already stores the rating per (user, partner) edge.
  const result = await query<{
    user_id: string;
    display_name: string | null;
    total_meetings: string;
    avg_quality_received: string | null;
    meet_again_rate: string | null;
  }>(
    `SELECT
       mr.partner_id AS user_id,
       u.display_name,
       COUNT(*)::text AS total_meetings,
       ROUND(AVG(mr.rating_given)::numeric, 2)::text AS avg_quality_received,
       ROUND(AVG(CASE WHEN mr.is_mutual THEN 1.0 ELSE 0.0 END)::numeric, 3)::text AS meet_again_rate
     FROM meeting_records mr
     LEFT JOIN users u ON u.id = mr.partner_id
     WHERE mr.recorded_at > NOW() - INTERVAL '90 days'
     GROUP BY mr.partner_id, u.display_name
     HAVING COUNT(*) >= 5
     ORDER BY (
       COALESCE(AVG(mr.rating_given) / 5.0, 0)
       + COALESCE(AVG(CASE WHEN mr.is_mutual THEN 1.0 ELSE 0.0 END), 0)
     ) DESC
     LIMIT 100`,
  );

  return result.rows.map(r => {
    const avgQ = r.avg_quality_received ? parseFloat(r.avg_quality_received) : 0;
    const meetAgain = r.meet_again_rate ? parseFloat(r.meet_again_rate) : 0;
    return {
      userId: r.user_id,
      displayName: r.display_name,
      totalMeetings: parseInt(r.total_meetings || '0', 10),
      avgQualityReceived: avgQ || null,
      meetAgainRate: meetAgain,
      compositeScore: 0.5 * (avgQ / 5) + 0.5 * meetAgain,
    };
  });
}

router.get(
  '/analytics/users',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAnalytics('users', computeUsers);
      const response: ApiResponse<typeof data> = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/connections ───────────────────────────────────────────────
//
// Graph data for the connection-map viz: nodes = users who appear in 5+
// mutual matches in the last 90 days, edges = mutual-match pairs weighted
// by frequency.

async function computeConnections() {
  const edgeRows = await query<{ a: string; b: string; weight: string }>(
    `SELECT
       LEAST(mr.user_id, mr.partner_id) AS a,
       GREATEST(mr.user_id, mr.partner_id) AS b,
       COUNT(*)::text AS weight
     FROM meeting_records mr
     WHERE mr.is_mutual = TRUE AND mr.recorded_at > NOW() - INTERVAL '90 days'
     GROUP BY LEAST(mr.user_id, mr.partner_id), GREATEST(mr.user_id, mr.partner_id)
     HAVING COUNT(*) >= 1`,
  );

  const userIds = new Set<string>();
  for (const e of edgeRows.rows) {
    userIds.add(e.a);
    userIds.add(e.b);
  }
  const userIdArr = Array.from(userIds);
  const nameRows = userIdArr.length > 0
    ? await query<{ id: string; display_name: string | null }>(
        `SELECT id, display_name FROM users WHERE id = ANY($1)`,
        [userIdArr],
      )
    : { rows: [] as Array<{ id: string; display_name: string | null }> };
  const nameMap = new Map(nameRows.rows.map(r => [r.id, r.display_name]));

  return {
    nodes: userIdArr.map(id => ({ id, displayName: nameMap.get(id) || null })),
    edges: edgeRows.rows.map(e => ({
      a: e.a,
      b: e.b,
      weight: parseInt(e.weight, 10),
    })),
  };
}

router.get(
  '/analytics/connections',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const data = await getAnalytics('connections', computeConnections);
      const response: ApiResponse<typeof data> = { success: true, data };
      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /analytics/export/:type.csv ──────────────────────────────────────────
//
// CSV export for any of the four shapes. Single source of truth: reuses
// the same compute fn the JSON endpoint uses, so the export can never
// drift from the on-screen view.

// Every cell goes through the shared csvCell (lib/csv.ts): quoted when it must be, and a cell that starts like a
// formula (=, +, -, @, a tab) is written as text, so a member's name or answer never runs in a spreadsheet.
function toCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  const header = csvRow(columns);
  const body = rows.map(r => csvRow(columns.map(c => cellValue(r[c])))).join('\n');
  return `${header}\n${body}\n`;
}

/** An analytics or onboarding value as a cell: text and numbers as they are, anything else as its string. */
function cellValue(v: unknown): CsvValue {
  if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number') return v;
  return String(v);
}

router.get(
  '/analytics/export/:type.csv',
  authenticate,
  requireRole(UserRole.ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { type } = req.params as { type: string };
      let data: any[];
      let columns: string[];
      switch (type) {
        case 'events':
          data = await getAnalytics('events', computeEvents);
          columns = ['id', 'name', 'scheduledAt', 'status', 'participants', 'completedParticipants', 'avgQuality', 'mutualCount', 'meetingTotal', 'mutualRate', 'dropoffRate'];
          break;
        case 'users':
          data = await getAnalytics('users', computeUsers);
          columns = ['userId', 'displayName', 'totalMeetings', 'avgQualityReceived', 'meetAgainRate', 'compositeScore'];
          break;
        case 'connections':
          // Connections export is the edges only; nodes can be reconstructed.
          { const conn: any = await getAnalytics('connections', computeConnections);
            data = conn.edges;
            columns = ['a', 'b', 'weight']; }
          break;
        default:
          res.status(400).json({ success: false, error: { code: 'BAD_TYPE', message: 'Unknown analytics type' } });
          return;
      }
      const csv = toCsv(data, columns);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="reason-analytics-${type}.csv"`);
      res.send(csv);
    } catch (err) {
      next(err);
    }
  },
);

// ─── /onboarding/export.csv ───────────────────────────────────────────────
//
// The admin onboarding report (30 Oct review, 2.3; L4): one row per active member with every answer as its label,
// for a sheet. Members' own words leave REASON in this file, so who took it, when and how many rows is written to
// audit_log (D13). A read, so no entity tags.

router.get(
  '/onboarding/export.csv',
  authenticate,
  requireRole(UserRole.ADMIN),
  adminOnboardingExportLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await onboardingReportRows();
      await recordAudit({
        actorId: req.user!.userId,
        action: 'admin.onboarding_csv_download',
        entityType: 'user',
        entityId: null,
        details: { rows: rows.length },
        ipAddress: clientIp(req),
      });
      const day = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="reason-onboarding-answers-${day}.csv"`);
      res.setHeader('Cache-Control', 'no-store');
      // toCsv writes a cell that starts like a formula (a member's own words can) as text.
      res.send(toCsv(rows, [...ONBOARDING_CSV_COLUMNS]));
    } catch (err) {
      next(err);
    }
  },
);

export default router;
