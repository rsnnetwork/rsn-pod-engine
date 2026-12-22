// ─── Meeting Windows Service ─────────────────────────────────────────────────
//
// REASON v1 Phase 2 (19 Jul 2026) — Stefan's "setup availability to be
// introduced". After a mutual yes opens a conversation, each side picks time
// windows (day + daypart), the overlap is visible to both, and either side
// confirms one overlapping window. Confirming drops a message into the thread
// (so it lives in the chat history) and bell-notifies the partner.
//
// Deliberately time-windows-only — no calendar OAuth (Ali's locked decision).
// window_key: 'YYYY-MM-DD:morning|afternoon|evening', validated to a rolling
// horizon so nobody can select the past or a date a year out.

import type { PoolClient } from 'pg';
import { query, transaction } from '../../db';
import config from '../../config';
import logger from '../../config/logger';
import { AppError, ConflictError, NotFoundError } from '../../middleware/errors';
import {
  ErrorCodes, MEETING_DAYS_AHEAD, OPEN_TIME_LEAST_MIN, TIME_STEP_MIN, canonicalTimeZone, openMinutesLeft, type InviteEmailState, type OpenSpan,
} from '@rsn/shared';
import * as dmService from './dm.service';
import { REQUEST_MESSAGE_MAX } from '../poke/request-message';
import { combinedRequestMessage } from '../poke/request-text';
import { emitMeetingChanged } from '../meetings/meeting-tags';
import { INVITE_WAIT_MS, claimInvite, readInviteEmail, settleInvite, waitAtMost } from '../meetings/meeting-invite-emails';
import { meetingTime } from '../meetings/meeting-time';
import { CURRENT_MEETING_ID, lockConversation } from '../meetings/current-meeting';
import { canVideoCall } from './call-eligibility';
import { activeMemberSql } from '../users/active-member';
import { busySlots, clashes } from '../meetings/open-times';
import { emitScheduleChanged, lockPeople, scheduleExtras, type ScheduleExtras } from '../meetings/open-times.service';

export const DAYPARTS = ['morning', 'afternoon', 'evening'] as const;
export type Daypart = typeof DAYPARTS[number];
export const HORIZON_DAYS = MEETING_DAYS_AHEAD; // selections allowed today..today+180 (30 until 22 Dec 2026)

const WINDOW_RE = /^(\d{4})-(\d{2})-(\d{2}):(morning|afternoon|evening)$/;
// 9 Sep 2026 (Stefan): concrete 30-minute slots stored as UTC instants, so two
// timezones overlap on the same instant and each side renders its own local
// time. 'YYYY-MM-DDTHH:MM:00Z'. The grid shows half hours; since 15 Dec 2026 a
// typed time is any five minutes (Shradha: 18:15 is 18:15, not 18:30).
const SLOT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00Z$/;
export const SLOT_MINUTES = 30;
/** Is this key a concrete time slot (vs a legacy day-part window)? */
export function isSlotKey(key: string): boolean {
  return SLOT_RE.test(key);
}

export interface ConversationScheduling {
  conversationId: string;
  partnerId: string;
  mine: string[];
  theirs: string[];
  overlap: string[];
  confirmed: {
    window: string;
    byUserId: string;
    at: Date;
    /** Absolute meeting instant + duration (W6). Null for legacy daypart-only
     *  confirmations; the client falls back to the daypart label then. */
    startAt: Date | null;
    durationMin: number | null;
    /** 'audio' | 'video' — the kind of call this meeting is (W-meet). */
    type: 'audio' | 'video' | null;
    /** The meetings row this is (26 Oct 2026), for a link to its page. Null for a legacy day part. */
    meetingId: string | null;
    /**
     * The viewer's own calendar invitation for this meeting time (11 Nov 2026, RSN 09): whether it went by email, read
     * from the sent-invitation log. getScheduling fills it in; an answer built without it (a conflict's details)
     * leaves it out.
     */
    inviteEmail?: InviteEmailState | null;
  } | null;
  /** W-meet (8 Sep 2026): the partner changed their availability more recently
   *  than I last opened the scheduler — drives the calendar-icon dot. */
  schedulingUpdated: boolean;
  /** 9 Sep 2026 (Ali): calls unlock once this pair's first scheduled meeting has
   *  happened (both joined). Until then the chat shows the scheduler, not calls;
   *  after, the scheduler steps aside and calls appear. Unchanged on 1 Nov 2026:
   *  production's thread hides its scheduler once this is true. */
  callsUnlocked: boolean;
  /** 1 Nov 2026 (L12): the viewer may ring the other person for a video call now, held meeting or
   *  not: the two are connected, neither has blocked the other, both are members (call-eligibility.ts). */
  canCall: boolean;
  /**
   * 29 Nov 2026 (Shradha: "convert the time to the other person's time zone too"): the zone saved on the OTHER
   * participant's profile, so the scheduler and the thread can show their local time beside the reader's. Only a real
   * zone, spelled as the runtime spells it; null when they saved none, saved one that is not a zone, or are no longer
   * a member. Only a participant gets this answer (requireParticipant); no public card or search result carries it.
   */
  partnerTimeZone: string | null;
  /**
   * Open meeting times (14 Dec 2026, Shradha: "create meeting slot at once and share the same to all"): the viewer's
   * own weekly open times as slots of the next two weeks, less the times they are booked in another conversation.
   * Offered in every conversation of theirs; changed on Edit profile, never in one conversation.
   */
  mineOpen: string[];
  /** The other person's open times as slots, less the times either of the two is booked elsewhere. One can be booked
   *  with Confirm alone: offering it was their agreement. */
  theirsOpen: string[];
  /** The open time behind those two lists (15 Dec 2026): a meeting booked on an open time alone stays inside one of
   *  these, so the screen knows 18:00 is open for 20 minutes, and that a typed 18:10 is open too. */
  mineOpenSpans: OpenSpan[];
  theirsOpenSpans: OpenSpan[];
  /** The times the viewer is booked at in another conversation: nobody can book them here. */
  busy: string[];
  /** The viewer has open times saved (the scheduler says where to set them when not). */
  hasOpenTimes: boolean;
}

/** The scheduling answer as it is built from the conversation alone, before canCall, the partner's zone and the open
 *  times are read. A conflict's details carry it as it stands. */
type SchedulingCore = Omit<ConversationScheduling,
  'canCall' | 'partnerTimeZone' | 'mineOpen' | 'theirsOpen' | 'mineOpenSpans' | 'theirsOpenSpans' | 'busy' | 'hasOpenTimes'>;

export type MeetingKind = 'audio' | 'video';

/** A meeting with an exact time, as confirmInTx books it. */
export interface ConfirmOptions {
  /** The key both people saved: a time, or a legacy day part. */
  window: string;
  /** The meeting's start, an ISO instant. For a slot, the slot itself. */
  startAt: string;
  /** Whole minutes, 5–240. */
  durationMin: number;
  type: MeetingKind;
  /**
   * The meeting the client saw when it pressed: the standing meeting's window key, or null for none (H2b item 9,
   * 26 Oct 2026). When given and the standing meeting no longer matches, the confirm is refused (409,
   * MEETING_CHANGED_SINCE_SEEN) with where things stand, so a Move pressed before the partner's own move arrived
   * cannot quietly replace it. Left out (production's client), nothing is checked.
   */
  expectedWindow?: string | null;
}

