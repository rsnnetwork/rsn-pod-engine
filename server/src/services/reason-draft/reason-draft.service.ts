// ─── The answer typed before signing in (migration 174; Stefan's brief, 20 Dec 2026, page 3) ────────────────────────
//
// A draft arrives one of two ways: with the sign-in email it was sent with (saveForLink, then redeemForLink when that
// link or code signs someone in, on any device), or from the tab that signed in with Google (giveDraft). Then:
//   someone who has not finished onboarding, and has not said who they want to meet: it becomes that answer, so the
//     question they already answered is not asked again (outcome 'onboarding');
//   anyone else: nothing about them changes. It waits as an offer they keep, as one more search, or discard.
// Redeeming never fails a sign-in: the words are worth less than getting in, and the tab still has them.

import type { PoolClient } from 'pg';
import { ErrorCodes, type ReasonDraft } from '@rsn/shared';
import logger from '../../config/logger';
import { query, transaction } from '../../db';
import { ConflictError } from '../../middleware/errors';
import { E } from '../../realtime/entities';
import { fanoutUserEntity } from '../../realtime/fanout';
import { createAgent, type MatchingAgent } from '../matching/agent.repo';
import { expandWantTags } from '../matching/want-synonyms';
import { saveDraft } from '../onboarding/answers-v2.repo';
import { becomeMember } from '../identity/membership.service';

/** As long as the sign-in link it travels with. */
const LINK_DRAFT_MINUTES = 60;
/** One already given to a signed-in person waits this long for them to decide. */
const OFFER_DAYS = 30;
const LABEL_MAX = 80;
const GONE = 'That answer is no longer waiting. Refresh to see where things are.';

interface DraftRow { id: string; text: string; created_at: Date | string }
const view = (row: DraftRow): ReasonDraft => ({ id: row.id, text: row.text, createdAt: new Date(row.created_at).toISOString() });

/** Keep the words beside the sign-in link they were sent with. Never throws. */
export async function saveForLink(linkTokenHash: string, text: string): Promise<void> {
  try {
    await query(
      `INSERT INTO reason_drafts (link_token_hash, text, expires_at)
       VALUES ($1, $2, NOW() + make_interval(mins => $3::int)) ON CONFLICT (link_token_hash) DO NOTHING`,
      [linkTokenHash, text, LINK_DRAFT_MINUTES],
    );
    await query(`DELETE FROM reason_drafts WHERE redeemed_at IS NULL AND expires_at < NOW() - INTERVAL '1 day'`);
  } catch (err) {
    logger.warn({ err }, 'reason draft: could not be kept with the sign-in link (non-fatal)');
  }
}

/** The link signed `userId` in: the words are theirs now, once. Never throws. */
export async function redeemForLink(linkTokenHash: string, userId: string): Promise<void> {
  try {
    const r = await query<DraftRow>(
      `UPDATE reason_drafts SET user_id = $2, redeemed_at = NOW()
        WHERE link_token_hash = $1 AND redeemed_at IS NULL AND expires_at > NOW()
        RETURNING id, text, created_at`,
      [linkTokenHash, userId],
    );
    if (r.rows[0]) await place(userId, r.rows[0]);
  } catch (err) {
    logger.warn({ err, userId }, 'reason draft: could not be redeemed (non-fatal)');
  }
}

/** The tab that signed in with Google gives the words it kept. Giving the same words again changes nothing. */
export async function giveDraft(userId: string, text: string): Promise<ReasonDraft | null> {
  const same = await query<DraftRow>(
    `SELECT id, text, created_at FROM reason_drafts
      WHERE user_id = $1 AND text = $2 AND created_at > NOW() - INTERVAL '1 hour' LIMIT 1`,
    [userId, text],
  );
  if (!same.rows[0]) {
    const made = await query<DraftRow>(
      `INSERT INTO reason_drafts (user_id, text, expires_at, redeemed_at)
       VALUES ($1, $2, NOW() + make_interval(days => $3::int), NOW()) RETURNING id, text, created_at`,
      [userId, text, OFFER_DAYS],
    );
    await place(userId, made.rows[0]);
  }
  return waitingDraft(userId);
}

/** Put a redeemed draft where it belongs: into onboarding's first question, or waiting as an offer. */
async function place(userId: string, draft: DraftRow): Promise<void> {
  // Typing an answer and signing in is asking to join: an event guest becomes a member by it.
  await becomeMember(userId, 'front_page');
  const who = await query<{ open: boolean }>(
    `SELECT (u.onboarding_status IS DISTINCT FROM 'completed' AND NULLIF(btrim(u.meet_other), '') IS NULL
             AND NULLIF(btrim(p.onboarding_draft->'v2'->>'meetOther'), '') IS NULL) AS open
       FROM users u LEFT JOIN user_intent_profiles p ON p.user_id = u.id WHERE u.id = $1`,
    [userId],
  );
  if (who.rows[0]?.open) {
    await saveDraft(userId, { meetOther: draft.text, step: 'signup' });
    await query(`UPDATE reason_drafts SET resolved_at = NOW(), outcome = 'onboarding' WHERE id = $1 AND resolved_at IS NULL`, [draft.id]);
  }
  fanoutUserEntity(userId, [E.userReasonDraft(userId)]).catch(() => {});
}

/** The newest answer still waiting for this member to keep or discard. */
export async function waitingDraft(userId: string): Promise<ReasonDraft | null> {
  const r = await query<DraftRow>(
    `SELECT id, text, created_at FROM reason_drafts
      WHERE user_id = $1 AND resolved_at IS NULL AND redeemed_at > NOW() - make_interval(days => $2::int)
      ORDER BY created_at DESC LIMIT 1`,
    [userId, OFFER_DAYS],
  );
  return r.rows[0] ? view(r.rows[0]) : null;
}

/** Settle this member's waiting draft, and any older one behind it: one decision answers for all of them. */
async function settle(client: PoolClient, userId: string, id: string, outcome: 'kept' | 'discarded'): Promise<void> {
  const r = await client.query(
    `UPDATE reason_drafts SET resolved_at = NOW(), outcome = $3
      WHERE id = $1 AND user_id = $2 AND resolved_at IS NULL`,
    [id, userId, outcome],
  );
  if (!r.rowCount) throw new ConflictError(ErrorCodes.REASON_DRAFT_GONE, GONE);
  await client.query(
    `UPDATE reason_drafts SET resolved_at = NOW(), outcome = 'discarded' WHERE user_id = $1 AND resolved_at IS NULL`,
    [userId],
  );
}

const labelOf = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const points = Array.from(line);
  return points.length <= LABEL_MAX ? line : `${points.slice(0, LABEL_MAX - 1).join('').trimEnd()}…`;
};

/** Keep it, in the words given now: one more search, and nothing else about the member changes. */
export async function keepDraft(userId: string, id: string, text: string): Promise<MatchingAgent> {
  const agent = await transaction(async (client) => {
    await settle(client, userId, id, 'kept');
    return createAgent(userId, {
      label: labelOf(text), wantText: text, matchingTags: expandWantTags([text, ...text.split(/\s+/)]), intent: { source: 'front_page' },
    }, client);
  });
  fanoutUserEntity(userId, [E.userReasonDraft(userId)]).catch(() => {});
  return agent;
}

export async function discardDraft(userId: string, id: string): Promise<void> {
  await transaction((client) => settle(client, userId, id, 'discarded'));
  fanoutUserEntity(userId, [E.userReasonDraft(userId)]).catch(() => {});
}
