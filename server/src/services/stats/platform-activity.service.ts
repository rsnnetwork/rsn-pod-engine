// The last set of the platform's stats (Shradha's review of 28 Dec 2026, part 2): who has gone quiet or left, who comes
// back to events, messages answered, new pods and circles, quiet pods, invites and unsubscribes.
import type { PlatformActivity } from '@rsn/shared';
import { query } from '../../db';
import { SINCE } from './stats-period';

const NAMES_MAX = 200;
const INACTIVE_DAYS = 30;
const QUIET_POD_DAYS = 14;
const iso = (d: Date | null): string | null => (d ? new Date(d).toISOString() : null);

async function inactive(): Promise<PlatformActivity['inactive']> {
  const r = await query<{ id: string; name: string; last: Date | null; total: number }>(
    `SELECT id, display_name AS name, last_active_at AS last, COUNT(*) OVER ()::int AS total
       FROM users
      WHERE status = 'active' AND account_kind <> 'event_guest'
        AND COALESCE(last_active_at, created_at) < NOW() - make_interval(days => $1::int)
      ORDER BY COALESCE(last_active_at, created_at) DESC LIMIT ${NAMES_MAX}`, [INACTIVE_DAYS]);
  return { count: r.rows[0]?.total ?? 0, people: r.rows.map((p) => ({ id: p.id, name: p.name, lastActiveAt: iso(p.last) })) };
}

async function left(days: number | null): Promise<PlatformActivity['left']> {
  // The latest record that put the account where it is now; the audit log has kept these since 23 Sep 2026.
  const r = await query<{ id: string; name: string; at: Date; how: 'closed' | 'removed' | 'suspended'; by_name: string | null; reason: string | null; total: number }>(
    `WITH gone AS (
       SELECT DISTINCT ON (u.id) u.id, u.display_name AS name, a.created_at AS at,
              CASE WHEN a.actor_id = u.id THEN 'closed' WHEN u.status = 'deactivated' THEN 'removed' ELSE 'suspended' END AS how,
              CASE WHEN a.actor_id = u.id THEN NULL ELSE actor.display_name END AS by_name,
              CASE WHEN a.action = 'user.closed_self' THEN a.details->>'reason' END AS reason
         FROM users u
         JOIN audit_log a ON a.entity_type = 'user' AND a.entity_id = u.id
          AND ((a.action = 'user.status_changed' AND a.details->>'status' = u.status::text)
            OR (a.action IN ('user.closed_self', 'user.deleted') AND u.status = 'deactivated'))
         LEFT JOIN users actor ON actor.id = a.actor_id
        WHERE u.status <> 'active' AND u.account_kind <> 'event_guest'
        ORDER BY u.id, a.created_at DESC)
     SELECT *, COUNT(*) OVER ()::int AS total FROM gone WHERE at >= ${SINCE} ORDER BY at DESC LIMIT ${NAMES_MAX}`, [days]);
  return {
    count: r.rows[0]?.total ?? 0,
    people: r.rows.map((p) => ({ id: p.id, name: p.name, at: new Date(p.at).toISOString(), how: p.how, byName: p.by_name, reason: p.reason })),
  };
}

async function attendees(days: number | null): Promise<PlatformActivity['attendees']> {
  // Returning: they had been to another event before one they came to in the period.
  const r = await query<PlatformActivity['attendees']>(
    `WITH came AS (
       SELECT sp.user_id, sp.joined_at, ROW_NUMBER() OVER (PARTITION BY sp.user_id ORDER BY sp.joined_at) AS nth
         FROM session_participants sp JOIN sessions s ON s.id = sp.session_id
        WHERE sp.joined_at IS NOT NULL AND sp.user_id <> s.host_user_id),
     per AS (SELECT user_id, MAX(nth) AS last_nth FROM came WHERE joined_at >= ${SINCE} GROUP BY user_id)
     SELECT COUNT(*) FILTER (WHERE last_nth = 1)::int AS "firstTime", COUNT(*) FILTER (WHERE last_nth > 1)::int AS returning FROM per`, [days]);
  return r.rows[0];
}

