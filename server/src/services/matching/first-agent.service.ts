// ─── The member's first matching agents (13 Aug 2026) ───────────────────────
//
// A member finishes the onboarding chat having described exactly who they want
// to meet, and then lands on an empty Suggestions page. Migration 087 seeded
// agents for members who already existed; nothing ever created one for someone
// new. This closes that gap at the moment the intent is captured.
//
// It follows 087's convention so new and old members look the same on the
// Suggestions page: one agent per designation the member named, a single
// "People I want to meet" agent when they named none, and never a duplicate
// of an agent the member already has — a member routed back through
// onboarding (migration 083) keeps what 087 gave them.
//
// 14 Sep 2026 (Shradha): "named none" includes a reason that names nobody
// ("networking"). It becomes the generic agent in her own words, unless it is
// a self-description, which would search for people like her.
//
// 4 Sep 2026 (Ali): four agents searching at once was more than a first visit
// can read, and the spec only ever asked for a first agent. So ONE agent is
// active, the first kind of person the member named, and the others are
// created paused: drafts they can resume from the Suggestions page. The toast
// at the end of onboarding tells them both things.

import * as agentRepo from './agent.repo';
import { recomputeAgent } from './agent-matching.service';
import { designationsWanted, ROLE_TAXONOMY } from './intent-signals';
import { expandWantTags } from './want-synonyms';
import { MEET_SIGNALS, INTENT_SIGNALS, MEET_V2_SIGNALS } from './option-signals';
import { MEET_V1_TO_V2, isMeetV1Key, isMeetV2Key } from '../onboarding/answers-v2.map';
import { clipAtWord } from '../people/text';
import { fanoutUserEntity } from '../../realtime/fanout';
import logger from '../../config/logger';
import type { MatchingAgent, OnboardingAgentRef } from './agent.repo';
import type { MeetKey, IntentKey, MeetV2Key, OnboardingV2SearchChange } from '@rsn/shared';

/** One standing search to create. */
export interface AgentPlan {
  label: string;
  wantText: string;
  matchingTags: string[];
  status: 'active' | 'paused';
  /** Where it came from, so a reworded label never creates a duplicate. */
  intent?: Record<string, unknown>;
}

export const GENERIC_LABEL = 'People I want to meet';

// A sentence naming every role under the sun is not a plan; four standing
// searches is already more than anyone reads on their first visit.
const MAX_FIRST_AGENTS = 4;

/** Title-case a taxonomy label: "developers and engineers" → "Developers and engineers". */
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface FirstAgentSource {
  /** Who they want to meet, in their own words (desiredPeople + desiredRoles). */
  whoText: string | null | undefined;
  /** Why they came — the fallback when they never said who. */
  whyText: string | null | undefined;
  /**
   * Shared, NON-designation criteria — industries, stage, seniority, company
   * size — that apply across every agent the member's answers produce. 7 Sep
   * 2026 (Stefan): naming more than one kind of person collapsed each agent to a
   * bare designation label and dropped these. They ride onto every agent's
   * search text now (the scorer reads want_text), never onto the OTHER agents'
   * designation words, so precision is kept.
   */
  qualifiers?: string[];
  /** Structured want-side slice stored on each agent (designations + qualifiers)
   *  for analytics and later semantic matching. */
  tags?: string[];
}

export interface FirstAgentPlan {
  label: string;
  wantText: string;
  matchingTags: string[];
  /** The main agent searches now; every other one waits as a paused draft. */
  status: 'active' | 'paused';
}

