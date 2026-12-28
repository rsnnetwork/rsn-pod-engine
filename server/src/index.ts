// ─── RSN Server Entry Point ──────────────────────────────────────────────────
// Express + Socket.IO application with all middleware, routes, and services.

import * as Sentry from '@sentry/node';

// Initialize Sentry BEFORE everything else
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.2, // 20% of transactions for performance monitoring
    beforeSend(event) {
      // Don't send health check noise
      if (event.request?.url?.includes('/health')) return null;
      return event;
    },
  });
}

import express from 'express';
import http from 'http';
import { randomUUID } from 'crypto';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { Server as SocketServer } from 'socket.io';
import config from './config';
import logger from './config/logger';
import { testConnection, closePool, pool } from './db';
import { runMigrations } from './db/migrate';

// Middleware
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { apiLimiter } from './middleware/rateLimit';
import { noStore } from './middleware/no-store';
import { authenticateSocketToken } from './middleware/auth';

// Services
import { processAutoReminders } from './services/join-request/join-request.service';
import { pruneExpiredAuthTokens } from './services/maintenance/token-cleanup';
import { processPendingJobs } from './services/post-event-message/post-event-message.worker';
import { processMeetingReminders } from './services/meetings/meeting-reminder.worker';
import { processEnrichmentRetries, ENRICH_RETRY_INTERVAL_MS } from './services/onboarding/enrichment-retry.worker';
import { closeOverdueEvents, OVERDUE_EVENT_INTERVAL_MS } from './services/session/overdue-events';
import { processEventSeries, EVENT_SERIES_INTERVAL_MS } from './services/session/event-series.worker';
import { processEventReminders, EVENT_REMINDER_INTERVAL_MS } from './services/session/event-reminder.worker';
import { processDueNotificationEmails } from './services/notification-email/notification-email.service';
import { processDailyDigests, processWeeklyDigests, DIGEST_INTERVAL_MS } from './services/notification-email/notification-digest.service';
import { processPersonSuggestions } from './services/notification-email/person-suggestion.service';

// Routes
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import accountSecurityRoutes from './routes/account-security';
import onboardingRoutes from './routes/onboarding';
import onboardingV2Routes from './routes/onboarding-v2';
import podRoutes from './routes/pods';
import podWallRoutes from './routes/pod-wall';
import sessionRoutes from './routes/sessions';
import inviteRoutes from './routes/invites';
import ratingRoutes from './routes/ratings';
import hostRoutes from './routes/host';
import joinRequestRoutes from './routes/join-requests';
import adminRoutes from './routes/admin';
import adminActionRoutes from './routes/admin-actions';
import adminInspectRoutes from './routes/admin-inspect';
import adminFeedbackRoutes from './routes/admin-feedback';
import notificationRoutes from './routes/notifications';
import dmRoutes from './routes/dm';
import pokeRoutes from './routes/pokes';
import matchesRoutes from './routes/matches';
import peopleRoutes from './routes/people';
import agentRoutes from './routes/agents';
import meetingRoutes from './routes/meeting';
import meetingsRoutes from './routes/meetings';
import openTimesRoutes from './routes/open-times';
import callsRoutes from './routes/calls';
import circleRoutes from './routes/circles';
import circleRequestRoutes from './routes/circle-requests';
import { circleExportRoutes, podExportRoutes } from './routes/space-export';
import entityRoutes from './routes/entities';
import reportRoutes from './routes/reports';
import groupRoutes from './routes/groups';
import notificationPrefsRoutes from './routes/notification-prefs';
import emailUnsubscribeRoutes from './routes/email-unsubscribe';
import notificationEmailAdminRoutes from './routes/notification-email-admin';
import { webhooksRouter } from './routes/webhooks';
import postEventMessageRoutes from './routes/post-event-message';
import eventChatRoutes from './routes/event-chat';
import eventAuditRoutes from './routes/event-audit';
import eventLifecycleRoutes from './routes/event-lifecycle';
import eventGroupRoutes from './routes/event-groups';
import eventRepeatRoutes from './routes/event-repeat';
import eventQuestionRoutes from './routes/event-questions';
import eventAdmissionRoutes from './routes/event-admission';
import eventWaitlistRoutes from './routes/event-waitlist';
import callLinkRoutes, { sessionCallLinkRoutes } from './routes/call-links';
import publicProfileRoutes, { publicLinkRoutes } from './routes/public-profiles';
import calendarSyncRoutes from './routes/calendar-sync';
import publicConfigRoutes from './routes/public-config';
import emailClickRoutes from './routes/email-clicks';
import publicEventRoutes from './routes/public-events';
import reasonDraftRoutes from './routes/reason-drafts';
import staffPeopleRoutes from './routes/staff-people';
import myProfileReviewRoutes from './routes/my-profile-review';
import { logCalendarSyncState } from './services/calendar-sync/settings';
import scheduleRoutes from './routes/schedule';
import eventImageRoutes from './routes/event-image';
import eventReportRoutes from './routes/event-report';