/** The meetings row a booking wrote or moved (26 Oct 2026). */
export interface BookedMeeting {
  id: string;
  /** Its calendar file's SEQUENCE: 0 for a new meeting, one up per move. */
  calendarSequence: number;
  /** Who booked it first: every copy of its calendar file names them as the organizer. */
  confirmedBy: string | null;
}

/** What a confirm wrote, for the steps that run once its transaction has committed. */
export type ConfirmResult =
  | { already: true }
  | {
      already: false;
      /** The "Meeting confirmed" card, written in the same transaction as the meeting. */
      sent: Awaited<ReturnType<typeof dmService.insertDirectMessageOn>>;
      partnerId: string;
      window: string;
      /** Null only for a legacy day-part confirm, which has no time. */
      startAt: Date | null;
      durationMin: number | null;
      type: MeetingKind | null;
      /** The start of the meeting this one replaced, when it moved one that still stood. */
      movedFrom: string | null;
      /** Its meetings row; null for a legacy day-part confirm, which has no time to list. */
      meeting: BookedMeeting | null;
    };

// ── Validation (pure — unit-tested directly) ─────────────────────────────────

/**
 * A window key is valid when it parses, is a REAL calendar date, and falls
 * inside [today, today+HORIZON_DAYS] in UTC. `now` injectable for tests.
 */
export function isValidWindowKey(key: string, now = new Date()): boolean {
  // Concrete slot: a real instant, on a five-minute boundary, from the current
  // slot (30 min of grace) up to the horizon.
  const s = SLOT_RE.exec(key);
  if (s) {
    const t = new Date(key);
    if (isNaN(t.getTime()) || t.toISOString().replace('.000Z', 'Z') !== key) return false;
    if (t.getUTCMinutes() % TIME_STEP_MIN !== 0) return false;
    const delta = t.getTime() - now.getTime();
    return delta >= -SLOT_MINUTES * 60_000 && delta <= HORIZON_DAYS * 86_400_000;
  }
  const m = WINDOW_RE.exec(key);
  if (!m) return false;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  // Reject impossible dates like 2026-02-31 (Date silently rolls them over).
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) {
    return false;
  }
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const diffDays = (date.getTime() - todayUtc) / 86_400_000;
  return diffDays >= 0 && diffDays <= HORIZON_DAYS;
}

/** Human label for the confirmation message: "Tue 22 Jul, evening". */
export function windowLabel(key: string, timeZone?: string | null): string {
  // A concrete slot is one instant; render it in the reader's timezone when we
  // know it (notifications), else UTC. The shared thread line embeds the
  // instant itself and each client localises it. 26 Oct 2026: written by the
  // helper every meeting bell and email uses, which reads the day as a number:
  // en-GB's numeric pattern pads it, and the bell said "Thu 05 Nov".
  if (SLOT_RE.test(key)) {
    const t = meetingTime(new Date(key), timeZone);
    return `${t.short} ${t.zone}`;
  }
  const m = WINDOW_RE.exec(key);
  if (!m) return key;
  const [, y, mo, d, part] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
  const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.getUTCMonth()];
  return `${dayName} ${date.getUTCDate()} ${monthName}, ${part}`;
}

// ── Access ───────────────────────────────────────────────────────────────────

interface ConversationRow {
  id: string;
  user_a_id: string;
  user_b_id: string;
  meeting_confirmed_window: string | null;
  meeting_confirmed_by: string | null;
  meeting_confirmed_at: Date | null;
  meeting_start_at: Date | null;
  meeting_duration_min: number | null;
  meeting_type: 'audio' | 'video' | null;
  avail_updated_at_a: Date | null;
  avail_updated_at_b: Date | null;
  scheduler_seen_at_a: Date | null;
  scheduler_seen_at_b: Date | null;
  calls_unlocked_at: Date | null;
  /**
   * The meetings row the meeting_* columns describe (migration 110), read through the guard
   * (current-meeting.ts): null when the pointer names a row that no longer stands at that time.
   */
  current_meeting_id: string | null;
}

/** The columns a ConversationRow is read with. */
const CONVERSATION_COLUMNS = `id, user_a_id, user_b_id,
            meeting_confirmed_window, meeting_confirmed_by, meeting_confirmed_at,
            meeting_start_at, meeting_duration_min, meeting_type,
            avail_updated_at_a, avail_updated_at_b,
            scheduler_seen_at_a, scheduler_seen_at_b,
            calls_unlocked_at, ${CURRENT_MEETING_ID}`;

