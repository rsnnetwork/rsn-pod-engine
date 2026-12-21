// ─── Who changed what about a person, from where and why (21 Dec 2026) ───────────────────────────────────────────
//
// Append only: rows are written here and never updated or deleted by any code (migration 175's trigger refuses an
// update). Read on staff routes only.

import type { PoolClient } from 'pg';
import type { PersonHistoryEntry } from '@rsn/shared';
import { query } from '../../db';

export interface HistoryInput {
  userId?: string | null;
  preparedProfileId?: string | null;
  actorId: string;
  actorKind: 'staff' | 'member';
  action: string;
  field?: string | null;
  previousValue?: string | null;
  newValue?: string | null;
  source?: string | null;
  reason?: string | null;
}

/** Written inside the change's own transaction, so a change and its record land together or not at all. */
export async function writeHistory(client: PoolClient, entries: HistoryInput[]): Promise<void> {
  for (const e of entries) {
    await client.query(
      `INSERT INTO person_history (user_id, prepared_profile_id, actor_id, actor_kind, action, field, previous_value, new_value, source, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [e.userId ?? null, e.preparedProfileId ?? null, e.actorId, e.actorKind, e.action, e.field ?? null,
        e.previousValue ?? null, e.newValue ?? null, e.source ?? null, e.reason ?? null],
    );
  }
}

const HISTORY_MAX = 200;

/** A person's history, newest first: a member's own rows and those of the prepared profiles given with them. */
export async function readHistory(who: { userId?: string; preparedIds?: string[] }): Promise<PersonHistoryEntry[]> {
  const r = await query<Omit<PersonHistoryEntry, 'createdAt'> & { createdAt: Date }>(
    `SELECT h.id, h.action, h.field, h.previous_value AS "previousValue", h.new_value AS "newValue", h.source, h.reason,
            a.display_name AS "actorName", h.actor_kind AS "actorKind", h.created_at AS "createdAt"
       FROM person_history h LEFT JOIN users a ON a.id = h.actor_id
      WHERE h.user_id = $1 OR h.prepared_profile_id = ANY($2::uuid[])
      ORDER BY h.created_at DESC LIMIT ${HISTORY_MAX}`,
    [who.userId ?? null, who.preparedIds ?? []],
  );
  return r.rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}
