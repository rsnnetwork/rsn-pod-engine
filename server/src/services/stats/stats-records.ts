// The two things the platform's stats need recorded as they happen: a sign-in, and an email with the first opening of a
// link in it (migration 178). Recording never stops the sign-in or the email it is about.
import { v4 as uuid } from 'uuid';
import type { EmailKind, SignupSource } from '@rsn/shared';
import config from '../../config';
import logger from '../../config/logger';
import { query } from '../../db';
import { fanoutAdminEntities } from '../../realtime/fanout';

/** A sign-in link opened twice within its grace (a mail scanner, then the person) is one sign-in. */
const SAME_SIGN_IN = '2 minutes';

export async function recordSignIn(userId: string): Promise<void> {
  try {
    await query(
      `INSERT INTO sign_ins (user_id)
       SELECT $1::uuid WHERE NOT EXISTS (SELECT 1 FROM sign_ins WHERE user_id = $1::uuid AND created_at > NOW() - INTERVAL '${SAME_SIGN_IN}')`,
      [userId],
    );
    void fanoutAdminEntities('analytics');
  } catch (err) {
    logger.warn({ err, userId }, 'stats: a sign-in was not recorded');
  }
}

/** Where a new member came from, for an account made in the last day that has no answer yet; anything else is left. */
export async function recordSignupSource(userId: string, source: SignupSource): Promise<void> {
  const done = await query(
    `UPDATE users SET signup_source = $2 WHERE id = $1 AND signup_source IS NULL AND created_at > NOW() - INTERVAL '1 day'`, [userId, source]);
  if (done.rowCount) void fanoutAdminEntities('analytics');
}

/** Someone stopped an email from the link in it. A second press the same day is the same one. Never in the way of it. */
export async function recordUnsubscribe(userId: string, kind: 'weekly' | 'suggestions'): Promise<void> {
  try {
    await query(
      `INSERT INTO email_unsubscribes (user_id, kind) SELECT $1, $2
        WHERE NOT EXISTS (SELECT 1 FROM email_unsubscribes WHERE user_id = $1 AND kind = $2 AND created_at > NOW() - INTERVAL '1 day')`, [userId, kind]);
    void fanoutAdminEntities('analytics');
  } catch (err) {
    logger.warn({ err, userId }, 'unsubscribe not counted (non-fatal)');
  }
}

/** The name of the mark an email's links carry; the client takes it out of the address (features/stats/email-click.ts). */
export const EMAIL_MARK = 'em';

/** An email's HTML with its own mark on every link to the app, and the mark. Links elsewhere are left as they are. */
export function markLinks(html: string): { html: string; id: string } {
  const id = uuid();
  const app = config.clientUrl.replace(/\/+$/, '');
  const marked = html.split('href="').map((part, i) => {
    if (i === 0) return part;
    const end = part.indexOf('"');
    if (end === -1) return part;
    const url = part.slice(0, end);
    const rest = url.slice(app.length);
    if (!url.startsWith(app) || (rest && !/^[/?#]/.test(rest))) return part;
    const hashAt = url.indexOf('#');
    const [address, hash] = hashAt === -1 ? [url, ''] : [url.slice(0, hashAt), url.slice(hashAt)];
    return `${address}${address.includes('?') ? '&amp;' : '?'}${EMAIL_MARK}=${id}${hash}${part.slice(end)}`;
  }).join('href="');
  return { html: marked, id };
}

export async function recordEmailSent(id: string, kind: EmailKind): Promise<void> {
  try {
    await query('INSERT INTO email_sends (id, kind) VALUES ($1, $2)', [id, kind]);
  } catch (err) {
    logger.warn({ err, kind }, 'stats: a sent email was not recorded');
  }
}

/** The first opening of a link in that email; later ones, and marks we never sent, change nothing. */
export async function recordEmailClick(id: string): Promise<void> {
  const done = await query('UPDATE email_sends SET clicked_at = NOW() WHERE id = $1 AND clicked_at IS NULL', [id]);
  if (done.rowCount) void fanoutAdminEntities('analytics');
}