/** Load the conversation and prove the caller belongs to it. */
async function requireParticipant(conversationId: string, userId: string): Promise<ConversationRow> {
  const r = await query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM dm_conversations WHERE id = $1`,
    [conversationId],
  );
  const conv = r.rows[0];
  if (!conv) throw new NotFoundError('Conversation', conversationId);
  if (conv.user_a_id !== userId && conv.user_b_id !== userId) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'Not your conversation');
  }
  return conv;
}

function buildScheduling(
  conv: ConversationRow,
  userId: string,
  rows: Array<{ user_id: string; window_key: string }>,
): SchedulingCore {
  const mine = rows.filter(r => r.user_id === userId).map(r => r.window_key).sort();
  const theirs = rows.filter(r => r.user_id !== userId).map(r => r.window_key).sort();
  const theirSet = new Set(theirs);

  // Dot logic: the partner changed availability more recently than I last
  // opened the scheduler. Which timestamp is "mine" vs "theirs" depends on
  // whether I'm side A or B of the conversation.
  const iAmA = conv.user_a_id === userId;
  const partnerAvailUpdated = iAmA ? conv.avail_updated_at_b : conv.avail_updated_at_a;
  const mySchedulerSeen = iAmA ? conv.scheduler_seen_at_a : conv.scheduler_seen_at_b;
  const schedulingUpdated = !!partnerAvailUpdated
    && (!mySchedulerSeen || partnerAvailUpdated.getTime() > mySchedulerSeen.getTime());

  return {
    conversationId: conv.id,
    partnerId: conv.user_a_id === userId ? conv.user_b_id : conv.user_a_id,
    mine,
    theirs,
    overlap: mine.filter(w => theirSet.has(w)),
    confirmed: conv.meeting_confirmed_window
      ? {
          window: conv.meeting_confirmed_window,
          byUserId: conv.meeting_confirmed_by!,
          at: conv.meeting_confirmed_at!,
          startAt: conv.meeting_start_at,
          durationMin: conv.meeting_duration_min,
          type: conv.meeting_type,
          meetingId: conv.current_meeting_id ?? null,
        }
      : null,
    schedulingUpdated,
    callsUnlocked: !!conv.calls_unlocked_at,
  };
}

// ── System messages in the thread ────────────────────────────────────────────

/** One proposal card per conversation per 10 minutes, however often they save. */
const PROPOSAL_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * A list as it is said: "A", "A and B", "A, B and C" (26 Oct 2026). Each time in a
 * proposal is shown as "Mon 2 Nov, 10:00" or the like, with a comma of its own, so
 * times joined by commas alone read as one run of commas.
 */
function spokenList(items: string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A meeting stops standing 30 minutes after it should have ended. */
export function isMeetingOver(startAt: Date | null, durationMin: number | null, now = new Date()): boolean {
  if (!startAt) return false;
  return now.getTime() > startAt.getTime() + (durationMin ?? 30) * 60_000 + 30 * 60_000;
}

/** Has this time already gone? A daypart key counts as past after its day. */
export function isPastKey(key: string, now = new Date()): boolean {
  if (isSlotKey(key)) return new Date(key).getTime() < now.getTime();
  const m = WINDOW_RE.exec(key);
  if (!m) return false;
  const [, y, mo, d] = m;
  return Date.UTC(Number(y), Number(mo) - 1, Number(d)) + 86_400_000 < now.getTime();
}

/** How long one person's open time still runs from this time, in minutes; null when it is not one worth offering. */
function openFor(spans: readonly OpenSpan[], key: string): number | null {
  const left = openMinutesLeft(spans, key);
  return left >= OPEN_TIME_LEAST_MIN ? left : null;
}

/**
 * The usual length of a meeting at this time: 30 minutes, or less where someone offers it only as an open time that is
 * shorter (18:00 to 18:20 is a 20-minute slot, 15 Dec 2026). Null when one of the two does not offer it at all.
 */
function usualLength(key: string, mine: ReadonlySet<string>, theirs: ReadonlySet<string>, extras: ScheduleExtras): number | null {
  const iOffer = mine.has(key) ? DEFAULT_MEETING_MIN : openFor(extras.mineOpenSpans, key);
  const theyOffer = theirs.has(key) ? DEFAULT_MEETING_MIN : openFor(extras.theirsOpenSpans, key);
  return iOffer === null || theyOffer === null ? null : Math.min(DEFAULT_MEETING_MIN, iOffer, theyOffer);
}

/**
 * The times both people offer, sorted: what each picked in this conversation or keeps as open times (14 Dec 2026),
 * never a time either of them is booked at in another conversation. Past ones stay; the caller drops them when it must.
 */
function sharedTimes(mine: readonly string[], theirs: readonly string[], extras: ScheduleExtras): string[] {
  const myPicks = new Set(mine);
  const theirPicks = new Set(theirs);
  return [...new Set([...mine, ...theirs, ...extras.mineOpen, ...extras.theirsOpen])].filter(k => {
    const length = usualLength(k, myPicks, theirPicks, extras);
    if (length === null) return false;
    if (!isSlotKey(k)) return true; // a legacy day part has no minutes to clash
    const at = Date.parse(k);
    return !clashes(at, length, extras.myBusy) && !clashes(at, length, extras.theirBusy);
  }).sort();
}

/**
 * Times both people still offer at `now` that at least one of them PICKED in this conversation: what a save reacts to
 * (the card it posts, the one time it books). A time both offer only as open times is shown as green, but a save never
 * books it or announces it, so nothing is booked without someone pressing it (14 Dec 2026).
 */
function pickedShared(
  rows: Array<{ user_id: string; window_key: string }>,
  userId: string,
  extras: ScheduleExtras,
  now = new Date(),
): string[] {
  const mine = rows.filter(r => r.user_id === userId).map(r => r.window_key);
  const theirs = rows.filter(r => r.user_id !== userId).map(r => r.window_key);
  const picked = new Set([...mine, ...theirs]);
  return sharedTimes(mine, theirs, extras).filter(k => picked.has(k) && !isPastKey(k, now));
}

/** The answer as the viewer reads it once open times and other bookings are in: the partner's picks they are booked
 *  elsewhere at are gone, and the shared times count both kinds of offer. */
function withOpenTimes(core: SchedulingCore, extras: ScheduleExtras): Omit<ConversationScheduling, 'canCall' | 'partnerTimeZone'> {
  const bookedAt = (k: string, busy: ScheduleExtras['myBusy']) => isSlotKey(k) && clashes(Date.parse(k), DEFAULT_MEETING_MIN, busy);
  const theirs = core.theirs.filter(k => !bookedAt(k, extras.theirBusy));
  const overlap = sharedTimes(core.mine, theirs, extras);
  // Every half hour a meeting of mine touches, and any time of five minutes picked here that runs into one; but a time
  // still offered for the minutes that are left is not taken.
  const offered = new Set([...overlap, ...extras.mineOpen, ...extras.theirsOpen]);
  const busy = new Set([...busySlots(extras.myBusy), ...[...core.mine, ...theirs].filter(k => bookedAt(k, extras.myBusy))]);
  return {
    ...core,
    theirs,
    overlap,
    mineOpen: extras.mineOpen,
    theirsOpen: extras.theirsOpen,
    mineOpenSpans: extras.mineOpenSpans,
    theirsOpenSpans: extras.theirsOpenSpans,
    busy: [...busy].filter(k => !offered.has(k)).sort(),
    hasOpenTimes: extras.hasOpenTimes,
  };
}

/** Someone who blocked you should never receive a meeting card from you. */
async function assertNotBlocked(conv: ConversationRow, userId: string): Promise<void> {
  const partnerId = conv.user_a_id === userId ? conv.user_b_id : conv.user_a_id;
  const blockService = await import('../block/block.service');
  if (await blockService.areBlocked(userId, partnerId)) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, 'You can no longer arrange a meeting with this person');
  }
}

/**
 * Put a freshly written system card on both screens, and optionally ring the
 * partner. Every step is separately best-effort: the row is already committed,
 * and a socket or bell hiccup must never look like the action failed.
 */
async function announce(
  conversationId: string,
  userId: string,
  partnerId: string,
  posted: { sent: { message: unknown; conversationId: string } } | null,
  bell: { type: string; title: string; body: string } | null,
): Promise<void> {
  if (posted) {
    try {
      const { io } = await import('../../index');
      const { broadcastDmMessage } = await import('../orchestration/handlers/dm-handlers');
      await broadcastDmMessage(io, userId, partnerId, posted.sent.conversationId, posted.sent.message as never, { notify: false });
    } catch (err) {
      logger.warn({ err, conversationId }, 'system card broadcast failed (card itself is stored)');
    }
  }
  if (bell) {
    try {
      const inserted = await query<{ id: string; created_at: Date }>(
        `INSERT INTO notifications (id, user_id, type, title, body, link)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5) RETURNING id, created_at`,
        [partnerId, bell.type, bell.title, bell.body, `/messages/${conversationId}`],
      );
      const { io } = await import('../../index');
      io.to(`user:${partnerId}`).emit('notification:new', {
        id: inserted.rows[0].id, type: bell.type, title: bell.title, body: bell.body,
        link: `/messages/${conversationId}`, isRead: false, createdAt: inserted.rows[0].created_at,
      });
    } catch (err) {
      logger.warn({ err, conversationId }, 'meeting bell failed (non-fatal)');
    }
  }
  // BOTH sides: my own other tabs need this as much as the partner does.
  try {
    const { io } = await import('../../index');
    const { emitEntities } = await import('../../realtime/emit');
    const { E } = await import('../../realtime/entities');
    await emitEntities(io, [userId, partnerId], [
      E.dmConversation(conversationId), E.userDms(userId), E.userDms(partnerId),
    ]);
    if (bell) await emitEntities(io, [partnerId], [E.userNotifications(partnerId)]);
  } catch (err) {
    logger.warn({ err, conversationId }, 'scheduling entity emit failed (non-fatal)');
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function getScheduling(conversationId: string, userId: string): Promise<ConversationScheduling> {
  const conv = await requireParticipant(conversationId, userId);
  const rows = await query<{ user_id: string; window_key: string }>(
    `SELECT user_id, window_key FROM meeting_availability WHERE conversation_id = $1`,
    [conversationId],
  );
  const core = buildScheduling(conv, userId, rows.rows);
  const [canCall, inviteEmail, partnerTimeZone, extras] = await Promise.all([
    canVideoCall(userId, core.partnerId),
    core.confirmed ? readInviteEmail(core.confirmed.meetingId, userId) : Promise.resolve(null),
    readPartnerTimeZone(core.partnerId),
    scheduleExtras(conversationId, userId, core.partnerId),
  ]);
  const read = withOpenTimes(core, extras);
  return { ...read, confirmed: read.confirmed ? { ...read.confirmed, inviteEmail } : null, canCall, partnerTimeZone };
}

/** The zone on the partner's profile when it is a real one and they are still a member, else null. */
async function readPartnerTimeZone(partnerId: string): Promise<string | null> {
  const r = await query<{ timezone: string | null }>(
    `SELECT u.timezone FROM users u WHERE u.id = $1 AND ${activeMemberSql('u')}`,
    [partnerId],
  );
  return canonicalTimeZone(r.rows[0]?.timezone);
}

/**
 * Replace MY selected windows for this conversation (idempotent set-style
 * semantics: what you send is what you have). Max 200 windows.
 *
 * 25 Oct 2026: a save that leaves exactly one shared future time books it (see
 * the agreement step inside). `booking` is the length and kind to book it with;
 * production's scheduler sends neither, so it books 30 minutes of video.
 */
export async function setAvailability(
  conversationId: string,
  userId: string,
  windows: string[],
  booking: { durationMin?: number; type?: MeetingKind } = {},
): Promise<ConversationScheduling> {
  const conv = await requireParticipant(conversationId, userId);
  await assertNotBlocked(conv, userId);
  const unique = [...new Set(windows)];
  // 30-min slots over a week are many more than 7×3 day-parts.
  if (unique.length > 200) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Too many times selected (max 200)');
  }
  // Times that have already passed are DROPPED, not rejected. The client
  // re-sends every saved time on each save and cannot untick a past one, so
  // rejecting the payload meant that once your earliest saved time went by,
  // saving failed for good — "Could not save availability" with no way out.
  // Come back the next day and the whole panel was dead (19 Sep, latent).
  const kept: string[] = [];
  for (const w of unique) {
    if (isPastKey(w)) continue;
    if (!isValidWindowKey(w)) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `Invalid or out-of-range window: ${w}`);
    }
    kept.push(w);
  }

  const iAmA = conv.user_a_id === userId;
  const partnerId = iAmA ? conv.user_b_id : conv.user_a_id;
  const stampCol = iAmA ? 'avail_updated_at_a' : 'avail_updated_at_b';
  const sharedCol = iAmA ? 'avail_shared_at_a' : 'avail_shared_at_b';
  // Both people's open times and other bookings (14 Dec 2026): a pick on one of the partner's open times is an
  // agreement like a pick on one of their picks. Read before the lock: the booking below checks them again under it.
  const extras = await scheduleExtras(conversationId, userId, partnerId);

  // One transaction, conversation row locked: two people pressing Save at the
  // same moment must not both decide they were the one who created the overlap
  // and post two proposal cards.
  const posted = await transaction(async (client) => {
    const locked = await client.query<{
      avail_shared_at_a: Date | null; avail_shared_at_b: Date | null;
      meeting_proposed_key: string | null; meeting_proposed_at: Date | null;
      meeting_confirmed_window: string | null;
      meeting_start_at: Date | null; meeting_duration_min: number | null;
    }>(
      `SELECT avail_shared_at_a, avail_shared_at_b, meeting_proposed_key, meeting_proposed_at,
              meeting_confirmed_window, meeting_start_at, meeting_duration_min
       FROM dm_conversations WHERE id = $1 FOR UPDATE`,
      [conversationId],
    );
    const row = locked.rows[0];
    // One clock for the whole save: what was shared before it and what is shared
    // after it must be judged at the same moment, or a time going by in between
    // would look like a change this save made (and could book the time left).
    const now = new Date();

    const before = await client.query<{ user_id: string; window_key: string }>(
      `SELECT user_id, window_key FROM meeting_availability WHERE conversation_id = $1`,
      [conversationId],
    );
    const overlapBefore = pickedShared(before.rows, userId, extras, now);
    const hadOverlap = overlapBefore.length > 0;
    const iHadSlots = before.rows.some(r => r.user_id === userId && !isPastKey(r.window_key, now));

    // Prune everyone's expired rows while we are here, so the table does not
    // grow a tail of times nobody can pick any more.
    await client.query(
      `DELETE FROM meeting_availability WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId],
    );
    if (kept.length) {
      await client.query(
        `INSERT INTO meeting_availability (conversation_id, user_id, window_key)
         SELECT $1, $2, k FROM unnest($3::text[]) AS k
         ON CONFLICT DO NOTHING`,
        [conversationId, userId, kept],
      );
    }
    // Stamp WHEN I changed my availability so the partner's dot can tell it's
    // newer than the last time they looked.
    await client.query(
      `UPDATE dm_conversations SET ${stampCol} = NOW() WHERE id = $1`,
      [conversationId],
    );

    const after = await client.query<{ user_id: string; window_key: string }>(
      `SELECT user_id, window_key FROM meeting_availability WHERE conversation_id = $1`,
      [conversationId],
    );
    const overlapNow = pickedShared(after.rows, userId, extras, now);

    // 25 Oct 2026: the same time picked by both is the agreement. Stefan and
    // Claus both saved 13:00, the panel closed on each Save, and nobody found the
    // one control that books, so no meeting existed. Now the save that leaves
    // exactly ONE shared future time books it, here, under this row lock, exactly
    // as Confirm would (the card, the partner's bell, both emails), so production's
    // own scheduler shows the confirmed card and Join without any change.
    //   - Only a save that changed what is shared: a later save that leaves the one
    //     shared time as it was (an older pair, or one whose meeting has ended)
    //     must not book it behind their backs.
    //   - Only a concrete slot: a legacy day part has no time to book.
    //   - Never over a meeting that still stands: moving one stays an explicit Confirm.
    // Two or more shared times keep the proposal card below.
    const standing = !!row?.meeting_confirmed_window
      && !isMeetingOver(row.meeting_start_at, row.meeting_duration_min);
    const changed = overlapNow.join('|') !== overlapBefore.join('|');
    if (!standing && changed && overlapNow.length === 1 && isSlotKey(overlapNow[0])) {
      // 14 Dec 2026: the booking checks the whole meeting against both people's other meetings and the partner's open
      // times, which this save's shared time alone does not. When it says no, the save still saves the picks and
      // carries on below (a savepoint undoes only the booking's own writes); it never fails the whole save.
      await client.query('SAVEPOINT agreed_time');
      try {
        const confirmed = await confirmInTx(client, conversationId, userId, {
          window: overlapNow[0],
          startAt: overlapNow[0],
          durationMin: agreedLength(booking.durationMin, overlapNow[0], after.rows, userId, extras),
          type: booking.type ?? 'video',
        });
        await client.query('RELEASE SAVEPOINT agreed_time');
        return { type: 'meeting_confirmed' as const, confirmed };
      } catch (err) {
        if (!(err instanceof AppError) || err.code !== ErrorCodes.MEETING_TIME_NOT_SHARED) throw err;
        await client.query('ROLLBACK TO SAVEPOINT agreed_time');
      }
    }

    // Nothing is said once a meeting is already set: the thread would be
    // telling people to pick a time they have already agreed.
    if (row?.meeting_confirmed_window) return null;

    // The overlap just came into existence — that is the moment worth a card,
    // and it is usually the SECOND person's own Save that creates it.
    if (overlapNow.length > 0 && !hadOverlap) {
      const key = overlapNow[0];
      const cooled = !row?.meeting_proposed_at
        || Date.now() - new Date(row.meeting_proposed_at).getTime() > PROPOSAL_COOLDOWN_MS;
      if (row?.meeting_proposed_key !== key && cooled) {
        await client.query(
          `UPDATE dm_conversations SET meeting_proposed_key = $2, meeting_proposed_at = NOW() WHERE id = $1`,
          [conversationId, key],
        );
        const shown = overlapNow.slice(0, 3);
        // A slot is written as its instant, which every client shows in the
        // reader's own time, as it does for "Meeting confirmed". A label written
        // here was UTC: Stefan read "Sun 25 Oct, 12:00 UTC" in his inbox when he
        // had picked 13:00 (25 Oct 2026). A day part has no instant; it keeps its label.
        const content = `You are both free: ${spokenList(shown.map(k => (isSlotKey(k) ? k : windowLabel(k))))}. Pick one to confirm.`;
        const sent = await dmService.insertDirectMessageOn(
          client, userId, partnerId, content, null,
          { kind: 'system', systemMeta: { type: 'meeting_proposal', slots: shown } },
        );
        return { type: 'meeting_proposal' as const, sent };
      }
      return null;
    }

    // First time this side has shared anything: tell the other person there is
    // something to match against, once per side, ever.
    const alreadyShared = iAmA ? row?.avail_shared_at_a : row?.avail_shared_at_b;
    if (kept.length > 0 && !iHadSlots && !alreadyShared && overlapNow.length === 0) {
      await client.query(
        `UPDATE dm_conversations SET ${sharedCol} = NOW() WHERE id = $1`,
        [conversationId],
      );
      const me = await client.query<{ display_name: string | null }>(
        `SELECT display_name FROM users WHERE id = $1`, [userId],
      );
      const name = me.rows[0]?.display_name || 'They';
      const content = `${name} shared times they can meet. Add yours to find a match.`;
      const sent = await dmService.insertDirectMessageOn(
        client, userId, partnerId, content, null,
        { kind: 'system', systemMeta: { type: 'availability_shared' } },
      );
      return { type: 'availability_shared' as const, sent };
    }
    return null;
  });

  let unlogged: string[] = [];
  if (posted?.type === 'meeting_confirmed') {
    unlogged = await announceConfirmation(conversationId, userId, posted.confirmed);
  } else {
    await announce(conversationId, userId, partnerId, posted, posted?.type === 'meeting_proposal'
      ? { type: 'meeting_proposed', title: 'You can both meet', body: 'Pick a time to confirm your meeting.' }
      : null);
  }

  // The same shape as ever; once the save has booked a meeting, `confirmed` carries it.
  return withUnloggedInvite(await getScheduling(conversationId, userId), userId, unlogged);
}

