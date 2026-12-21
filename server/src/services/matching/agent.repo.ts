// ─── Matching Agents repository (Wave 2 core, 3 Aug 2026) ────────────────────
//
// Plan: docs/superpowers/plans/2026-08-03-wave2-matching-agents.md
//
// A member has MANY agents — matching_agents.user_id is deliberately not
// unique, unlike user_intent_profiles whose PRIMARY KEY is user_id. That table
// keeps being "who I am" (the offer side, genuinely one per person); an agent
// is one active reason to meet people, and a person can hold several at once.
//
// Matches are STORED (agent_matches). Platform matching has always scored in
// JS per request and thrown the result away, which is precisely why a count
// like "Developer: 3 matches" could not be rendered. Every count here reads the
// stored table; nothing re-scores the network to draw a number.

import type { PoolClient } from 'pg';
import { query } from '../../db';

export type AgentStatus = 'active' | 'paused' | 'archived';

export interface MatchingAgent {
  id: string;
  userId: string;
  label: string;
  wantText: string;
  matchingTags: string[];
  status: AgentStatus;
  lastMatchedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Still worth acting on: found, active, and not yet asked. */
  matchCount: number;
  /** Found and already reached — still on the agent, badged. */
  askedCount: number;
}

export interface AgentMatchInput {
  candidateUserId: string;
  score: number;
  reason: string;
}

interface AgentRow {
  id: string; user_id: string; label: string; want_text: string;
  matching_tags: string[] | null; status: AgentStatus;
  last_matched_at: Date | null; created_at: Date; updated_at: Date;
  match_count?: number | string | null;
  asked_count?: number | string | null;
}

function mapAgent(r: AgentRow): MatchingAgent {
  return {
    id: r.id,
    userId: r.user_id,
    label: r.label,
    wantText: r.want_text ?? '',
    matchingTags: Array.isArray(r.matching_tags) ? r.matching_tags : [],
    status: r.status,
    lastMatchedAt: r.last_matched_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    matchCount: Number(r.match_count ?? 0),
    askedCount: Number(r.asked_count ?? 0),
  };
}

/**
 * Two numbers, because one could not describe the card honestly. `match_count`
 * is who is still worth acting on; `asked_count` is who you already reached and
 * who therefore still sits on the agent, badged. Showing only the first meant a
 * card read "1 potential match" while the agent it summarised held two people —
 * exactly the confusion Ali hit on 6 Aug.
 *
 * An introduction counts while it is pending or accepted (10 Nov 2026): a withdrawn one (cancelled) is as if it
 * had never been sent, and a declined one is not on the agent at all (listMatches).
 *
 * `negate` picks which side of the introduction test the count lands on. Both
 * ignore deactivated members, which listMatches has always filtered — counting
 * them was how the dashboard and the agent screen came to disagree — and, since
 * 29 Sep 2026, members who have hidden their profile, which listMatches skips
 * the same way. Stored results keep hidden members (a rescore does not filter
 * them out, see agent-matching loadCandidatesFor), so it is these reads that
 * skip them: un-hiding brings them back at once.
 */
const countExpr = (agent: string, negate: boolean) => `
  (SELECT COUNT(*)
     FROM agent_matches m
     JOIN users cu ON cu.id = m.candidate_user_id AND cu.status = 'active' AND cu.profile_visible = true
    WHERE m.agent_id = ${agent}.id
      AND ${negate ? 'NOT EXISTS' : 'EXISTS'} (
        SELECT 1 FROM user_pokes p
         WHERE p.status IN ('pending', 'accepted')
           -- 22 Sep 2026: "already asked" is PER PERSON, reversing the 7 Sep
           -- rule. Per-agent could not be told the truth: only ONE pending
           -- request may exist per pair (migration 047), so a second search
           -- showing the same person as fresh offered a button that answered
           -- 409. You have asked someone or you have not; which search found
           -- them does not change that. Stickiness stays per-agent — a person
           -- a search found keeps their place on it (replaceMatches below).
           AND ((p.sender_id = ${agent}.user_id AND p.recipient_id = m.candidate_user_id)
             OR (p.sender_id = m.candidate_user_id AND p.recipient_id = ${agent}.user_id))))`;

