// ─── The reason in "You should meet …" (Stefan, 17 Dec 2026): finding it ──────────────────────────────────────────
//
// person-reason.rules.ts says what may be read, what is asked and which answers are accepted. Here: the member's own
// words and the people's PUBLIC cards are loaded and the model is asked. A member who typed nothing costs no call.
// Cheap first: the small model reads everybody and says "nobody" for most; only where it finds someone does the stronger
// one choose, and its answer is the one that counts (17 Dec 2026: the small one alone let "Martin works in marketing"
// through). Both go through acceptReason. A failed call throws, and the run settles that member's day as failed.

import Anthropic from '@anthropic-ai/sdk';
import config from '../../config';
import { query } from '../../db';
import logger from '../../config/logger';
import { withBalanceAlert } from '../onboarding/llm-balance-alert';
import {
  REASON_PROMPT, REASON_SCHEMA, acceptReason, cardForReason, ownWords, reasonRequest,
  type CardRow, type MemberWords, type PersonReason, type ReasonAnswer, type ReasonCard,
} from './person-reason.rules';

let client: Anthropic | null = null;
function getClient(): Anthropic {
  client ??= withBalanceAlert(new Anthropic({ apiKey: config.anthropicApiKey, timeout: 60_000, maxRetries: 1 }));
  return client;
}

/** Without a key no reason can be found, so no email is sent. */
export function canFindReasons(): boolean {
  return !!config.anthropicApiKey;
}

async function loadMemberWords(userId: string): Promise<string | null> {
  const r = await query<MemberWords>(
    `SELECT who_i_want_to_meet AS "whoIWantToMeet", my_intent AS "myIntent", why_i_want_to_meet AS "whyIWantToMeet"
       FROM users WHERE id = $1`,
    [userId],
  );
  return r.rows[0] ? ownWords(r.rows[0]) : null;
}

/** Public columns only: what these people want to meet is private, and is not selected. */
async function loadCards(userIds: string[]): Promise<ReasonCard[]> {
  const r = await query<CardRow>(
    `SELECT id AS "userId", display_name AS "displayName", professional_role AS "professionalRole", job_title AS "jobTitle",
            company, industry, bio, expertise_text AS "expertiseText", what_i_can_help_with AS "whatICanHelpWith"
       FROM users WHERE id = ANY($1::uuid[])`,
    [userIds],
  );
  const byId = new Map(r.rows.map((row) => [row.userId, cardForReason(row)]));
  return userIds.map((id) => byId.get(id) ?? null).filter((c): c is ReasonCard => c !== null);
}

async function askModel(model: string, own: string, cards: ReasonCard[]): Promise<PersonReason | null> {
  const resp = await getClient().messages.create({
    model,
    max_tokens: 8000,
    system: REASON_PROMPT,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: REASON_SCHEMA } },
    messages: [{ role: 'user', content: reasonRequest(own, cards) }],
  });
  if (resp.stop_reason !== 'end_turn') {
    logger.warn({ model, stopReason: resp.stop_reason }, 'person reason: no complete answer');
    return null;
  }
  const text = resp.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const answer = JSON.parse(text) as ReasonAnswer;
  if (answer.person === 0) return null;
  const accepted = acceptReason(answer, own, cards);
  if (!accepted) logger.info({ model }, 'person reason: the answer did not hold up, so it is not used');
  return accepted;
}

/** The one person among `userIds` (For You order) who answers something the member wrote, with the reason, or null. */
export async function findPersonReason(memberId: string, userIds: string[]): Promise<PersonReason | null> {
  if (userIds.length === 0) return null;
  const own = await loadMemberWords(memberId);
  if (!own) return null;
  const cards = await loadCards(userIds);
  if (cards.length === 0) return null;
  const somebody = await askModel(config.personReasonModel, own, cards);
  return somebody ? askModel(config.personReasonFinalModel, own, cards) : null;
}