async function messages(days: number | null): Promise<PlatformActivity['messages']> {
  // A conversation is started by its first message, and answered once the other person has written.
  const r = await query<PlatformActivity['messages']>(
    `WITH firsts AS (
       SELECT DISTINCT ON (conversation_id) conversation_id, from_user_id, created_at
         FROM direct_messages WHERE kind = 'user' AND conversation_id IS NOT NULL
        ORDER BY conversation_id, created_at)
     SELECT (SELECT COUNT(*) FROM direct_messages WHERE kind = 'user' AND created_at >= ${SINCE})::int AS sent,
            COUNT(*)::int AS started,
            COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM direct_messages r WHERE r.conversation_id = f.conversation_id
                                              AND r.kind = 'user' AND r.from_user_id <> f.from_user_id))::int AS answered
       FROM firsts f WHERE f.created_at >= ${SINCE}`, [days]);
  return r.rows[0];
}

async function made(days: number | null): Promise<PlatformActivity['made']> {
  const r = await query<PlatformActivity['made']>(
    `SELECT (SELECT COUNT(*) FROM pods WHERE created_at >= ${SINCE})::int AS pods,
            (SELECT COUNT(*) FROM circles WHERE created_at >= ${SINCE})::int AS circles`, [days]);
  return r.rows[0];
}

async function quietPods(): Promise<PlatformActivity['quietPods']> {
  // Anything counts: someone joining, a message, a post, an event set up or held.
  const r = await query<{ id: string; name: string; last: Date }>(
    `SELECT * FROM (
       SELECT p.id, p.name, GREATEST(p.created_at,
                (SELECT MAX(joined_at) FROM pod_members WHERE pod_id = p.id),
                (SELECT MAX(m.created_at) FROM dm_groups g JOIN direct_messages m ON m.group_id = g.id WHERE g.pod_id = p.id AND m.kind = 'user'),
                (SELECT MAX(created_at) FROM pod_posts WHERE pod_id = p.id),
                (SELECT MAX(GREATEST(created_at, CASE WHEN scheduled_at <= NOW() AND status <> 'cancelled' THEN scheduled_at END))
                   FROM sessions WHERE pod_id = p.id)) AS last
         FROM pods p WHERE p.status = 'active') q
      WHERE last < NOW() - make_interval(days => $1::int) ORDER BY last LIMIT ${NAMES_MAX}`, [QUIET_POD_DAYS]);
  return r.rows.map((p) => ({ id: p.id, name: p.name, lastActivityAt: new Date(p.last).toISOString() }));
}

async function invites(days: number | null): Promise<PlatformActivity['invites']> {
  const r = await query<PlatformActivity['invites']>(
    `SELECT COUNT(*)::int AS sent, COUNT(*) FILTER (WHERE accepted_at IS NOT NULL OR use_count > 0)::int AS joined
       FROM invites WHERE created_at >= ${SINCE}`, [days]);
  return r.rows[0];
}

async function unsubscribes(days: number | null): Promise<PlatformActivity['unsubscribes']> {
  const r = await query<PlatformActivity['unsubscribes']>(
    `SELECT COUNT(*) FILTER (WHERE kind = 'weekly')::int AS weekly, COUNT(*) FILTER (WHERE kind = 'suggestions')::int AS suggestions
       FROM email_unsubscribes WHERE created_at >= ${SINCE}`, [days]);
  return r.rows[0];
}

export async function readPlatformActivity(days: number | null): Promise<PlatformActivity> {
  const [i, l, a, m, n, q, v, u] = await Promise.all([
    inactive(), left(days), attendees(days), messages(days), made(days), quietPods(), invites(days), unsubscribes(days)]);
  return { inactive: i, left: l, attendees: a, messages: m, made: n, quietPods: q, invites: v, unsubscribes: u };
}
