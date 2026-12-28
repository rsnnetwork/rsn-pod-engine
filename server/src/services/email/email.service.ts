// ─── Email Service ───────────────────────────────────────────────────────────
// Handles sending emails via Resend (production) or console logging (dev).

import { Resend } from 'resend';
import { v4 as uuid } from 'uuid';
import config from '../../config';
import logger from '../../config/logger';
import { generateIcsContent, eventCalendarEntry } from '../calendar/calendar.service';
import { meetingTime } from '../meetings/meeting-time';
import { query } from '../../db';
import { isReservedTestAddress, maskAddress } from '../identity/reserved-address';
import { AsyncLocalStorage } from 'node:async_hooks';
import { SIGN_IN_CODE_TTL_MINUTES } from '../identity/sign-in-code';
import { ErrorCodes, formatEventTime, type EmailKind } from '@rsn/shared';
import { markLinks, recordEmailSent } from '../stats/stats-records';
import { AppError } from '../../middleware/errors';
import type { PersonSuggestionEmailData } from '../notification-email/person-suggestion.rules';

let resend: Resend | null = null;

function getResendClient(): Resend {
  if (!resend) {
    if (!config.resendApiKey) {
      throw new Error('RESEND_API_KEY is not configured');
    }
    resend = new Resend(config.resendApiKey);
  }
  return resend;
}

// ─── Shared shell (11 Sep 2026, Ali: "a border and a beautiful UI, more engaging") ──
// Every email opens on the brand band with the logo and a red accent strip,
// inside a bordered card, and closes on a link back to the app. The words of
// each email are untouched; only the shell is shared.
//
// 22 Sep 2026 (Shradha): the mark was a white silhouette on a navy band. The
// brand mark is the BLACK sheep, which cannot be read on navy, so the band went
// light and carried one lockup image rather than an image plus a text wordmark,
// which also stops the two drifting apart.
//
// 21 Oct 2026 (the client, 19 Oct: "the whole email header should be white" and
// "call it REASON everywhere"): the band is white and the lockup is the REASON
// one, reason-logo.png (1056 by 228, so 160 by 35 here). The old rsn-logo.png
// stays on the client's site because emails already delivered still point at it.
// The red strip and the bordered card are unchanged.
export function emailCardOpen(): string {
  return [
    `<div style="background:#ffffff;border-radius:16px;border:1px solid #dfe3ea;overflow:hidden;box-shadow:0 10px 30px rgba(26,26,46,0.08);">`,
    `<div style="background:#ffffff;padding:28px 32px 22px 32px;text-align:center;">`,
    `<img src="${config.clientUrl}/reason-logo.png" alt="REASON" width="160" height="35" style="display:block;margin:0 auto;" />`,
    `<p style="color:#6b7280;font-size:12px;letter-spacing:2px;text-transform:uppercase;margin:14px 0 0 0;">Connect with Reason</p>`,
    `</div>`,
    `<div style="height:4px;background:#DE322E;font-size:0;line-height:0;">&nbsp;</div>`,
    `<div style="padding:36px 32px 32px 32px;">`,
  ].join("");
}
export function emailCardClose(): string {
  return [
    `</div>`,
    `<div style="border-top:1px solid #f0f2f5;padding:16px 32px;text-align:center;">`,
    `<a href="${config.clientUrl}" style="color:#DE322E;font-size:12px;font-weight:600;letter-spacing:0.5px;text-decoration:none;">app.rsn.network</a>`,
    `</div>`,
    `</div>`,
  ].join("");
}

/** A burst of emails refused for the day's quota is logged once: the first as an error, the rest within this at debug. */
const DAILY_QUOTA_NOTICE_MS = 60_000;
let dailyQuotaNoticedAt = 0;

/** The provider's "daily sending quota used up" refusal (429 `daily_quota_exceeded`), which no retry can get past. */
function isDailyQuotaRefusal(error: unknown): boolean {
  const e = error as { statusCode?: unknown; name?: unknown; message?: unknown } | null;
  return !!e && e.statusCode === 429 && /daily_quota/i.test(`${String(e.name ?? '')} ${String(e.message ?? '')}`);
}

/** Tests only: the next daily-quota refusal is logged as an error again, and the day's count is forgotten. */
export function __resetDailyQuotaNoticeForTests(): void {
  dailyQuotaNoticedAt = 0;
  sentOnProviderDay = null;
}

// ─── Room for the emails nobody asked for (16 Dec 2026) ──────────────────────────────────────────────────────
// The provider's free plan takes 100 emails a day, counted from midnight UTC, and refuses every email after that, a
// member's sign-in link included. The first weekly digest alone was 99. So the emails that go to everyone at once and
// that nobody is waiting for (the weekly digest, "You should meet …") stop at config.newsEmailDailyCeiling and leave
// the rest of the day to sign-ins, meeting requests and invites. The provider says how many have gone with every email
// it takes (x-resend-daily-quota); a paid plan has no such limit and sends no such header, so nothing is held back there.
const providerDay = (now: number) => new Date(now).toISOString().slice(0, 10);
let sentOnProviderDay: { day: string; used: number } | null = null;

function noteProviderCount(headers: Record<string, string> | null | undefined): void {
  const raw = headers?.['x-resend-daily-quota'];
  const used = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  sentOnProviderDay = Number.isFinite(used) ? { day: providerDay(Date.now()), used } : null;
}

/** Whether an email nobody is waiting for may still go today. Yes until the provider has said otherwise today. */
export function roomForNewsEmails(now: number = Date.now()): boolean {
  if (!sentOnProviderDay || sentOnProviderDay.day !== providerDay(now)) return true;
  return sentOnProviderDay.used < config.newsEmailDailyCeiling;
}

/**
 * What sendEmail answers. `sent` is true for an email the provider took, and also for one to an address reserved for
 * testing, which is never offered to the provider and says so in `skipped`.
 */
export interface SendEmailResult {
  sent: boolean;
  skipped?: 'reserved-test-address';
}

// Centralized email sender with deliverability best-practices headers.
//
// It is also the one place that decides whether an email is offered to the provider at all (26 Oct 2026). That day the
// production account's daily sending quota ran out at 06:51 UTC and every email after it, real members' sign-in links
// and meeting confirmations included, was refused. The platform's own end-to-end runs and production smokes had used
// it up: their throwaway members sit on addresses reserved for testing (…@rsn-e2e.invalid, …@example.com) and every
// email to them went to the provider. Nobody has a mailbox on a domain that RFC 2606 and RFC 6761 reserve, so the
// provider is not asked. The answer is the one a delivered email gets, marked `skipped`: a reminder keeps its hour, a
// batch counts the email as sent and nothing is tried again. The provider's own test sink (delivered+label@resend.dev)
// is an address like any other here and goes as before. A call to the provider from anywhere else would get round this;
// email-provider-single-door.test.ts fails if one appears.

// ─── One pace for every email (H2b item 7, 26 Oct 2026) ──────────────────────────────────────────────────────
// The provider takes two sends a second. Every email — a bulk invite, Remind all's one-at-a-time sends, a job's
// burst, a member's single email — reaches it through one process-wide gate that releases a provider call every
// SEND_GAP_MS at most, retries included. A burst runs its sends inside asBulkEmail(); a single email is released ahead
// of the burst waiting behind the gate, so the answer to a member's press waits for one slot at most, never for the
// burst. A waiter is released in its turn whatever became of the one before, so nothing is lost.
export const SEND_GAP_MS = 500;
export interface SendPace { now(): number; pause(ms: number): Promise<void> }
// A clock that only goes forward: the wall clock set back (an NTP step) would hold every email for the size of the step.
const REAL_SEND_PACE: SendPace = { now: () => performance.now(), pause: (ms) => new Promise((r) => setTimeout(r, ms)) };
let sendPace: SendPace = REAL_SEND_PACE;
let lastReleaseAt = Number.NEGATIVE_INFINITY;
const waitingToSend: Array<{ release: () => void; bulk: boolean }> = [];
let releasing = false;
const bulkLane = new AsyncLocalStorage<boolean>();

/** Runs `send` with every email it sends in the bulk lane: behind any single email waiting its turn. */
export function asBulkEmail<T>(send: () => Promise<T>): Promise<T> {
  return bulkLane.run(true, send);
}

/** Resolves when this email may be offered to the provider: single emails go in ahead of the bulk lane. */
function awaitSendTurn(bulk: boolean): Promise<void> {
  return new Promise<void>((release) => {
    const waiter = { release, bulk };
    const firstBulk = bulk ? -1 : waitingToSend.findIndex((w) => w.bulk);
    if (firstBulk === -1) waitingToSend.push(waiter);
    else waitingToSend.splice(firstBulk, 0, waiter);
    void releaseInTurn();
  });
}

async function releaseInTurn(): Promise<void> {
  if (releasing) return;
  releasing = true;
  try {
    while (waitingToSend.length > 0) {
      const wait = lastReleaseAt + SEND_GAP_MS - sendPace.now();
      if (wait > 0) await sendPace.pause(wait);
      lastReleaseAt = sendPace.now();
      waitingToSend.shift()?.release();
    }
  } finally {
    releasing = false;
  }
}

/** Tests run the gate on a clock of their own; `null` puts the real one back. Either way the queue starts empty. */
export function __setSendPaceForTests(pace: SendPace | null): void {
  sendPace = pace ?? REAL_SEND_PACE;
  lastReleaseAt = Number.NEGATIVE_INFINITY;
  waitingToSend.length = 0;
  releasing = false;
}

async function sendEmail(opts: {
  /** What it is about, for the stats of emails sent and opened (services/stats). */
  kind: EmailKind;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** `contentType` matters for calendar invites: `text/calendar; method=REQUEST`
   *  is what makes Gmail/Outlook/Apple render an inline Accept/Decline invite
   *  instead of a bare .ics download (Stefan, 9 Sep 2026). */
  attachments?: { filename: string; content: string; contentType?: string }[];
  /** Extra headers (22 Nov 2026: List-Unsubscribe on the weekly digest). They never replace X-Entity-Ref-ID. */
  headers?: Record<string, string>;
}): Promise<SendEmailResult> {
  if (!config.resendApiKey) {
    logger.warn({ to: opts.to, subject: opts.subject }, 'No email provider — email skipped');
    return { sent: false };
  }

  if (isReservedTestAddress(opts.to)) {
    logger.debug({ subject: opts.subject, to: maskAddress(opts.to) }, 'email to a reserved test address not sent');
    return { sent: true, skipped: 'reserved-test-address' };
  }

  const senderName = 'REASON';
  const fromRaw = config.emailFrom; // e.g. noreply@rsn.network
  const from = fromRaw.includes('<') ? fromRaw : `${senderName} <${fromRaw}>`;

  const marked = markLinks(opts.html);
  const client = getResendClient();
  const emailPayload: any = {
    from,
    to: [opts.to],
    subject: opts.subject,
    html: marked.html,
    text: opts.text,
    replyTo: opts.replyTo || fromRaw.replace(/.*<|>.*/g, ''),
    headers: {
      ...(opts.headers ?? {}),
      'X-Entity-Ref-ID': uuid(), // unique per email — prevents Gmail grouping into one thread
    },
  };

  if (opts.attachments && opts.attachments.length > 0) {
    emailPayload.attachments = opts.attachments.map(a => ({
      filename: a.filename,
      content: Buffer.from(a.content).toString('base64'),
      ...(a.contentType ? { contentType: a.contentType } : {}),
    }));
  }

  // Retry with exponential backoff for rate-limit and transient errors
  const MAX_RETRIES = 3;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await awaitSendTurn(bulkLane.getStore() === true);
    const { error, headers } = await client.emails.send(emailPayload);

    if (!error) {
      noteProviderCount(headers);
      if (attempt > 0) logger.warn({ to: opts.to, attempt }, `Email sent after ${attempt} retries: ${opts.subject}`);
      else logger.info({ to: opts.to }, `Email sent: ${opts.subject}`);
      void recordEmailSent(marked.id, opts.kind);
      return { sent: true };
    }

    // The day's sending quota is used up (H2b item 8b, 26 Oct 2026): nothing goes until it resets, so this is not
    // tried again (it used to be, three more times and seven seconds per email), and a burst of refused emails is
    // logged as an error once, the rest at debug.
    if (isDailyQuotaRefusal(error)) {
      const now = Date.now();
      sentOnProviderDay = { day: providerDay(now), used: Number.POSITIVE_INFINITY };
      if (now - dailyQuotaNoticedAt > DAILY_QUOTA_NOTICE_MS) {
        dailyQuotaNoticedAt = now;
        logger.error({ error, to: opts.to }, `The mail provider's daily quota is used up; emails are not sent until it resets: ${opts.subject}`);
      } else {
        logger.debug({ to: opts.to }, `Not sent: the mail provider's daily quota is used up: ${opts.subject}`);
      }
      return { sent: false };
    }

    const statusCode = (error as any).statusCode;
    const isRetryable = statusCode === 429 || statusCode === 500 || statusCode === 503;

    if (!isRetryable || attempt === MAX_RETRIES) {
      logger.error({ error, to: opts.to, attempts: attempt + 1 }, `Failed to send email: ${opts.subject}`);
      return { sent: false };
    }

    // Exponential backoff: 1s, 2s, 4s
    await sendPace.pause(1000 * Math.pow(2, attempt));
  }

  return { sent: false };
}