const counts = (agent: string) =>
  `${countExpr(agent, true)} AS match_count, ${countExpr(agent, false)} AS asked_count`;

const SELECT_WITH_COUNT = `
  SELECT a.id, a.user_id, a.label, a.want_text, a.matching_tags, a.status,
         a.last_matched_at, a.created_at, a.updated_at,
         ${counts('a')}
  FROM matching_agents a`;

/**
 * A member's agents for the dashboard: active ones first, then newest — so the
 * agent a member just created sits on top (7 Sep 2026 review: "new agents
 * appear at the bottom; the latest should be at the top"), while the active
 * searching agent stays prominent above paused drafts. Archived are hidden
 * unless asked for: archiving is reversible ("archive it once the need is
 * solved" is not "delete it"), so the dashboard needs a way to list them and
 * bring one back.
 */
export async function listAgents(
  userId: string,
  opts: { includeArchived?: boolean } = {},
): Promise<MatchingAgent[]> {
  const r = await query<AgentRow>(
    `${SELECT_WITH_COUNT}
     WHERE a.user_id = $1 ${opts.includeArchived ? '' : `AND a.status <> 'archived'`}
     ORDER BY (a.status = 'active') DESC, a.created_at DESC`,
    [userId],
  );
  return r.rows.map(mapAgent);
}

export async function getAgent(agentId: string, userId: string): Promise<MatchingAgent | null> {
  const r = await query<AgentRow>(
    `${SELECT_WITH_COUNT} WHERE a.id = $1 AND a.user_id = $2`,
    [agentId, userId],
  );
  return r.rows[0] ? mapAgent(r.rows[0]) : null;
}

export async function createAgent(
  userId: string,
  input: { label: string; wantText: string; matchingTags?: string[]; status?: AgentStatus; intent?: Record<string, unknown> },
  client?: PoolClient,
): Promise<MatchingAgent> {
  const run: typeof query = client ? (text, params) => client.query(text, params) : query;
  const r = await run<AgentRow>(
    // `intent` records WHERE this search came from — for the tick-box flow,
    // which option produced it. De-duping on the label alone breaks the moment
    // a label is reworded, and labels are meant to be rewordable (21 Sep 2026).
    //
    // It is NOT NULL DEFAULT '{}'. An agent a member typed themselves has no
    // origin to record, and binding null for it fails the constraint outright —
    // which is how naming the column here took every hand-made agent down with
    // a 500 on 21 Sep. An absent origin is the empty object, never null.
    `INSERT INTO matching_agents (user_id, label, want_text, matching_tags, status, intent)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::jsonb, '{}'::jsonb))
     RETURNING id, user_id, label, want_text, matching_tags, status,
               last_matched_at, created_at, updated_at, 0 AS match_count, 0 AS asked_count`,
    [userId, input.label.trim(), input.wantText.trim(), input.matchingTags ?? [], input.status ?? 'active',
     JSON.stringify(input.intent ?? {})],
  );
  return mapAgent(r.rows[0]);
}

/** Ownership is enforced in the WHERE clause, never assumed by the caller. */
export async function updateAgent(
  agentId: string,
  userId: string,
  input: { label?: string; wantText?: string },
): Promise<MatchingAgent | null> {
  const r = await query<AgentRow>(
    `UPDATE matching_agents
        SET label = COALESCE($3, label),
            want_text = COALESCE($4, want_text),
            updated_at = NOW()
      WHERE id = $1 AND user_id = $2
      RETURNING id, user_id, label, want_text, matching_tags, status,
                last_matched_at, created_at, updated_at,
                ${counts('matching_agents')}`,
    [agentId, userId, input.label?.trim() ?? null, input.wantText?.trim() ?? null],
  );
  return r.rows[0] ? mapAgent(r.rows[0]) : null;
}

