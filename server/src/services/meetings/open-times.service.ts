// ─── Open meeting times: what is saved, and what each scheduler offers (14 Dec 2026) ───────────────────────────────
//
// A member's weekly ranges (migration 165) and the meetings that make them busy, read for the scheduler of one
// conversation (meeting-windows.service.ts): the times each person offers there are what they picked in that
// conversation plus their open times, less the minutes they are already booked in another conversation. The
// rules on times are in open-times.ts; this file reads and writes the rows and tells the screens that read them.

import { ErrorCodes, MEETING_DAYS_AHEAD, canonicalTimeZone, type OpenSpan } from '@rsn/shared';
import { query, transaction } from '../../db';
import logger from '../../config/logger';
import { AppError } from '../../middleware/errors';
import { activeMemberSql } from '../users/active-member';
import {
  OPEN_TIMES_DAYS, freeSpans, meetingSpans, openSpans, openTimesProblem, spanSlots, spansToAnswer, type OpenRange, type Span,
} from './open-times';

export interface OpenTimes {
  /** The zone the ranges are on, as saved; null when the member has none. */
  timeZone: string | null;
  /** Earliest first: by weekday (Sunday first), then start. */
  ranges: OpenRange[];
}

interface RangeRow { user_id: string; weekday: number; start_min: number; end_min: number; time_zone: string }

const toRange = (r: RangeRow): OpenRange => ({ weekday: r.weekday, startMin: r.start_min, endMin: r.end_min });

/** One member's open times. */
export async function getOpenTimes(userId: string): Promise<OpenTimes> {
  const r = await query<RangeRow>(
    `SELECT user_id, weekday, start_min, end_min, time_zone FROM member_open_times
      WHERE user_id = $1 ORDER BY weekday, start_min`,
    [userId],
  );
  return { timeZone: r.rows[0]?.time_zone ?? null, ranges: r.rows.map(toRange) };
}

/**
 * Replace a member's open times with these (what is sent is what they have; none clears them). The zone must be one
 * the runtime knows; the ranges must pass openTimesProblem. Every scheduler that offers them is then told.
 */
export async function saveOpenTimes(userId: string, timeZone: string, ranges: OpenRange[]): Promise<OpenTimes> {
  const zone = canonicalTimeZone(timeZone);
  if (!zone) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'We could not tell your time zone. Reload the page and try again.');
  const problem = openTimesProblem(ranges);
  if (problem) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, problem);

  await transaction(async (client) => {
    await client.query(`DELETE FROM member_open_times WHERE user_id = $1`, [userId]);
    if (ranges.length) {
      await client.query(
        `INSERT INTO member_open_times (user_id, weekday, start_min, end_min, time_zone)
         SELECT $1, w, s, e, $5 FROM unnest($2::smallint[], $3::smallint[], $4::smallint[]) AS t(w, s, e)`,
        [userId, ranges.map((r) => r.weekday), ranges.map((r) => r.startMin), ranges.map((r) => r.endMin), zone],
      );
    }
  });
  await emitOpenTimesChanged(userId);
  await emitScheduleChanged([userId]);
  return getOpenTimes(userId);
}

/**
 * The stretches of time each of these members keeps open from `now`, for the next two weeks, and whether they have any
 * saved. Active members only. Read on `db`, so a booking reads it on its own connection.
 */
async function openSpansOf(
  userIds: string[],
  now: number,
  db: { query: typeof query },
): Promise<Map<string, { spans: Span[]; saved: boolean }>> {
  const r = await db.query<RangeRow>(
    `SELECT o.user_id, o.weekday, o.start_min, o.end_min, o.time_zone
       FROM member_open_times o JOIN users u ON u.id = o.user_id
      WHERE o.user_id = ANY($1::uuid[]) AND ${activeMemberSql('u')}`,
    [userIds],
  );
  const out = new Map<string, { spans: Span[]; saved: boolean }>();
  for (const id of userIds) {
    const rows = r.rows.filter((row) => row.user_id === id);
    out.set(id, {
      spans: rows.length ? openSpans(rows.map(toRange), rows[0].time_zone, now, OPEN_TIMES_DAYS) : [],
      saved: rows.length > 0,
    });
  }
  return out;
}

/**
 * When each of these members is booked in a conversation other than this one, to the minute: a meeting that is scheduled
 * and has not ended. A meeting in this conversation is the one the scheduler itself shows (and may move), so it is left out.
 */
export async function busyElsewhere(
  userIds: string[],
  conversationId: string,
  now: number,
  db: { query: typeof query } = { query },
): Promise<Map<string, Span[]>> {
  const r = await db.query<{ user_a_id: string; user_b_id: string; start_at: Date; duration_min: number }>(
    `SELECT user_a_id, user_b_id, start_at, duration_min FROM meetings
      WHERE status = 'scheduled'
        AND (user_a_id = ANY($1::uuid[]) OR user_b_id = ANY($1::uuid[]))
        AND conversation_id <> $2
        AND start_at + duration_min * INTERVAL '1 minute' > $3
        AND start_at < $3 + ($4::int * INTERVAL '1 day')
      ORDER BY start_at
      LIMIT 500`,
    [userIds, conversationId, new Date(now), MEETING_DAYS_AHEAD + 1],
  );
  const out = new Map<string, Span[]>();
  for (const id of userIds) {
    out.set(id, meetingSpans(r.rows
      .filter((m) => m.user_a_id === id || m.user_b_id === id)
      .map((m) => ({ startAt: m.start_at, durationMin: m.duration_min }))));
  }
  return out;
}

