// Who closed, suspended or banned an account (Shradha, 28 Dec 2026: "David and Malik show as removed and we don't know
// why"). audit_log has kept it since 23 Sep 2026; an account changed before that, or by a path that records nothing, has no entry.
import type { AccountStatusChange } from '@rsn/shared';
import { query } from '../../db';

/** The latest recorded change that left each account in the status it has now, by account id. Active accounts have none. */
export async function readStatusChanges(userIds: string[]): Promise<Map<string, AccountStatusChange>> {
  if (userIds.length === 0) return new Map();
  const found = await query<{ id: string; at: Date; by_self: boolean; by_name: string | null; reason: string | null }>(
    `SELECT DISTINCT ON (u.id) u.id, a.created_at AS at, (a.actor_id = u.id) AS by_self, actor.display_name AS by_name,
            CASE WHEN a.action = 'user.closed_self' THEN a.details->>'reason' END AS reason
       FROM users u
       JOIN audit_log a ON a.entity_type = 'user' AND a.entity_id = u.id
        AND ((a.action = 'user.status_changed' AND a.details->>'status' = u.status::text)
          OR (a.action IN ('user.closed_self', 'user.deleted') AND u.status = 'deactivated'))
       LEFT JOIN users actor ON actor.id = a.actor_id
      WHERE u.id = ANY($1::uuid[]) AND u.status <> 'active'
      ORDER BY u.id, a.created_at DESC`,
    [userIds],
  );
  return new Map(found.rows.map((r) => [r.id, { at: new Date(r.at).toISOString(), bySelf: r.by_self === true, byName: r.by_name, reason: r.reason }]));
}