// 1 Nov 2026 (30 Oct review: Stefan expected a password): the email says no password is needed, and carries the
// 6-digit code from services/identity/sign-in-code.ts, large, for a member who reads it on another device or in a
// mail app's own browser and types it on the waiting screen instead.
function signInCodeHtml(code: string): string {
  return `
          <div style="text-align:center;margin:28px 0 8px 0;">
            <p style="color:#64748b;font-size:14px;line-height:1.5;margin:0 0 10px 0;">Or type this code on the sign-in page:</p>
            <p data-sign-in-code style="display:inline-block;color:#1a1a2e;background:#f4f5f7;border:1px solid #dfe3ea;border-radius:12px;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:36px;font-weight:700;letter-spacing:8px;padding:14px 18px 14px 26px;margin:0;">${escapeHtml(code)}</p>
            <p style="color:#64748b;font-size:13px;line-height:1.5;margin:10px 0 0 0;">The code works for ${SIGN_IN_CODE_TTL_MINUTES} minutes.</p>
          </div>`;
}

export async function sendMagicLinkEmail(
  to: string,
  magicLinkUrl: string,
  code?: string
): Promise<void> {
  const subject = 'Sign in to REASON';
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            No password needed. Click the button below to sign in to your account. This link expires in ${config.magicLinkExpiryMinutes} minutes.
          </p>
          
          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(magicLinkUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              Sign In
            </a>
          </div>
          ${code ? signInCodeHtml(code) : ''}
          
          <p style="color:#64748b;font-size:13px;line-height:1.5;margin:24px 0 0 0;">
            If the button doesn't work, copy and paste this link into your browser:
          </p>
          <p style="color:#DE322E;font-size:12px;word-break:break-all;margin:8px 0 0 0;">
            ${escapeHtml(magicLinkUrl)}
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          If you didn't request this email, you can safely ignore it.
        </p>
      </div>
    </body>
    </html>
  `;

  // Use Resend if API key is configured
  if (config.resendApiKey) {
    const codeText = code
      ? `\n\nOr type this code on the sign-in page: ${code}\nThe code works for ${SIGN_IN_CODE_TTL_MINUTES} minutes.`
      : '';
    const text = `Sign in to REASON\n\nNo password needed. Click the link below to sign in to your account. This link expires in ${config.magicLinkExpiryMinutes} minutes.\n\n${magicLinkUrl}${codeText}\n\nIf you didn't request this email, you can safely ignore it.`;
    const result = await sendEmail({ kind: 'sign-in', to, subject, html, text });
    if (!result.sent) {
      throw new Error('Email send failed');
    }
    return;
  }

  // Fallback: log to console in development
  logger.warn({ to, magicLinkUrl }, 'No email provider configured — magic link logged to console');
}

// ─── Session Recap Email ────────────────────────────────────────────────────

interface RecapEmailData {
  sessionTitle: string;
  peopleMet: number;
  mutualConnections: number;
  avgRating: number;
  recapUrl: string;
}

export async function sendSessionRecapEmail(
  to: string,
  displayName: string,
  data: RecapEmailData
): Promise<void> {
  const subject = `Your REASON Recap — ${data.sessionTitle}`;
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 32px 0;text-align:center;">Event Recap</p>

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">
            Hey ${escapeHtml(displayName)},
          </p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            Thanks for joining <strong>${escapeHtml(data.sessionTitle)}</strong>! Here's your event recap:
          </p>

          <!-- Phase 6 (29 April 2026 spec) — labels aligned with Stefan's
               clarification: "Mutual matches" = distinct people met,
               "Want to meet again" = both-said-yes subset. The data fields
               keep their original property names (peopleMet, mutualConnections)
               for backwards compatibility; only the rendered labels changed. -->
          <div style="display:flex;gap:12px;margin:0 0 24px 0;">
            <div style="flex:1;text-align:center;background:rgba(222,50,46,0.08);border-radius:10px;padding:16px 8px;">
              <p style="color:#DE322E;font-size:24px;font-weight:700;margin:0;">${data.peopleMet}</p>
              <p style="color:#6b7280;font-size:12px;margin:4px 0 0 0;">Mutual Matches</p>
            </div>
            <div style="flex:1;text-align:center;background:rgba(16,185,129,0.1);border-radius:10px;padding:16px 8px;">
              <p style="color:#10b981;font-size:24px;font-weight:700;margin:0;">${data.mutualConnections}</p>
              <p style="color:#6b7280;font-size:12px;margin:4px 0 0 0;">Want to Meet Again</p>
            </div>
            <div style="flex:1;text-align:center;background:rgba(245,158,11,0.1);border-radius:10px;padding:16px 8px;">
              <p style="color:#f59e0b;font-size:24px;font-weight:700;margin:0;">${data.avgRating.toFixed(1)}</p>
              <p style="color:#6b7280;font-size:12px;margin:4px 0 0 0;">Avg Rating</p>
            </div>
          </div>

          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(data.recapUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              View Full Recap
            </a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Meet people you have a reason to know.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hey ${displayName},\n\nThanks for joining ${data.sessionTitle}! Here's your event recap:\n\nMutual Matches: ${data.peopleMet}\nWant to Meet Again: ${data.mutualConnections}\nAvg Rating: ${data.avgRating.toFixed(1)}\n\nView Full Recap: ${data.recapUrl}\n\nREASON — Meet people you have a reason to know.`;
    await sendEmail({ kind: 'event', to, subject, html, text });
    return;
  }

  logger.warn({ to, sessionTitle: data.sessionTitle }, 'No email provider — recap email skipped');
}

// ─── DM Notification Email (Phase D of chat-fix-and-dm-system, 1 May 2026) ─

interface DmNotificationEmailData {
  senderName: string;
  snippet: string;
  threadUrl: string;
}

/**
 * Sent when a user receives a DM while offline. Debounced one-per-hour
 * per (sender, recipient) pair by the caller (dm-handlers.ts).
 */
export async function sendDmNotificationEmail(
  to: string,
  recipientDisplayName: string,
  data: DmNotificationEmailData,
): Promise<SendEmailResult> {
  const subject = `${data.senderName} sent you a message on REASON`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">New message</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            <strong>${escapeHtml(data.senderName)}</strong> sent you a message on REASON.
          </p>
          <div style="background:#f8f9fa;border-left:3px solid #DE322E;border-radius:6px;padding:12px 16px;margin:0 0 24px 0;">
            <p style="color:#374151;font-size:14px;line-height:1.5;margin:0;">${escapeHtml(data.snippet)}</p>
          </div>
          <div style="text-align:center;margin:24px 0;">
            <a href="${escapeAttr(data.threadUrl)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 32px;border-radius:8px;">View Message</a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          You're receiving this because someone messaged you on REASON.
          You can change your notification preferences in Settings.
        </p>
      </div>
    </body></html>`;

  if (config.resendApiKey) {
    const text = `Hey ${recipientDisplayName},\n\n${data.senderName} sent you a message on REASON:\n\n"${data.snippet}"\n\nView the conversation: ${data.threadUrl}\n\nREASON — Meet people you have a reason to know.`;
    return sendEmail({ kind: 'messages', to, subject, html, text });
  }

  logger.warn({ to, senderName: data.senderName }, 'No email provider — DM notification email skipped');
  return { sent: false };
}

// ─── Host Event Recap Email ─────────────────────────────────────────────────

interface HostRecapEmailData {
  sessionTitle: string;
  totalParticipants: number;
  totalRounds: number;
  /**
   * Phase 6 (29 April 2026 spec) — `totalMatches` is now the SUCCESSFUL
   * (status='completed') match count. Optional `matchesCreated` carries
   * the all-statuses tally so the host recap can show "Matches created:
   * X / Successful: Y" per the user's option C. When `matchesCreated`
   * is omitted, the email falls back to a single "Matches" number for
   * back-compat with older callers.
   */
  totalMatches: number;
  matchesCreated?: number;
  avgEventRating: number;
  mutualConnectionsCount: number;
  recapUrl: string;
}

export async function sendHostRecapEmail(
  to: string,
  displayName: string,
  data: HostRecapEmailData
): Promise<void> {
  const subject = `Host Recap — ${data.sessionTitle}`;
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 32px 0;text-align:center;">Host Event Recap</p>

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">
            Hey ${escapeHtml(displayName)},
          </p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            Here's the full recap for <strong>${escapeHtml(data.sessionTitle)}</strong>:
          </p>

          <table style="width:100%;border-collapse:collapse;margin:0 0 24px 0;">
            <tr>
              <td style="text-align:center;background:rgba(222,50,46,0.08);border-radius:10px;padding:16px 8px;width:33%;">
                <p style="color:#DE322E;font-size:24px;font-weight:700;margin:0;">${data.totalParticipants}</p>
                <p style="color:#6b7280;font-size:11px;margin:4px 0 0 0;">Participants</p>
              </td>
              <td style="width:8px;"></td>
              <td style="text-align:center;background:rgba(222,50,46,0.08);border-radius:10px;padding:16px 8px;width:33%;">
                <p style="color:#DE322E;font-size:24px;font-weight:700;margin:0;">${data.totalRounds}</p>
                <p style="color:#6b7280;font-size:11px;margin:4px 0 0 0;">Rounds</p>
              </td>
              <td style="width:8px;"></td>
              <td style="text-align:center;background:rgba(222,50,46,0.08);border-radius:10px;padding:16px 8px;width:33%;">
                <p style="color:#DE322E;font-size:24px;font-weight:700;margin:0;">${data.matchesCreated != null ? `${data.matchesCreated} / ${data.totalMatches}` : data.totalMatches}</p>
                <p style="color:#6b7280;font-size:11px;margin:4px 0 0 0;">${data.matchesCreated != null ? 'Matches Created / Successful' : 'Matches'}</p>
              </td>
            </tr>
          </table>

          <table style="width:100%;border-collapse:collapse;margin:0 0 24px 0;">
            <tr>
              <td style="text-align:center;background:rgba(245,158,11,0.1);border-radius:10px;padding:16px 8px;width:50%;">
                <p style="color:#f59e0b;font-size:24px;font-weight:700;margin:0;">${data.avgEventRating > 0 ? data.avgEventRating.toFixed(1) : '—'}</p>
                <p style="color:#6b7280;font-size:11px;margin:4px 0 0 0;">Avg Rating</p>
              </td>
              <td style="width:8px;"></td>
              <td style="text-align:center;background:rgba(16,185,129,0.1);border-radius:10px;padding:16px 8px;width:50%;">
                <p style="color:#10b981;font-size:24px;font-weight:700;margin:0;">${data.mutualConnectionsCount}</p>
                <p style="color:#6b7280;font-size:11px;margin:4px 0 0 0;">Mutual Connections</p>
              </td>
            </tr>
          </table>

          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(data.recapUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              View Full Recap
            </a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Meet people you have a reason to know.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const matchesLine = data.matchesCreated != null
      ? `Matches Created / Successful: ${data.matchesCreated} / ${data.totalMatches}`
      : `Matches: ${data.totalMatches}`;
    const text = `Hey ${displayName},\n\nHere's the full recap for ${data.sessionTitle}:\n\nParticipants: ${data.totalParticipants}\nRounds: ${data.totalRounds}\n${matchesLine}\nAvg Rating: ${data.avgEventRating > 0 ? data.avgEventRating.toFixed(1) : 'N/A'}\nMutual Connections: ${data.mutualConnectionsCount}\n\nView Full Recap: ${data.recapUrl}\n\nREASON — Meet people you have a reason to know.`;
    await sendEmail({ kind: 'event', to, subject, html, text });
    return;
  }

  logger.warn({ to, sessionTitle: data.sessionTitle }, 'No email provider — host recap email skipped');
}

// ─── An event's image and time, in an event email (10 Nov 2026 spec, Part 3 Task 1) ────────────────────────────