/**
 * Pause, resume or archive. Archiving stamps archived_at — never a hard delete.
 *
 * 21 Oct 2026: a status change here is the member's own (or onboarding bringing
 * back a search it paused), so it clears intent.pausedBy. Onboarding v2 only
 * resumes a search that still carries that mark, so a member's own pause is
 * never undone by a confirm.
 */
export async function setStatus(
  agentId: string,
  userId: string,
  status: AgentStatus,
): Promise<MatchingAgent | null> {
  const r = await query<AgentRow>(
    `UPDATE matching_agents
        SET status = $3,
            archived_at = CASE WHEN $3 = 'archived' THEN NOW() ELSE NULL END,
            intent = COALESCE(intent, '{}'::jsonb) - 'pausedBy',
            updated_at = NOW()
      WHERE id = $1 AND user_id = $2
      RETURNING id, user_id, label, want_text, matching_tags, status,
                last_matched_at, created_at, updated_at,
                ${counts('matching_agents')}`,
    [agentId, userId, status],
  );
  return r.rows[0] ? mapAgent(r.rows[0]) : null;
}

/**
 * Swap in a freshly scored set for one agent. Always deletes first: an agent
 * whose matches all became stale must fall to zero rather than keep showing a
 * count nobody can explain. The fresh set includes members who are hidden right
 * now (visibility is applied when reading, not when scoring), so hiding is never
 * what drops someone here.
 */
export async function replaceMatches(agentId: string, matches: AgentMatchInput[]): Promise<void> {
  // Anyone with a live introduction is STICKY: whatever reason drops them out
  // of the candidate pool — already met, or anything added later — they keep
  // their place on the agent that found them, badged. Without this the sweep
  // silently evicts the very people the member acted on.
  await query(
    `DELETE FROM agent_matches am
      WHERE am.agent_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM user_pokes p, matching_agents a
           WHERE a.id = $1
             AND p.status IN ('pending', 'accepted')
             -- 8 Sep 2026 (Ali): stickiness is PER-AGENT too. Only someone asked
             -- THROUGH this agent stays pinned to it; a person asked via another
             -- agent is kept here only if they still score-match (via the fresh
             -- set below), so they don't linger as a stale card on this agent.
             AND p.agent_id = a.id
             AND ((p.sender_id = a.user_id AND p.recipient_id = am.candidate_user_id)
               OR (p.sender_id = am.candidate_user_id AND p.recipient_id = a.user_id)))`,
    [agentId],
  );
  if (matches.length > 0) {
    const values: string[] = [];
    const params: unknown[] = [agentId];
    matches.forEach((m, i) => {
      const base = i * 3 + 2;
      values.push(`($1, $${base}, $${base + 1}, $${base + 2})`);
      params.push(m.candidateUserId, m.score, m.reason);
    });
    await query(
      `INSERT INTO agent_matches (agent_id, candidate_user_id, score, reason)
       VALUES ${values.join(', ')}
       ON CONFLICT (agent_id, candidate_user_id) DO UPDATE
         SET score = EXCLUDED.score, reason = EXCLUDED.reason, computed_at = NOW()`,
      params,
    );
  }
  await query(`UPDATE matching_agents SET last_matched_at = NOW() WHERE id = $1`, [agentId]);
}

export interface StoredAgentMatch {
  candidateUserId: string;
  score: number;
  reason: string;
  displayName: string | null;
  avatarUrl: string | null;
  professionalRole: unknown;
  jobTitle: string | null;
  company: string | null;
  /** Where an introduction between these two got to, if one was ever sent. */
  pokeStatus: 'pending' | 'accepted' | 'declined' | null;
  /** True when the owner sent it; false when the candidate did. */
  pokeSentByOwner: boolean | null;
}

