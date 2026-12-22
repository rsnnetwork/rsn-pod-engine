// ─── Events that repeat every month (Shradha, 22 Dec 2026: "recurring every first thursday") ─────────────────────────
//
// An admin schedules an event and lets it repeat: the series keeps the form's own body, and each date is an ordinary
// event made from it by createSession, so it has its own page, link, registrations and reminders. The time is kept on
// the event's own clock, so 13:00 stays 13:00 when the clocks change. Dates are made DAYS_READY ahead, and
// event-series.worker.ts adds the next ones. Editing or cancelling a date changes that date only.

import {
  ErrorCodes, UserRole, hasRoleAtLeast, monthlyRuleLabel, monthlyRuleOf, nextMonthlyDay, utcToZonedWallTime, zonedWallTimeToUtc,
  type CreateSessionInput, type EventRepeat, type Session,
} from '@rsn/shared';
import logger from '../../config/logger';
import { query } from '../../db';
import { AppError, ForbiddenError, NotFoundError } from '../../middleware/errors';
import { emitEntities, getRealtimeIo } from '../../realtime/emit';
import { E } from '../../realtime/entities';
import { fanoutSessionEntities, fanoutSessionListEntities } from '../../realtime/fanout';
import { createSession } from './session.service';

/** Dates are made this far ahead: always the next two, usually the next three. */
export const DAYS_READY = 75;

export const REPEAT_REFUSALS = {
  admins: 'Only admins can make an event repeat every month.',
  date: 'Choose a date and time for an event that repeats.',
  circle: 'An event for a circle cannot repeat every month yet.',
  draft: 'A draft cannot repeat. Schedule the event, or turn repeating off.',
  everyone: 'To tell every member, let anyone join: choose Public or Public with approval.',
} as const;

const isAdmin = (role?: UserRole): boolean => !!role && hasRoleAtLeast(role, UserRole.ADMIN);
const refuse = (sentence: string) => new AppError(400, ErrorCodes.VALIDATION_ERROR, sentence);

interface SeriesRow {
  id: string;
  host_user_id: string;
  host_role: UserRole;
  input: CreateSessionInput;
  week: number;
  weekday: number;
  local_time: string;
  timezone: string;
  last_day: string;
}