/**
 * The event's image at the head of its email, as wide as the card: an absolute address on the API (mail clients block
 * a data URL). Empty for an event with no image, whose emails are unchanged, and for any address that is not an event
 * image on this API (only eventImageUrl's own addresses are ever shown).
 */
function eventImageHead(imageUrl: string | null | undefined): string {
  const api = (config.apiBaseUrl ?? '').replace(/\/+$/, '');
  if (!imageUrl || !api || !imageUrl.startsWith(`${api}/api/sessions/`)) return '';
  return `<img src="${escapeAttr(imageUrl)}" alt="" width="480" style="width:100%;max-width:480px;height:auto;display:block;border:0;border-radius:10px;margin:0 0 24px 0;" />`;
}

/** When an event starts, on its own clock and naming its zone ("Tuesday 17 November, 14:00 (CET)"); UTC when it has none. */
function eventWhen(calendarEvent: { startTime: Date; timezone?: string | null }): string {
  return formatEventTime(calendarEvent.startTime, calendarEvent.timezone, 'long');
}

// ─── An in-person event's place, in an event email (30 Oct 2026) ───────────────────────────────

/**
 * The lines an in-person event's invite and registration emails add: "In person, at {place}." and its Google
 * Calendar and Outlook.com links, which carry the place. Empty for an event online, whose emails are unchanged.
 */
function inPersonLines(calendarEvent: InviteEmailData['calendarEvent']): { html: string; text: string } {
  if (!calendarEvent?.place) return { html: '', text: '' };
  const { links } = eventCalendarEntry(calendarEvent, config.clientUrl);
  const linkStyle = 'display:inline-block;color:#DE322E;font-size:14px;font-weight:600;text-decoration:none;';
  const html = `<p data-place style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 16px 0;text-align:center;">In person, at <strong>${escapeHtml(calendarEvent.place)}</strong>.</p>`
    + (links
      ? `<p style="text-align:center;margin:0 0 16px 0;"><a href="${escapeAttr(links.google)}" style="${linkStyle}">Add to Google Calendar</a>`
        + ` &nbsp;·&nbsp; <a href="${escapeAttr(links.outlook)}" style="${linkStyle}">Add to Outlook.com</a></p>`
      : '');
  const text = `In person, at ${calendarEvent.place}.`
    + (links ? `\nAdd to Google Calendar: ${links.google}\nAdd to Outlook.com: ${links.outlook}` : '');
  return { html, text };
}

/** The emailed .ics of an event: an in-person event's place as LOCATION, else the event's page as before. */
function eventIcs(calendarEvent: NonNullable<InviteEmailData['calendarEvent']>): string {
  const entry = eventCalendarEntry(calendarEvent, config.clientUrl);
  return generateIcsContent({
    title: calendarEvent.title,
    description: entry.description,
    startTime: calendarEvent.startTime,
    durationMinutes: calendarEvent.durationMinutes,
    organizerName: calendarEvent.organizerName,
    organizerEmail: calendarEvent.organizerEmail,
    location: entry.location,
  });
}

// ─── Invite Email ───────────────────────────────────────────────────────────

interface InviteEmailData {
  inviterName: string;
  type: 'pod' | 'session' | 'platform' | 'circle';
  targetName?: string; // pod or session name
  inviteUrl: string;
  calendarEvent?: {
    title: string;
    description?: string;
    startTime: Date;
    durationMinutes: number;
    organizerName?: string;
    organizerEmail?: string;
    sessionId?: string;
    /** Where an in-person event happens (30 Oct 2026); absent for an event online. */
    place?: string;
    /** The event's own zone (Part 3 Task 1): the When line is on its clock. Absent: UTC, named. */
    timezone?: string | null;
    /** The event's image (Part 3 Task 1), shown at the head of the email; absent or null: none. */
    imageUrl?: string | null;
  };
}

/**
 * 13 Aug 2026: "New user has no idea what RSN is when landing after clicking
 * an invite link." Claus preferred fixing this in the email rather than
 * building an on-platform explainer, so the invite now says what REASON is
 * and what happens next, in plain prose, before it asks anyone to join.
 * A pure builder, so the copy is testable without an email provider.
 * 21 Oct 2026 (the client, 19 Oct: "call it REASON everywhere"): the subject,
 * the opening and the description say REASON; the tagline stays as it is.
 */
export function buildInviteEmail(data: InviteEmailData): { subject: string; html: string; text: string } {
  const typeLabel = data.type === 'pod' ? 'a pod' : data.type === 'session' ? 'an event' : data.type === 'circle' ? 'a circle' : 'the platform';
  const targetLine = data.targetName ? ` — <strong>${escapeHtml(data.targetName)}</strong>` : '';
  const targetText = data.targetName ? ` — ${data.targetName}` : '';

  const subject = `${data.inviterName} invited you to ${data.targetName || 'REASON'}`;

  const openingHtml = data.type === 'platform'
    ? `<strong>${escapeHtml(data.inviterName)}</strong> invited you to REASON.`
    : `<strong>${escapeHtml(data.inviterName)}</strong> has invited you to join ${typeLabel}${targetLine} on REASON.`;
  const openingText = data.type === 'platform'
    ? `${data.inviterName} invited you to REASON.`
    : `${data.inviterName} has invited you to join ${typeLabel}${targetText} on REASON.`;

  const whatItIs =
    'REASON is a private network where people meet for a stated reason rather than by browsing profiles. ' +
    'You say who you are looking for, and it keeps looking, including as new people join.';
  // A pod or event invite may reach someone who is already a member, so only a
  // platform invite promises them the sign-up conversation.
  const whatHappensNext = data.type === 'platform'
    ? 'Joining takes a few minutes: a short conversation about who you want to meet, and you are in.'
    : '';
  const place = inPersonLines(data.calendarEvent);
  // Part 3 Task 1 (spec 03, "every email"): an event invite says when, on the event's clock, and shows its image.
  const when = data.calendarEvent ? `When: ${eventWhen(data.calendarEvent)}` : '';

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          ${eventImageHead(data.calendarEvent?.imageUrl)}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            ${openingHtml}
          </p>
          ${when ? `<p data-when style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 16px 0;">${escapeHtml(when)}</p>` : ''}
          <p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 16px 0;">
            ${whatItIs}
          </p>
          ${whatHappensNext ? `<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 24px 0;">${whatHappensNext}</p>` : ''}
          ${place.html}

          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(data.inviteUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              Accept Invite
            </a>
          </div>

          <p style="color:#64748b;font-size:13px;line-height:1.5;margin:24px 0 0 0;">
            If the button doesn't work, copy and paste this link into your browser:
          </p>
          <p style="color:#DE322E;font-size:12px;word-break:break-all;margin:8px 0 0 0;">
            ${escapeHtml(data.inviteUrl)}
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Meet people you have a reason to know.
        </p>
      </div>
    </body>
    </html>
  `;

  const text = [openingText, ...(when ? ['', when] : []), '', whatItIs, whatHappensNext, ...(place.text ? ['', place.text] : []), '', `Accept Invite: ${data.inviteUrl}`, '', 'REASON — Meet people you have a reason to know.']
    .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
    .join('\n');

  return { subject, html, text };
}

/**
 * Sends an invite email and says whether it went. The mail provider answers a refusal (a bad address, its rate limit
 * after the retries, an outage, the network) rather than throwing, so `sent` is false for those, and with no provider
 * configured nothing goes either (26 Oct 2026: a reminder keeps an invite's hour only for an email that went). An
 * address reserved for testing is not offered to the provider and counts as sent (see sendEmail).
 */
export async function sendInviteEmail(
  to: string,
  data: InviteEmailData
): Promise<SendEmailResult> {
  const { subject, html, text } = buildInviteEmail(data);

  if (config.resendApiKey) {
    const attachments: { filename: string; content: string }[] = [];

    // Attach .ics calendar invite for session invites with scheduled time
    if (data.calendarEvent) {
      const icsContent = eventIcs(data.calendarEvent);
      attachments.push({ filename: 'event.ics', content: icsContent });
    }

    return sendEmail({ kind: 'invite', to, subject, html, text, attachments: attachments.length > 0 ? attachments : undefined });
  }

  logger.warn({ to, type: data.type }, 'No email provider — invite email skipped');
  return { sent: false };
}

// ─── Session Registration Confirmation Email ─────────────────────────────────
// Sent when a user SELF-registers for an event (no host invite). Mirrors the
// invite email's calendar attachment so a self-signup also lands the event on
// the user's calendar with a 15-minute reminder.

interface RegistrationConfirmationData {
  recipientName?: string;
  sessionTitle: string;
  sessionUrl: string;
  calendarEvent?: {
    title: string;
    description?: string;
    startTime: Date;
    durationMinutes: number;
    organizerName?: string;
    organizerEmail?: string;
    sessionId?: string;
    /** Where an in-person event happens (30 Oct 2026); absent for an event online. */
    place?: string;
    /** The event's own zone (Part 3 Task 1): the time is on its clock, named. Absent: UTC, named. */
    timezone?: string | null;
    /** The event's image (Part 3 Task 1), shown at the head of the email; absent or null: none. */
    imageUrl?: string | null;
  };
}

/**
 * The "you're registered" email, built without sending (testable). Part 3 Task 1: the time is the event's wall clock
 * with its zone named ("Tuesday 17 November, 14:00 (CET)"), where it used to be a raw GMT timestamp, and an event with
 * an image shows it at the head.
 */
export function buildRegistrationConfirmationEmail(data: RegistrationConfirmationData): { subject: string; html: string; text: string } {
  const greetingName = data.recipientName ? ` ${escapeHtml(data.recipientName)}` : '';
  const when = data.calendarEvent ? eventWhen(data.calendarEvent) : '';
  const whenLine = when
    ? `<p data-when style="color:#475569;font-size:14px;line-height:1.6;margin:0 0 8px 0;text-align:center;">${escapeHtml(when)}</p>`
    : '';
  const calendarNote = data.calendarEvent
    ? `<p style="color:#64748b;font-size:13px;line-height:1.5;margin:20px 0 0 0;text-align:center;">A calendar invite is attached — add it to get a reminder 15 minutes before.</p>`
    : '';
  const place = inPersonLines(data.calendarEvent);
  const subject = `You're registered — ${data.sessionTitle}`;
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          ${eventImageHead(data.calendarEvent?.imageUrl)}
          <h1 style="color:#1a1a2e;font-size:22px;font-weight:700;margin:0 0 16px 0;text-align:center;">You're registered${greetingName}!</h1>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;text-align:center;">
            You're all set for <strong>${escapeHtml(data.sessionTitle)}</strong>.
          </p>
          ${whenLine}
          ${place.html}
          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(data.sessionUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              View Event
            </a>
          </div>
          ${calendarNote}
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Meet people you have a reason to know.
        </p>
      </div>
    </body>
    </html>
  `;

  const placeText = place.text ? `\n\n${place.text}` : '';
  const whenText = when ? `\n\nWhen: ${when}` : '';
  const text = `You're registered for ${data.sessionTitle}.${data.calendarEvent ? ' A calendar invite is attached.' : ''}${whenText}${placeText}\n\nView event: ${data.sessionUrl}\n\nREASON — Meet people you have a reason to know.`;
  return { subject, html, text };
}

export async function sendSessionRegistrationConfirmationEmail(
  to: string,
  data: RegistrationConfirmationData,
): Promise<void> {
  const { subject, html, text } = buildRegistrationConfirmationEmail(data);
  if (config.resendApiKey) {
    const attachments: { filename: string; content: string }[] = [];

    if (data.calendarEvent) {
      const icsContent = eventIcs(data.calendarEvent);
      attachments.push({ filename: 'event.ics', content: icsContent });
    }

    await sendEmail({ kind: 'event', to, subject, html, text, attachments: attachments.length > 0 ? attachments : undefined });
    return;
  }

  logger.warn({ to, sessionTitle: data.sessionTitle }, 'No email provider — registration confirmation skipped');
}

// ─── Join Request Confirmation Email ────────────────────────────────────────

export async function sendJoinRequestConfirmationEmail(
  to: string,
  fullName: string
): Promise<void> {
  const subject = 'REASON — We received your request';
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(fullName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            Thank you for requesting to join REASON. We've received your application and our team will review it shortly.
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            REASON is an invite-only community for professionals of every kind, from founders to employees, investors and advisors, who value honesty over hype. We review every application carefully to maintain the quality of our community.
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 0 0;">
            You'll hear from us within 1-3 business days.
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hi ${fullName},\n\nThank you for requesting to join REASON. We've received your application and our team will review it shortly.\n\nREASON is an invite-only community for professionals of every kind, from founders to employees, investors and advisors, who value honesty over hype. We review every application carefully to maintain the quality of our community.\n\nYou'll hear from us within 1-3 business days.\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'application', to, subject, html, text });
    return;
  }

  logger.warn({ to }, 'No email provider — join request confirmation email skipped');
}

