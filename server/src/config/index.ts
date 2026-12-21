// ─── Server Configuration ────────────────────────────────────────────────────
import dotenv from 'dotenv';
import path from 'path';

// Load .env — Render secret file first, then local server directory
dotenv.config({ path: '/etc/secrets/.env' });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export const config = {
  // Server
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3001', 10),
  apiBaseUrl: process.env.API_BASE_URL || 'http://localhost:3001',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  // The event link's site (Stefan, 11 Nov 2026), e.g. https://rsn.network once that site forwards /events/* to the app.
  // Unset (today): the site the organiser is on, when it is one of ours, else CLIENT_URL. Only an http(s) origin is
  // taken; anything else is ignored (services/session/event-link.service.ts, eventLinkBaseUrl).
  eventLinkBaseUrl: process.env.EVENT_LINK_BASE_URL || '',

  // Database
  databaseUrl: process.env.DATABASE_URL || 'postgres://rsn_dev:rsn_dev_password@localhost:5432/rsn_dev',
  dbPoolMin: parseInt(process.env.DB_POOL_MIN || '5', 10),
  dbPoolMax: parseInt(process.env.DB_POOL_MAX || '25', 10),

  // Redis
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',

  // JWT
  jwtSecret: process.env.JWT_SECRET || 'dev-jwt-secret-not-for-production',
  jwtAccessExpiry: process.env.JWT_ACCESS_EXPIRY || '7d',
  jwtRefreshExpiry: process.env.JWT_REFRESH_EXPIRY || '30d',

  // Magic Link
  magicLinkSecret: process.env.MAGIC_LINK_SECRET || 'dev-magic-link-secret-not-for-production',
  magicLinkExpiryMinutes: parseInt(process.env.MAGIC_LINK_EXPIRY_MINUTES || '60', 10),

  // Email
  emailProvider: process.env.EMAIL_PROVIDER || 'resend',
  resendApiKey: process.env.RESEND_API_KEY || '',
  smtpHost: process.env.SMTP_HOST || 'smtp.ethereal.email',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',
  emailFrom: process.env.EMAIL_FROM || 'noreply@rsn.network',

  // LiveKit
  livekitApiKey: process.env.LIVEKIT_API_KEY || '',
  livekitApiSecret: process.env.LIVEKIT_API_SECRET || '',
  livekitUrl: process.env.LIVEKIT_URL || 'ws://localhost:7880',

  // Stripe
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',

  // Google OAuth
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',

  // Anthropic — onboarding chatbot (REASON intent capture). An empty key means
  // the LLM is disabled and onboarding falls back to the minimal form, so
  // signup is never blocked. Model IDs live here so swapping the model or adding
  // streaming later is a one-line change.
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  onboardingChatModel: process.env.ONBOARDING_CHAT_MODEL || 'claude-haiku-4-5',
  onboardingExtractModel: process.env.ONBOARDING_EXTRACT_MODEL || 'claude-haiku-4-5',
  // Profile enrichment — web_search needs Sonnet 4.6+ (validated in e2e/spike-enrich.mjs).
  onboardingEnrichModel: process.env.ONBOARDING_ENRICH_MODEL || 'claude-haiku-4-5',
  // Escalation target when the cheap (Haiku) enrichment is low-confidence (Stefan's rule).
  onboardingEnrichFallbackModel: process.env.ONBOARDING_ENRICH_FALLBACK_MODEL || 'claude-sonnet-4-6',
  // The "You should meet" email's reason (17 Dec 2026): the small model reads every member who typed something, at most
  // twice a week; the final one only where the small one found somebody.
  personReasonModel: process.env.PERSON_REASON_MODEL || 'claude-haiku-5-5',
  personReasonFinalModel: process.env.PERSON_REASON_FINAL_MODEL || 'claude-sonnet-5-5',
  // Who hears, at most once an hour, that the prepaid Anthropic balance is empty (comma-separated).
  llmBalanceAlertTo: process.env.LLM_BALANCE_ALERT_TO || 'dev@rsn.network',

  // ScrapingDog API — deterministic LinkedIn profile scraping. Empty key means disabled.
  scrapingdogApiKey: process.env.SCRAPINGDOG_API_KEY || '',
  // rollback switch: 'scrapingdog' (default), 'claude_web' (old path), 'none' (kill)
  enrichProvider: (process.env.ENRICH_PROVIDER || 'scrapingdog') as 'scrapingdog' | 'claude_web' | 'none',

  // Rate Limiting
  // Now keyed PER USER (see middleware/rateLimit.ts userOrIpKey), so the quota
  // is per-person, not per-NAT. 240/min gives a single client comfortable
  // headroom for a reconnect/refresh burst (token + state + resync rails) while
  // staying far below anything abusive for one authenticated user.
  rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10),
  rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '240', 10),

  // Logging
  logLevel: process.env.LOG_LEVEL || 'debug',

  // LiveKit (structured)
  livekit: {
    apiKey: process.env.LIVEKIT_API_KEY || '',
    apiSecret: process.env.LIVEKIT_API_SECRET || '',
    host: process.env.LIVEKIT_URL || 'ws://localhost:7880',
  },

  // Phase 4 — server-side room eviction (G1). Dark by default; enable per env.
  roomEvictionEnabled: process.env.ROOM_EVICTION_ENABLED === 'true',

  // Phase 5 — emit versioned state:snapshot to clients. Dark by default.
  snapshotEmitEnabled: process.env.SNAPSHOT_EMIT_ENABLED === 'true',

  // Open sign-up (Stefan's brief, 20 Dec 2026): anyone may join, with no approval and no invite, and the public front
  // page, How it works, Events and About show. Dark by default: off, sign-up is exactly as it was.
  openSignup: process.env.OPEN_SIGNUP === 'true',

  // An event nobody ever ended sits live for ever: Shradha's 17 Sep "test" had
  // been in round_transition for four days. Three settings rather than a
  // boolean, because ending live events automatically is worth watching before
  // it is trusted:
  //   off    — nothing runs (default)
  //   report — log exactly which events it WOULD end, and end none
  //   end    — end them
  abandonedEventReaper: (['off', 'report', 'end'] as const)
    .find(m => m === process.env.ABANDONED_EVENT_REAPER) ?? 'off',
  // How long an event may show no sign of life before it counts as abandoned.
  // Four hours is longer than any event RSN runs, and on 22 Sep it selected
  // exactly the two known-stuck events on production and nothing else.
  abandonedEventAfterHours: Number(process.env.ABANDONED_EVENT_AFTER_HOURS ?? 4),

  // An event whose start, length and a grace period have all passed is over, whoever forgot to end it (10 Nov 2026,
  // spec 12/14): live ones are completed as End Event does, never-started ones are marked Ended. Same three settings
  // as the reaper above, but it starts in report mode, so production logs what it would close before it is trusted:
  //   off    — nothing runs
  //   report — log which events it WOULD close, and close none (default)
  //   end    — close them
  overdueEventClose: (['off', 'report', 'end'] as const)
    .find(m => m === process.env.OVERDUE_EVENT_CLOSE) ?? 'report',
  // Event reminders and time-change notices (Part 2 foundation, Task 10): a bell and an email 24 hours and 1 hour
  // before an event, and when its time is moved. Dark until switched on, because turning it on emails members:
  //   off    — nothing is selected or sent (default)
  //   report — log who WOULD be told, write and send nothing
  //   on     — send
  eventComms: (['off', 'report', 'on'] as const)
    .find(m => m === process.env.EVENT_COMMS) ?? 'off',
  // Calendar free/busy (Shirley pilot S8, plan decision D7): a member may connect a Google or Microsoft calendar so the
  // meeting picker shades the times they are busy. Dark until switched on, and it stays dark (fails closed) while
  // CALENDAR_TOKEN_KEY is not a 32-byte base64 key or no provider has both its client id and secret
  // (services/calendar-sync/settings.ts decides):
  //   off — every calendar route answers 404 and the client shows nothing (default)
  //   on  — the routes answer and the client shows Calendars in Settings and the hint in the meeting picker
  calendarSync: (['off', 'on'] as const).find(m => m === process.env.CALENDAR_SYNC) ?? 'off',
  // Member notification emails through one gate (22 Nov 2026, Stefan): a meeting request, an accepted request, a direct
  // message and an invite to a member are queued, sent only while the member is away, coalesced, capped per day, and
  // the rest told the next morning; the weekly digest runs beside it. A rollback lever, not a dark launch:
  //   on  — the gate and the digest jobs run (default)
  //   off — every such email goes at once, as before the gate, and no digest job runs
  notificationEmailGate: (['off', 'on'] as const).find(m => m === process.env.NOTIFICATION_EMAIL_GATE) ?? 'on',
  // On the mail provider's free plan (100 emails a day), the weekly digest and "You should meet …" stop once this many
  // emails have gone that day, so sign-in links always have room (email.service.ts, roomForNewsEmails). Unused on a paid plan.
  newsEmailDailyCeiling: Number(process.env.NEWS_EMAIL_DAILY_CEILING) || 70,
  calendarTokenKey: process.env.CALENDAR_TOKEN_KEY || '',
  // Where the browser starts a connection and where the provider sends it back (`<base>/api/calendar/<provider>/...`).
  // Unset, the API's own address (API_BASE_URL). The registered redirect URIs must match it exactly.
  calendarRedirectBase: process.env.CALENDAR_REDIRECT_BASE || '',
  googleCalendarClientId: process.env.GOOGLE_CALENDAR_CLIENT_ID || '',
  googleCalendarClientSecret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET || '',
  microsoftCalendarClientId: process.env.MICROSOFT_CALENDAR_CLIENT_ID || '',
  microsoftCalendarClientSecret: process.env.MICROSOFT_CALENDAR_CLIENT_SECRET || '',

  // Minutes after an event's planned end before it counts as overdue. A bad value reads as the default.
  overdueEventGraceMinutes: (() => {
    const minutes = Number(process.env.OVERDUE_EVENT_GRACE_MINUTES ?? 120);
    return Number.isFinite(minutes) && minutes >= 0 ? minutes : 120;
  })(),

  // The staff People workspace: prepared profiles, staff corrections and suggestions (21 Dec 2026). Dark until switched on:
  // while off, its routes answer 404 and the client shows no sign of it.
  staffProfiles: process.env.STAFF_PROFILES === 'true',

  // Computed
  isDev: (process.env.NODE_ENV || 'development') === 'development',
  isProd: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
} as const;

export type Config = typeof config;
export default config;