/** Creates the first event and its series, then the dates after it. */
export async function createRepeatingEvent(
  userId: string, body: Omit<CreateSessionInput, 'scheduledAt'> & { scheduledAt: string | null }, role: UserRole | undefined, tellEveryone: boolean,
): Promise<Session> {
  if (!isAdmin(role)) throw new ForbiddenError(REPEAT_REFUSALS.admins);
  if (!body.scheduledAt) throw refuse(REPEAT_REFUSALS.date);
  const input: CreateSessionInput = { ...body, scheduledAt: body.scheduledAt };
  if (input.circleId) throw refuse(REPEAT_REFUSALS.circle);
  if (input.publication === 'draft') throw refuse(REPEAT_REFUSALS.draft);
  if (tellEveryone && input.visibility !== 'public' && input.visibility !== 'public_with_approval') throw refuse(REPEAT_REFUSALS.everyone);

  const timezone = input.timezone ?? 'UTC';
  const wall = utcToZonedWallTime(input.scheduledAt, timezone);
  const day = wall.slice(0, 10);
  const rule = monthlyRuleOf(day);
  if (!rule) throw refuse(REPEAT_REFUSALS.date);

  // registrationOpensAt is one date's own instant; the later dates open as soon as they are made.
  const { scheduledAt: _date, registrationOpensAt: _opens, ...kept } = input;
  const made = await query<{ id: string }>(
    `INSERT INTO event_series (host_user_id, pod_id, input, week, weekday, local_time, timezone, tell_everyone, last_day)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [userId, input.podId, JSON.stringify({ ...kept, timezone }), rule.week, rule.weekday, wall.slice(11, 16), timezone, tellEveryone, day],
  );
  const seriesId = made.rows[0].id;
  let first: Session;
  try {
    first = await createSession(userId, { ...input, timezone }, role, { seriesId, day });
  } catch (err) {
    // The event was refused: the series just written for it goes too.
    await query(`DELETE FROM event_series WHERE id = $1`, [seriesId]);
    throw err;
  }
  try {
    await addDueDates(seriesId);
  } catch (err) {
    logger.warn({ err, seriesId }, 'Monthly event: the later dates are not made yet; the worker makes them');
  }
  return first;
}

/** Makes every date due (up to DAYS_READY ahead), of one series or of all. Returns how many events it made. */
export async function addDueDates(only?: string): Promise<number> {
  const due = await query<SeriesRow>(
    `SELECT es.id, es.host_user_id, u.role::text AS host_role, es.input, es.week, es.weekday, es.local_time, es.timezone, es.last_day::text AS last_day
       FROM event_series es JOIN users u ON u.id = es.host_user_id AND u.status = 'active'
       JOIN pods p ON p.id = es.pod_id AND p.status = 'active'
      WHERE es.ended_at IS NULL AND es.last_day < CURRENT_DATE + $1::int AND ($2::uuid IS NULL OR es.id = $2)
      ORDER BY es.last_day LIMIT 50`,
    [DAYS_READY, only ?? null],
  );
  let made = 0;
  for (const series of due.rows) {
    try {
      made += await addDatesOf(series);
    } catch (err) {
      logger.error({ err, seriesId: series.id }, 'Monthly event: the next date could not be made');
    }
  }
  return made;
}

async function addDatesOf(series: SeriesRow): Promise<number> {
  const until = new Date(Date.now() + DAYS_READY * 86_400_000).toISOString().slice(0, 10);
  let made = 0;
  for (let day = nextMonthlyDay(series, series.last_day); day <= until; day = nextMonthlyDay(series, day)) {
    const scheduledAt = zonedWallTimeToUtc(`${day}T${series.local_time}`, series.timezone);
    // A month missed while the server or the host was away is passed over, never made in the past.
    if (scheduledAt && Date.parse(scheduledAt) > Date.now() && await makeDate(series, day, scheduledAt)) made += 1;
    await query(`UPDATE event_series SET last_day = GREATEST(last_day, $2::date) WHERE id = $1`, [series.id, day]);
  }
  return made;
}

/** One date's event; false when another instance made it first (the unique series day). */
async function makeDate(series: SeriesRow, day: string, scheduledAt: string): Promise<boolean> {
  try {
    const event = await createSession(series.host_user_id, { ...series.input, scheduledAt }, series.host_role, { seriesId: series.id, day });
    fanoutSessionEntities(event.podId ?? null, event.id).catch(() => {});
    fanoutSessionListEntities(event.podId ?? null, event.id).catch(() => {});
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return false;
    throw err;
  }
}

/** What an admin reads on the event's page; null for an event that does not repeat. */
export async function readRepeat(sessionId: string, role?: UserRole): Promise<EventRepeat | null> {
  if (!isAdmin(role)) throw new ForbiddenError(REPEAT_REFUSALS.admins);
  const found = await query<{ week: number | null; weekday: number; tell_everyone: boolean; ended_at: Date | null }>(
    `SELECT es.week, es.weekday, es.tell_everyone, es.ended_at
       FROM sessions s LEFT JOIN event_series es ON es.id = s.series_id WHERE s.id = $1`,
    [sessionId],
  );
  const row = found.rows[0];
  if (!row) throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
  if (row.week === null) return null;
  return { label: monthlyRuleLabel({ week: row.week, weekday: row.weekday }), tellEveryone: row.tell_everyone, active: row.ended_at === null };
}

/** No new dates from now on. The dates already on the calendar stay: people may hold places in them. */
export async function stopRepeat(sessionId: string, role?: UserRole): Promise<EventRepeat | null> {
  if (!isAdmin(role)) throw new ForbiddenError(REPEAT_REFUSALS.admins);
  const stopped = await query<{ id: string }>(
    `UPDATE event_series SET ended_at = NOW() WHERE ended_at IS NULL AND id = (SELECT series_id FROM sessions WHERE id = $1) RETURNING id`,
    [sessionId],
  );
  if (stopped.rows[0]) await tellAdmins(stopped.rows[0].id);
  return readRepeat(sessionId, role);
}

/** Every admin with one of the series' events open reads its repeating again. */
async function tellAdmins(seriesId: string): Promise<void> {
  const io = getRealtimeIo();
  if (!io) return;
  const [events, admins] = await Promise.all([
    query<{ id: string }>(`SELECT id FROM sessions WHERE series_id = $1`, [seriesId]),
    query<{ id: string }>(`SELECT id FROM users WHERE role IN ('admin', 'super_admin')`),
  ]);
  await emitEntities(io, admins.rows.map((r) => r.id), events.rows.map((r) => E.session(r.id)));
}