/**
 * Mark that I've just looked at the scheduler — clears my calendar-icon dot.
 * Idempotent; safe to call every time the panel opens.
 */
export async function markSchedulerSeen(conversationId: string, userId: string): Promise<void> {
  const conv = await requireParticipant(conversationId, userId);
  const col = conv.user_a_id === userId ? 'scheduler_seen_at_a' : 'scheduler_seen_at_b';
  await query(`UPDATE dm_conversations SET ${col} = NOW() WHERE id = $1`, [conversationId]);
}

/** The length a meeting is booked with when none was chosen: an agreed time from production's scheduler. */
const DEFAULT_MEETING_MIN = 30;

/** A meeting's length in whole minutes, 5–240 (Ali, 9 Sep: any number of minutes the member types). */
function meetingLength(minutes?: number | null): number {
  return Math.min(240, Math.max(5, Math.round(minutes ?? DEFAULT_MEETING_MIN)));
}

/**
 * The length a save books its one shared time with. The usual 30 minutes gives way to a shorter open time, as nobody
 * chose it; a length the member did choose is kept, and the booking refuses it where it does not fit (15 Dec 2026).
 */
function agreedLength(
  asked: number | undefined, key: string, rows: Array<{ user_id: string; window_key: string }>, userId: string, extras: ScheduleExtras,
): number {
  const length = meetingLength(asked);
  if (length !== DEFAULT_MEETING_MIN) return length;
  const picks = (mine: boolean) => new Set(rows.filter(r => (r.user_id === userId) === mine).map(r => r.window_key));
  // A pick of mine on their shorter open time, or of theirs on mine: the open time's own length.
  return usualLength(key, picks(true), picks(false), extras) ?? length;
}