/** How many in-progress introductions a search will show. Far above what
 *  anyone has in flight, so "who did I ask?" is always answerable. */
const IN_PROGRESS_LIMIT = 100;

/**
 * The people one agent found, best first — the agent detail screen.
 *
 * Someone you already asked STAYS on the list, carrying the state of that
 * introduction. Deleting them (the original decision D3) meant a person you had
 * just asked to meet silently vanished from the agent that found them, which
 * reads as a bug every time: there is no way to tell "we never matched" from
 * "you asked them an hour ago". Declines are the one exception — that is a real
 * "not this person" answer, so it is honoured everywhere.
 */
export async function listMatches(agentId: string, limit = 25): Promise<StoredAgentMatch[]> {
  const r = await query<StoredAgentMatch>(
    // 21 Sep 2026 (Shradha's deck, P1: "no indication of whom you already
    // asked"). Asked people sorted LAST and then one LIMIT was applied to the
    // whole list, so on any search holding as many un-asked people as the page
    // shows, everyone you HAD asked fell off the end — and after the refetch
    // that follows pressing the button, the person you just asked vanished
    // from the search that found them. Her screenshot has exactly 25 rows.
    //
    // The two groups are now counted separately, so the ones in progress can
    // never be squeezed out by the ones still to ask.
    `WITH scored AS (
       SELECT m.candidate_user_id AS "candidateUserId", m.score, m.reason,
              u.display_name AS "displayName", u.avatar_url AS "avatarUrl",
              u.professional_role AS "professionalRole", u.job_title AS "jobTitle",
              u.company,
              p.status AS "pokeStatus",
              CASE WHEN p.id IS NULL THEN NULL ELSE p.sender_id = a.user_id END AS "pokeSentByOwner",
              (p.id IS NOT NULL) AS asked,
              row_number() OVER (PARTITION BY (p.id IS NOT NULL) ORDER BY m.score DESC) AS rn
         FROM agent_matches m
         JOIN matching_agents a ON a.id = m.agent_id
         JOIN users u ON u.id = m.candidate_user_id
         LEFT JOIN LATERAL (
           SELECT pk.id, pk.status, pk.sender_id
             FROM user_pokes pk
            -- 22 Sep 2026: PER PERSON, matching countExpr above. Asking through
            -- one search settles that person everywhere, because the database
            -- only allows one pending request per pair — a second search
            -- calling them fresh was offering a button that could not work.
            WHERE ((pk.sender_id = a.user_id AND pk.recipient_id = m.candidate_user_id)
               OR (pk.sender_id = m.candidate_user_id AND pk.recipient_id = a.user_id))
              -- 10 Nov 2026: a withdrawn request is as if it had never been sent, so the person is fresh again.
              AND pk.status IN ('pending', 'accepted', 'declined')
            ORDER BY pk.created_at DESC
            LIMIT 1
         ) p ON TRUE
        WHERE m.agent_id = $1
          AND u.status = 'active'
          -- 29 Sep 2026 (Settings: "Show me in search and suggestions"): stored
          -- results keep members who are hidden, because a rescore while someone
          -- is hidden must not delete them. Display and counts skip them
          -- instead, so un-hiding brings them back at once, with no rescore.
          AND u.profile_visible = true
          AND (p.status IS NULL OR p.status <> 'declined')
     )
     SELECT "candidateUserId", score, reason, "displayName", "avatarUrl",
            "professionalRole", "jobTitle", company, "pokeStatus", "pokeSentByOwner"
       FROM scored
      WHERE (NOT asked AND rn <= $2) OR (asked AND rn <= $3)
      ORDER BY asked, score DESC`,
    [agentId, limit, IN_PROGRESS_LIMIT],
  );
  return r.rows.map(row => ({ ...row, score: Number(row.score) }));
}

