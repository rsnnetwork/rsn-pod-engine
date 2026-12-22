// ─── Monthly events: the next dates, and one bell to every member (22 Dec 2026) ──────────────────────────────────────
//
// Every ten minutes: make the dates due (event-series.service.ts), then ring members about each day that holds a "tell
// every member" event, twice (Shradha, 22 Dec 2026): two weeks before ('early') and a week before ('week'). A new
// series' first day is told as soon as it is scheduled, up to three weeks before. One bell per member per day and kind,
// however many events the day holds: the claim (event_series_notices, unique on member, day and kind) and the bell are
// one statement, so nobody is rung twice and a member who joins meanwhile is rung by the next run. The window is the
// day's, never one event's own hour, so all of a day's events are in its bell. "Opt out of public event invites" in
// Settings is honoured. No email.

import { formatEventTime, sharedTitle } from '@rsn/shared';
import logger from '../../config/logger';
import { query } from '../../db';
import { emitEntities, getRealtimeIo } from '../../realtime/emit';
import { E } from '../../realtime/entities';
import { activeMemberSql } from '../users/active-member';
import { publicEventsSql } from './event-access';
import { addDueDates } from './event-series.service';

export const EVENT_SERIES_INTERVAL_MS = 10 * 60 * 1000;
/** Members hear about a day this many days before it, from NOTICE_HOUR (UTC) on. */
export const EARLY_DAYS = 14;
export const WEEK_DAYS = 7;
const NOTICE_HOUR = 9;
/** A new series' first day is told at once when it is this near. */
const FIRST_DAY_WITHIN = 21;
/** An event this new waits, so that a day's events made one after another are told in one bell. */
const SETTLE_MINUTES = 30;

export interface DayEvent { id: string; title: string; scheduled_at: Date; timezone: string; day: string; kind: 'early' | 'week' }

/** The day's one bell: its title, its line and where it leads. */
export function dayNotice(events: DayEvent[]): { title: string; body: string; link: string } {
  const [first] = events;
  const when = formatEventTime(first.scheduled_at, first.timezone, 'long', { withZone: false }).split(',')[0];
  if (events.length === 1) {
    return { title: `${first.title} on ${when}`, body: `At ${formatEventTime(first.scheduled_at, first.timezone, 'clock')}. Open to every member.`, link: `/sessions/${first.id}` };
  }
  const clocks = events.map((e) => formatEventTime(e.scheduled_at, e.timezone, 'clock'));
  const shared = sharedTitle(events.map((e) => e.title));
  if (shared) {
    const each = clocks.map((clock, i) => `${shared.parts[i]} at ${clock}`);
    return {
      title: `${shared.name} on ${when}`,
      body: `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}. Join the one that suits you.`,
      link: '/sessions',
    };
  }
  const names = new Set(events.map((e) => e.title));
  return {
    title: names.size === 1 ? `${first.title} on ${when}` : `${events.length} events on ${when}`,
    body: `At ${clocks.slice(0, -1).join(', ')} and ${clocks[clocks.length - 1]}. Join the one that suits you.`,
    link: '/sessions',
  };
}

export async function ringSeriesDays(): Promise<number> {
  const found = await query<DayEvent>(
    `SELECT s.id, s.title, s.scheduled_at, s.timezone, s.series_day::text AS day,
            CASE WHEN w.now >= s.series_day - $2::int + w.hour THEN 'week' ELSE 'early' END AS kind
       FROM (SELECT NOW() AT TIME ZONE 'UTC' AS now, make_interval(hours => $5::int) AS hour) w,
             sessions s JOIN event_series es ON es.id = s.series_id
      WHERE es.tell_everyone AND s.status = 'scheduled' AND ${publicEventsSql('s')}
        AND s.scheduled_at > NOW() + INTERVAL '1 hour' AND s.created_at < NOW() - make_interval(mins => $4::int)
        AND (w.now >= s.series_day - $1::int + w.hour
             OR (w.now >= s.series_day - $3::int
                 AND NOT EXISTS (SELECT 1 FROM sessions before WHERE before.series_id = s.series_id AND before.series_day < s.series_day)))
      ORDER BY s.scheduled_at, s.id LIMIT 100`,
    [EARLY_DAYS, WEEK_DAYS, FIRST_DAY_WITHIN, SETTLE_MINUTES, NOTICE_HOUR],
  );
  const days = new Map<string, DayEvent[]>();
  for (const event of found.rows) days.set(event.day, [...(days.get(event.day) ?? []), event]);
  let rung = 0;
  for (const [day, events] of days) rung += await ringDay(day, events[0].kind, dayNotice(events));
  return rung;
}

async function ringDay(day: string, kind: DayEvent['kind'], notice: ReturnType<typeof dayNotice>): Promise<number> {
  const { title, body, link } = notice;
  const rung = await query<{ id: string; user_id: string; created_at: Date }>(
    `WITH told AS (
       INSERT INTO event_series_notices (user_id, day, kind)
       SELECT u.id, $1::date, $5 FROM users u
        WHERE ${activeMemberSql('u')} AND u.account_kind = 'member' AND u.onboarding_completed AND NOT u.invite_opt_out_public_events
       ON CONFLICT (user_id, day, kind) DO NOTHING RETURNING user_id)
     INSERT INTO notifications (user_id, type, title, body, link)
     SELECT told.user_id, 'event_invite', $2, $3, $4 FROM told
     RETURNING id, user_id, created_at`,
    [day, title, body, link, kind],
  );
  const io = getRealtimeIo();
  if (io) {
    for (const row of rung.rows) {
      io.to(`user:${row.user_id}`).emit('notification:new', { id: row.id, type: 'event_invite', title, body, link, isRead: false, createdAt: row.created_at });
      emitEntities(io, [row.user_id], [E.userNotifications(row.user_id)]).catch(() => {});
    }
  }
  if (rung.rows.length > 0) logger.info({ day, kind, members: rung.rows.length }, 'Monthly events: members told');
  return rung.rows.length;
}

export async function processEventSeries(): Promise<void> {
  await addDueDates();
  await ringSeriesDays();
}