/** Where both people join a meeting: the pair's own call room. */
export function meetingJoinPath(conversationId: string, type: MeetingKind | null): string {
  return `/meet/${conversationId}?scheduled=1&kind=${type ?? 'video'}`;
}

/**
 * W6: an optional exact start turns a confirmed day part into a real meeting —
 * an absolute instant every client renders in its own local time, plus a
 * calendar invite. The instant must be real, in the future, and on (or a day
 * either side of, for time zones) the confirmed day. Null when there is none
 * (a legacy day-part confirm). A concrete slot IS the start time — no separate
 * time input (9 Sep 2026) — so the caller passes the slot when nothing else.
 */
function exactStart(windowKey: string, startAt: string | null | undefined): Date | null {
  if (!startAt) return null;
  const parsed = new Date(startAt);
  if (isNaN(parsed.getTime())) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Invalid meeting start time');
  }
  if (parsed.getTime() < Date.now() - 60_000) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Meeting time must be in the future');
  }
  const dayFromKey = windowKey.slice(0, 10); // YYYY-MM-DD (both key formats)
  if (parsed.toISOString().slice(0, 10) !== dayFromKey) {
    // Timezone can shift the UTC calendar day by one; allow ±1 day only.
    const keyMs = new Date(`${dayFromKey}T12:00:00Z`).getTime();
    if (Math.abs(parsed.getTime() - keyMs) > 36 * 60 * 60 * 1000) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Meeting time is not on the confirmed day');
    }
  }
  return parsed;
}