// Services
import { initOrchestration } from './services/orchestration/orchestration.service';

// ─── Express App ────────────────────────────────────────────────────────────

const app = express();
const server = http.createServer(app);

// ─── Socket.IO ──────────────────────────────────────────────────────────────

// Tier-1 A6: pin transport to WebSocket by default.
// Long-polling fallback is a foot-gun at scale: corporate proxies that block
// WS silently degrade to ~6 HTTP requests/min per client, which hit the
// global rate limiter and lock users out. Our real users are Vercel +
// LiveKit clients that already require WebSocket, so constraining the
// transport is safe. An env override exists for edge cases (set
// SOCKET_IO_TRANSPORTS=websocket,polling to restore the old behaviour).
// pingTimeout bumped from 30 s to 45 s for mobile tolerance — iOS Safari
// can background a tab for >30 s, triggering churn in the disconnect
// timeout + reassign flow that this value mitigates.
const SOCKET_IO_TRANSPORTS = (process.env.SOCKET_IO_TRANSPORTS?.split(',').map(t => t.trim()).filter(Boolean) as ('websocket' | 'polling')[] | undefined) || ['websocket'];

const io = new SocketServer(server, {
  cors: {
    origin: function(origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) {
      if (!origin) return callback(null, true);
      const allowedOrigins = [config.clientUrl];
      if (config.isDev) allowedOrigins.push('http://localhost:5173', 'http://localhost:3000');
      // Allow Vercel preview/production domains and rsn.network subdomains
      try {
        const hostname = new URL(origin).hostname;
        if (/\.vercel\.app$/i.test(hostname) || /(\.|^)rsn\.network$/i.test(hostname)) return callback(null, true);
      } catch {}
      callback(null, allowedOrigins.includes(origin));
    },
    methods: ['GET', 'POST'],
    credentials: true,
  },
  pingTimeout: 45_000,
  pingInterval: 10_000,
  transports: SOCKET_IO_TRANSPORTS,
});

// Socket.IO authentication middleware
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace('Bearer ', '');
  if (!token) {
    return next(new Error('Authentication required'));
  }

  try {
    // The check (an access token only, and a member who is active) lives in middleware/auth.ts, where it
    // is tested by what it does. Its messages are what this handshake sends.
    const member = await authenticateSocketToken(token);

    socket.data.userId = member.userId;
    socket.data.email = member.email;
    socket.data.role = member.role;
    socket.data.displayName = member.displayName;
    // 'event_guest' for an attendee who joined from an event link: the dm:* events refuse them (orchestration.service.ts).
    socket.data.accountKind = member.accountKind;
    next();
  } catch (err) {
    if (err instanceof Error && err.message === 'Account is deactivated') {
      return next(err);
    }
    next(new Error('Invalid token'));
  }
});

// ─── Global Middleware ──────────────────────────────────────────────────────

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

