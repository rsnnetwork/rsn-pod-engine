// ─── An event guest becomes a member themselves (Stefan's brief, 20 Dec 2026: no staff approval) ───────────────────
//
// With open sign-up on, a guest whose address is already verified needs nobody's decision. Only an active guest
// changes: a member, a suspended or a banned account is left exactly as it is. Onboarding is still ahead of them, so
// they are in no list until they finish it, the same as after an approval (account-access.ts promoteEventGuest).

import config from '../../config';
import logger from '../../config/logger';
import { query } from '../../db';
import { forgetAccountGate } from '../../middleware/auth';
import { recordAudit } from '../../middleware/audit';
import { fanoutAdminEntities, fanoutUserEntity } from '../../realtime/fanout';

/** True when this call made them a member; false when there was nothing to change. */
export async function becomeMember(userId: string, via: 'front_page' | 'guest_home'): Promise<boolean> {
  if (!config.openSignup) return false;
  const r = await query(
    `UPDATE users SET account_kind = 'member', profile_visible = TRUE, updated_at = NOW()
      WHERE id = $1 AND account_kind = 'event_guest' AND status = 'active'`,
    [userId],
  );
  if (!r.rowCount) return false;
  forgetAccountGate(userId);
  fanoutUserEntity(userId).catch(() => {});
  fanoutAdminEntities('users').catch(() => {});
  recordAudit({ actorId: userId, action: 'user.guest_became_member', entityType: 'user', entityId: userId, details: { via } }).catch(() => {});
  logger.info({ userId, via }, 'Event guest became a member');
  return true;
}
