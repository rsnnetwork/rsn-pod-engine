// ─── Whose screens a change to a person reaches (21 Dec 2026) ────────────────────────────────────────────────────
import { E } from '../../realtime/entities';
import { emitEntities, getRealtimeIo } from '../../realtime/emit';
import { fanoutAdminEntities, fanoutProfileChange, fanoutUserEntity } from '../../realtime/fanout';
import { query } from '../../db';
import logger from '../../config/logger';

/** Every admin's People workspace. */
export const tellStaff = (): Promise<void> => fanoutAdminEntities('people');

/** A member's details changed: their own screens, their pods, the admins' lists. */
export async function tellProfileChanged(userId: string): Promise<void> {
  await Promise.all([fanoutProfileChange(userId), fanoutAdminEntities('users', [E.adminPeople])]);
}

/** Members whose email one of these is: a prepared profile now waits for them, or no longer does. */
export async function tellOwnersOf(emails: Array<string | null | undefined>): Promise<void> {
  const list = [...new Set(emails.filter((e): e is string => !!e))];
  if (list.length === 0) return;
  try {
    const r = await query<{ id: string }>(`SELECT id FROM users WHERE lower(email) = ANY($1::text[])`, [list]);
    await Promise.all(r.rows.map((u) => fanoutUserEntity(u.id)));
  } catch (err) {
    logger.warn({ err }, 'prepared profile: the member it matches was not told (non-fatal)');
  }
}

/** The member's bell. In the app only: nothing here sends an email. Never throws: the change is already saved. */
export async function ringMember(userId: string, title: string, body: string): Promise<void> {
  const link = '/profile#from-the-team';
  try {
    const bell = await query<{ id: string; created_at: Date }>(
      `INSERT INTO notifications (user_id, type, title, body, link, created_at)
       VALUES ($1, 'profile_update', $2, $3, $4, NOW()) RETURNING id, created_at`,
      [userId, title, body, link]);
    const io = getRealtimeIo();
    if (!io || !bell.rows[0]) return;
    io.to(`user:${userId}`).emit('notification:new', {
      id: bell.rows[0].id, type: 'profile_update', title, body, link, isRead: false, createdAt: bell.rows[0].created_at,
    });
    await emitEntities(io, [userId], [E.userNotifications(userId)]);
  } catch (err) {
    logger.warn({ err, userId }, 'profile change: the member was not rung (non-fatal)');
  }
}