/**
 * Book a meeting onto the conversation, inside the caller's transaction. The row
 * is locked first, so a double press, both people confirming at the same moment,
 * or a save racing a confirm settle on ONE meeting, one card, one bell and one
 * pair of emails. The meeting and the card that tells both people about it land
 * together or not at all.
 *
 * The time must be one both people have saved, and that is checked under the
 * lock: a partner who took it off a moment ago gets the confirmer a 409 with
 * where both people's times stand now, so the screen can redraw (26 Oct 2026;
 * before, a 400 checked outside any lock).
 *
 * The lock is its own statement and the row is read in the next one, so a
 * Confirm that waited behind another booking reads the meeting that booking
 * wrote and moves it, instead of writing a second one (lockConversation).
 */
async function writeConfirmation(
  client: PoolClient,
  conversationId: string,
  actorId: string,
  meeting: { window: string; startAt: Date | null; durationMin: number | null; type: MeetingKind | null },
  expected?: { window: string | null },
): Promise<ConfirmResult> {
  await lockConversation(client, conversationId);
  const read = await client.query<ConversationRow>(
    `SELECT ${CONVERSATION_COLUMNS}
     FROM dm_conversations WHERE id = $1`,
    [conversationId],
  );
  const conv = read.rows[0];
  if (!conv) throw new NotFoundError('Conversation', conversationId);
  const partnerId = conv.user_a_id === actorId ? conv.user_b_id : conv.user_a_id;

  const over = isMeetingOver(conv.meeting_start_at, conv.meeting_duration_min);
  // Pressing Confirm twice, or the partner's press landing first: this is
  // the same meeting, so say yes and do nothing again. Once that meeting is
  // over, the same window names a new meeting and is booked afresh.
  if (conv.meeting_confirmed_window === meeting.window && !over) return { already: true };

  const avail = await client.query<{ user_id: string; window_key: string }>(
    `SELECT user_id, window_key FROM meeting_availability WHERE conversation_id = $1`,
    [conversationId],
  );

  // The client said which meeting it saw (H2b item 9, 26 Oct 2026): the confirmed window as the conversation records
  // it, which is what the client is shown (over or not: buildScheduling shows it until a new booking replaces it). One
  // that no longer matches is answered with where things stand, under the lock, so a Move pressed before the partner's
  // own move arrived cannot quietly replace it. A request without the field is checked as before.
  if (expected !== undefined && (conv.meeting_confirmed_window ?? null) !== (expected.window ?? null)) {
    throw new ConflictError(
      ErrorCodes.MEETING_CHANGED_SINCE_SEEN,
      'The meeting time changed a moment ago. Here is where it stands now.',
      { scheduling: buildScheduling(conv, actorId, avail.rows) },
    );
  }

  if (!(await bookable(client, conv, actorId, partnerId, avail.rows, meeting))) {
    throw new ConflictError(
      ErrorCodes.MEETING_TIME_NOT_SHARED,
      'That time is no longer free for both of you.',
      { scheduling: buildScheduling(conv, actorId, avail.rows) },
    );
  }

  // A DIFFERENT time while one still stands is a MOVE of that meeting, not a
  // second one: the same row and calendar entry at the new time (26 Oct 2026),
  // so a pair who needed Thursday instead of Tuesday do not have to cancel and
  // book again. The row lock settles two simultaneous presses, and the card and
  // the bell tell the person counting on the old time that it changed.
  // Only an exact instant: the card renders this in the reader's own time,
  // and a day-part key ("2026-09-24:evening") would land on screen raw.
  const movedFrom = conv.meeting_confirmed_window && !over && conv.meeting_start_at
    ? conv.meeting_start_at.toISOString()
    : null;

  // 26 Oct 2026: the meeting gets a row of its own under Events, in this transaction, and the
  // conversation names it. A meeting that still stands with a row is moved, not replaced.
  const standingId = conv.meeting_confirmed_window && !over ? conv.current_meeting_id ?? null : null;
  const booked = await writeMeetingRow(client, conv, actorId, meeting, standingId, movedFrom);

  await client.query(
    `UPDATE dm_conversations
     SET meeting_confirmed_window = $2, meeting_confirmed_by = $3, meeting_confirmed_at = NOW(),
         meeting_start_at = $4, meeting_duration_min = $5, meeting_type = $6,
         meeting_proposed_key = NULL, current_meeting_id = $7
     WHERE id = $1`,
    [conversationId, meeting.window, actorId, meeting.startAt, meeting.durationMin, meeting.type, booked?.id ?? null],
  );

  // The thread line is one shared text: for a slot it carries the instant
  // itself and each client renders it in its own local time. The wording is
  // kept as it was, because cached clients and the inbox preview match on it.
  const lengthNote = meeting.startAt && meeting.durationMin ? ` · ${meeting.durationMin} min ${meeting.type} call` : '';
  const threadLine = isSlotKey(meeting.window)
    ? `📅 Meeting confirmed: ${meeting.window}${lengthNote}`
    : `📅 Meeting confirmed: ${windowLabel(meeting.window)}`;
  const sent = await dmService.insertDirectMessageOn(
    client, actorId, partnerId, threadLine, null,
    {
      kind: 'system',
      systemMeta: meeting.startAt && meeting.durationMin
        ? {
            type: 'meeting_confirmed', startAt: meeting.startAt.toISOString(), durationMin: meeting.durationMin,
            meetingType: meeting.type ?? 'video', joinPath: meetingJoinPath(conversationId, meeting.type),
            ...(movedFrom ? { movedFrom } : {}),
            ...(booked ? { meetingId: booked.id } : {}),
          }
        : null,
    },
  );

  return {
    already: false, sent, partnerId,
    window: meeting.window, startAt: meeting.startAt, durationMin: meeting.durationMin, type: meeting.type,
    movedFrom, meeting: booked,
  };
}

/**
 * May this time be booked, under the conversation's lock? Both people must offer it: each picked it here, or keeps it
 * as an open time, and one of the other person's open times needs only the booker's Confirm, as offering it was their
 * yes (14 Dec 2026). And no minute of the meeting may fall on a meeting either of them has in another conversation:
 * both people are held first (lockPeople), so two conversations booking one person at the same moment cannot both win.
 * A legacy day part has no time, so only the picks count for it.
 */