app.use(cors({
  origin: function(origin, callback) {
    // Allow requests with no origin (mobile apps, curl, etc.)
    if (!origin) return callback(null, true);

    const allowedOrigins = [config.clientUrl];
    if (config.isDev) {
      allowedOrigins.push('http://localhost:5173', 'http://localhost:3000');
    }

    // Allow Vercel preview/production domains and rsn.network subdomains
    try {
      const hostname = new URL(origin).hostname;
      if (/\.vercel\.app$/i.test(hostname) || /(\.|^)rsn\.network$/i.test(hostname)) return callback(null, true);
    } catch {}

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Trust first proxy (for rate limiting behind reverse proxy)
app.set('trust proxy', 1);

// Expose Socket.IO server to route handlers via app.get('io').
// Standard Express pattern; no module-level state, no circular imports.
// Used by T0-3 GET /api/sessions/:id/state to compute live socket presence.
app.set('io', io);

// TRF-2 (audit C3) — LiveKit webhooks are signature-authenticated
// (WebhookReceiver) and must never be shed by the API limiter: a round
// transition emits 100+ events/min from a few LiveKit Cloud IPs, which would
// 429 against the IP bucket exactly when connState reconciliation matters.
// Mounted BEFORE the limiter so Express short-circuits it here. (It therefore
// runs above the request logger below; webhooks.ts logs its own events.)
app.use('/api/webhooks', webhooksRouter);

// Global rate limiter — applies to /api/* only.
// Tier-1 A6: /socket.io/* is deliberately excluded. Long-polling fallback
// emits ~6 HTTP requests/min per client, which with 20+ users behind a
// single NAT gateway would trip the 100/min quota and cause false lockouts.
// Since we now pin transports to WebSocket by default (see above), this
// exemption is belt-and-braces for edge cases where polling is re-enabled.
app.use('/api', noStore);
app.use('/api', apiLimiter);

// Request logging
app.use((req, res, next) => {
  const start = Date.now();
  const requestId = (req.headers['x-request-id'] as string | undefined) || randomUUID();

  res.setHeader('x-request-id', requestId);

  logger.debug(
    {
      requestId,
      method: req.method,
      path: req.path,
      ip: req.ip,
    },
    'Incoming request'
  );

  res.on('finish', () => {
    const durationMs = Date.now() - start;
    const payload = {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs,
      ip: req.ip,
    };

    if (res.statusCode >= 500) {
      logger.error(payload, 'Request completed with server error');
      return;
    }

    if (res.statusCode >= 400) {
      logger.warn(payload, 'Request completed with client error');
      return;
    }

    logger.info(payload, 'Request completed');
  });

  next();
});

// ─── Health Check ───────────────────────────────────────────────────────────

// Tier-1 A5: cache the DB-ping result for 30 s so Render's ~10 s health
// probe doesn't run SELECT 1 six times per minute. Render only needs a
// liveness signal; correctness of the cache is enforced by our own error
// handling if the DB ever falls over (we flip to degraded and the next
// check refreshes). /health/deep bypasses the cache for manual diagnostic
// use (e.g. during an outage, don't trust stale "ok").
const HEALTH_CACHE_TTL_MS = 30_000;
let healthCache: { result: { ok: boolean; latencyMs: number }; cachedAt: number } | null = null;

async function pingDatabase(): Promise<{ ok: boolean; latencyMs: number }> {
  const dbStart = Date.now();
  try {
    await pool.query('SELECT 1');
    return { ok: true, latencyMs: Date.now() - dbStart };
  } catch {
    return { ok: false, latencyMs: Date.now() - dbStart };
  }
}

app.get('/health', async (_req, res) => {
  const now = Date.now();
  if (!healthCache || now - healthCache.cachedAt >= HEALTH_CACHE_TTL_MS) {
    const result = await pingDatabase();
    healthCache = { result, cachedAt: now };
  }
  const { ok, latencyMs } = healthCache.result;
  if (!ok) {
    logger.warn('Health check reporting degraded — DB unreachable (cached)');
    res.status(503).json({
      status: 'degraded',
      timestamp: new Date().toISOString(),
      db: { connected: false, latencyMs, cached: true },
    });
    return;
  }
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    environment: config.env,
    db: { connected: true, latencyMs, cached: now - healthCache.cachedAt > 0 },
  });
});

/**
 * Deep health probe — bypasses the 30 s cache. Use when diagnosing an
 * incident and you need an authoritative read of DB reachability. Do NOT
 * wire this into Render's healthCheckPath (it would defeat the cache).
 */
app.get('/health/deep', async (_req, res) => {
  try {
    const { ok, latencyMs } = await pingDatabase();
    // Refresh the shared cache with the fresh result so subsequent /health
    // calls see the current truth, not the old cached value.
    healthCache = { result: { ok, latencyMs }, cachedAt: Date.now() };
    if (!ok) {
      res.status(503).json({
        status: 'degraded',
        timestamp: new Date().toISOString(),
        db: { connected: false, latencyMs, cached: false },
      });
      return;
    }
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: config.env,
      db: { connected: true, latencyMs, cached: false },
    });
  } catch (err) {
    logger.error({ err }, 'Deep health check failed');
    res.status(503).json({
      status: 'error',
      timestamp: new Date().toISOString(),
    });
  }
});

// ─── API Routes ─────────────────────────────────────────────────────────────