/** What open times and other bookings add to one conversation's scheduler, for the viewer and the other person. */
export interface ScheduleExtras {
  /** The times each offers through open times, as slot keys. */
  mineOpen: string[];
  theirsOpen: string[];
  /** The open time behind them: how long a meeting may run, and whether a typed time falls inside it. */
  mineOpenSpans: OpenSpan[];
  theirsOpenSpans: OpenSpan[];
  myBusy: Span[];
  theirBusy: Span[];
  hasOpenTimes: boolean;
}

/**
 * `db` reads the bookings: a booking passes its own transaction, after it has locked both people (lockPeople), so a
 * meeting another conversation booked a moment ago is seen.
 */
export async function scheduleExtras(
  conversationId: string,
  me: string,
  partner: string,
  now = Date.now(),
  db: { query: typeof query } = { query },
): Promise<ScheduleExtras> {
  // One after the other: a booking passes its transaction's own client, which runs one statement at a time.
  const open = await openSpansOf([me, partner], now, db);
  const busy = await busyElsewhere([me, partner], conversationId, now, db);
  const myBusy = busy.get(me) ?? [];
  const theirBusy = busy.get(partner) ?? [];
  const mine = open.get(me)?.spans ?? [];
  const theirs = open.get(partner)?.spans ?? [];
  // Their open times I could not take either (I am booked then) are not offered to me.
  const eitherBusy = [...theirBusy, ...myBusy];
  return {
    hasOpenTimes: open.get(me)?.saved ?? false,
    mineOpen: spanSlots(mine, myBusy, now),
    theirsOpen: spanSlots(theirs, eitherBusy, now),
    mineOpenSpans: spansToAnswer(freeSpans(mine, myBusy), now),
    theirsOpenSpans: spansToAnswer(freeSpans(theirs, eitherBusy), now),
    myBusy,
    theirBusy,
  };
}

/**
 * Hold both people for the rest of the caller's transaction: two conversations booking the same person at once take
 * turns, so the second sees the first one's meeting. Always in the same order, so two bookings never wait on each other.
 */
export async function lockPeople(client: { query: typeof query }, userIds: string[]): Promise<void> {
  for (const id of [...new Set(userIds)].sort()) {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('rsn:meeting-person:' || $1))`, [id]);
  }
}

/** The member's own open-times form, on their other tabs and devices. Best-effort. */
async function emitOpenTimesChanged(userId: string): Promise<void> {
  try {
    const { io } = await import('../../index');
    const { emitEntities } = await import('../../realtime/emit');
    const { E } = await import('../../realtime/entities');
    await emitEntities(io, [userId], [E.userOpenTimes(userId)]);
  } catch (err) {
    logger.warn({ err, userId }, 'open times entity emit failed (non-fatal)');
  }
}

/**
 * These members' open times or bookings changed, so every conversation of theirs offers different times now. Each of
 * those conversations' schedulers is told (dm-conversation:<id>:schedule), to both its people, in one emit per person.
 * Called on a save of open times and on a booking, move or cancel, never on reminders or attendance. Best-effort.
 */
export async function emitScheduleChanged(userIds: string[]): Promise<void> {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (!ids.length) return;
  try {
    // Each member's most recent conversations, 300 at most per member, so a busy member cannot crowd out the other.
    const r = await query<{ id: string; user_a_id: string; user_b_id: string }>(
      `SELECT c.id, c.user_a_id, c.user_b_id
         FROM unnest($1::uuid[]) AS m(user_id)
         CROSS JOIN LATERAL (
           SELECT id, user_a_id, user_b_id FROM dm_conversations
            WHERE user_a_id = m.user_id OR user_b_id = m.user_id
            ORDER BY last_message_at DESC NULLS LAST
            LIMIT 300
         ) c`,
      [ids],
    );
    if (!r.rows.length) return;
    const { io } = await import('../../index');
    const { emitEntities } = await import('../../realtime/emit');
    const { E } = await import('../../realtime/entities');
    const tagsFor = new Map<string, Set<string>>();
    for (const c of r.rows) {
      for (const person of [c.user_a_id, c.user_b_id]) {
        tagsFor.set(person, (tagsFor.get(person) ?? new Set()).add(E.dmSchedule(c.id)));
      }
    }
    await Promise.all([...tagsFor].map(([person, tags]) => emitEntities(io, [person], [...tags])));
  } catch (err) {
    logger.warn({ err, userIds: ids }, 'schedule entity emit failed (non-fatal)');
  }
}