/** Trim, drop empties, de-dupe case-insensitively, preserve order. */
function cleanList(xs?: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of xs ?? []) {
    const v = (raw || '').trim();
    if (!v) continue;
    const k = v.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

/** "I am an entrepreneur and builder" describes the member, not who they want. */
const SELF_DESCRIPTION = /^\s*(i am|i'm|i’m|we are|we're|we’re|as an?|my name is)\b/i;
export function isSelfDescription(text: string): boolean {
  return SELF_DESCRIPTION.test(text);
}

/** Append qualifier terms that are not already present in the base text. */
function withQualifiers(base: string, quals: string[]): string {
  const low = base.toLowerCase();
  const add = quals.filter(q => !low.includes(q.toLowerCase()));
  return add.length ? `${base}, ${add.join(', ')}` : base;
}

/**
 * The designations a sentence asks for, the kind of person named most often
 * first, ties in the order the member said them — not taxonomy order, which
 * would rank "founders" above the "business owners" they mentioned first, and
 * the cap below would then drop the wrong one.
 *
 * 7 Sep 2026 (Stefan): "…businesses with more than 20 employees, founders,
 * founder, owner, operator" names owners and founders three times and the
 * stray word once; what they repeat is what they mean.
 */
function wantedInOrderSaid(text: string): Array<{ key: string; label: string }> {
  const t = text.toLowerCase();
  // 14 Sep 2026: a mention is a PHRASE that names the kind of person, not a
  // regex hit. "angel investors" used to count twice (angel + investors) and
  // outrank the "react developers" the member asked for first.
  const phrases = t.split(/[,;]|\band\b/).map(p => p.trim()).filter(Boolean);
  return designationsWanted(text)
    .map(w => {
      const bucket = ROLE_TAXONOMY.find(b => b.key === w.key);
      const re = bucket ? (bucket.wants ?? bucket.is) : null;
      const plain = re ? new RegExp(re.source, re.flags.replace('g', '')) : null;
      const first = plain ? plain.exec(t) : null;
      const mentions = plain ? phrases.filter(p => plain.test(p)).length : 0;
      return { ...w, at: first ? first.index : Number.MAX_SAFE_INTEGER, mentions };
    })
    .sort((a, b) => b.mentions - a.mentions || a.at - b.at)
    .map(({ key, label }) => ({ key, label }));
}

/**
 * Pure: what agents these answers describe, given the labels the member
 * already holds. Shared by the completion path and the one-off backfill so a
 * dry run shows exactly what the real run would make.
 */
export function planFirstAgents(source: FirstAgentSource, existingLabels: string[]): FirstAgentPlan[] {
  const who = (source.whoText || '').trim();
  const why = (source.whyText || '').trim();
  const quals = cleanList(source.qualifiers);
  const tags = cleanList(source.tags);

  // The SAME taxonomy the matcher searches with names the agents — a label
  // that disagrees with the search is how "Marketing people" once ended up
  // on a search for executives.
  let text = who;
  let wanted = who ? wantedInOrderSaid(who) : [];
  if (!who) {
    // Nothing about WHO: fall back to why they came. A why that is really a
    // self-description ("I am an entrepreneur and builder") would make an
    // agent hunt for people like the member — the blob mistake migration 087
    // undid. No agent beats a wrong one.
    // 14 Sep 2026 (Shradha: "networking", "blogs", no agent at all): a why
    // that names nobody and describes nobody still becomes the single generic
    // agent below, in the member's own words, for a member who holds none,
    // so the Suggestions page is never empty and there is something to refine.
    wanted = why ? wantedInOrderSaid(why) : [];
    if (!wanted.length && (!why || isSelfDescription(why) || existingLabels.length > 0)) return [];
    text = why;
  }

  const held = new Set(existingLabels.map(l => l.trim().toLowerCase()));
  let bases: Array<{ label: string; wantText: string }> = [];
  if (wanted.length === 1) {
    // One kind of person: keep the member's sentence as the search (its nuance
    // like "react developers" already counts) and add any qualifier not in it.
    // 10 Sep 2026 (Claus: the wish becomes visible in their words): a short,
    // specific phrase names the agent ("Country manager in Nairobi") instead of
    // the taxonomy bucket ("Managers and leads"); a long sentence keeps the bucket.
    // Only the WHO phrase names the agent; a "why" fallback sentence is a reason,
    // not a kind of person, so it keeps the bucket.
    const phrase = who ? text.split(',')[0].trim() : '';
    const words = phrase.split(/\s+/).filter(Boolean).length;
    const label = phrase && words <= 6 ? title(phrase) : title(wanted[0].label);
    bases = [{ label, wantText: withQualifiers(text, quals) }];
  } else if (wanted.length > 1) {
    // Several kinds: one agent each, searching for that designation PLUS the
    // shared qualifiers (industries/stage/seniority) — never the other agents'
    // designation words, so a stray designation cannot pull one toward another.
    bases = wanted.map(w => ({ label: title(w.label), wantText: withQualifiers(w.label, quals) }));
  } else if (existingLabels.length === 0) {
    // Their own words, no known role in them — one agent carrying the sentence
    // (plus qualifiers). Only for a member with nothing yet.
    bases = [{ label: GENERIC_LABEL, wantText: withQualifiers(text, quals) }];
  }

  // Remove labels the member already holds BEFORE capping — 7 Sep 2026: the cap
  // used to run first, so a held label consumed a slot and silently dropped a
  // genuinely-new want off the end. The first NEW agent searches; the rest are
  // drafts, in the order the member said them.
  return bases
    .filter(b => !held.has(b.label.toLowerCase()))
    .slice(0, MAX_FIRST_AGENTS)
    .map((b, i) => ({
      ...b,
      // W4: store the structured tags PLUS high-confidence synonyms (zero-cost,
      // no LLM) so the scorer — which reads matching_tags — matches related
      // meaning, not just the exact words. Only when there ARE structured tags;
      // a generic "People I want to meet" agent carries none, so it stays empty
      // rather than storing its own label as noise.
      matchingTags: tags.length ? expandWantTags([...tags, b.label]) : [],
      status: i === 0 ? 'active' as const : 'paused' as const,
    }));
}

/**
 * The tick-box flow's version (21 Sep 2026). One standing search per kind the
 * member ticked, in the order they matter: the kind their reason for being
 * here points at leads, then the rest as they were ticked.
 *
 * All of them search. The 4 Sep "first active, rest paused" rule exists
 * because an LLM guessed several wants out of one sentence and most were
 * noise; here the member chose at most three, deliberately, from a fixed list.
 * Pausing two of their three choices would just hide people they asked for.
 */
export function planAgentsFromAnswers(
  meetKeys: MeetKey[],
  intent: IntentKey,
  heldLabels: string[],
): AgentPlan[] {
  const held = new Set(heldLabels.map(l => l.toLowerCase()));
  const primary = INTENT_SIGNALS[intent]?.primaryMeetKey;
  const ordered = primary && meetKeys.includes(primary)
    ? [primary, ...meetKeys.filter(k => k !== primary)]
    : meetKeys;

  return ordered
    .map(key => ({ key, sig: MEET_SIGNALS[key] }))
    .filter(({ sig }) => sig && !held.has(sig.agentLabel.toLowerCase()))
    .map(({ key, sig }) => ({
      label: sig.agentLabel,
      wantText: sig.wantText,
      // Tags are per option, not the whole list on every search: sharing one
      // list across agents is what made every search look the same.
      matchingTags: expandWantTags([...sig.tags]),
      status: 'active' as const,
      intent: { source: 'tickbox_v1', meetKey: key },
    }));
}

/**
 * Build the agents a member's onboarding answers describe, and search the main
 * one now; drafts are scored when the member resumes them (the status route
 * rescores on activation). Returns the agents created — possibly none, when the
 * member said nothing searchable or already holds every agent their answers
 * would produce.
 *
 * Never throws: this runs on the completion path, and a failure here must not
 * cost the member the onboarding they just finished.
 */
export async function createFirstAgents(
  userId: string,
  source: FirstAgentSource,
): Promise<MatchingAgent[]> {
  try {
    const existing = await agentRepo.listAgents(userId, { includeArchived: true });
    const plans: AgentPlan[] = planFirstAgents(source, existing.map(a => a.label));

    const made: MatchingAgent[] = [];
    for (const plan of plans) {
      const agent = await agentRepo.createAgent(userId, plan);
      made.push(agent);
      if (plan.status !== 'active') continue;

      // Score the main agent now. Inserting a row runs no search — that is
      // exactly why the 087-seeded agents all read "0 potential matches" on 3 Aug.
      await recomputeAgent(agent).catch(err =>
        logger.warn({ err, agentId: agent.id }, 'first agent will be scored on next open'));
    }

    if (made.length) {
      logger.info(
        { userId, active: made.filter(a => a.status === 'active').map(a => a.label), drafts: made.filter(a => a.status === 'paused').map(a => a.label) },
        'First agents created from onboarding');
    }
    return made;
  } catch (err) {
    logger.error({ err, userId }, 'could not create first agents');
    return [];
  }
}

/**
 * The tick-box flow's seeding. Every kind they ticked becomes a search that is
 * actually running, and each is scored straight away — inserting a row runs no
 * search, which is exactly why the migration-seeded ones all read "0 potential
 * matches" on 3 Aug.
 *
 * Never throws: a member must not lose the onboarding they just finished
 * because a search could not be scored.
 */
export async function createAgentsFromAnswers(
  userId: string,
  meetKeys: MeetKey[],
  intent: IntentKey,
): Promise<MatchingAgent[]> {
  try {
    const existing = await agentRepo.listAgents(userId, { includeArchived: true });
    const plans = planAgentsFromAnswers(meetKeys, intent, existing.map(a => a.label));
    const made: MatchingAgent[] = [];
    for (const plan of plans) {
      const agent = await agentRepo.createAgent(userId, plan);
      made.push(agent);
      await recomputeAgent(agent).catch(err =>
        logger.warn({ err, agentId: agent.id }, 'search will be scored on next open'));
    }
    if (made.length) logger.info({ userId, labels: made.map(a => a.label) }, 'searches created from tick-box answers');
    return made;
  } catch (err) {
    logger.error({ err, userId }, 'could not create searches from answers');
    return [];
  }
}

// ─── Onboarding v2 (Shradha's brief, 19 Oct 2026) ───────────────────────────
//
// One search per kind of person ticked, all searching (the member chose each
// on purpose, as in v1; since the 25 Oct review there is no limit on how
// many). Q1's own words make none since 27 Nov 2026: For You already matches
// on them (who_i_want_to_meet), and an own-words search made before then is
// kept, reworded with the words, and paused when they are gone. The first search
// is scored before the confirm answers and the rest after it, so ticking every
// kind never makes the member wait. Searches are matched to answers by the KEY
// recorded on them (intent.meetKey), never by label, which the member may
// reword. A search v1 made counts for the v2 kind it maps to, so moving to v2
// with the same answers makes no duplicates. When the answers change, a search
// onboarding made whose key is gone is paused, never deleted, and marked as
// paused by onboarding (intent.pausedBy); only a search carrying that mark is
// resumed when its key comes back. A search the member paused or archived
// themselves stays as they left it, whatever a confirm says.

const V2_SOURCE = 'onboarding_v2';
/** matching_agents.label is VARCHAR(80). */
const LABEL_MAX = 80;

/** Which v2 kind a search onboarding made stands for, or null when none. */
function v2KeyOf(a: OnboardingAgentRef): MeetV2Key | null {
  const key = typeof a.intent.meetKey === 'string' ? a.intent.meetKey : '';
  if (a.intent.source === V2_SOURCE) return isMeetV2Key(key) ? key : null;
  if (a.intent.source === 'tickbox_v1') return isMeetV1Key(key) ? MEET_V1_TO_V2[key] : null;
  return null;
}

const ownWordsLabel = (words: string) => title(clipAtWord(words, LABEL_MAX) ?? words);

export interface V2SearchPlan {
  create: AgentPlan[];
  resume: string[];
  reword: Array<{ id: string; label: string; wantText: string; intent: Record<string, unknown> }>;
  pause: string[];
}

/** Pure: what a member's v2 meet answers do to the searches onboarding already made for them. */
export function planSearchesFromV2Answers(
  meetKeys: MeetV2Key[],
  meetOther: string | null,
  existing: OnboardingAgentRef[],
): V2SearchPlan {
  const own = (meetOther ?? '').trim();
  // Q1's own words are matched on For You through their want text, so they make no search of their own (27 Nov
  // 2026): only the ticked kinds are made. An own-words search made before then is kept while there are words.
  const wanted = new Set<MeetV2Key>(meetKeys.filter(k => k !== 'meet_other'));
  if (own.length > 0) wanted.add('meet_other');
  const covered = new Set<MeetV2Key>();
  const plan: V2SearchPlan = { create: [], resume: [], reword: [], pause: [] };

  for (const a of existing) {
    // Only searches onboarding made are its to pause or reword.
    if (a.intent.source !== V2_SOURCE && a.intent.source !== 'tickbox_v1') continue;
    const key = v2KeyOf(a);
    if (!key || !wanted.has(key)) {
      if (a.status === 'active') plan.pause.push(a.id);
      continue;
    }
    covered.add(key);
    if (a.status === 'archived') continue;
    if (key === 'meet_other' && a.intent.text !== own) {
      plan.reword.push({
        id: a.id, label: ownWordsLabel(own), wantText: own,
        intent: { source: V2_SOURCE, meetKey: 'meet_other', text: own },
      });
    }
    // Only what onboarding itself paused: never undo the member's own pause.
    if (a.status === 'paused' && a.intent.pausedBy === 'onboarding') plan.resume.push(a.id);
  }

  for (const key of wanted) {
    if (covered.has(key) || key === 'meet_other') continue;
    const sig = MEET_V2_SIGNALS[key];
    plan.create.push({
      label: sig.agentLabel,
      wantText: sig.wantText,
      matchingTags: expandWantTags([...sig.tags]),
      status: 'active',
      intent: { source: V2_SOURCE, meetKey: key },
    });
  }
  return plan;
}

export interface V2SearchResult {
  agent: MatchingAgent;
  change: OnboardingV2SearchChange;
}

/** Score searches one after another. A search that fails to score is scored when it is next opened. */
async function scoreInTurn(agents: MatchingAgent[]): Promise<void> {
  for (const agent of agents) {
    await recomputeAgent(agent).catch(err =>
      logger.warn({ err, agentId: agent.id }, 'search will be scored on next open'));
  }
}

/**
 * Score these searches once the request has answered, then tell the member's
 * screens (their searches and For You read user:<id>), as every background job
 * does. Never rejects into anything.
 */
function scoreAfterTheResponse(userId: string, agents: MatchingAgent[]): void {
  setImmediate(() => {
    scoreInTurn(agents)
      .then(() => fanoutUserEntity(userId))
      .catch(err => logger.error({ err, userId }, 'scoring onboarding searches after the response failed'));
  });
}

/**
 * Apply a member's v2 answers to their searches: pause, reword, resume and
 * create as planned, then score each search that is now searching with new
 * words or after a pause. Inserting a row runs no search, which is why the
 * migration-seeded ones all read "0 potential matches" on 3 Aug. Every search
 * reloads every candidate, and with no limit a member can tick every kind, so
 * the first is scored before this returns and the rest after the response.
 *
 * Never throws: a member must not lose the onboarding they just finished
 * because a search could not be made or scored.
 */
export async function syncSearchesFromV2Answers(
  userId: string,
  meetKeys: MeetV2Key[],
  meetOther: string | null,
): Promise<V2SearchResult[]> {
  try {
    const plan = planSearchesFromV2Answers(meetKeys, meetOther, await agentRepo.listOnboardingAgents(userId));
    // One entry per search: its final state, and the change that matters most.
    const results = new Map<string, V2SearchResult>();
    const note = (agent: MatchingAgent | null, change: OnboardingV2SearchChange) => {
      if (!agent) return;
      const prior = results.get(agent.id)?.change;
      results.set(agent.id, { agent, change: prior === 'updated' ? 'updated' : change });
    };

    for (const id of plan.pause) note(await agentRepo.pauseForOnboarding(id, userId), 'paused');
    for (const r of plan.reword) note(await agentRepo.rewordAgent(r.id, userId, r), 'updated');
    for (const id of plan.resume) note(await agentRepo.setStatus(id, userId, 'active'), 'resumed');
    for (const p of plan.create) note(await agentRepo.createAgent(userId, p), 'created');

    const out = [...results.values()];
    const searching = out.filter(r => r.change !== 'paused' && r.agent.status === 'active').map(r => r.agent);
    await scoreInTurn(searching.slice(0, 1));
    if (searching.length > 1) scoreAfterTheResponse(userId, searching.slice(1));
    if (out.length) logger.info({ userId, changes: out.map(r => `${r.change}:${r.agent.label}`) }, 'searches synced from onboarding v2 answers');
    return out;
  } catch (err) {
    logger.error({ err, userId }, 'could not sync searches from onboarding v2 answers');
    return [];
  }
}
