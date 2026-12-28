// The platform's first stats (Shradha's review of 28 Dec 2026, part 2): new users, logins, active users, registrations
// and attendance per event, and email clicks, for 7 days, 30 days or all time.
import { EMAIL_KINDS, type EmailKind, type PlatformStats, type PlatformStatsEvent, type StatsPeriod } from '@rsn/shared';
import { query } from '../../db';

const EVENTS_MAX = 60;
/** When a period starts; $1 is its days, NULL for all time. */
const SINCE = `COALESCE(NOW() - make_interval(days => $1::int), '-infinity'::timestamptz)`;
const day = (d: Date | null | undefined): string | null => (d ? new Date(d).toISOString() : null);

async function newUsers(days: number | null): Promise<PlatformStats['newUsers']> {
  // Event guests came in with an event's link and never signed up, so they are left out.
  const r = await query<{ now: number; before: number }>(
    `SELECT COUNT(*) FILTER (WHERE created_at >= ${SINCE})::int AS now,
            COUNT(*) FILTER (WHERE created_at < ${SINCE} AND created_at >= NOW() - make_interval(days => 2 * $1::int))::int AS before
       FROM users WHERE account_kind <> 'event_guest'`, [days]);
  return { count: r.rows[0].now, before: days === null ? null : r.rows[0].before };
}

async function logins(days: number | null): Promise<PlatformStats['logins']> {
  const r = await query<{ n: number; people: number; since: Date | null }>(
    `SELECT COUNT(*) FILTER (WHERE created_at >= ${SINCE})::int AS n,
            COUNT(DISTINCT user_id) FILTER (WHERE created_at >= ${SINCE})::int AS people,
            MIN(created_at) AS since
       FROM sign_ins`, [days]);
  return { count: r.rows[0].n, people: r.rows[0].people, since: day(r.rows[0].since) };
}

async function active(days: number | null): Promise<PlatformStats['active']> {
  const r = await query<{ people: number; message: number; pod: number; event: number; meeting: number }>(
    `WITH did AS (
       SELECT from_user_id AS user_id, 'message' AS what FROM direct_messages WHERE kind = 'user' AND created_at >= ${SINCE}
       UNION SELECT user_id, 'pod' FROM pod_members WHERE joined_at >= ${SINCE}
       UNION SELECT sp.user_id, 'event' FROM session_participants sp JOIN sessions s ON s.id = sp.session_id
              WHERE sp.created_at >= ${SINCE} AND sp.user_id <> s.host_user_id
       UNION SELECT p.user_id, 'meeting' FROM meetings m CROSS JOIN LATERAL (VALUES (m.user_a_id), (m.user_b_id)) p(user_id)
              WHERE m.joined_a_at IS NOT NULL AND m.joined_b_at IS NOT NULL AND GREATEST(m.joined_a_at, m.joined_b_at) >= ${SINCE})
     SELECT COUNT(DISTINCT user_id)::int AS people,
            COUNT(*) FILTER (WHERE what = 'message')::int AS message, COUNT(*) FILTER (WHERE what = 'pod')::int AS pod,
            COUNT(*) FILTER (WHERE what = 'event')::int AS event, COUNT(*) FILTER (WHERE what = 'meeting')::int AS meeting
       FROM did JOIN users u ON u.id = did.user_id`, [days]);
  const a = r.rows[0];
  return { people: a.people, sentMessage: a.message, joinedPod: a.pod, registeredForEvent: a.event, hadMeeting: a.meeting };
}

async function events(days: number | null): Promise<PlatformStatsEvent[]> {
  const r = await query<{ id: string; title: string; scheduled_at: Date; timezone: string | null; registered: number; attended: number; upcoming: boolean }>(
    `SELECT s.id, s.title, s.scheduled_at, s.timezone, s.status = 'scheduled' AND s.scheduled_at > NOW() AS upcoming,
            COUNT(sp.id) FILTER (WHERE sp.joined_at IS NOT NULL OR sp.status NOT IN ('left', 'removed'))::int AS registered,
            COUNT(sp.id) FILTER (WHERE sp.joined_at IS NOT NULL)::int AS attended
       FROM sessions s
       LEFT JOIN session_participants sp ON sp.session_id = s.id AND sp.user_id <> s.host_user_id
      WHERE s.status <> 'cancelled' AND s.scheduled_at >= ${SINCE}
        -- A monthly event makes its dates ahead: of those to come, the next month's and any somebody is in.
        AND (s.scheduled_at < NOW() + INTERVAL '31 days'
             OR EXISTS (SELECT 1 FROM session_participants x WHERE x.session_id = s.id AND x.user_id <> s.host_user_id))
      GROUP BY s.id ORDER BY s.scheduled_at DESC LIMIT ${EVENTS_MAX}`, [days]);
  return r.rows.map((e) => ({
    id: e.id, title: e.title, scheduledAt: new Date(e.scheduled_at).toISOString(), timezone: e.timezone,
    registered: e.registered, attended: e.attended, upcoming: e.upcoming,
  }));
}

async function emails(days: number | null): Promise<PlatformStats['emails']> {
  const r = await query<{ kind: string; sent: number; clicked: number; since: Date }>(
    `SELECT kind, COUNT(*) FILTER (WHERE created_at >= ${SINCE})::int AS sent,
            COUNT(clicked_at) FILTER (WHERE created_at >= ${SINCE})::int AS clicked, MIN(created_at) AS since
       FROM email_sends GROUP BY kind`, [days]);
  const known = r.rows.filter((k): k is typeof k & { kind: EmailKind } => (EMAIL_KINDS as readonly string[]).includes(k.kind) && k.sent > 0);
  const first = r.rows.map((k) => new Date(k.since).getTime());
  return {
    since: first.length ? new Date(Math.min(...first)).toISOString() : null,
    kinds: known.map(({ kind, sent, clicked }) => ({ kind, sent, clicked })).sort((a, b) => b.sent - a.sent),
  };
}

export async function readPlatformStats(period: StatsPeriod): Promise<PlatformStats> {
  const days = period === 'all' ? null : Number(period);
  const [n, l, a, e, m] = await Promise.all([newUsers(days), logins(days), active(days), events(days), emails(days)]);
  return { period, newUsers: n, logins: l, active: a, events: e, emails: m };
}