/** Every agent the continuous matcher should consider. Active only. */
export async function listActiveAgentsForMatching(): Promise<MatchingAgent[]> {
  const r = await query<AgentRow>(
    `SELECT a.id, a.user_id, a.label, a.want_text, a.matching_tags, a.status,
            a.last_matched_at, a.created_at, a.updated_at, 0 AS match_count
       FROM matching_agents a
       JOIN users u ON u.id = a.user_id
      WHERE a.status = 'active' AND u.status = 'active'`,
  );
  return r.rows.map(mapAgent);
}

/** A search onboarding made, with the record of which answer made it. */
export interface OnboardingAgentRef {
  id: string;
  label: string;
  wantText: string;
  status: AgentStatus;
  /** { source: 'tickbox_v1' | 'onboarding_v2', meetKey, text? } */
  intent: Record<string, unknown>;
}

/**
 * The searches onboarding made for a member, whatever their status: the v1
 * tick boxes (intent.source 'tickbox_v1') and v2 ('onboarding_v2'). Hand-made
 * searches and the ones seeded from the chat era are never listed, so nothing
 * onboarding does can pause or reword them.
 */
export async function listOnboardingAgents(userId: string): Promise<OnboardingAgentRef[]> {
  const r = await query<{ id: string; label: string; want_text: string | null; status: AgentStatus; intent: Record<string, unknown> | null }>(
    `SELECT id, label, want_text, status, intent
       FROM matching_agents
      WHERE user_id = $1
        AND intent->>'source' IN ('tickbox_v1', 'onboarding_v2')
      ORDER BY created_at`,
    [userId],
  );
  return r.rows.map(a => ({
    id: a.id, label: a.label, wantText: a.want_text ?? '', status: a.status, intent: a.intent ?? {},
  }));
}

/**
 * Onboarding v2 pauses a search whose kind the member no longer ticks, and
 * marks it (intent.pausedBy = 'onboarding') so that only a search it paused
 * itself is brought back when the kind is ticked again. Only a search that is
 * searching is paused; ownership is in the WHERE clause.
 */
export async function pauseForOnboarding(agentId: string, userId: string): Promise<MatchingAgent | null> {
  const r = await query<AgentRow>(
    `UPDATE matching_agents
        SET status = 'paused',
            intent = COALESCE(intent, '{}'::jsonb) || '{"pausedBy":"onboarding"}'::jsonb,
            updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'active'
      RETURNING id, user_id, label, want_text, matching_tags, status,
                last_matched_at, created_at, updated_at,
                ${counts('matching_agents')}`,
    [agentId, userId],
  );
  return r.rows[0] ? mapAgent(r.rows[0]) : null;
}

/** New words for a search, and the record of which words they were. Ownership is in the WHERE clause. */
export async function rewordAgent(
  agentId: string,
  userId: string,
  input: { label: string; wantText: string; intent: Record<string, unknown> },
): Promise<MatchingAgent | null> {
  const r = await query<AgentRow>(
    // Who paused it is not part of its words: the mark survives a rewording.
    `UPDATE matching_agents
        SET label = $3, want_text = $4,
            intent = $5::jsonb || CASE WHEN intent ? 'pausedBy'
                                       THEN jsonb_build_object('pausedBy', intent->'pausedBy')
                                       ELSE '{}'::jsonb END,
            updated_at = NOW()
      WHERE id = $1 AND user_id = $2
      RETURNING id, user_id, label, want_text, matching_tags, status,
                last_matched_at, created_at, updated_at,
                ${counts('matching_agents')}`,
    [agentId, userId, input.label.trim(), input.wantText.trim(), JSON.stringify(input.intent)],
  );
  return r.rows[0] ? mapAgent(r.rows[0]) : null;
}

/** Drop one candidate from one agent's results (per-agent exclusion, D3). */
export async function removeMatch(agentId: string, candidateUserId: string): Promise<void> {
  await query(
    `DELETE FROM agent_matches WHERE agent_id = $1 AND candidate_user_id = $2`,
    [agentId, candidateUserId],
  );
}
