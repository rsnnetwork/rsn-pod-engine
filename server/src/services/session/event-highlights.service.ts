// The events the platform puts in front of every member (Shradha, 22 Dec 2026: "pin or make these events highlights"):
// the next day of the monthly events that tell every member, with whether the reader has a place in each.
import { monthlyRuleLabel, type HighlightedEvent } from '@rsn/shared';
import { query } from '../../db';
import { publicEventsSql } from './event-access';

export async function readHighlights(userId: string): Promise<HighlightedEvent[]> {
  const found = await query<{ id: string; title: string; scheduled_at: Date; timezone: string; week: number; weekday: number; going: boolean }>(
    `WITH ahead AS (
       SELECT s.id, s.title, s.scheduled_at, s.timezone, s.series_day, s.host_user_id, es.week, es.weekday
         FROM sessions s JOIN event_series es ON es.id = s.series_id
        WHERE es.tell_everyone AND s.status = 'scheduled' AND s.scheduled_at > NOW() AND ${publicEventsSql('s')})
     SELECT a.id, a.title, a.scheduled_at, a.timezone, a.week, a.weekday,
            (a.host_user_id = $1 OR EXISTS (SELECT 1 FROM session_participants sp
              WHERE sp.session_id = a.id AND sp.user_id = $1 AND sp.status NOT IN ('removed', 'left', 'no_show'))) AS going
       FROM ahead a WHERE a.series_day = (SELECT MIN(series_day) FROM ahead)
      ORDER BY a.scheduled_at, a.id LIMIT 6`,
    [userId],
  );
  return found.rows.map((r) => ({
    id: r.id, title: r.title, scheduledAt: new Date(r.scheduled_at).toISOString(), timezone: r.timezone,
    repeats: monthlyRuleLabel({ week: r.week, weekday: r.weekday }), going: r.going,
  }));
}