async function bookable(
  client: PoolClient,
  conv: ConversationRow,
  actorId: string,
  partnerId: string,
  picks: Array<{ user_id: string; window_key: string }>,
  meeting: { window: string; startAt: Date | null; durationMin: number | null },
): Promise<boolean> {
  const picked = (mine: boolean) => picks.some(r => (r.user_id === actorId) === mine && r.window_key === meeting.window);
  if (!meeting.startAt) return picked(true) && picked(false);

  await lockPeople(client, [actorId, partnerId]);
  const extras = await scheduleExtras(conv.id, actorId, partnerId, Date.now(), client);
  const theirOpen = openFor(extras.theirsOpenSpans, meeting.window);
  const iOffer = picked(true) || openFor(extras.mineOpenSpans, meeting.window) !== null;
  if (!picked(false) && theirOpen === null) return false;
  if (!iOffer && theirOpen === null) return false;
  const start = meeting.startAt.getTime();
  const length = meeting.durationMin ?? DEFAULT_MEETING_MIN;
  if (clashes(start, length, extras.myBusy) || clashes(start, length, extras.theirBusy)) return false;
  // Resting on their open time alone, the meeting is what they offered: it starts at that time and ends inside the same
  // open time. Otherwise one open half hour would book them for four hours.
  if (picked(false)) return true;
  return start === Date.parse(meeting.window) && length <= (theirOpen ?? 0);
}

/**
 * The meetings row behind a booking (26 Oct 2026, CON-04/05), on the caller's transaction and after
 * the conversation row is locked, so it lands with the meeting_* columns or not at all.
 *  - A new time: a new row. Its context is the note on the request that connected the pair ("why
 *    you are meeting"); a pair who met at an event has none.
 *  - A different time while a meeting with a row still stands: that row moves. It keeps its calendar
 *    identity and goes one SEQUENCE up, so the entry already in each calendar updates, and it will be
 *    reminded again at its new time.
 *  - A legacy day part: no row, as it has no time to list. A timed meeting it replaces no longer
 *    stands, so that row is cancelled rather than left showing as still to come.
 */
async function writeMeetingRow(
  client: PoolClient,
  conv: ConversationRow,
  actorId: string,
  meeting: { startAt: Date | null; durationMin: number | null; type: MeetingKind | null },
  standingId: string | null,
  movedFrom: string | null,
): Promise<BookedMeeting | null> {
  if (!meeting.startAt || !meeting.durationMin || !meeting.type) {
    if (standingId) {
      await client.query(
        `UPDATE meetings SET status = 'cancelled', cancelled_by = $2, cancelled_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'scheduled'`,
        [standingId, actorId],
      );
    }
    return null;
  }

  if (standingId) {
    const moved = await client.query<{ id: string; calendar_sequence: number; confirmed_by: string | null }>(
      `UPDATE meetings
          SET start_at = $2, duration_min = $3, kind = $4, moved_from = start_at,
              calendar_sequence = calendar_sequence + 1, reminder_sent_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'scheduled'
        RETURNING id, calendar_sequence, confirmed_by`,
      [standingId, meeting.startAt, meeting.durationMin, meeting.type],
    );
    const row = moved.rows[0];
    if (row) return { id: row.id, calendarSequence: row.calendar_sequence, confirmedBy: row.confirmed_by };
  }

  // Otherwise a new row. A meeting that still stands without a row of its own (the old server booked
  // it while this one was deploying) is replaced by one, and moved_from says what it replaced.
  const request = await client.query<{ id: string; message: string | null; reason_line: string | null }>(
    `SELECT id, message, reason_line FROM user_pokes
      WHERE status = 'accepted'
        AND ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
      ORDER BY responded_at DESC NULLS LAST, created_at DESC
      LIMIT 1`,
    [conv.user_a_id, conv.user_b_id],
  );
  const connectedBy = request.rows[0];
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO meetings (conversation_id, user_a_id, user_b_id, request_id, context,
                           start_at, duration_min, kind, confirmed_by, moved_from)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      conv.id, conv.user_a_id, conv.user_b_id, connectedBy?.id ?? null,
      connectedBy ? combinedRequestMessage(connectedBy, REQUEST_MESSAGE_MAX) : null,
      meeting.startAt, meeting.durationMin, meeting.type, actorId, movedFrom ? new Date(movedFrom) : null,
    ],
  );
  return { id: inserted.rows[0].id, calendarSequence: 0, confirmedBy: actorId };
}

/**
 * Confirm one time both people saved, with an exact start, inside the caller's
 * transaction. Explicit Confirm and a save that agrees on a time
 * (setAvailability) both book through here; once the transaction has
 * committed, announceConfirmation tells both people. A legacy day-part confirm
 * with no time is the only booking that does not come through here.
 */
export async function confirmInTx(
  client: PoolClient,
  conversationId: string,
  actorId: string,
  opts: ConfirmOptions,
): Promise<ConfirmResult> {
  return writeConfirmation(client, conversationId, actorId, {
    window: opts.window,
    startAt: new Date(opts.startAt),
    durationMin: opts.durationMin,
    type: opts.type,
  }, opts.expectedWindow === undefined ? undefined : { window: opts.expectedWindow });
}

/**
 * After a confirm has committed: the card reaches both screens, the partner's
 * bell rings ("Meeting time confirmed", or "changed" for a move), and both
 * people are emailed a calendar invite when the meeting has an exact time.
 * Every step is best-effort: the meeting is already saved, and a hiccup here
 * must never look like the booking failed.
 */