app.use('/api/auth', authRoutes);
// The member's own email change and account close (Part 3 Task 2) before the users router, so /me/email/* and /me/close
// are served there and never read as /:id.
app.use('/api/users/me/public-link', publicLinkRoutes); // The member's own public profile link (Shirley pilot S6)
app.use('/api/users/me', accountSecurityRoutes);
app.use('/api/users', userRoutes);
// Onboarding v2 (21 Oct 2026) before v1, so its /v2 paths never reach the v1 router.
app.use('/api/onboarding/v2', onboardingV2Routes);
app.use('/api/onboarding', onboardingRoutes);
app.use('/api/pods', podRoutes);
app.use('/api/pods', podWallRoutes); // a pod's wall: /:podId/wall/…, a path shape the pods router does not use
app.use('/api/pods', podExportRoutes); // its organisers' export: /:id/export (Shirley pilot S7)
app.use('/api/sessions', sessionRoutes);
app.use('/api/invites', inviteRoutes);
app.use('/api/ratings', ratingRoutes);
app.use('/api/sessions', hostRoutes); // Host controls under /api/sessions/:id/host/*
app.use('/api/sessions', postEventMessageRoutes); // Post-event broadcast message endpoints
app.use('/api/sessions', eventChatRoutes); // An event's chat, kept as it was sent: /api/sessions/:id/chat
app.use('/api/sessions', eventAuditRoutes); // An event's audit trail for its organisers: /api/sessions/:id/audit
app.use('/api/sessions', eventLifecycleRoutes); // Publish, unpublish, cancel, archive, delete for good: /api/sessions/:id/<step>
app.use('/api/sessions', eventRepeatRoutes); // A monthly event's repeating: /api/sessions/:id/repeat
app.use('/api/sessions', eventGroupRoutes); // An event's matching groups and round rules: /api/sessions/:id/groups
app.use('/api/sessions', eventQuestionRoutes); // An event's extra matching questions: /api/sessions/:id/questions (Part 3 Task 5)
app.use('/api/sessions', eventAdmissionRoutes); // Who gets a place: /api/sessions/:id/admission/* (Part 2 Task 4)
app.use('/api/sessions', eventWaitlistRoutes); // A full event's waiting list: /api/sessions/:id/waitlist* (Part 3 Task 3)
app.use('/api/sessions', sessionCallLinkRoutes); // An event's RSN Call link for its organisers: /api/sessions/:id/call-link
app.use('/api/call-links', callLinkRoutes); // The RSN Call link itself: open, verify by code, enter (Part 2 Task 6)
app.use('/api/public/profiles', publicProfileRoutes); // A member's public profile link, read signed out (Shirley pilot S6)
app.use('/api/public/events', publicEventRoutes); // The public Events page (open sign-up, 21 Dec 2026)
app.use('/api/reason-drafts', reasonDraftRoutes); // The answer typed before signing in (21 Dec 2026)
app.use('/api/email-clicks', emailClickRoutes); // A link in one of our emails was opened (28 Dec 2026)
app.use('/api/public/config', publicConfigRoutes); // What the server has switched on, for the client (Shirley pilot S8)
// Calendar free/busy (Shirley pilot S8): every route answers 404 until CALENDAR_SYNC is on with its key and a provider.
app.use('/api/calendar', calendarSyncRoutes);
app.use('/api/sessions', scheduleRoutes); // The organisers' matching board draft: /api/sessions/:id/schedule
app.use('/api/sessions', eventImageRoutes); // An event's image: /api/sessions/:id/image (Part 3 Task 1)
app.use('/api/sessions', eventReportRoutes); // The organisers' event report and its CSVs: /api/sessions/:id/report (Part 3 Task 4)
app.use('/api/join-requests', joinRequestRoutes);
// An admin's sample of the daily and weekly emails, to their own address (22 Nov 2026).
app.use('/api/admin/notification-email', notificationEmailAdminRoutes);
app.use('/api/admin/people', staffPeopleRoutes); // The staff People workspace; 404 until STAFF_PROFILES is on (21 Dec 2026)
app.use('/api/me', myProfileReviewRoutes); // The member's side of it: a profile prepared for them, corrections, suggestions
app.use('/api/admin', adminRoutes);
// Task E2 — admin per-user inspection API (onboarding, conversations, interactions).
app.use('/api/admin', adminInspectRoutes);
// Feedback after meetings (30 Oct 2026): every answer, and a CSV of them, admins only.
app.use('/api/admin', adminFeedbackRoutes);
// Admin email-action routes — unauthenticated by design (the token IS the auth).
app.use('/api/admin/join-request-action', adminActionRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/dm', dmRoutes);
app.use('/api/dm', meetingRoutes); // scheduling endpoints — path shapes disjoint from dmRoutes
app.use('/api/calls', callsRoutes); // ring a connection by person (the profile's Video call), 1 Nov 2026
app.use('/api/meetings', meetingsRoutes); // confirmed 1:1 meetings: Events, the Events count, one meeting, cancel
app.use('/api/open-times', openTimesRoutes); // a member's weekly open meeting times (14 Dec 2026)
app.use('/api/pokes', pokeRoutes);
app.use('/api/matches', matchesRoutes);
app.use('/api/people', peopleRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/circles', circleRoutes);
// Ben field test (13 Nov 2026): members ask for a new circle; platform admins answer.
app.use('/api/circle-requests', circleRequestRoutes);
app.use('/api/circles', circleExportRoutes); // its organisers' export: /:id/export (Shirley pilot S7)
app.use('/api/entities', entityRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/notification-prefs', notificationPrefsRoutes);
app.use('/api/email', emailUnsubscribeRoutes); // The weekly email's one-click unsubscribe, signed out: the token is the proof
// Phase 4 — LiveKit webhook receiver is mounted ABOVE the rate limiter (see
// TRF-2 note near the limiter) so signed webhooks are never 429'd. The raw-body
// handling lives on the route itself (express.raw on /livekit), so mount
// position relative to express.json() is irrelevant.

// ─── Error Handling ─────────────────────────────────────────────────────────

// Sentry captures errors before our handler processes them
Sentry.setupExpressErrorHandler(app);

app.use(notFoundHandler);
app.use(errorHandler);

// ─── Start Server ───────────────────────────────────────────────────────────

async function start(): Promise<void> {
  try {
    // Test database connection
    const dbReady = await testConnection();
    if (!dbReady) {
      logger.fatal('Database connection failed — aborting startup');
      process.exit(1);
    }

    // Run migrations (safe in production — skips already-applied ones)
    await runMigrations();

    // Initialize Redis (optional — system runs without it)
    const { initRedis, duplicateClient } = await import('./services/redis/redis.client');
    const redisClient = await initRedis();
    if (redisClient) {
      try {
        const { createAdapter } = await import('@socket.io/redis-adapter');
        const pubClient = duplicateClient();
        const subClient = duplicateClient();
        if (pubClient && subClient) {
          io.adapter(createAdapter(pubClient, subClient));
          logger.info('Socket.IO Redis adapter enabled — multi-instance broadcasting ready');
        }
      } catch (err) {
        logger.warn({ err }, 'Socket.IO Redis adapter failed — using in-memory adapter');
      }
    }

    // Initialise orchestration with Socket.IO
    initOrchestration(io);

    // Drain post-event broadcast message jobs every 10s.
    const POST_EVENT_MSG_INTERVAL = 10_000;
    setInterval(() => {
      processPendingJobs(io).catch(err =>
        logger.error({ err }, 'Post-event message worker cycle failed'));
    }, POST_EVENT_MSG_INTERVAL);

    // Remind both people 10 minutes before a meeting (26 Oct 2026). The claim is safe with several
    // instances running: each meeting is reminded by one of them, once.
    const MEETING_REMINDER_INTERVAL = 60_000;
    setInterval(() => {
      processMeetingReminders().catch(err =>
        logger.error({ err }, 'Meeting reminder cycle failed'));
    }, MEETING_REMINDER_INTERVAL);

    // A LinkedIn lookup ScrapingDog asked us to repeat later runs once more when due (12 Nov 2026). The claim
    // deletes the row under FOR UPDATE SKIP LOCKED, so several instances run each retry once.
    setInterval(() => {
      processEnrichmentRetries().catch(err =>
        logger.error({ err }, 'Enrichment retry cycle failed'));
    }, ENRICH_RETRY_INTERVAL_MS);

    // Event reminders, 24 hours and 1 hour before (Part 2 Task 10): dark until EVENT_COMMS is report or on. Each
    // reminder is claimed in the database, so several instances running it tell a person once.
    if (config.eventComms !== 'off') {
      setInterval(() => {
        processEventReminders().catch(err =>
          logger.error({ err }, 'Event reminder cycle failed'));
      }, EVENT_REMINDER_INTERVAL_MS);
      logger.info({ mode: config.eventComms }, 'Event reminders started');
    }

    // Monthly events (22 Dec 2026): adds the next dates and rings members once about each day. Both are claimed in the
    // database, so several instances running it make a date and tell a person once.
    setInterval(() => {
      processEventSeries().catch(err =>
        logger.error({ err }, 'Monthly event cycle failed'));
    }, EVENT_SERIES_INTERVAL_MS);

    // Member notification emails (22 Nov 2026, Stefan): every minute, each member with a queued email due has their
    // queue decided and sent as one email; every ten minutes, the next-morning "Yesterday on REASON" and Monday's
    // "Your week on REASON". Each is claimed in the database, so several instances running them email a member once.
    // NOTIFICATION_EMAIL_GATE=off sends each notification at once instead, and runs neither.
    if (config.notificationEmailGate === 'on') {
      setInterval(() => {
        processDueNotificationEmails().catch(err =>
          logger.error({ err }, 'Notification email cycle failed'));
      }, 60_000);
      setInterval(() => {
        processDailyDigests()
          .catch(err => logger.error({ err }, 'Daily digest cycle failed'))
          .then(() => processWeeklyDigests())
          .catch(err => logger.error({ err }, 'Weekly digest cycle failed'))
          // "You should meet …" (11 Dec 2026): Tuesday and Thursday mornings, OFF until its admin switch is on.
          .then(() => processPersonSuggestions())
          .catch(err => logger.error({ err }, 'Person suggestion cycle failed'));
      }, DIGEST_INTERVAL_MS);
      logger.info('Notification email gate and digests started');
    }

    // Calendar free/busy (Shirley pilot S8): say whether it is on, and when it was asked for but stays off, why.
    logCalendarSyncState();

    // Overdue events close themselves (10 Nov 2026, F7): every minute, a live or never-started event whose start,
    // length and grace have passed is completed (end mode) or listed in the log (report mode, the default). Each
    // close is claimed in the database, so several instances running it close an event once.
    if (config.overdueEventClose !== 'off') {
      setInterval(() => {
        closeOverdueEvents(config.overdueEventClose).catch(err =>
          logger.error({ err }, 'Overdue-event close cycle failed'));
      }, OVERDUE_EVENT_INTERVAL_MS);
      logger.info({ mode: config.overdueEventClose, graceMinutes: config.overdueEventGraceMinutes },
        'Overdue-event closing started');
    }

    // Start auto-reminder engine for join requests (runs every 6 hours)
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    setInterval(() => {
      processAutoReminders().catch(err =>
        logger.error({ err }, 'Auto-reminder cycle failed')
      );
    }, SIX_HOURS);
    // Run once on startup (after a short delay to let migrations settle)
    setTimeout(() => {
      processAutoReminders().catch(err =>
        logger.error({ err }, 'Initial auto-reminder cycle failed')
      );
    }, 30_000);

    // Prune expired auth tokens once a day so refresh_tokens / magic_links do
    // not grow unbounded (7 Sep 2026, W1b). First run 60s after boot.
    const ONE_DAY = 24 * 60 * 60 * 1000;
    setInterval(() => {
      pruneExpiredAuthTokens().catch(err => logger.error({ err }, 'Auth-token prune cycle failed'));
    }, ONE_DAY);
    setTimeout(() => {
      pruneExpiredAuthTokens().catch(err => logger.error({ err }, 'Initial auth-token prune failed'));
    }, 60_000);

    // Start listening
    server.listen(config.port, () => {
      logger.info(
        { port: config.port, env: config.env },
        `RSN server running at http://localhost:${config.port}`
      );
    });
  } catch (err) {
    logger.fatal({ err }, 'Failed to start server');
    process.exit(1);
  }
}

// ─── Graceful Shutdown ──────────────────────────────────────────────────────

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Received shutdown signal');

  // Close Socket.IO connections
  io.close(() => {
    logger.info('Socket.IO connections closed');
  });

  // Close HTTP server
  server.close(() => {
    logger.info('HTTP server closed');
  });

  // Close database pool
  await closePool();

  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason, promise) => {
  logger.error({ reason, promise }, 'Unhandled rejection');
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

// ─── Start ──────────────────────────────────────────────────────────────────

start();

export { app, server, io };