// ─── Join Request Welcome Email (Approved) ──────────────────────────────────

export async function sendJoinRequestWelcomeEmail(
  to: string,
  fullName: string,
  loginUrl: string
): Promise<void> {
  const subject = 'Welcome to REASON — You\'re in!';
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(fullName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            Great news — your request to join REASON has been <strong style="color:#1a1a2e;">approved</strong>!
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            You're now part of a community of professionals of every kind, from founders to employees, investors and advisors, who connect with honesty and purpose. No pitching. No selling. Just real conversations.
          </p>

          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(loginUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              Sign In to REASON
            </a>
          </div>

          <p style="color:#6b7280;font-size:14px;line-height:1.6;margin:0;">
            Your first step: sign up for an event and meet five people in focused 8-minute conversations.
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hi ${fullName},\n\nGreat news — your request to join REASON has been approved!\n\nYou're now part of a community of professionals of every kind, from founders to employees, investors and advisors, who connect with honesty and purpose. No pitching. No selling. Just real conversations.\n\nSign In to REASON: ${loginUrl}\n\nYour first step: sign up for an event and meet five people in focused 8-minute conversations.\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'application', to, subject, html, text });
    return;
  }

  logger.warn({ to }, 'No email provider — welcome email skipped');
}

// ─── Join Request Decline Email ─────────────────────────────────────────────

export async function sendJoinRequestDeclineEmail(
  to: string,
  fullName: string
): Promise<void> {
  const subject = 'REASON — Update on your request';
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(fullName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            Thank you for your interest in REASON. After reviewing your application, we're unable to offer access at this time.
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            REASON is a curated community, and we carefully consider each application. This decision is based on our current community composition and needs.
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 0 0;">
            If your circumstances change or you receive an invite from a current member, you're welcome to reapply.
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hi ${fullName},\n\nThank you for your interest in REASON. After reviewing your application, we're unable to offer access at this time.\n\nREASON is a curated community, and we carefully consider each application. This decision is based on our current community composition and needs.\n\nIf your circumstances change or you receive an invite from a current member, you're welcome to reapply.\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'application', to, subject, html, text });
    return;
  }

  logger.warn({ to }, 'No email provider — decline email skipped');
}

// ─── Join Request Reminder Email (Nudge / Poke) ─────────────────────────────

export async function sendJoinRequestReminderEmail(
  to: string,
  fullName: string,
  loginUrl: string,
  reminderCount: number
): Promise<void> {
  const isSecondReminder = reminderCount >= 2;
  const subject = isSecondReminder
    ? 'REASON — Your spot is still waiting'
    : 'REASON — Don\'t forget to complete your signup!';

  const mainMessage = isSecondReminder
    ? 'We noticed you haven\'t completed your signup yet. Your approved spot at REASON is still reserved — but it won\'t last forever.'
    : 'You were approved to join REASON! We\'d love to see you at our next event. Complete your signup in under a minute.';

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(fullName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            ${mainMessage}
          </p>

          <div style="text-align:center;margin:32px 0;">
            <a href="${escapeAttr(loginUrl)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              Complete Your Signup
            </a>
          </div>

          <p style="color:#6b7280;font-size:14px;line-height:1.6;margin:0;">
            Once you're in, join an event and meet five people in focused 8-minute conversations. No pitching. No selling. Just real talk.
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hi ${fullName},\n\n${mainMessage}\n\nComplete Your Signup: ${loginUrl}\n\nOnce you're in, join an event and meet five people in focused 8-minute conversations. No pitching. No selling. Just real talk.\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'application', to, subject, html, text });
    return;
  }

  logger.warn({ to }, 'No email provider — reminder email skipped');
}

// ─── Generic Message Email (admin → applicant) ─────────────────────────────

export async function sendGenericEmail(
  to: string,
  recipientName: string,
  data: { subject: string; body: string }
): Promise<void> {
  const subject = data.subject;
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(recipientName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 0 0;white-space:pre-wrap;">${escapeHtml(data.body)}</p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const text = `Hi ${recipientName},\n\n${data.body}\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'application', to, subject, html, text });
    return;
  }

  logger.warn({ to }, 'No email provider — generic email skipped');
}

// ─── Join Request — Admin Review Email (one-click approve / reject) ────────

export interface JoinRequestAdminReviewData {
  adminDisplayName: string;
  applicantName: string;
  applicantEmail: string;
  applicantLinkedinUrl: string | null;
  applicantReason: string | null;
  approveUrl: string;
  rejectUrl: string;
  dashboardUrl: string;
  expiresInHours: number;
}

export async function sendJoinRequestAdminReviewEmail(
  to: string,
  data: JoinRequestAdminReviewData,
): Promise<void> {
  const subject = `New REASON join request — ${data.applicantName}`;
  const reasonBlock = data.applicantReason
    ? `<tr><td style="padding:8px 0;color:#6b7280;font-size:13px;width:90px;">Why REASON</td>
         <td style="padding:8px 0;color:#374151;font-size:14px;line-height:1.5;">${escapeHtml(data.applicantReason)}</td></tr>`
    : '';
  // LinkedIn is optional on the join form. With no address the row stays and says so,
  // plainly and without a link, so the admin can tell "not given" from "not shown".
  const linkedinUrl = data.applicantLinkedinUrl?.trim();
  const linkedinBlock = linkedinUrl
    ? `<tr><td style="padding:8px 0;color:#6b7280;font-size:13px;width:90px;">LinkedIn</td>
         <td style="padding:8px 0;font-size:14px;word-break:break-all;"><a href="${escapeAttr(linkedinUrl)}" style="color:#DE322E;text-decoration:none;">${escapeHtml(linkedinUrl)}</a></td></tr>`
    : `<tr><td style="padding:8px 0;color:#6b7280;font-size:13px;width:90px;">LinkedIn</td>
         <td style="padding:8px 0;color:#6b7280;font-size:14px;">Not given</td></tr>`;
  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <meta name="referrer" content="no-referrer">
    </head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:560px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}

          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Hi ${escapeHtml(data.adminDisplayName)},
          </p>
          <p style="color:#374151;font-size:16px;line-height:1.6;margin:0 0 24px 0;">
            A new request to join REASON just came in. You can approve or decline below — no need to open the dashboard.
          </p>

          <div style="background:#f8f9fa;border:1px solid #e5e7eb;border-radius:12px;padding:16px 20px;margin:0 0 28px 0;">
            <table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
              <tr><td style="padding:8px 0;color:#6b7280;font-size:13px;width:90px;">Name</td>
                  <td style="padding:8px 0;color:#1a1a2e;font-size:15px;font-weight:600;">${escapeHtml(data.applicantName)}</td></tr>
              <tr><td style="padding:8px 0;color:#6b7280;font-size:13px;">Email</td>
                  <td style="padding:8px 0;color:#374151;font-size:14px;word-break:break-all;">${escapeHtml(data.applicantEmail)}</td></tr>
              ${linkedinBlock}
              ${reasonBlock}
            </table>
          </div>

          <table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 24px 0;">
            <tr>
              <td style="padding:0 6px 12px 0;width:50%;">
                <a href="${escapeAttr(data.approveUrl)}"
                   style="display:block;text-align:center;background:#DE322E;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 0;border-radius:10px;">
                  Approve
                </a>
              </td>
              <td style="padding:0 0 12px 6px;width:50%;">
                <a href="${escapeAttr(data.rejectUrl)}"
                   style="display:block;text-align:center;background:#ffffff;color:#1a1a2e;font-size:16px;font-weight:600;text-decoration:none;padding:13px 0;border-radius:10px;border:1px solid #d1d5db;">
                  Decline
                </a>
              </td>
            </tr>
          </table>

          <p style="color:#6b7280;font-size:13px;line-height:1.6;margin:0 0 8px 0;">
            Each link takes you to a confirmation page so nothing is acted on until you click again. Links expire in ${data.expiresInHours} hours.
          </p>
          <p style="color:#6b7280;font-size:13px;line-height:1.6;margin:0;">
            Prefer the dashboard? <a href="${escapeAttr(data.dashboardUrl)}" style="color:#DE322E;text-decoration:none;">Open it here</a>.
          </p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Fast, focused, and human.
        </p>
      </div>
    </body>
    </html>
  `;

  if (config.resendApiKey) {
    const linkedin = `\nLinkedIn: ${linkedinUrl || 'Not given'}`;
    const reason = data.applicantReason ? `\nWhy REASON: ${data.applicantReason}` : '';
    const text =
      `Hi ${data.adminDisplayName},\n\n` +
      `A new request to join REASON just came in.\n\n` +
      `Name: ${data.applicantName}\nEmail: ${data.applicantEmail}${linkedin}${reason}\n\n` +
      `Approve: ${data.approveUrl}\nDecline: ${data.rejectUrl}\n\n` +
      `Each link opens a confirmation page so nothing happens until you click again. Links expire in ${data.expiresInHours} hours.\n\n` +
      `Prefer the dashboard: ${data.dashboardUrl}\n\nREASON — Fast, focused, and human.`;
    await sendEmail({ kind: 'staff', to, subject, html, text });
    return;
  }

  logger.warn({ to, applicantEmail: data.applicantEmail }, 'No email provider — admin review email skipped');
}

// ─── Poke Received Email (Task F2, 23 Jul 2026) ─────────────────────────────
// The truthful-loop audit found the poke request was in-app-only — a
// logged-out (or just not-currently-online) member never learned someone
// wanted to meet them, which stalled the whole founder test. This mirrors
// sendDmNotificationEmail's shape (offline-notification pattern). Gating
// (recipient's notify_email toggle + the email_config kill-switch) is the
// caller's job (poke.service.ts) — this function only renders and sends.

interface PokeReceivedEmailData {
  senderName: string;
  /** What the member wrote, if anything. */
  note: string | null;
  /** REASON's own line on why it suggested the two, if it has one (30 Oct 2026). */
  reasonLine: string | null;
  messagesUrl: string;
}

export async function sendPokeReceivedEmail(
  to: string,
  recipientDisplayName: string,
  data: PokeReceivedEmailData,
): Promise<SendEmailResult> {
  const subject = `${data.senderName} wants to meet you on REASON`;
  // 30 Oct 2026 (Stefan: "It looks like the sender wrote it"): the quote holds only what the
  // member wrote, and REASON's line is its own plain paragraph under its own heading, outside
  // the quote. HTML collapses a raw line break to a space, so the breaks in the note become
  // <br>, and only AFTER escaping: a <br> the sender typed is then shown as text instead of
  // being run.
  const introBlock = data.note
    ? `<div style="background:#f8f9fa;border-left:3px solid #DE322E;border-radius:6px;padding:12px 16px;margin:0 0 24px 0;">
         <p style="color:#374151;font-size:14px;line-height:1.5;margin:0;">${escapeHtml(data.note).replace(/\r?\n/g, '<br>')}</p>
       </div>`
    : '';
  const reasonBlock = data.reasonLine
    ? `<p style="color:#6b7280;font-size:12px;font-weight:600;line-height:1.5;margin:0 0 4px 0;">Why REASON suggested this</p>
       <p style="color:#374151;font-size:14px;line-height:1.5;margin:0 0 24px 0;">${escapeHtml(data.reasonLine)}</p>`
    : '';
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Meeting request</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            <strong>${escapeHtml(data.senderName)}</strong> wants to meet you on REASON.
          </p>
          ${introBlock}
          ${reasonBlock}
          <div style="text-align:center;margin:24px 0;">
            <a href="${escapeAttr(data.messagesUrl)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 32px;border-radius:8px;">View Request</a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          You're receiving this because someone wants to meet you on REASON.
          You can change your notification preferences in Settings.
        </p>
      </div>
    </body></html>`;

  if (config.resendApiKey) {
    const text = `Hey ${recipientDisplayName},\n\n${data.senderName} wants to meet you on REASON.${data.note ? `\n\n"${data.note}"` : ''}${data.reasonLine ? `\n\nWhy REASON suggested this\n${data.reasonLine}` : ''}\n\nView it: ${data.messagesUrl}\n\nREASON — Meet people you have a reason to know.`;
    return sendEmail({ kind: 'meeting', to, subject, html, text });
  }

  logger.warn({ to, senderName: data.senderName }, 'No email provider — poke received email skipped');
  return { sent: false };
}

// ─── Poke Accepted Email (Task F2, 23 Jul 2026) ─────────────────────────────
// Mirrors the in-app 'poke_accepted' bell notification (F1) with an email so
// the original sender learns about the acceptance even when offline.