async function announceConfirmation(conversationId: string, actorId: string, done: ConfirmResult): Promise<string[]> {
  if (done.already) return [];
  const { partnerId, window, startAt, durationMin, type, movedFrom, meeting } = done;

  let people: Array<{ id: string; display_name: string | null; email: string | null; timezone: string | null }> = [];
  try {
    const found = await query<{ id: string; display_name: string | null; email: string | null; timezone: string | null }>(
      `SELECT id, display_name, email, timezone FROM users WHERE id = ANY($1)`,
      [[actorId, partnerId]],
    );
    people = found.rows;
  } catch (err) {
    logger.warn({ err, conversationId }, 'meeting people lookup failed: bell in UTC, no emails (non-fatal)');
  }
  const byId = new Map(people.map(p => [p.id, p]));
  const lengthNote = startAt && durationMin ? ` · ${durationMin} min ${type} call` : '';
  // Bell text is per-reader, so use the partner's own timezone when we know it.
  const label = windowLabel(window, byId.get(partnerId)?.timezone) + lengthNote;

  await announce(conversationId, actorId, partnerId, done, {
    type: 'meeting_confirmed',
    // The partner had a time in their calendar. A move must not arrive wearing
    // the same words as the original.
    title: movedFrom ? 'Meeting time changed' : 'Meeting time confirmed',
    body: label,
  });

  // 26 Oct 2026: both people's Events lists and the meeting's own page.
  if (meeting) await emitMeetingChanged(meeting.id, [actorId, partnerId]);
  // Both people's free times changed: every scheduler they appear in offers different times now (14 Dec 2026).
  await emitScheduleChanged([actorId, partnerId]);

  // W6: email BOTH people a real calendar invite (.ics) when an exact time was set. Best-effort: never let an email
  // hiccup fail the confirm.
  // 11 Nov 2026 (Shirley Palmer's RSN 09): each invitation is claimed in the sent-invitation log before it goes, so a
  // retried or doubled booking never emails twice, and the log says whether it went, so the screens say "Calendar
  // invitation sent by email." only when it did. The booking waits up to INVITE_WAIT_MS for the mail provider, so its
  // own answer can already say so; when the provider answers, both people's screens are told to read it again.
  if (!startAt || !durationMin) return [];
  // The people whose invitation could not be written to the log, and so was not sent.
  const unlogged: string[] = [];
  try {
    // Whoever booked the meeting first organises every copy of its file, moves included: a
    // calendar trusts an update to an entry from the organizer it already has.
    const organizer = meeting?.confirmedBy ? byId.get(meeting.confirmedBy) : undefined;
    const joinUrl = `${config.clientUrl}${meetingJoinPath(conversationId, type)}`;
    const { generateIcsContent, meetingCalendarUid } = await import('../calendar/calendar.service');
    const { emailProviderReady, sendMeetingConfirmedEmail } = await import('../email/email.service');
    const provider = emailProviderReady();
    const title = 'REASON meeting';
    const threadUrl = `${config.clientUrl}/messages/${conversationId}`;
    const sends: Promise<void>[] = [];
    for (const uid of [actorId, partnerId]) {
      const me = byId.get(uid);
      const other = byId.get(uid === actorId ? partnerId : actorId);
      if (!me) continue;
      const why = !me.email ? 'no_address' : !provider ? 'no_provider' : 'sending';
      if (meeting) {
        // Fail safe: an invitation that cannot be logged is not sent (it could go twice), and the booking says so.
        const claimed = await claimInvite(meeting.id, uid, meeting.calendarSequence, why)
          .catch((err) => {
            logger.error({ err, uid, meetingId: meeting.id }, 'calendar invitation not sent: its log row could not be written');
            unlogged.push(uid);
            return false;
          });
        if (!claimed) continue;
      }
      if (why !== 'sending' || !me.email) continue;
      const partnerName = other?.display_name || 'your match';
      const ics = generateIcsContent({
        title,
        description: `A 1:1 meeting arranged on REASON with ${partnerName}. Join: ${joinUrl}`,
        startTime: startAt,
        durationMinutes: durationMin,
        location: joinUrl,
        // Same meeting, same identity, every copy: both emails, every move and
        // the in-app download. A move carries the next SEQUENCE, so calendars
        // move the entry they already have instead of keeping the old time.
        ...(meeting ? { uid: meetingCalendarUid(meeting.id), sequence: meeting.calendarSequence } : {}),
        organizerName: organizer?.display_name || 'REASON',
        organizerEmail: organizer?.email || undefined,
        attendees: people.filter(p => p.email).map(p => ({ name: p.display_name || undefined, email: p.email! })),
      });
      const sent = sendMeetingConfirmedEmail(me.email, me.display_name || 'there', {
        partnerName,
        startAt,
        durationMin,
        recipientTimezone: me.timezone,
        threadUrl,
        eventsUrl: `${config.clientUrl}/sessions`,
        icsContent: ics,
        joinUrl,
        kind: type ?? 'video',
        moved: !!movedFrom,
      }).then((r) => r.sent, (err) => { logger.warn({ err, uid }, 'meeting-confirmed email failed (non-fatal)'); return false; });
      sends.push(sent
        .then((ok) => (meeting ? settleInvite(meeting.id, uid, meeting.calendarSequence, ok) : undefined))
        .catch((err) => logger.error({ err, uid }, 'calendar invitation log not updated: it will read as not sent once stale')));
    }
    const settled = Promise.all(sends).then(() => (meeting ? tellInviteSettled(conversationId, meeting.id, [actorId, partnerId]) : undefined));
    await waitAtMost(settled, INVITE_WAIT_MS);
  } catch (err) {
    logger.error({ err, conversationId }, 'meeting-confirmed email dispatch failed');
  }
  return unlogged;
}

/** The invitations' fate is known: both people's thread, scheduler and meeting page read it again. */
async function tellInviteSettled(conversationId: string, meetingId: string, userIds: string[]): Promise<void> {
  await emitMeetingChanged(meetingId, userIds);
  try {
    const { io } = await import('../../index');
    const { emitEntities } = await import('../../realtime/emit');
    const { E } = await import('../../realtime/entities');
    await emitEntities(io, userIds, [E.dmConversation(conversationId)]);
  } catch (err) {
    logger.warn({ err, conversationId }, 'invite entity emit failed (non-fatal)');
  }
}

/**
 * Confirm one OVERLAPPING window. Writes the confirmation onto the
 * conversation, drops a message into the thread (visible history, and
 * dm.service.sendMessage handles the partner's realtime + notification rails),
 * and bell-notifies the partner explicitly as 'meeting_confirmed'.
 */
export async function confirmWindow(
  conversationId: string,
  userId: string,
  windowKey: string,
  opts: { startAt?: string | null; durationMin?: number | null; type?: MeetingKind | null; expectedWindow?: string | null } = {},
): Promise<ConversationScheduling> {
  const conv = await requireParticipant(conversationId, userId);
  await assertNotBlocked(conv, userId);
  if (!isValidWindowKey(windowKey)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Invalid or out-of-range window');
  }

  const startAt = exactStart(windowKey, opts.startAt || (isSlotKey(windowKey) ? windowKey : null));
  const expected = opts.expectedWindow === undefined ? undefined : { window: opts.expectedWindow };
  const done = await transaction((client) => (startAt
    ? confirmInTx(client, conversationId, userId, {
        window: windowKey,
        startAt: startAt.toISOString(),
        durationMin: meetingLength(opts.durationMin),
        type: opts.type === 'audio' ? 'audio' : 'video',
        expectedWindow: opts.expectedWindow,
      })
    : writeConfirmation(client, conversationId, userId, { window: windowKey, startAt: null, durationMin: null, type: null }, expected)));

  const unlogged = await announceConfirmation(conversationId, userId, done);
  return withUnloggedInvite(await getScheduling(conversationId, userId), userId, unlogged);
}

/**
 * A booking whose invitation for this member could not be written to the log was not emailed (fail safe: an unlogged
 * send could go twice). Its own answer says so ("We couldn't email the calendar invitation"), as the log has no row
 * to say it.
 */
function withUnloggedInvite(s: ConversationScheduling, userId: string, unlogged: string[]): ConversationScheduling {
  if (!s.confirmed || !unlogged.includes(userId)) return s;
  return { ...s, confirmed: { ...s.confirmed, inviteEmail: 'not_sent' } };
}