interface PokeAcceptedEmailData {
  accepterName: string;
  messagesUrl: string;
}

export async function sendPokeAcceptedEmail(
  to: string,
  recipientDisplayName: string,
  data: PokeAcceptedEmailData,
): Promise<SendEmailResult> {
  const subject = `${data.accepterName} accepted your meeting request`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Meeting request accepted</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            <strong>${escapeHtml(data.accepterName)}</strong> accepted your meeting request. You're connected — start the conversation.
          </p>
          <div style="text-align:center;margin:24px 0;">
            <a href="${escapeAttr(data.messagesUrl)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 32px;border-radius:8px;">Open Conversation</a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          You're receiving this because your meeting request was accepted on REASON.
          You can change your notification preferences in Settings.
        </p>
      </div>
    </body></html>`;

  if (config.resendApiKey) {
    const text = `Hey ${recipientDisplayName},\n\n${data.accepterName} accepted your meeting request on REASON. You're connected — start the conversation.\n\nOpen conversation: ${data.messagesUrl}\n\nREASON — Meet people you have a reason to know.`;
    return sendEmail({ kind: 'meeting', to, subject, html, text });
  }

  logger.warn({ to, accepterName: data.accepterName }, 'No email provider — poke accepted email skipped');
  return { sent: false };
}

// ─── Notification round-ups and digests (22 Nov 2026, Stefan) ────────────────────────────────────────────────
// "Only get notifications if I am not online", "max X notifications a day, and if more than X, then send a mail the
// next day on what happened on REASON", and "a weekly digest email on what has happened on your account, what is
// happening in REASON, and ideas to how they can engage in more human connections". services/notification-email decides
// who gets which and when; these build what they read. Every value a person typed is escaped, every address the server
// built is written through escapeAttr, and each carries the email settings link.

/** The things a round-up (several notifications in one email) or the next-day email lists, grouped. */
export interface NotificationRoundupSections {
  /** Who asked to meet the member, with their note when they wrote one. */
  meetingRequests: Array<{ name: string; note: string | null; url: string }>;
  /** Who accepted the member's request. */
  acceptances: Array<{ name: string; url: string }>;
  /** One line per conversation: who wrote, how many messages, the latest one's first words. */
  messages: Array<{ name: string; count: number; snippet: string; url: string }>;
  /** Invites to a pod, an event or a circle. */
  invites: Array<{ inviterName: string; targetName: string; what: 'pod' | 'event' | 'circle'; url: string }>;
}

export interface NotificationRoundupEmailData extends NotificationRoundupSections {
  recipientName: string;
  /** "3 new messages and 1 meeting request": the subject and the opening line say it. */
  summary: string;
  settingsUrl: string;
}

export interface DailyDigestEmailData extends NotificationRoundupSections {
  recipientName: string;
  summary: string;
  /** The member's "Most emails a day", named in the explanation. */
  dailyMax: number;
  settingsUrl: string;
}

export interface WeeklyDigestEmailData {
  recipientName: string;
  /** Meeting requests waiting for the member's answer (the first few, named). */
  waitingForYou: Array<{ name: string; url: string }>;
  /** How many more are waiting beyond the ones named. */
  waitingForYouMore: number;
  /** The member's own requests nobody has answered yet. */
  sentUnanswered: number;
  /** People the member connected with this week. */
  newConnections: Array<{ name: string; url: string }>;
  unreadMessages: number;
  messagesUrl: string;
  /** Events coming up that the member may see, with their time on the event's own clock. */
  upcomingEvents: Array<{ title: string; when: string; url: string }>;
  newMembers: number;
  newCircles: Array<{ name: string; url: string }>;
  /** Up to three people REASON suggests, each with a line on what they can bring. */
  people: Array<{ name: string; line: string | null; url: string }>;
  /** One or two concrete next steps ("Reply to Anna", "Join Founders breakfast"). */
  suggestions: Array<{ text: string; url: string }>;
  settingsUrl: string;
  unsubscribeUrl: string;
}

const DIGEST_BUTTON = 'display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;';
// 44px tall with its border (20 + 2 x 11 + 2), the tap target every REASON screen keeps.
const DIGEST_SMALL_BUTTON = 'display:inline-block;background:#ffffff;color:#DE322E;border:1px solid #DE322E;font-size:14px;line-height:20px;font-weight:600;text-decoration:none;padding:11px 18px;border-radius:8px;white-space:nowrap;';
const DIGEST_FOOTER_LINK = 'display:inline-block;color:#6b7280;text-decoration:underline;padding:12px 6px;line-height:20px;';

function digestPage(title: string, body: string, footer: string): string {
  return `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(title)}</title></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:520px;margin:0 auto;padding:32px 16px;">
        ${emailCardOpen()}
${body}
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">${footer}</p>
      </div>
    </body></html>`;
}

function digestHeading(text: string): string {
  return `<p style="color:#1a1a2e;font-size:13px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin:28px 0 10px 0;">${escapeHtml(text)}</p>`;
}

/** One row: what happened on the left, its button on the right (it wraps under the words on a narrow screen). */
function digestRow(mainHtml: string, url: string, label: string): string {
  return `<div style="border:1px solid #eef0f4;border-radius:10px;padding:12px 14px;margin:0 0 10px 0;">
            <div style="color:#1a1a2e;font-size:15px;line-height:1.5;margin:0 0 10px 0;overflow-wrap:anywhere;">${mainHtml}</div>
            <a href="${escapeAttr(url)}" style="${DIGEST_SMALL_BUTTON}">${escapeHtml(label)}</a>
          </div>`;
}

function quoteLine(text: string): string {
  return `<div style="color:#4b5563;font-size:14px;line-height:1.5;margin:6px 0 0 0;border-left:3px solid #DE322E;padding-left:10px;">${escapeHtml(text).replace(/\r?\n/g, '<br>')}</div>`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const whatLabel = (what: 'pod' | 'event' | 'circle') => (what === 'event' ? 'event' : what);

/** The four groups as HTML, each only when it has something in it. */
function roundupSectionsHtml(s: NotificationRoundupSections): string {
  const parts: string[] = [];
  if (s.meetingRequests.length > 0) {
    parts.push(digestHeading(s.meetingRequests.length === 1 ? 'Wants to meet you' : 'Want to meet you'));
    for (const r of s.meetingRequests) {
      parts.push(digestRow(`<strong>${escapeHtml(r.name)}</strong> wants to meet you.${r.note ? quoteLine(r.note) : ''}`, r.url, 'View request'));
    }
  }
  if (s.acceptances.length > 0) {
    parts.push(digestHeading('Accepted your request'));
    for (const a of s.acceptances) {
      parts.push(digestRow(`<strong>${escapeHtml(a.name)}</strong> accepted your meeting request. You can message each other now.`, a.url, 'Say hello'));
    }
  }
  if (s.messages.length > 0) {
    parts.push(digestHeading('Messages'));
    for (const m of s.messages) {
      const what = m.count === 1 ? 'sent you a message' : `sent you ${m.count} messages`;
      parts.push(digestRow(`<strong>${escapeHtml(m.name)}</strong> ${what}.${m.snippet ? quoteLine(m.snippet) : ''}`, m.url, 'Reply'));
    }
  }
  if (s.invites.length > 0) {
    parts.push(digestHeading('Invites'));
    for (const i of s.invites) {
      parts.push(digestRow(`<strong>${escapeHtml(i.inviterName)}</strong> invited you to the ${escapeHtml(whatLabel(i.what))} <strong>${escapeHtml(i.targetName)}</strong>.`, i.url, 'View invite'));
    }
  }
  return parts.join('\n');
}

function roundupSectionsText(s: NotificationRoundupSections): string {
  const lines: string[] = [];
  for (const r of s.meetingRequests) lines.push(`${r.name} wants to meet you.${r.note ? ` "${r.note}"` : ''}\n${r.url}`);
  for (const a of s.acceptances) lines.push(`${a.name} accepted your meeting request.\n${a.url}`);
  for (const m of s.messages) lines.push(`${m.name} ${m.count === 1 ? 'sent you a message' : `sent you ${m.count} messages`}.${m.snippet ? ` "${m.snippet}"` : ''}\n${m.url}`);
  for (const i of s.invites) lines.push(`${i.inviterName} invited you to the ${whatLabel(i.what)} ${i.targetName}.\n${i.url}`);
  return lines.join('\n\n');
}

function settingsFooter(reason: string, settingsUrl: string): string {
  return `${escapeHtml(reason)}<br><a href="${escapeAttr(settingsUrl)}" style="${DIGEST_FOOTER_LINK}">Choose how often REASON emails you</a>`;
}

/** Several notifications that came while the member was away, in one email. */
export function buildNotificationRoundupEmail(data: NotificationRoundupEmailData): { subject: string; html: string; text: string } {
  const subject = `${data.summary} on REASON`;
  const body = `
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">While you were away</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(data.recipientName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0;">You have ${escapeHtml(data.summary)} on REASON.</p>
          ${roundupSectionsHtml(data)}`;
  const html = digestPage(subject, body, settingsFooter("You're receiving this because these happened while you were away from REASON.", data.settingsUrl));
  const text = `Hey ${data.recipientName},\n\nYou have ${data.summary} on REASON.\n\n${roundupSectionsText(data)}\n\nChoose how often REASON emails you: ${data.settingsUrl}\n\nREASON — Meet people you have a reason to know.`;
  return { subject, html, text };
}

export async function sendNotificationRoundupEmail(to: string, data: NotificationRoundupEmailData): Promise<SendEmailResult> {
  const { subject, html, text } = buildNotificationRoundupEmail(data);
  return sendEmail({ kind: 'digest', to, subject, html, text });
}

/** The next morning's email: what came after the member's daily maximum, still unread. */
export function buildDailyDigestEmail(data: DailyDigestEmailData): { subject: string; html: string; text: string } {
  const subject = `Yesterday on REASON: ${data.summary}`;
  const cap = plural(data.dailyMax, 'email', 'emails');
  const body = `
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Yesterday on REASON</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Good morning ${escapeHtml(data.recipientName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0;">Yesterday you reached your limit of ${cap} a day from REASON, so here is what else happened: ${escapeHtml(data.summary)}.</p>
          ${roundupSectionsHtml(data)}`;
  const html = digestPage(subject, body, settingsFooter(`You're receiving this because you get at most ${cap} a day from REASON.`, data.settingsUrl));
  const text = `Good morning ${data.recipientName},\n\nYesterday you reached your limit of ${cap} a day from REASON, so here is what else happened: ${data.summary}.\n\n${roundupSectionsText(data)}\n\nChoose how often REASON emails you: ${data.settingsUrl}\n\nREASON — Meet people you have a reason to know.`;
  return { subject, html, text };
}

export async function sendDailyDigestEmail(to: string, data: DailyDigestEmailData): Promise<SendEmailResult> {
  const { subject, html, text } = buildDailyDigestEmail(data);
  return sendEmail({ kind: 'digest', to, subject, html, text });
}

function weeklyAccountHtml(d: WeeklyDigestEmailData): string {
  const rows: string[] = [];
  if (d.waitingForYou.length > 0) {
    const more = d.waitingForYouMore > 0 ? ` and ${plural(d.waitingForYouMore, 'other', 'others')}` : '';
    rows.push(`<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 10px 0;">Waiting for your answer: ${d.waitingForYou.map((w) => `<a href="${escapeAttr(w.url)}" style="color:#DE322E;font-weight:600;text-decoration:none;">${escapeHtml(w.name)}</a>`).join(', ')}${more} asked to meet you.</p>`);
  }
  if (d.sentUnanswered > 0) {
    rows.push(`<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 10px 0;">${plural(d.sentUnanswered, 'request you sent is', 'requests you sent are')} still waiting for an answer. People often reply after an event or a nudge, so keep reaching out.</p>`);
  }
  if (d.newConnections.length > 0) {
    rows.push(`<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 10px 0;">New connections this week: ${d.newConnections.map((c) => `<a href="${escapeAttr(c.url)}" style="color:#DE322E;font-weight:600;text-decoration:none;">${escapeHtml(c.name)}</a>`).join(', ')}.</p>`);
  }
  if (d.unreadMessages > 0) {
    rows.push(`<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 10px 0;">You have <a href="${escapeAttr(d.messagesUrl)}" style="color:#DE322E;font-weight:600;text-decoration:none;">${plural(d.unreadMessages, 'unread message', 'unread messages')}</a>.</p>`);
  }
  return rows.length > 0 ? `${digestHeading('Your account')}\n${rows.join('\n')}` : '';
}

function weeklyHappeningHtml(d: WeeklyDigestEmailData): string {
  const parts: string[] = [];
  for (const e of d.upcomingEvents) {
    parts.push(digestRow(`<strong>${escapeHtml(e.title)}</strong><br><span style="color:#6b7280;font-size:14px;">${escapeHtml(e.when)}</span>`, e.url, 'See event'));
  }
  const notes: string[] = [];
  if (d.newMembers > 0) notes.push(`${plural(d.newMembers, 'new member', 'new members')} joined REASON this week.`);
  if (d.newCircles.length > 0) {
    notes.push(`New ${d.newCircles.length === 1 ? 'circle' : 'circles'}: ${d.newCircles.map((c) => `<a href="${escapeAttr(c.url)}" style="color:#DE322E;font-weight:600;text-decoration:none;">${escapeHtml(c.name)}</a>`).join(', ')}.`);
  }
  for (const n of notes) parts.push(`<p style="color:#1a1a2e;font-size:15px;line-height:1.6;margin:0 0 10px 0;">${n}</p>`);
  return parts.length > 0 ? `${digestHeading("What's happening on REASON")}\n${parts.join('\n')}` : '';
}

function weeklyIdeasHtml(d: WeeklyDigestEmailData): string {
  const parts: string[] = [];
  for (const p of d.people) {
    parts.push(digestRow(`<strong>${escapeHtml(p.name)}</strong>${p.line ? `<br><span style="color:#4b5563;font-size:14px;">${escapeHtml(p.line)}</span>` : ''}`, p.url, 'Meet them'));
  }
  for (const s of d.suggestions) {
    parts.push(`<div style="text-align:center;margin:18px 0 4px 0;"><a href="${escapeAttr(s.url)}" style="${DIGEST_BUTTON}">${escapeHtml(s.text)}</a></div>`);
  }
  return parts.length > 0 ? `${digestHeading('Ideas for this week')}\n${parts.join('\n')}` : '';
}

function weeklyText(d: WeeklyDigestEmailData): string {
  const lines: string[] = [];
  if (d.waitingForYou.length > 0) lines.push(`Waiting for your answer: ${d.waitingForYou.map((w) => w.name).join(', ')}${d.waitingForYouMore > 0 ? ` and ${plural(d.waitingForYouMore, 'other', 'others')}` : ''} asked to meet you.`);
  if (d.sentUnanswered > 0) lines.push(`${plural(d.sentUnanswered, 'request you sent is', 'requests you sent are')} still waiting for an answer. Keep reaching out.`);
  if (d.newConnections.length > 0) lines.push(`New connections this week: ${d.newConnections.map((c) => c.name).join(', ')}.`);
  if (d.unreadMessages > 0) lines.push(`You have ${plural(d.unreadMessages, 'unread message', 'unread messages')}: ${d.messagesUrl}`);
  for (const e of d.upcomingEvents) lines.push(`${e.title}, ${e.when}: ${e.url}`);
  if (d.newMembers > 0) lines.push(`${plural(d.newMembers, 'new member', 'new members')} joined REASON this week.`);
  if (d.newCircles.length > 0) lines.push(`New circles: ${d.newCircles.map((c) => c.name).join(', ')}.`);
  for (const p of d.people) lines.push(`Meet ${p.name}${p.line ? ` (${p.line})` : ''}: ${p.url}`);
  for (const s of d.suggestions) lines.push(`${s.text}: ${s.url}`);
  return lines.join('\n\n');
}

/** Monday morning: the member's week, what is happening, and a few ideas. */
export function buildWeeklyDigestEmail(data: WeeklyDigestEmailData): { subject: string; html: string; text: string } {
  const subject = 'Your week on REASON';
  const body = `
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Your week on REASON</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0;">Good morning ${escapeHtml(data.recipientName)}, here is your week on REASON and a few ideas for meeting people this week.</p>
          ${weeklyAccountHtml(data)}
          ${weeklyHappeningHtml(data)}
          ${weeklyIdeasHtml(data)}`;
  const footer = `${settingsFooter("You're receiving this weekly summary because you're a member of REASON.", data.settingsUrl)}<br><a href="${escapeAttr(data.unsubscribeUrl)}" style="${DIGEST_FOOTER_LINK}">Stop the weekly email</a>`;
  const html = digestPage(subject, body, footer);
  const text = `Good morning ${data.recipientName}, here is your week on REASON and a few ideas for meeting people this week.\n\n${weeklyText(data)}\n\nChoose how often REASON emails you: ${data.settingsUrl}\nStop the weekly email: ${data.unsubscribeUrl}\n\nREASON — Meet people you have a reason to know.`;
  return { subject, html, text };
}

/** With List-Unsubscribe (and the one-click POST of RFC 8058), so a mail app can offer its own Unsubscribe. */
export async function sendWeeklyDigestEmail(to: string, data: WeeklyDigestEmailData): Promise<SendEmailResult> {
  const { subject, html, text } = buildWeeklyDigestEmail(data);
  return sendEmail({ kind: 'digest',
    to, subject, html, text,
    headers: { 'List-Unsubscribe': `<${data.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  });
}

// ─── "You should meet …" (Shradha, 11 Dec 2026) ─────────────────────────────────────────────────────────────
// One person whose card answers something the member wrote, with that reason, sent at most on a Tuesday and a Thursday morning
// (person-suggestion.service.ts). The button opens their profile, where the member can ask to meet, save them, or say
// they are not for them. With List-Unsubscribe, as the weekly email.

export function buildPersonSuggestionEmail(d: PersonSuggestionEmailData): { subject: string; html: string; text: string } {
  const subject = `Someone worth meeting: ${d.personName}`;
  const photo = d.avatarUrl
    ? `<img src="${escapeAttr(d.avatarUrl)}" alt="" width="64" height="64" style="display:block;width:64px;height:64px;border-radius:12px;object-fit:cover;margin:0 auto 12px auto;" />`
    : '';
  const block = (title: string, body: string) =>
    `<p style="color:#1a1a2e;font-size:14px;font-weight:700;margin:18px 0 4px 0;">${escapeHtml(title)}</p><p style="color:#374151;font-size:15px;line-height:1.6;margin:0;">${escapeHtml(body)}</p>`;
  const body = `
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Someone worth meeting</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 20px 0;">Hi ${escapeHtml(d.recipientName)}, based on what you wrote we think you should meet ${escapeHtml(d.personName)}.</p>
          <div style="border:1px solid #e5e7eb;border-radius:12px;padding:20px;">
            <div style="text-align:center;">
              ${photo}
              <p style="color:#1a1a2e;font-size:18px;font-weight:700;margin:0;">${escapeHtml(d.personName)}</p>
              ${d.roleLine ? `<p style="color:#6b7280;font-size:14px;margin:4px 0 0 0;">${escapeHtml(d.roleLine)}</p>` : ''}
            </div>
            ${block('Why you should meet', d.reason)}
            ${block(`From ${d.personFirstName}'s profile`, `“${d.theirWords}”`)}
          </div>
          <div style="text-align:center;margin:24px 0 8px 0;"><a href="${escapeAttr(d.profileUrl)}" style="${DIGEST_BUTTON}">See ${escapeHtml(d.personFirstName)}'s profile</a></div>
          <p style="color:#6b7280;font-size:14px;line-height:1.6;text-align:center;margin:12px 0 0 0;">On the profile you can ask to meet, save them for later, or tell us they are not for you.</p>
          <p style="text-align:center;margin:8px 0 0 0;"><a href="${escapeAttr(d.forYouUrl)}" style="${DIGEST_FOOTER_LINK}color:#DE322E;">See everyone we suggest for you</a></p>`;
  const footer = `${settingsFooter('You are receiving this because "People worth meeting" is on in your email settings.', d.settingsUrl)}<br><a href="${escapeAttr(d.unsubscribeUrl)}" style="${DIGEST_FOOTER_LINK}">Stop these emails</a>`;
  const html = digestPage(subject, body, footer);
  const lines = [
    `Hi ${d.recipientName}, based on what you wrote we think you should meet ${d.personName}${d.roleLine ? ` (${d.roleLine})` : ''}.`,
    `Why you should meet: ${d.reason}`,
    `From ${d.personFirstName}'s profile: “${d.theirWords}”`,
    `See ${d.personFirstName}'s profile: ${d.profileUrl}`,
    `Everyone we suggest for you: ${d.forYouUrl}`,
    `Choose how often REASON emails you: ${d.settingsUrl}\nStop these emails: ${d.unsubscribeUrl}`,
    'REASON — Meet people you have a reason to know.',
  ];
  return { subject, html, text: lines.join('\n\n') };
}

export async function sendPersonSuggestionEmail(to: string, data: PersonSuggestionEmailData): Promise<SendEmailResult> {
  const { subject, html, text } = buildPersonSuggestionEmail(data);
  return sendEmail({ kind: 'suggestion',
    to, subject, html, text,
    headers: { 'List-Unsubscribe': `<${data.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  });
}

// ─── Email Admin Kill-Switch (Task F2, 23 Jul 2026) ─────────────────────────
// `email_config` (migration 020) already backs the admin dashboard's
// per-type enable/disable toggle (routes/admin.ts L542-576), but nothing
// ever actually consulted it before send — the admin switch was decorative.
// Callers that want to honor it (poke.service.ts) check this first.
export async function isEmailTypeEnabled(emailType: string): Promise<boolean> {
  try {
    const result = await query<{ enabled: boolean }>(
      `SELECT enabled FROM email_config WHERE email_type = $1`,
      [emailType],
    );
    // Fail open — an email type with no seeded row yet, or a DB hiccup on
    // this lookup, must never silently block a notification the product
    // wants live.
    return result.rows.length === 0 ? true : result.rows[0].enabled;
  } catch (err) {
    logger.warn({ err, emailType }, 'email_config lookup failed — defaulting to enabled');
    return true;
  }
}

/**
 * 7 Sep 2026: the prepaid Anthropic balance is empty. Sent by
 * llm-balance-alert.ts at most once an hour while Anthropic keeps refusing.
 */
export async function sendLlmBalanceAlertEmail(opts: { to: string; where: string; at: string }): Promise<SendEmailResult> {
  const subject = 'REASON: Anthropic balance is empty, onboarding chat and LinkedIn fill are down';
  const text = [
    `At ${opts.at} the Anthropic API refused a call (${opts.where}) with "Your credit balance is too low".`,
    'Until the balance is topped up, the onboarding chat falls back to the plain form, the LinkedIn gap fill and the extras pass return nothing, and every LLM-backed test fails.',
    'Top up at console.anthropic.com under Plans & Billing (50 dollars covers a busy week; switch on auto reload so this does not repeat).',
    'This alert is sent at most once an hour while the failures continue.',
  ].join('\n\n');
  const html = `<p>At <strong>${escapeHtml(opts.at)}</strong> the Anthropic API refused a call (${escapeHtml(opts.where)}) with <em>"Your credit balance is too low"</em>.</p>
<p>Until the balance is topped up, the onboarding chat falls back to the plain form, the LinkedIn gap fill and the extras pass return nothing, and every LLM-backed test fails.</p>
<p>Top up at <a href="https://console.anthropic.com/settings/billing">console.anthropic.com</a> under Plans &amp; Billing (50 dollars covers a busy week; switch on auto reload so this does not repeat).</p>
<p style="color:#666">This alert is sent at most once an hour while the failures continue.</p>`;
  return sendEmail({ kind: 'staff', to: opts.to, subject, html, text });
}

// ─── Meeting-confirmed email (W6, 7 Sep 2026) ───────────────────────────────
// Sent to BOTH people when a 1:1 meeting time is confirmed. Carries a real .ics
// invite (attendees + RSVP). The time is rendered in the RECIPIENT's timezone so
// each person sees their own local time.
export interface MeetingConfirmedEmailData {
  partnerName: string;
  startAt: Date;
  durationMin: number;
  recipientTimezone?: string | null;
  threadUrl: string;
  /**
   * The calendar invitation, attached (method REQUEST, the meeting's own UID and SEQUENCE). Since 11 Nov 2026 (Shirley
   * Palmer's RSN 09) it is the only way into a calendar the email offers: the "Add to Google Calendar" and "Add to
   * Outlook.com" links made a second entry with no UID, which a move never updated, and Outlook.com asked for a
   * Microsoft sign-in.
   */
  icsContent: string;
  /** W-meet: the REASON call link + kind, so they can join from the email. */
  joinUrl?: string;
  kind?: 'audio' | 'video';
  /** 26 Oct 2026: "See it in Events", where every meeting is listed. */
  eventsUrl?: string;
  /** The meeting moved to this time from another (the subject and first line say so). */
  moved?: boolean;
}

/** Whether a mail provider is set up, so an email can be sent at all. */
export function emailProviderReady(): boolean {
  return !!config.resendApiKey;
}

/** The line under the meeting in the confirmation email: the attachment is the invitation. */
export const MEETING_INVITE_LINE = 'This email includes a calendar invitation. Open the attachment, or accept it in your calendar.';

export async function sendMeetingConfirmedEmail(
  to: string,
  recipientDisplayName: string,
  data: MeetingConfirmedEmailData,
): Promise<SendEmailResult> {
  // 26 Oct 2026: the time goes in the subject, in the recipient's own zone, with the zone named.
  const t = meetingTime(data.startAt, data.recipientTimezone);
  const when = `${t.long} (${t.zone})`;
  const heading = data.moved ? 'Meeting moved' : 'Meeting confirmed';
  const subject = `${heading}: ${data.partnerName} on ${t.short} (${t.zone})`;
  const firstLine = data.moved ? 'has moved.' : 'is confirmed.';
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">${heading}</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            Your meeting with <strong>${escapeHtml(data.partnerName)}</strong> ${firstLine}
          </p>
          <div style="background:#f0fdf4;border-left:3px solid #16a34a;border-radius:6px;padding:12px 16px;margin:0 0 20px 0;">
            <p style="color:#166534;font-size:15px;line-height:1.5;margin:0;"><strong>${escapeHtml(when)}</strong></p>
            <p style="color:#374151;font-size:13px;line-height:1.5;margin:6px 0 0 0;">${data.kind === 'audio' ? 'Audio call' : 'Video call'} · ${data.durationMin} minutes</p>
          </div>
          ${data.joinUrl ? `<div style="text-align:center;margin:20px 0 8px 0;">
            <a href="${escapeAttr(data.joinUrl)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;">Join the call</a>
          </div>
          <p style="color:#9ca3af;font-size:12px;text-align:center;margin:0 0 16px 0;">The Join link opens the call on REASON at meeting time.</p>` : ''}
          <p style="color:#4b5563;font-size:13px;text-align:center;margin:0 0 16px 0;">${MEETING_INVITE_LINE}</p>
          ${data.eventsUrl ? `<div style="text-align:center;margin:8px 0;">
            <a href="${escapeAttr(data.eventsUrl)}" style="color:#DE322E;font-size:14px;font-weight:600;">See it in Events</a>
          </div>` : ''}
          <div style="text-align:center;margin:8px 0;">
            <a href="${escapeAttr(data.threadUrl)}" style="color:#DE322E;font-size:14px;">Open the conversation</a>
          </div>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const eventsLine = data.eventsUrl ? `See it in Events: ${data.eventsUrl}\n` : '';
  const text = `Hey ${recipientDisplayName},\n\nYour meeting with ${data.partnerName} ${firstLine}\n\n${when}\nDuration: ${data.durationMin} minutes\n\n${MEETING_INVITE_LINE}\n\n${eventsLine}Open the conversation: ${data.threadUrl}\n\nREASON — Meet people you have a reason to know.`;

  // sendEmail says whether the provider took it: no provider, a refusal or a spent daily quota is { sent: false }.
  return sendEmail({ kind: 'meeting', to, subject, html, text, attachments: [{ filename: 'meeting.ics', content: data.icsContent, contentType: 'text/calendar; charset=utf-8; method=REQUEST' }] });
}

// ─── Meeting-cancelled email (26 Oct 2026) ──────────────────────────────────
// Sent to BOTH people when either cancels. The attached calendar file is a METHOD:CANCEL with the
// meeting's own UID and the next SEQUENCE, so the entry the confirmation added leaves every calendar.
// Like the confirmation, it is not held back by notify_email or email_config: the confirmation always
// put the entry in the calendar, so the cancellation must always be able to take it out.
export interface MeetingCancelledEmailData {
  /** The other person. */
  partnerName: string;
  /** Who cancelled: the recipient themselves, or the other person. */
  cancellerName: string;
  cancelledByMe: boolean;
  startAt: Date;
  durationMin: number;
  kind: 'audio' | 'video';
  recipientTimezone?: string | null;
  threadUrl: string;
  icsContent: string;
}

export async function sendMeetingCancelledEmail(
  to: string,
  recipientDisplayName: string,
  data: MeetingCancelledEmailData,
): Promise<void> {
  const t = meetingTime(data.startAt, data.recipientTimezone);
  const when = `${t.long} (${t.zone})`;
  const subject = `Meeting cancelled: ${data.partnerName} on ${t.short} (${t.zone})`;
  const whoHtml = data.cancelledByMe
    ? `You cancelled your meeting with <strong>${escapeHtml(data.partnerName)}</strong>.`
    : `<strong>${escapeHtml(data.cancellerName)}</strong> cancelled your meeting.`;
  const whoText = data.cancelledByMe
    ? `You cancelled your meeting with ${data.partnerName}.`
    : `${data.cancellerName} cancelled your meeting.`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Meeting cancelled</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">${whoHtml}</p>
          <div style="background:#f8f9fa;border-left:3px solid #9ca3af;border-radius:6px;padding:12px 16px;margin:0 0 20px 0;">
            <p style="color:#374151;font-size:15px;line-height:1.5;margin:0;"><strong>${escapeHtml(when)}</strong></p>
            <p style="color:#6b7280;font-size:13px;line-height:1.5;margin:6px 0 0 0;">${data.kind === 'audio' ? 'Audio call' : 'Video call'} · ${data.durationMin} minutes</p>
          </div>
          <p style="color:#9ca3af;font-size:13px;text-align:center;margin:0 0 16px 0;">The attached calendar file (.ics) removes the meeting from your calendar.</p>
          <div style="text-align:center;margin:8px 0;">
            <a href="${escapeAttr(data.threadUrl)}" style="color:#DE322E;font-size:14px;font-weight:600;">Open the conversation</a>
          </div>
          <p style="color:#9ca3af;font-size:12px;text-align:center;margin:0;">You can pick a new time there.</p>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const text = `Hey ${recipientDisplayName},\n\n${whoText}\n\n${when}\n${data.kind === 'audio' ? 'Audio call' : 'Video call'} · ${data.durationMin} minutes\n\nOpen the conversation to pick a new time: ${data.threadUrl}\n\n(The attached .ics file removes the meeting from your calendar.)\n\nREASON — Meet people you have a reason to know.`;

  if (config.resendApiKey) {
    await sendEmail({ kind: 'meeting', to, subject, html, text, attachments: [{ filename: 'meeting.ics', content: data.icsContent, contentType: 'text/calendar; charset=utf-8; method=CANCEL' }] });
    return;
  }
  logger.warn({ to, partnerName: data.partnerName }, 'No email provider — meeting-cancelled email skipped');
}

// ─── Meeting-reminder email (26 Oct 2026) ───────────────────────────────────
// Sent to each person 10 minutes before a meeting by meeting-reminder.worker.ts, which checks the
// recipient's notify_email switch and the admin email_config switch first. This only renders and sends.
export interface MeetingReminderEmailData {
  partnerName: string;
  startAt: Date;
  durationMin: number;
  kind: 'audio' | 'video';
  recipientTimezone?: string | null;
  /** 10 when the reminder goes out on time; fewer when it is late (the server was restarting). */
  minutesToGo: number;
  joinUrl: string;
  eventsUrl: string;
}

export async function sendMeetingReminderEmail(
  to: string,
  recipientDisplayName: string,
  data: MeetingReminderEmailData,
): Promise<void> {
  const t = meetingTime(data.startAt, data.recipientTimezone);
  const when = `${t.long} (${t.zone})`;
  const subject = `Your meeting with ${data.partnerName} starts in ${data.minutesToGo === 1 ? '1 minute' : `${data.minutesToGo} minutes`}`;
  const callLine = `${data.kind === 'audio' ? 'Audio call' : 'Video call'} · ${data.durationMin} minutes`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Meeting reminder</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;">Hey ${escapeHtml(recipientDisplayName)},</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">${escapeHtml(subject)}.</p>
          <div style="background:#f0fdf4;border-left:3px solid #16a34a;border-radius:6px;padding:12px 16px;margin:0 0 20px 0;">
            <p style="color:#166534;font-size:15px;line-height:1.5;margin:0;"><strong>${escapeHtml(when)}</strong></p>
            <p style="color:#374151;font-size:13px;line-height:1.5;margin:6px 0 0 0;">${callLine}</p>
          </div>
          <div style="text-align:center;margin:20px 0 8px 0;">
            <a href="${escapeAttr(data.joinUrl)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;">Join the call</a>
          </div>
          <div style="text-align:center;margin:12px 0 0 0;">
            <a href="${escapeAttr(data.eventsUrl)}" style="color:#DE322E;font-size:14px;">See it in Events</a>
          </div>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const text = `Hey ${recipientDisplayName},\n\n${subject}.\n\n${when}\n${callLine}\n\nJoin the call: ${data.joinUrl}\nSee it in Events: ${data.eventsUrl}\n\nREASON — Meet people you have a reason to know.`;

  if (config.resendApiKey) {
    await sendEmail({ kind: 'meeting', to, subject, html, text });
    return;
  }
  logger.warn({ to, partnerName: data.partnerName }, 'No email provider — meeting-reminder email skipped');
}

// ─── Event-cancelled email (Part 2 foundation, Task 2) ──────────────────────
// Sent by event-lifecycle.service.ts to each person who held a place (and each co-host) when an event is cancelled,
// only while their notify_email is on and the admin switch for 'event_cancelled' is on (email_config, seeded on by
// migration 135). This only renders and sends; `when` is already on the event's own clock, named (Part 3 Task 1).
export interface EventCancelledEmailData {
  eventTitle: string;
  /** Who cancelled it, as the email names them. */
  hostName: string;
  /** The event's planned start, on the event's clock and named ("Tuesday 17 November, 14:00 (CET)"). */
  when: string;
  /** The organiser's own words, when they gave any. */
  reason: string | null;
  /** The event's page. */
  link: string;
}

export async function sendEventCancelledEmail(to: string, data: EventCancelledEmailData): Promise<SendEmailResult> {
  const subject = `Cancelled: ${data.eventTitle}`;
  const line = `${data.hostName} cancelled ${data.eventTitle}, planned for ${data.when}.`;
  const reasonHtml = data.reason
    ? `<div style="background:#f8f9fa;border-left:3px solid #9ca3af;border-radius:6px;padding:12px 16px;margin:0 0 20px 0;">
            <p style="color:#374151;font-size:15px;line-height:1.5;margin:0;white-space:pre-line;">${escapeHtml(data.reason)}</p>
          </div>`
    : '';
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Event cancelled</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            <strong>${escapeHtml(data.hostName)}</strong> cancelled <strong>${escapeHtml(data.eventTitle)}</strong>, planned for ${escapeHtml(data.when)}.
          </p>
          ${reasonHtml}
          <div style="text-align:center;margin:8px 0;">
            <a href="${escapeAttr(data.link)}" style="color:#DE322E;font-size:14px;font-weight:600;">See the event</a>
          </div>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const text = `${line}\n\n${data.reason ? `${data.reason}\n\n` : ''}See the event: ${data.link}\n\nREASON — Meet people you have a reason to know.`;
  return sendEmail({ kind: 'event', to, subject, html, text });
}

// ─── Event reminder and time-change emails (Part 2 foundation, Task 10) ─────
// Sent by the event reminder worker (24 hours and 1 hour before) and by notifyEventRescheduled (event-notices.ts), only
// while the person's notify_email is on and the admin switch for 'event_reminder' / 'event_rescheduled' is on
// (email_config, seeded on by migration 135), and only while EVENT_COMMS is 'on'. These only render and send; every
// time is already written on the event's own clock with its zone named ("in 1 hour", "tomorrow at 18:00 (CET)", or a
// full day and zone; Part 3 Task 1).
export interface EventReminderEmailData {
  eventTitle: string;
  /** How soon it starts, on the event's clock ("in 1 hour", "tomorrow at 18:00 (CET)"). */
  when: string;
  /** The event's page. */
  link: string;
  /** The event's image (Part 3 Task 1), shown at the head; absent or null: none. */
  imageUrl?: string | null;
}

export async function sendEventReminderEmail(to: string, data: EventReminderEmailData): Promise<SendEmailResult> {
  const subject = `Reminder: ${data.eventTitle} starts ${data.when}`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          ${eventImageHead(data.imageUrl)}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">Event reminder</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 20px 0;">
            <strong>${escapeHtml(data.eventTitle)}</strong> starts ${escapeHtml(data.when)}.
          </p>
          <div style="text-align:center;margin:20px 0 8px 0;">
            <a href="${escapeAttr(data.link)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;">Open the event</a>
          </div>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const text = `${data.eventTitle} starts ${data.when}.

Open the event: ${data.link}

REASON — Meet people you have a reason to know.`;
  return sendEmail({ kind: 'event', to, subject, html, text });
}

export interface EventRescheduledEmailData {
  eventTitle: string;
  /** Where it was, on the event's clock and named ("Tuesday 17 November, 14:00 (CET)"). */
  previousWhen: string;
  /** Where it is now, written the same way. */
  when: string;
  /** The event's page. */
  link: string;
}

export async function sendEventRescheduledEmail(to: string, data: EventRescheduledEmailData): Promise<SendEmailResult> {
  const subject = `New time: ${data.eventTitle}`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#6b7280;font-size:14px;margin:0 0 24px 0;text-align:center;">New time</p>
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 16px 0;">
            <strong>${escapeHtml(data.eventTitle)}</strong> has moved.
          </p>
          <div style="background:#f0fdf4;border-left:3px solid #16a34a;border-radius:6px;padding:12px 16px;margin:0 0 12px 0;">
            <p style="color:#166534;font-size:15px;line-height:1.5;margin:0;"><strong>Now: ${escapeHtml(data.when)}</strong></p>
          </div>
          <p style="color:#6b7280;font-size:14px;line-height:1.5;margin:0 0 20px 0;">It was ${escapeHtml(data.previousWhen)}.</p>
          <div style="text-align:center;margin:20px 0 8px 0;">
            <a href="${escapeAttr(data.link)}" style="display:inline-block;background:#DE322E;color:#fff;font-size:15px;font-weight:600;text-decoration:none;padding:12px 28px;border-radius:8px;">Open the event</a>
          </div>
        ${emailCardClose()}
      </div>
    </body></html>`;
  const text = `${data.eventTitle} has moved.

Now: ${data.when}
It was ${data.previousWhen}.

Open the event: ${data.link}

REASON — Meet people you have a reason to know.`;
  return sendEmail({ kind: 'event', to, subject, html, text });
}

// ─── A place from the waiting list (10 Nov 2026 spec, Part 3 Task 3) ─────────
// A full event's first person in line was given a place that freed. Transactional, like the "you're registered" email
// (the person asked for the place and it is theirs): it ignores notify_email, and only the admin switch
// 'event_waitlist_promoted' (seeded on by migration 145) stops it, in event-waitlist.service.ts. `when` is already on
// the event's own clock and named; a live event says so instead.
export interface WaitlistPromotedEmailData {
  eventTitle: string;
  /** When it starts, on the event's clock and named ("Tuesday 17 November, 14:00 (CET)"), or "It's on now." */
  when: string;
  /** The event's page for a member, its RSN Call link for a guest. */
  link: string;
  /** The event is live: the button says "Join now". */
  live: boolean;
  /** The event's calendar entry, attached as an .ics when there is one. */
  calendarEvent?: InviteEmailData['calendarEvent'];
}

export function buildWaitlistPromotedEmail(data: WaitlistPromotedEmailData): { subject: string; html: string; text: string } {
  const subject = `You're in: ${data.eventTitle}`;
  const button = data.live ? 'Join now' : 'Open the event';
  const unregister = "Can't make it? Unregister from the event page so the next person on the waiting list gets your place.";
  const whenHtml = data.when
    ? `<p data-when style="color:#475569;font-size:14px;line-height:1.6;margin:0 0 8px 0;text-align:center;">${escapeHtml(data.when)}</p>`
    : '';
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          ${eventImageHead(data.calendarEvent?.imageUrl)}
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 8px 0;text-align:center;">
            A place opened in <strong>${escapeHtml(data.eventTitle)}</strong> and it's yours.
          </p>
          ${whenHtml}
          <div style="text-align:center;margin:28px 0;">
            <a href="${escapeAttr(data.link)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              ${button}
            </a>
          </div>
          <p style="color:#64748b;font-size:13px;line-height:1.5;margin:0;text-align:center;">${escapeHtml(unregister)}</p>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          REASON — Meet people you have a reason to know.
        </p>
      </div>
    </body></html>`;
  const whenText = data.when ? `\n\n${data.when}` : '';
  const text = `A place opened in ${data.eventTitle} and it's yours.${whenText}\n\n${button}: ${data.link}\n\n${unregister}\n\nREASON — Meet people you have a reason to know.`;
  return { subject, html, text };
}

export async function sendWaitlistPromotedEmail(to: string, data: WaitlistPromotedEmailData): Promise<SendEmailResult> {
  const { subject, html, text } = buildWaitlistPromotedEmail(data);
  const attachments = data.calendarEvent ? [{ filename: 'event.ics', content: eventIcs(data.calendarEvent) }] : undefined;
  return sendEmail({ kind: 'event', to, subject, html, text, attachments });
}

// ─── The RSN Call link's entry code (Part 2 foundation, Task 6, 11 Nov 2026) ────
// Someone opened an event's link and gave this address. The email carries the 6-digit code to type on the link's
// page and a button that opens the event's link with a one-time entry token (it signs in that browser). The code
// works for 15 minutes (sign-in-code.ts), the button for 60. Gated by the admin switch 'event_entry_code' (seeded on
// by migration 139) in call-entry.service.ts, before anything is stored. Throws a 503 AppError when it could not be sent;
// the Call link sends it off the request path (fix round 1), so the failure is logged there.
export interface CallEntryCodeEmailData {
  eventTitle: string;
  code: string;
  link: string;
}

export async function sendCallEntryCodeEmail(to: string, data: CallEntryCodeEmailData): Promise<void> {
  const subject = `Your code for ${data.eventTitle}`;
  const line = `Enter this code to join ${data.eventTitle}: ${data.code}. It works for ${SIGN_IN_CODE_TTL_MINUTES} minutes.`;
  const html = `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 20px 0;">
            Enter this code to join <strong>${escapeHtml(data.eventTitle)}</strong>:
          </p>
          <div style="text-align:center;margin:0 0 8px 0;">
            <p data-entry-code style="display:inline-block;color:#1a1a2e;background:#f4f5f7;border:1px solid #dfe3ea;border-radius:12px;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:36px;font-weight:700;letter-spacing:8px;padding:14px 18px 14px 26px;margin:0;">${escapeHtml(data.code)}</p>
            <p style="color:#64748b;font-size:13px;line-height:1.5;margin:10px 0 0 0;">It works for ${SIGN_IN_CODE_TTL_MINUTES} minutes.</p>
          </div>
          <div style="text-align:center;margin:28px 0 8px 0;">
            <a href="${escapeAttr(data.link)}"
               style="display:inline-block;background:#DE322E;border:1px solid #c22a26;color:#ffffff;font-size:16px;font-weight:600;text-decoration:none;padding:14px 40px;border-radius:10px;">
              Open the event
            </a>
          </div>
        ${emailCardClose()}
        <p style="color:#6b7280;font-size:12px;line-height:1.7;text-align:center;margin:20px 0 0 0;">
          If you didn't ask for this code, you can safely ignore this email.
        </p>
      </div>
    </body></html>`;
  const text = `${line}\n\nOpen the event: ${data.link}\n\nIf you didn't ask for this code, you can safely ignore this email.`;
  const result = await sendEmail({ kind: 'sign-in', to, subject, html, text });
  if (!result.sent) {
    throw new AppError(503, ErrorCodes.SERVICE_UNAVAILABLE, "We couldn't send the code just now. Please try again in a moment.");
  }
}

// Every value an email puts into its HTML goes through one of these (21 Oct 2026). Names, event, pod and
// circle names, messages and notes are typed by people, and the request to join needs no account at all,
// so anything left as it was typed would let a stranger put their own link or picture into an email sent
// from REASON. The links the server builds go through escapeAttr too: its & is written &amp;, which every
// mail client reads back as &. Subjects and plain-text copies are not HTML and are never escaped.
// String() so a value a caller typed loosely shows as it always did instead of throwing.
function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escapeAttr(s: string): string {
  return escapeHtml(s);
}

// ─── Confirm it's you before a sensitive change (Part 3 Task 2, 11 Nov 2026) ────
// Three emails, none behind an admin switch (like the sign-in email: turning one off would lock a member out of the
// change). A code to the CURRENT address before the change (no button: a button would sign in whichever browser opens
// it, not the tab that asked), a code to the NEW address to prove it, and a notice to the OLD address once the sign-in
// email has changed. Each code works for 15 minutes (sign-in-code.ts). The two code emails throw a 503 AppError when they
// could not be sent, so the member is told at once; the notice is sent after the change and its failure only logged.

/** The large code block the two code emails show. */
function confirmationCodeHtml(code: string): string {
  return `
          <div style="text-align:center;margin:0 0 8px 0;">
            <p data-confirmation-code style="display:inline-block;color:#1a1a2e;background:#f4f5f7;border:1px solid #dfe3ea;border-radius:12px;font-family:'SFMono-Regular',Menlo,Consolas,monospace;font-size:36px;font-weight:700;letter-spacing:8px;padding:14px 18px 14px 26px;margin:0;">${escapeHtml(code)}</p>
            <p style="color:#64748b;font-size:13px;line-height:1.5;margin:10px 0 0 0;">It works for ${SIGN_IN_CODE_TTL_MINUTES} minutes.</p>
          </div>`;
}

/** The page around one card: the same for the three emails below. */
function accountEmailPage(body: string): string {
  return `
    <!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
    <body style="margin:0;padding:0;background-color:#eef0f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
      <div style="max-width:480px;margin:0 auto;padding:40px 24px;">
        ${emailCardOpen()}${body}
        ${emailCardClose()}
      </div>
    </body></html>`;
}

const CODE_NOT_SENT = "We couldn't send the code just now. Please try again in a moment.";

export interface ReauthCodeEmailData {
  code: string;
  /** What the code confirms, finishing "before you ...": "change your sign-in email", "close your account", "change an admin role". */
  purposeText: string;
}

export async function sendReauthCodeEmail(to: string, data: ReauthCodeEmailData): Promise<void> {
  const subject = 'Your REASON confirmation code';
  const warning = "If you didn't ask for this, someone may be signed in as you, so don't share the code.";
  const html = accountEmailPage(`
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 20px 0;">
            Type this code in REASON to confirm it's you before you ${escapeHtml(data.purposeText)}:
          </p>${confirmationCodeHtml(data.code)}
          <p style="color:#64748b;font-size:13px;line-height:1.5;margin:24px 0 0 0;">${warning}</p>`);
  const text = `Type this code in REASON to confirm it's you before you ${data.purposeText}: ${data.code}. It works for ${SIGN_IN_CODE_TTL_MINUTES} minutes. ${warning}`;
  const result = await sendEmail({ kind: 'sign-in', to, subject, html, text });
  if (!result.sent) throw new AppError(503, ErrorCodes.SERVICE_UNAVAILABLE, CODE_NOT_SENT);
}

export interface EmailChangeCodeEmailData {
  code: string;
}

export async function sendEmailChangeCodeEmail(to: string, data: EmailChangeCodeEmailData): Promise<void> {
  const subject = 'Confirm your new REASON email';
  const after = "If you didn't ask for this, ignore this email and nothing changes.";
  const html = accountEmailPage(`
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0 0 20px 0;">
            Type this code in REASON to make this your sign-in email:
          </p>${confirmationCodeHtml(data.code)}
          <p style="color:#64748b;font-size:13px;line-height:1.5;margin:24px 0 0 0;">${after}</p>`);
  const text = `Type this code in REASON to make this your sign-in email: ${data.code}. It works for ${SIGN_IN_CODE_TTL_MINUTES} minutes. ${after}`;
  const result = await sendEmail({ kind: 'sign-in', to, subject, html, text });
  if (!result.sent) throw new AppError(503, ErrorCodes.SERVICE_UNAVAILABLE, CODE_NOT_SENT);
}

export interface EmailChangedNoticeEmailData {
  /** The new address as maskAddress shows it ("n•••@domain"): the old mailbox never learns the whole of it. */
  maskedNew: string;
}

export async function sendEmailChangedNoticeEmail(oldAddress: string, data: EmailChangedNoticeEmailData): Promise<SendEmailResult> {
  const subject = 'Your REASON sign-in email was changed';
  const line = `Your REASON sign-in email was changed to ${data.maskedNew}. If this wasn't you, contact REASON support straight away.`;
  const html = accountEmailPage(`
          <p style="color:#1a1a2e;font-size:16px;line-height:1.6;margin:0;">Your REASON sign-in email was changed to ${escapeHtml(data.maskedNew)}. If this wasn't you, contact REASON support straight away.</p>`);
  return sendEmail({ kind: 'sign-in', to: oldAddress, subject, html, text: line });
}
