// ─── Session Service ─────────────────────────────────────────────────────────
// Handles session CRUD, participant registration, and session state management.

import { v4 as uuid } from 'uuid';
import type { PoolClient } from 'pg';
import { query, transaction } from '../../db';
import logger from '../../config/logger';
import {
  Session, SessionParticipant, SessionConfig, SessionStatus,
  ParticipantStatus, CreateSessionInput, UpdateSessionInput, SessionConfigInput, EventInputIssue,
  UserRole, hasRoleAtLeast, ErrorCode, ErrorCodes, EventFormat, PodType, PodStatus,
  resolveEventFormat, normaliseConfig, checkEventInput, valuesFromConfig, formatRefusal,
  liveKindOf, eventDurationMinutes, missingRequired, IN_PERSON_ENABLED_CLIENTS, type SessionCircle,
  type EventPublication,
  type AdmittedVia, type EventAnswers,
  canonicalTimeZone, eventZone, FALLBACK_TIME_ZONE,
} from '@rsn/shared';
import { eventImageUrl } from './event-image-url';
import { NotFoundError, ConflictError, ForbiddenError, AppError, ValidationError } from '../../middleware/errors';
import * as podService from '../pod/pod.service';
import { assertMayJoinInnerPod } from '../pods/pod-parent-gate';
import { syncPodChat, tellPodChatChange, type PodChatChange } from '../dm/pod-chat.service';
import { activeMemberSql } from '../users/active-member';
import { assertGuestMayRegister } from './guest-registration';
import { APPROVAL_POD_EVENT_REFUSAL, approvalPodOutsiderSql } from './session-access';
import { assertTemplateChoice, templateKeepable } from '../matching/matching-template-choice';
import { assertVideoRoom } from './video-room';
import { LIVE_STATUSES, tokenMainRoomOf } from './main-room';
import {
  admittedViaOf, archivedEventsSql, canRegister, capacityTakenSql, eventCapacitySql, eventListedForSql, publicEventsSql,
  readEventAccessFacts, runsEvent, visibleEventsSql, waitlistAheadSql,
} from './event-access';
import { applyRegistrationGroups } from './event-groups.service';
import { applyRegistrationAnswers } from './event-questions.service';
import { ensureCallCode } from './call-link.service';
import { ensureEventLink, ensureEventLinkIn, fanoutEventLink, platformNameRefusal } from './event-link.service';
import { announceCircleEvent, assertMayClearCircle, assertMayScheduleForCircle } from '../circle/circle-events.service';
import { notifyEventRescheduled } from './event-notices';
import { emitEventAuditChanged, recordEventAudit } from '../audit/event-audit';

// ─── Column helpers ─────────────────────────────────────────────────────────

const SESSION_COLUMNS = `
  id, pod_id AS "podId", title, description, scheduled_at AS "scheduledAt",
  started_at AS "startedAt", ended_at AS "endedAt", status,
  current_round AS "currentRound", config, host_user_id AS "hostUserId",
  lobby_room_id AS "lobbyRoomId",
  host_visibility_mode AS "hostVisibilityMode",
  event_format AS "format",
  visibility,
  circle_id AS "circleId",
  publication,
  published_at AS "publishedAt",
  registration_opens_at AS "registrationOpensAt",
  archived_at AS "archivedAt",
  cancelled_at AS "cancelledAt",
  cancel_reason AS "cancelReason",
  timezone,
  link_name AS "linkName",
  (image_blob IS NOT NULL) AS "hasImage", image_updated_at AS "imageUpdatedAt",
  created_at AS "createdAt", updated_at AS "updatedAt"
`;

/** A sessions row as SESSION_COLUMNS reads it: whether there is an image and when it changed, not yet its address. */
type SessionRow = Omit<Session, 'imageUrl'> & { hasImage?: boolean | null; imageUpdatedAt?: Date | string | null };

/**
 * Part 3 Task 1: the one mapper that gives every Session-shaped answer its image's address (eventImageUrl), in place
 * of the two columns it is made from, and its zone as every other surface sends it (fix round 1, M1): canonical, and
 * UTC for a stored name the runtime does not know (the backfill took any name pg_timezone_names lists).
 */
export function withEventImageUrl<T extends SessionRow>(
  row: T,
): Omit<T, 'hasImage' | 'imageUpdatedAt' | 'timezone'> & { timezone: string; imageUrl: string | null } {
  const { hasImage, imageUpdatedAt, timezone, ...rest } = row;
  return { ...rest, timezone: eventZone(timezone), imageUrl: eventImageUrl(row.id, !!hasImage, imageUpdatedAt ?? null) };
}

/** Part 3 Task 1: the refusal for a zone that is not a real IANA zone, at the field. */
export const EVENT_ZONE_REFUSAL = "Choose the event's time zone from the list.";

/** The zone sent, spelled as the runtime spells it, or a 400 in the forms' words. */
function eventZoneOrRefuse(zone: string): string {
  const canonical = canonicalTimeZone(zone);
  if (!canonical) throw new ValidationError(EVENT_ZONE_REFUSAL, { timezone: [EVENT_ZONE_REFUSAL] });
  return canonical;
}

/** A new event's zone when none is sent: the host's own (users.timezone, never checked on the profile form) when real, else UTC. */
async function hostZone(userId: string): Promise<string> {
  const found = await query<{ timezone: string | null }>(`SELECT timezone FROM users WHERE id = $1`, [userId]);
  return canonicalTimeZone(found.rows[0]?.timezone) ?? FALLBACK_TIME_ZONE;
}

// ─── Event format (26 Oct 2026) ─────────────────────────────────────────────

/**
 * Refuses a format the pod's type does not hold, or one not offered yet: 400 EVENT_FORMAT_NOT_ALLOWED, at the field.
 * The server accepts every format any form offers, In person included (30 Oct 2026): production's form never sends
 * it, because it never offers it.
 */
function assertFormatAllowed(podType: PodType, format: EventFormat): void {
  const refusal = formatRefusal(podType, format, IN_PERSON_ENABLED_CLIENTS);
  if (refusal) throw new AppError(400, ErrorCodes.EVENT_FORMAT_NOT_ALLOWED, refusal, { format: [refusal] });
}

/** 400 VALIDATION_ERROR when there is anything to say, each problem at its field. */
function throwIfIssues(issues: EventInputIssue[]): void {
  if (issues.length === 0) return;
  const details: Record<string, string[]> = {};
  for (const issue of issues) (details[issue.field] ??= []).push(issue.message);
  throw new ValidationError(issues[0].message, details);
}

/**
 * An explicit format: every setting the event will be stored with must be inside the format's limits, and a
 * setting it cannot do without (an in-person event's place) must be there.
 */
function assertEventInput(format: EventFormat, storedConfig: Record<string, unknown>): void {
  const values = valuesFromConfig(format, storedConfig);
  throwIfIssues([...missingRequired(format, values), ...checkEventInput(format, values)]);
}

/**
 * The settings only the new event forms send: a round length in minutes, a meeting's length and an in-person
 * event's place. Production's old form never sends them, so they are checked even when no format is sent; its own
 * settings (a "Video Meeting" for 500 people, by default) stay unchecked on that path, exactly as before. A
 * setting the event's format does not have is not checked here: normaliseConfig never stores it. What the format
 * cannot do without is required on this path too (30 Oct 2026): config.eventType names a format only when the
 * config carries it (resolveEventFormat), so a copy of an old row tagged physical_event is never a place-less event.
 */
const FORM_ONLY_SETTINGS = ['roundMinutes', 'durationMinutes', 'location'] as const;

function assertFormOnlySettings(
  format: EventFormat, config: SessionConfigInput | undefined, storedConfig: Record<string, unknown>,
): void {
  const sent: Record<string, unknown> = {};
  for (const key of FORM_ONLY_SETTINGS) {
    if (config?.[key] !== undefined) sent[key] = config[key];
  }
  throwIfIssues([...missingRequired(format, valuesFromConfig(format, storedConfig)), ...checkEventInput(format, sent)]);
}

const PARTICIPANT_COLUMNS = `
  session_participants.id, session_id AS "sessionId", user_id AS "userId", session_participants.status,
  joined_at AS "joinedAt", left_at AS "leftAt", current_room_id AS "currentRoomId",
  is_no_show AS "isNoShow", rounds_completed AS "roundsCompleted",
  session_participants.created_at AS "createdAt"
`;

// ─── Session CRUD ───────────────────────────────────────────────────────────

/** Why a pod that is not active takes no new event, in a member's words. */
function podNotActiveSentence(status: PodStatus): string {
  if (status === PodStatus.ARCHIVED) return 'This pod is archived, so no new events can be scheduled in it.';
  if (status === PodStatus.SUSPENDED) return 'This pod is suspended, so no new events can be scheduled in it.';
  return 'This pod is not open yet, so no events can be scheduled in it.';
}

/** The date of a monthly series an event is (event-series.service.ts). The pair is unique, so a date is made once. */
export interface SeriesDate { seriesId: string; day: string }

export async function createSession(userId: string, input: CreateSessionInput, userRole?: UserRole, series?: SeriesDate): Promise<Session> {
  // Verify pod exists (will throw NotFoundError if not)
  const pod = await podService.getPodById(input.podId);

  // Admins can create events in any pod; others must be director or host
  const isAdmin = userRole && hasRoleAtLeast(userRole, UserRole.ADMIN);
  if (!isAdmin) {
    const memberRole = await podService.getMemberRole(input.podId, userId);
    if (!memberRole || !['director', 'host'].includes(memberRole)) {
      throw new ForbiddenError('Only pod directors and hosts can create events');
    }
  }

  // RSN's own link name ("rsn") is a platform admin's to give (controller ruling, 12 Nov 2026), refused before anything is written.
  const reservedName = platformNameRefusal(input.linkName, !!isAdmin);
  if (reservedName) throw reservedName;

  // Only an active pod takes a new event (H2b item 5, 26 Oct 2026). The forms offer active pods only; this is the
  // server's own check, so an archived, suspended or draft pod's id scheduled nothing.
  if (pod.status !== PodStatus.ACTIVE) {
    throw new ConflictError(ErrorCodes.POD_NOT_ACTIVE, podNotActiveSentence(pod.status));
  }

  // 26 Oct 2026 — the event's format. An explicit one must be held by the pod's type and offered, with its
  // settings inside the format's limits. Production's old form sends none: an offered config.eventType is
  // honoured with no pod or limit check (option O1), anything else is speed networking, exactly as before.
  const explicit = input.format !== undefined;
  const format = input.format ?? resolveEventFormat({ config: input.config });
  if (explicit) assertFormatAllowed(pod.podType, format);
  const sessionConfig = normaliseConfig(format, input.config);
  if (explicit) assertEventInput(format, sessionConfig);
  else assertFormOnlySettings(format, input.config, sessionConfig);
  // 30 Oct 2026 — who should meet whom: a preset for anyone, any template for a platform admin. A form that sends the
  // format chose it, so a choice it may not make is refused; a body with no format (production's Duplicate, its old
  // forms) carries a stored config as it is, so a template that cannot be kept is dropped instead (fix round 1).
  if (explicit) await assertTemplateChoice(sessionConfig.matchingTemplateId, !!isAdmin);
  else if (!(await templateKeepable(sessionConfig.matchingTemplateId, !!isAdmin))) delete sessionConfig.matchingTemplateId;

  // T13 (1 Nov 2026, L20): an event for a whole circle. The pod rule above still holds; on top of it, the circle
  // exists, is not archived and is run by this person. With no visibility sent it is private: the circle's members
  // (and the pod's) and the people invited. Production's form sends no circleId: nothing here runs.
  const circle = input.circleId ? await assertMayScheduleForCircle(input.circleId, userId, userRole, input.podId) : null;
  const visibility = input.visibility ?? (circle ? 'private' : null);

  const sessionId = uuid();
  // Part 2 Task 2 (D1): a draft is seen only by the people who run it until it is published. Production's form sends
  // neither field: the event is published at once, as today, and registration opens with it.
  const publication: EventPublication = input.publication ?? 'published';
  const registrationOpensAt = input.registrationOpensAt ?? null;
  // Part 3 Task 1 (K1): the zone sent (the new forms), else the host's own when real, else UTC. Production's form sends
  // none. scheduledAt is an instant either way: the zone only says which clock its times are written on.
  const timezone = input.timezone !== undefined ? eventZoneOrRefuse(input.timezone) : await hostZone(userId);

  const result = await query<SessionRow>(
    `INSERT INTO sessions (id, pod_id, title, description, scheduled_at, config, host_user_id, event_format, visibility, circle_id,
                           publication, published_at, registration_opens_at, timezone${series ? ', series_id, series_day' : ''})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, CASE WHEN $11::text = 'published' THEN NOW() END, $12, $13${series ? ', $14, $15' : ''})
     RETURNING ${SESSION_COLUMNS}`,
    [
      sessionId,
      input.podId,
      input.title,
      input.description || null,
      input.scheduledAt,
      JSON.stringify(sessionConfig),
      userId,
      format,
      // T11 (1 Nov 2026): who can join. Production's form sends none: NULL, the event follows its pod as before.
      visibility,
      circle?.id ?? null,
      publication,
      registrationOpensAt,
      timezone,
      ...(series ? [series.seriesId, series.day] : []),
    ]
  );

  // Auto-register the host as a participant
  await query(
    `INSERT INTO session_participants (session_id, user_id, status) VALUES ($1, $2, 'registered')
     ON CONFLICT (session_id, user_id) DO NOTHING`,
    [sessionId, userId]
  );

  // Part 2 Task 6: the event's RSN Call link exists from the start. Best-effort: a failure here never undoes the
  // event, and the link's first read gives it a code instead (ensureCallCode).
  try {
    await ensureCallCode(sessionId);
  } catch (err) {
    logger.warn({ err, sessionId }, 'createSession: call code not set yet; the first read of the link sets it');
  }
  // The event link (Stefan, 11 Nov 2026): the name chosen (checked by the route), else the default; the next number;
  // a tail when the event is not public. Best-effort as above: the link's first read gives it one instead (with the
  // default name), and the reply below carries the name it got.
  let linkName: string | null = null;
  try {
    linkName = (await ensureEventLink(sessionId, input.linkName)).name;
  } catch (err) {
    logger.warn({ err, sessionId }, 'createSession: event link not set yet; the first read of the link sets it');
  }

  // The circle's members are rung (no email) and their pages told. A draft rings nobody: publishing it does.
  if (circle && publication === 'published') await announceCircleEvent({ sessionId, actorId: userId, circle });

  logger.info({ sessionId, podId: input.podId, userId, circleId: circle?.id }, 'Session created');
  return withEventImageUrl(linkName ? { ...result.rows[0], linkName } : result.rows[0]);
}

export async function getSessionById(sessionId: string): Promise<Session> {
  const result = await query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = $1`,
    [sessionId]
  );

  if (result.rows.length === 0) {
    throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
  }
  return withEventImageUrl(result.rows[0]);
}

export async function updateSession(sessionId: string, userId: string, input: UpdateSessionInput, userRole?: UserRole): Promise<Session> {
  const session = await getSessionById(sessionId);

  // Admin/super_admin or session host can update
  const isAdmin = userRole && hasRoleAtLeast(userRole, UserRole.ADMIN);
  if (!isAdmin && session.hostUserId !== userId) {
    throw new ForbiddenError('Only the host of the event can change it');
  }

  // Cannot update once started
  if (session.status !== SessionStatus.SCHEDULED) {
    throw new AppError(400, 'SESSION_ALREADY_STARTED', 'Cannot update an event that has already started');
  }

  // RSN's own link name is a platform admin's to give; an event that already has it keeps it on any edit.
  const reservedName = platformNameRefusal(input.linkName !== session.linkName ? input.linkName : undefined, !!isAdmin);
  if (reservedName) throw reservedName;

  // 26 Oct 2026 — a scheduled event may switch to another format its pod holds. Keeping its format needs no
  // pod check, so an event survives a later change of its pod's type. Production's old edit form sends no
  // format: the event keeps the one it has.
  const currentFormat = resolveEventFormat(session);
  const nextFormat = input.format ?? currentFormat;
  const formatChanges = nextFormat !== currentFormat;
  if (formatChanges) {
    const pod = await podService.getPodById(session.podId);
    assertFormatAllowed(pod.podType, nextFormat);
  }

  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIdx = 1;

  if (input.title) {
    setClauses.push(`title = $${paramIdx}`);
    values.push(input.title);
    paramIdx++;
  }

  if (input.description !== undefined) {
    setClauses.push(`description = $${paramIdx}`);
    values.push(input.description);
    paramIdx++;
  }

  if (input.scheduledAt) {
    setClauses.push(`scheduled_at = $${paramIdx}`);
    values.push(input.scheduledAt);
    paramIdx++;
  }

  if (input.config || formatChanges) {
    const currentConfig = typeof session.config === 'string'
      ? JSON.parse(session.config as unknown as string)
      : session.config;
    // An edit keeps every setting it does not change; a format switch starts from the new format's defaults.
    const merged = formatChanges ? { ...input.config } : { ...currentConfig, ...input.config };
    const newConfig = normaliseConfig(nextFormat, merged);
    if (input.format !== undefined) assertEventInput(nextFormat, newConfig);
    else assertFormOnlySettings(nextFormat, input.config, newConfig);
    // A template the event already had stays without a check (one stored before ids were checked included); a new
    // choice is checked as on create: refused from a form that sends the format, and from a body with none (production's
    // edit form) not taken, so the event keeps the template it had (fix round 1).
    if (newConfig.matchingTemplateId !== currentConfig?.matchingTemplateId) {
      if (input.format !== undefined) await assertTemplateChoice(newConfig.matchingTemplateId, !!isAdmin);
      else if (!(await templateKeepable(newConfig.matchingTemplateId, !!isAdmin))) {
        if (currentConfig?.matchingTemplateId === undefined) delete newConfig.matchingTemplateId;
        else newConfig.matchingTemplateId = currentConfig.matchingTemplateId;
      }
    }
    setClauses.push(`config = $${paramIdx}`);
    values.push(JSON.stringify(newConfig));
    paramIdx++;
  }

  if (formatChanges) {
    setClauses.push(`event_format = $${paramIdx}`);
    values.push(nextFormat);
    paramIdx++;
  }

  // T11 (1 Nov 2026): who can join, while the event is scheduled. Going private removes nobody already in.
  if (input.visibility !== undefined && input.visibility !== session.visibility) {
    setClauses.push(`visibility = $${paramIdx}`);
    values.push(input.visibility);
    paramIdx++;
  }

  // T13 (1 Nov 2026): name or clear the circle the event is for, under the create rule: one of that circle's managers
  // (or an admin). Naming one on an event that follows its pod makes it private, as on create, unless a visibility is
  // sent. Clearing it keeps the visibility, so the event stays for its pod's members and the people invited.
  const previousCircleId = session.circleId ?? null;
  const circleChanges = input.circleId !== undefined && input.circleId !== previousCircleId;
  let namedCircle: SessionCircle | null = null;
  if (circleChanges) {
    if (input.circleId) namedCircle = await assertMayScheduleForCircle(input.circleId, userId, userRole, session.podId);
    else if (previousCircleId) await assertMayClearCircle(previousCircleId, userId, userRole);
    setClauses.push(`circle_id = $${paramIdx}`);
    values.push(input.circleId ?? null);
    paramIdx++;
    if (namedCircle && input.visibility === undefined && !session.visibility) {
      setClauses.push(`visibility = $${paramIdx}`);
      values.push('private');
      paramIdx++;
    }
  }

  // Part 3 Task 1 (K1): a new zone for the event's times. The stored instant is kept: the form converts its wall clock
  // in the zone and sends scheduledAt with it, and the server never reinterprets scheduled_at.
  if (input.timezone !== undefined) {
    const zone = eventZoneOrRefuse(input.timezone);
    if (zone !== session.timezone) {
      setClauses.push(`timezone = $${paramIdx}`);
      values.push(zone);
      paramIdx++;
    }
  }

  // The event link follows the edit: a new name, or a visibility or circle that adds or drops its tail
  // (event-link.service.ts says why each rule is as it is). After the row's own write and in the same transaction, so the
  // tail reads the new access and a link that cannot be written leaves nothing of the edit saved (review M4).
  const linkMayChange = input.linkName !== undefined || input.visibility !== undefined || circleChanges;

  if (setClauses.length === 0) {
    if (!linkMayChange) return session;
    const parts = await ensureEventLink(sessionId, input.linkName);
    return { ...session, linkName: parts.name };
  }

  values.push(sessionId);
  const updateSql = `UPDATE sessions SET ${setClauses.join(', ')} WHERE id = $${paramIdx} RETURNING ${SESSION_COLUMNS}`;
  let linkChanged = false;
  const updated = linkMayChange
    ? await transaction(async (client) => {
      const saved = await client.query<SessionRow>(updateSql, values);
      const link = await ensureEventLinkIn(client, sessionId, input.linkName);
      linkChanged = link.changed;
      return { rows: saved.rows.map((r) => ({ ...r, linkName: link.parts.name })) };
    })
    : await query<SessionRow>(updateSql, values);
  if (linkChanged) void fanoutEventLink(sessionId);
  const result = { rows: updated.rows.map(withEventImageUrl) };

  // A draft's circle is told nothing yet (Part 2 Task 2): publishing it rings the circle it names then.
  if (circleChanges && session.publication !== 'draft') {
    await announceCircleEvent({ sessionId, actorId: userId, circle: namedCircle, previousCircleId });
  }

  // Part 2 Task 10: a published event whose start moved tells the people who hold a place, except whoever moved it.
  // A draft has told nobody, so it moves quietly. Dark until EVENT_COMMS is 'on' (the notice checks), and never the
  // reason this edit waits or fails: it sends in the background and logs what it cannot send.
  // An event given its first time (no previous start) is not a move: nobody is told "it was ..."; the reminders cover it.
  // session.publication comes from SESSION_COLUMNS in getSessionById above, so a draft never gets here.
  const movedTo = result.rows[0].scheduledAt;
  const movedFrom = session.scheduledAt;
  if (session.publication === 'published' && input.scheduledAt && movedFrom && movedTo
    && new Date(movedTo).getTime() !== new Date(movedFrom).getTime()) {
    // Part 3 Task 1 fix round 1 (M2): the old time is written in the zone it had, should this edit change the zone too.
    void notifyEventRescheduled(sessionId, new Date(movedFrom), new Date(movedTo), userId, session.timezone);
  }

  return result.rows[0];
}

export async function listSessions(params: {
  podId?: string;
  userId?: string;
  isAdmin?: boolean;
  status?: SessionStatus;
  page?: number;
  pageSize?: number;
  /** Part 2 Task 2: who is asking. The route always passes it; a pod's list is then held to the lifecycle rule below. */
  viewerId?: string;
  /** Part 2 Task 2: the viewer is a platform admin, who sees every event, drafts included, in every list. */
  viewerIsAdmin?: boolean;
  /**
   * Part 2 Task 2: the archived events instead of the default list. A member gets the ones they ran or held a place
   * in; an admin gets every archived event.
   */
  archived?: boolean;
}): Promise<{ sessions: Session[]; total: number }> {
  const page = params.page || 1;
  const pageSize = Math.min(params.pageSize || 20, 100);
  const offset = (page - 1) * pageSize;
  const archived = params.archived === true;

  let whereClause = 'WHERE 1=1';
  const values: unknown[] = [];
  let paramIdx = 1;

  if (params.podId) {
    whereClause += ` AND s.pod_id = $${paramIdx}`;
    values.push(params.podId);
    paramIdx++;
    // Part 2 Task 2 (D1): a member reading a pod's events sees no one else's draft and no archived event (unless they
    // asked for the archived ones they took part in). An admin's pod list is today's, archived filter aside.
    if (params.viewerId && !params.viewerIsAdmin) {
      whereClause += ` AND ${archived ? archivedEventsSql('s', `$${paramIdx}`) : eventListedForSql('s', `$${paramIdx}`)}`;
      values.push(params.viewerId);
      paramIdx++;
    } else if (archived) {
      whereClause += ' AND s.archived_at IS NOT NULL';
    }
  } else if (params.isAdmin) {
    // Admins see all sessions across all pods (Part 2 Task 2: drafts and archived ones too, or only the archived ones)
    if (archived) whereClause += ' AND s.archived_at IS NOT NULL';
  } else if (params.userId) {
    // T2 (1 Nov 2026), D1: the events this member may open, and only those (canViewSession's rule). An
    // invite-only pod's events were listed to everyone, who were then refused on open. T11: an event with its own
    // visibility follows it (a private one is listed only to its audience, invitees and participants); NULL as T2.
    // Part 2 Task 2: visibleEventsSql leaves out other people's drafts and every archived event; the archived list is
    // the archived events they ran or held a place in.
    whereClause += ` AND ${archived ? archivedEventsSql('s', `$${paramIdx}`) : visibleEventsSql('s', `$${paramIdx}`)}`;
    values.push(params.userId);
    paramIdx++;
  } else {
    // Nobody asking: only public pods' events (D1: an invite-only pod's events open to nobody outside it). Nobody
    // asking has taken part in nothing, so has no archived list.
    whereClause += archived ? ' AND FALSE' : ` AND ${publicEventsSql('s')}`;
  }

  if (params.status) {
    whereClause += ` AND s.status = $${paramIdx}`;
    values.push(params.status);
    paramIdx++;
  }

  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*) as count FROM sessions s ${whereClause}`,
    values
  );
  const total = parseInt(countResult.rows[0].count, 10);

  values.push(pageSize, offset);
  const result = await query<SessionRow & { podName?: string; hostDisplayName?: string }>(
    `SELECT s.id, s.pod_id AS "podId", s.title, s.description, s.scheduled_at AS "scheduledAt",
            s.started_at AS "startedAt", s.ended_at AS "endedAt", s.status,
            s.current_round AS "currentRound", s.config, s.host_user_id AS "hostUserId",
            s.lobby_room_id AS "lobbyRoomId", s.created_at AS "createdAt", s.updated_at AS "updatedAt",
            s.event_format AS "format",
            s.visibility,
            s.circle_id AS "circleId",
            s.publication, s.registration_opens_at AS "registrationOpensAt",
            s.archived_at AS "archivedAt", s.cancelled_at AS "cancelledAt",
            s.timezone, (s.image_blob IS NOT NULL) AS "hasImage", s.image_updated_at AS "imageUpdatedAt",
            p.name AS "podName",
            u.display_name AS "hostDisplayName"
     FROM sessions s
     LEFT JOIN pods p ON s.pod_id = p.id
     LEFT JOIN users u ON s.host_user_id = u.id
     ${whereClause}
     ORDER BY s.scheduled_at DESC
     LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
    values
  );

  return { sessions: result.rows.map(withEventImageUrl), total };
}

// ─── Participant Registration ───────────────────────────────────────────────

/**
 * H1b fix round 1 (26 Oct 2026) — whether a host's personal invite made at `invitedAt` lifts a removal stamped
 * `leftAt`: only an invite made after the removal does (the one way back from a kick); a kick made after the invite
 * stands. A removal with no time on it (written before every removal was stamped) is lifted by any personal invite,
 * so nobody is locked out for good.
 */
function liftedByPersonalInvite(leftAt: Date | null | undefined, invitedAt: Date | null): boolean {
  if (!invitedAt) return false;
  if (!leftAt) return true;
  return new Date(leftAt).getTime() < invitedAt.getTime();
}

/** The participant statuses that hold a place a person is using now (left and no-show come back through a registration). */
const ACTIVE_PLACE_STATUSES: readonly string[] = ['registered', 'checked_in', 'in_lobby', 'in_round'];

const REMOVED_SENTENCE = 'You have been removed from this event by the host';
const ACCOUNT_CLOSED_SENTENCE = 'Your account cannot join events right now.';

/**
 * What a registration may carry. #4B (June-10 debrief) — a kicked (status='removed') user is normally barred from
 * re-entry. The ONLY way back is a FRESH, personal invite from the host. H1b fix round 1 (26 Oct 2026): "fresh" is exact.
 * The invite-accept path passes `personalInviteCreatedAt` when the host made the targeted-email invite, and only a removal
 * made before that moment is lifted: a kick made after it (an old invite the kick's withdrawal missed, or one accepted
 * again) stands. Every other caller (direct join, socket reconnect, shared link) passes nothing → still bounced.
 *   viaInvite              T2 (1 Nov 2026), D2: the invite-accept path is registering someone the host invited, so a pod
 *                          that asks for approval takes them (a shared link records who used it only after the registration).
 *   approvedRequest        T11 (1 Nov 2026): the host has approved this person's request to join an event that asks for
 *                          approval (the approve route), so that event takes them; capacity and their own row still decide.
 *   groupKeys              10 Nov 2026 spec, Part 2 Task 5: the person's answer to an event's required group question,
 *                          written as their own choice in this transaction. An event without groups ignores it.
 *   arrivedThroughCallLink Part 2 Task 6: the person is entering through this event's own RSN Call link (call-entry
 *                          service's enterCall, the only caller that sets it): an event guest may then ask for a place here.
 *   answers                10 Nov 2026 spec, Part 3 Task 5: the person's answers to the event's extra matching questions,
 *                          written in this transaction. An event without questions ignores them.
 */
export interface RegisterOptions {
  personalInviteCreatedAt?: Date;
  viaInvite?: boolean;
  approvedRequest?: boolean;
  groupKeys?: string[];
  arrivedThroughCallLink?: boolean;
  answers?: EventAnswers;
}

/**
 * Part 3 Task 3 — what only the waiting list passes:
 *   overCapacity  an organiser's "Let in now" (admitFromWaitlist): the place is given even though the event is full.
 *   fromWaitlist  the person is being promoted from the event's waiting list (promoteFromWaitlist): an event guest who
 *                 joined the line through the call link may take the place (guestMayRegister's onWaitlist).
 */
export type RegisterTxOptions = RegisterOptions & {
  overCapacity?: boolean;
  fromWaitlist?: boolean;
  /**
   * Fix round 1 (review I-1): called when the recount finds people waiting while a place is free (a promotion that never
   * ran: a restart, a failed pass, a path that freed a place without telling the line). The caller moves the line on
   * once its own transaction is over (lineStalled), so the first arrival heals a stalled event.
   */
  onLineStalled?: () => void;
  /**
   * Decision 18 (29 Nov 2026): a public pod's auto-add put the person in the pod's chat (in this transaction). The
   * caller tells the chat's members once its own transaction has committed (tellPodChatChange).
   */
  onPodChatChange?: (change: PodChatChange) => void;
};

/**
 * Fix round 1 (review I-1): move the waiting list of an event on, in the background, after the caller's transaction (the
 * promotion waits for the capacity lock, so it always reads what that transaction committed). Never throws.
 */
export function lineStalled(sessionId: string): void {
  // Fix round 2 (re-review N-1): coalesced. While one move-on for an event runs in this process, another ask for the same
  // event (a refetch wave from every viewer) does nothing; across instances the promotion only tries the capacity lock
  // (afterPlaceFreed's 'stalled' cause), so nobody queues behind a promotion already running.
  if (linesBeingMovedOn.has(sessionId)) return;
  linesBeingMovedOn.add(sessionId);
  void import('./event-waitlist.service')
    .then((w) => w.afterPlaceFreed(sessionId, 'stalled'))
    .catch((err: unknown) => logger.warn({ err, sessionId }, 'A stalled waiting list could not be moved on (non-fatal)'))
    .finally(() => linesBeingMovedOn.delete(sessionId));
}

/** The events whose stalled line this process is moving on right now (lineStalled). */
const linesBeingMovedOn = new Set<string>();

// S15 (live-test 2026-06-06) — isNewRegistration distinguishes a FRESH
// registration from a re-activation (a 'left'/'no_show' row flipping back to
// 'registered'). The live page auto-registers on every mount, so "Join Live
// Event" / "Join Late" after leaving hit the re-register UPDATE — and the
// route re-sent the "you're registered" confirmation email each time. Only
// fresh INSERTs deserve the email.
export type RegisterResult = SessionParticipant & { isNewRegistration: boolean };

/**
 * Part 3 Task 3 (K3): the one capacity lock per event. Every new place and every promotion takes it, in its own
 * transaction, right before the recount, and holds it to commit; so two people can never take the last place at once
 * and a promotion never fills a place someone else is taking. Transaction-scoped: nothing to release.
 */
export async function lockEventCapacity(client: PoolClient, sessionId: string): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('event-capacity:' || $1::text))`, [sessionId]);
}

/**
 * Fix round 2 (re-review N-1): the same lock, only if nobody holds it (false: a registration or a promotion for this event
 * is running, on any instance, and will see the line itself). For the stalled-line move-on, which must never queue.
 */
export async function tryLockEventCapacity(client: PoolClient, sessionId: string): Promise<boolean> {
  const r = await client.query<{ got: boolean }>(
    `SELECT pg_try_advisory_xact_lock(hashtext('event-capacity:' || $1::text)) AS got`, [sessionId],
  );
  return r.rows[0]?.got === true;
}

/** registerParticipantTx in its own transaction, then the live event's memory (registerParticipantTx says the rules). */
export async function registerParticipant(
  sessionId: string,
  userId: string,
  userRole?: UserRole,
  options?: RegisterOptions,
): Promise<RegisterResult> {
  let stalled = false;
  const podChats: PodChatChange[] = [];
  try {
    const participant = await transaction((client) => registerParticipantTx(client, sessionId, userId, userRole, {
      ...(options ?? {}), onLineStalled: () => { stalled = true; }, onPodChatChange: (c) => { podChats.push(c); },
    }));
    podChats.forEach(tellPodChatChange);
    await syncLiveRegistration(sessionId, userId);
    return participant;
  } finally {
    if (stalled) lineStalled(sessionId);
  }
}

/**
 * Give this person a place, inside the caller's transaction (Part 3 Task 3: registerParticipant wraps it; the waiting
 * list composes it with its own writes under the same lock). The rules, in order:
 *   1. an active account; 2. a draft takes only the people who run it, and registration may open later; 3. a completed
 *   or cancelled event takes nobody; 4. an event guest only where guestMayRegister allows; 5. who may take a place
 *   (canRegister, or a NULL event's pod rules); 6. a removal is terminal (REMOVED_FROM_EVENT, before capacity: a removed
 *   person never hears "full" and is never queued); 7. someone who already holds a place (left, disconnected, no-show)
 *   takes it back with no capacity check and no lock; 8. a new place: the capacity lock, a recount of the places held
 *   (capacityTakenSql), then a place or 409 SESSION_FULL. The people who run the event (host, co-host, admin) and an
 *   organiser's "Let in now" (overCapacity) are never held to capacity. Any place given marks the person's waiting row
 *   promoted, so nobody is both waiting and holding a place.
 */
async function registerParticipantTx(
  client: PoolClient,
  sessionId: string,
  userId: string,
  userRole: UserRole | undefined,
  options: RegisterTxOptions,
): Promise<RegisterResult> {
  const invitedAt = options.personalInviteCreatedAt ?? null;
  const viaInvite = !!options.viaInvite || !!invitedAt;
  // Read session without lock — ON CONFLICT handles concurrent inserts safely.
  // FOR UPDATE was causing cascading timeouts when multiple users register simultaneously (capacity has its own
  // advisory lock, lockEventCapacity, taken only for a new place).
  // Part 2 Task 5: whether the event has matching groups is read in the same row, so an event without them
  // (every event before groups existed) makes exactly the reads it always made.
  // Part 3 Task 3: and whether the account is active, in the same read (a closed or suspended account takes no place).
  // Part 3 Task 5: and whether it asks a required matching question, in the same read (no extra read without one).
  const sessionResult = await client.query<SessionRow & {
    hasEventGroups?: boolean; accountActive?: boolean | null; hasRequiredQuestions?: boolean;
  }>(
    `SELECT ${SESSION_COLUMNS},
            (SELECT ${activeMemberSql('acct')} FROM users acct WHERE acct.id = $2) AS "accountActive",
            EXISTS (SELECT 1 FROM event_matching_questions emq WHERE emq.session_id = sessions.id AND emq.required) AS "hasRequiredQuestions",
            EXISTS (SELECT 1 FROM event_groups eg WHERE eg.session_id = sessions.id) AS "hasEventGroups"
       FROM sessions WHERE id = $1`,
    [sessionId, userId]
  );
  if (sessionResult.rows.length === 0) {
    throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
  }
  const session = sessionResult.rows[0];
  // A missing account reads NULL and is refused too; a row read without the column at all (a test's) reads as before.
  if (session.accountActive === false || session.accountActive === null) {
    throw new AppError(403, ErrorCodes.AUTH_FORBIDDEN, ACCOUNT_CLOSED_SENTENCE);
  }

  // Part 2 Task 2 (D1): a draft takes nobody but the people who run it, and answers everyone else exactly as an id
  // that does not exist. An event whose registration opens later holds back everyone it would take, at any
  // visibility, until then. A published event with no opening time (every existing one) reads nothing more here.
  const opensLater = !!session.registrationOpensAt && new Date(session.registrationOpensAt).getTime() > Date.now()
    && session.status !== SessionStatus.COMPLETED && session.status !== SessionStatus.CANCELLED;
  if (session.publication === 'draft' || opensLater) {
    const facts = await readEventAccessFacts(sessionId, userId, (text, params) => client.query(text, params));
    if (!facts) throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
    if (facts.publication === 'draft' && !runsEvent(facts, userRole)) {
      throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
    }
    // Fix round 1 (review M4): the whole rule, so someone the event would refuse anyway (private, a closed circle, an
    // approval event, a private pod) hears that refusal, and only someone it would take hears the opening time.
    if (opensLater) {
      const decision = canRegister(facts, userRole, { viaInvite, approvedRequest: !!options.approvedRequest });
      if (!decision.ok) throw new AppError(decision.status, decision.code as ErrorCode, decision.message);
    }
  }

  // Check session is open for registration
  const closedStatuses: SessionStatus[] = [SessionStatus.COMPLETED, SessionStatus.CANCELLED];
  if (closedStatuses.includes(session.status)) {
    throw new AppError(400, 'SESSION_NOT_SCHEDULED', 'This event is no longer accepting participants');
  }

  // Part 2, Task 3 (fix round 1): an event guest takes a place only where guestMayRegister allows (the event they
  // came in through, or one where they already hold a row), on every way in. Members pass on the cached gate.
  // Part 2, Task 4: an event with an admission mode also lets in a guest it has entitled (guestMayRegister c).
  // Part 3 Task 3: and a guest promoted from the event's waiting list (fromWaitlist; guestMayRegister's onWaitlist).
  const { isGuest } = await assertGuestMayRegister((text, params) => client.query(text, params), sessionId, userId, {
    approvedRequest: !!options.approvedRequest, arrivedThroughCallLink: !!options.arrivedThroughCallLink,
    fromWaitlist: !!options.fromWaitlist,
  });

  const isAdmin = !!userRole && hasRoleAtLeast(userRole, UserRole.ADMIN);

  // T11 (1 Nov 2026): an event with its own visibility follows the one rule (event-access.ts) and never adds
  // anyone to its pod. A NULL event follows its pod's rules below, exactly as before.
  // Part 2 Task 4: an admission mode (never on an event without a visibility: sessions_admission_needs_visibility) is
  // part of the same rule; what gave the place is recorded below.
  let admittedVia: AdmittedVia | null = null;
  if (session.visibility) {
    const facts = await readEventAccessFacts(sessionId, userId, (text, params) => client.query(text, params));
    if (!facts) throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
    const decision = canRegister(facts, userRole, { viaInvite, approvedRequest: !!options.approvedRequest });
    if (!decision.ok) throw new AppError(decision.status, decision.code as ErrorCode, decision.message);
    admittedVia = admittedViaOf(facts, userRole, { viaInvite, approvedRequest: !!options.approvedRequest });
  }

  // Enforce pod visibility rules for session access (admin/super_admin bypass)
  let joinsPublicPod = false;
  const podResult = await client.query(
    `SELECT visibility FROM pods WHERE id = $1`,
    [session.podId]
  );
  if (podResult.rows.length > 0 && !isAdmin && !session.visibility) {
    const podVisibility = podResult.rows[0].visibility;
    const memberResult = await client.query(
      `SELECT role FROM pod_members WHERE pod_id = $1 AND user_id = $2 AND status = 'active'`,
      [session.podId, userId]
    );
    const isMember = memberResult.rows.length > 0;

    if (podVisibility === 'public' && !isMember) {
      // Shirley pilot S2 fix round 2: registering for its event is no way back into a pod an organiser removed them
      // from (their own join of the pod is refused the same way). An organiser's invite readmits them first.
      const mark = await client.query<{ removal_kind: string | null }>(
        `SELECT removal_kind FROM pod_members WHERE pod_id = $1 AND user_id = $2`,
        [session.podId, userId]
      );
      if (mark.rows[0]?.removal_kind === 'removed') throw new ForbiddenError(podService.REMOVED_FROM_EVENT_POD);
      // Auto-add to pod when registering for a session in a public pod. Never an event guest (Part 2, Task 3):
      // they take the event's place only, and never become a pod member. Fix round 1 (review I-3): written where the
      // place is given (joinPublicPod below), after the capacity lock and the recount for a new place, so every path
      // takes the lock before this row (registerOrWaitlist and the promotion do), and a full event writes nothing.
      joinsPublicPod = !isGuest;
      // 22 Nov 2026: a pod inside a main pod whose pods are for its members takes into its events (and so into the pod)
      // only the main pod's members (pod-parent-gate.ts), refused here before any place is given.
      if (joinsPublicPod) await assertMayJoinInnerPod(client, session.podId, userId, 'event');
    } else if ((podVisibility === 'invite_only' || podVisibility === 'private') && !isMember) {
      // For private/invite-only pods, only allow if user has a valid (accepted) invite
      // User must go through acceptInvite() first which adds them to pod + marks invite
      throw new ForbiddenError('You must be a pod member to register for events in a private pod');
    } else if (podVisibility === 'public_with_approval' && !isMember && !viaInvite) {
      // T2 (1 Nov 2026), D2: a pod that asks for approval takes into its events only the people it approved (its
      // active members), the host, a co-host and people invited to the event. Anyone else with the id used to be
      // registered, and so let into the live room. Fix round 1: this gates a NEW place only. Someone who already
      // holds a row (let in before, then out of the pod; a reconnect after a restart) goes on to the row checks
      // below as before: already registered, a recoverable leave, or a terminal removal.
      const outsider = await client.query<{ outsider: boolean }>(
        `SELECT ${approvalPodOutsiderSql('s', '$2')}
                AND NOT EXISTS (SELECT 1 FROM session_participants held WHERE held.session_id = s.id AND held.user_id = $2) AS outsider
           FROM sessions s WHERE s.id = $1`,
        [sessionId, userId],
      );
      if (outsider.rows[0]?.outsider) throw new ForbiddenError(APPROVAL_POD_EVENT_REFUSAL);
    }
  }

  // Their row (with when a removal of theirs was made). Part 3 Task 3 (audit D-d): read before capacity, so a removal
  // is answered as a removal on a full event, and a place someone already holds is never counted against them.
  const existing = await client.query<{ id: string; status: string; left_at: Date | null }>(
    `SELECT id, status, left_at FROM session_participants WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId]
  );
  const existingStatus = existing.rows[0]?.status;
  // H1b fix round 1 — a removal this host's personal invite lifts: one made before the invite. Such a person was in
  // the event, so taking them back is not held to its capacity (a full event would otherwise keep them out for good).
  const readmits = existing.rows[0]?.status === 'removed' && liftedByPersonalInvite(existing.rows[0].left_at, invitedAt);

  // WS2 (27 May remaining work) — kick = banned from re-entry. REMOVED is terminal in the participant state machine;
  // honor it here too. #4B — EXCEPT when re-admitted by a personal host invite made after the removal (readmits).
  if (existingStatus === 'removed' && !readmits) {
    throw new AppError(403, 'REMOVED_FROM_EVENT' as ErrorCode, REMOVED_SENTENCE);
  }
  if (existingStatus && ACTIVE_PLACE_STATUSES.includes(existingStatus)) {
    throw new ConflictError('SESSION_ALREADY_REGISTERED', 'You are already registered for this event');
  }

  // Part 2 Task 5: an event with matching groups writes the group a person chose with their registration. It
  // refuses only a person's own first registration that chose none, because they can choose in the same request
  // (fix round 1, controller ruling: an attendee is never stranded). An approved request, an invite accepted,
  // someone coming back to a place they held, and anyone the organiser adds are let in without a group and wait
  // in the board's basket for the organiser. Only an event with groups reads further.
  const writeGroups = async (ownFirstPlace: boolean): Promise<void> => {
    if (session.hasEventGroups) {
      await applyRegistrationGroups(client, sessionId, userId, userRole, options.groupKeys, ownFirstPlace);
    }
    // Part 3 Task 5: likewise the event's extra matching questions, with the same rule (only a person's own first
    // registration waits for a required answer). Read further only on an event with a required question or when answers
    // came with the registration.
    if (session.hasRequiredQuestions || (options.answers && Object.keys(options.answers).length > 0)) {
      await applyRegistrationAnswers(client, sessionId, userId, userRole, options.answers, ownFirstPlace);
    }
  };

  // The public pod's auto-add (see joinsPublicPod above): once, where the place is given.
  const joinPublicPod = async (): Promise<void> => {
    if (!joinsPublicPod) return;
    joinsPublicPod = false;
    try {
      await client.query(
        `INSERT INTO pod_members (pod_id, user_id, role, status) VALUES ($1, $2, 'member', 'active')
         ON CONFLICT (pod_id, user_id) DO UPDATE SET status = 'active', joined_at = NOW(), left_at = NULL, removal_kind = NULL
           WHERE pod_members.removal_kind IS DISTINCT FROM 'removed'`,
        [session.podId, userId]
      );
    } catch { /* ignore if already member */ }
    // Decision 18: a new member of the pod is in its chat (if it has one) in the same commit.
    const chat = await syncPodChat(client, session.podId, [userId]);
    if (chat) options.onPodChatChange?.(chat);
  };

  if (existingStatus) {
    // A place they already hold (left, disconnected, no-show), or a removal a personal invite lifts: taken back with no
    // capacity check (K3: leaving never gave the place up) and no lock. Controller ruling (fix round 1, review M-1): a
    // removal lifted by the organiser's own personal invite may go over capacity, as before: it is an explicit organiser
    // act, like "Let in now", so it is not held to the line or the capacity.
    await joinPublicPod();
    await writeGroups(false);
    // Re-register. H1b (26 Oct 2026) — guarded like every other status write. An invite accept and the REST register
    // run outside the event's guard, so a kick could land between the read above and this write, which used to undo
    // it. A removed row is written only when its removal was made before the host's personal invite being accepted
    // ($3, the one way back; the invite accept's own insert keeps the same rule): a kick made after the invite stands,
    // nothing is written, and the person is told they were removed.
    const result = await client.query<SessionParticipant>(
      `UPDATE session_participants SET status = 'registered', left_at = NULL, is_no_show = FALSE
       WHERE session_id = $1 AND user_id = $2
         AND (status <> 'removed' OR ($3::timestamptz IS NOT NULL AND (left_at IS NULL OR left_at < $3::timestamptz)))
       RETURNING ${PARTICIPANT_COLUMNS}`,
      [sessionId, userId, invitedAt]
    );
    const retaken = result.rows[0] ? { ...result.rows[0], isNewRegistration: false } : null;
    if (retaken) {
      await endWaiting(client, sessionId, userId);
      return retaken;
    }
    const reread = await client.query<{ status: string }>(
      `SELECT status FROM session_participants WHERE session_id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    if (reread.rows[0]?.status === 'removed') {
      throw new AppError(403, 'REMOVED_FROM_EVENT' as ErrorCode, REMOVED_SENTENCE);
    }
    // Otherwise the row went away meanwhile (an unregister): a new place below, under the lock like any other.
  }

  // A new place. Part 3 Task 3 (K3): under the event's capacity lock, so the recount below is the count the place is
  // given against; then the row is read again, in case this same person's other request took the place while this one
  // waited for the lock (its place is theirs: answered as today's lost insert race, never as "full").
  await lockEventCapacity(client, sessionId);
  const mine = await client.query<SessionParticipant>(
    `SELECT ${PARTICIPANT_COLUMNS} FROM session_participants WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId]
  );
  if (mine.rows[0]) {
    if (mine.rows[0].status === 'removed') throw new AppError(403, 'REMOVED_FROM_EVENT' as ErrorCode, REMOVED_SENTENCE);
    return { ...mine.rows[0], isNewRegistration: false };
  }
  const room = await client.query<{
    taken: number | string | null; capacity: number | string | null; ahead: number | string | null; runs: boolean | null;
  }>(
    `SELECT ${capacityTakenSql('s')} AS taken, ${eventCapacitySql('s')} AS capacity, ${waitlistAheadSql('s', '$2')} AS ahead,
            (s.host_user_id = $2 OR EXISTS (SELECT 1 FROM session_cohosts rc WHERE rc.session_id = s.id AND rc.user_id = $2)) AS runs
       FROM sessions s WHERE s.id = $1`,
    [sessionId, userId]
  );
  const capacityValue = room.rows[0]?.capacity;
  const capacity = capacityValue === null || capacityValue === undefined ? null : Number(capacityValue);
  const taken = Number(room.rows[0]?.taken ?? 0) || 0;
  // The people waiting ahead of this person keep the free places for themselves (the line is first in, first out); an
  // event with nobody waiting reads 0 here, so it fills exactly as before.
  const ahead = Number(room.rows[0]?.ahead ?? 0) || 0;
  // The people who run the event never take a place from anyone (the host and co-hosts are not counted) and are never
  // turned away or queued; an organiser's "Let in now" is let in over capacity on purpose.
  const heldToCapacity = !isAdmin && !room.rows[0]?.runs && !options.overCapacity;
  // Fix round 1 (review I-1): people waiting while a place is free means a promotion is overdue; the caller moves the
  // line on after this transaction (it is moved on even when this person is let in or refused here).
  if (heldToCapacity && capacity !== null && ahead > 0 && taken < capacity) options.onLineStalled?.();
  if (heldToCapacity && capacity !== null && taken + ahead >= capacity) {
    throw new ConflictError('SESSION_FULL', 'This event has reached its maximum participant count');
  }
  await joinPublicPod();

  // Someone promoted from the waiting list answered the group question when they joined it (their keys come with them);
  // one who has none (the event gained groups since) is let in for the organiser to place, as an approval is.
  await writeGroups(!viaInvite && !options.approvedRequest && !options.fromWaitlist);

  // Phase R8 (20 May 2026 — live-test post-mortem). For admin / super_admin
  // users who are NOT the event director, default acting_as_host to FALSE
  // (opt-in as participant) so they don't get stuck on the "Pick how
  // you're joining first" Phase P picker. They can still flip to host
  // mid-event via the Join-as banner.
  const isDirector = session.hostUserId === userId;
  const defaultActingAsHost = (isAdmin && !isDirector) ? false : null;

  // ON CONFLICT DO NOTHING absorbs the race where a concurrent caller
  // inserted the same (session_id, user_id) between our SELECT-existing
  // check above and this INSERT (incident 2026-04-28 11:00:48 UTC, where the lobby page's
  // auto-register fired alongside the invite-accept flow's nested
  // registerParticipant for the same user).
  const insertResult = await client.query<SessionParticipant>(
    `INSERT INTO session_participants (session_id, user_id, status, acting_as_host)
     VALUES ($1, $2, 'registered', $3)
     ON CONFLICT (session_id, user_id) DO NOTHING
     RETURNING ${PARTICIPANT_COLUMNS}`,
    [sessionId, userId, defaultActingAsHost]
  );

  let participant: RegisterResult;
  if (insertResult.rowCount === 0) {
    // Lost the ON CONFLICT race — the concurrent caller's insert is the
    // fresh one (and sends any confirmation); this call is a no-op read.
    const existingRow = await client.query<SessionParticipant>(
      `SELECT ${PARTICIPANT_COLUMNS} FROM session_participants WHERE session_id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    participant = { ...existingRow.rows[0], isNewRegistration: false };
  } else {
    participant = { ...insertResult.rows[0], isNewRegistration: true };
  }
  await finishPlace(client, sessionId, userId, admittedVia);
  logger.info({ sessionId, userId }, 'Participant registered');
  return participant;
}
// Exported here, after its body, so registerParticipant's own source (the wrapper above and this rule) reads as one piece.
export { registerParticipantTx };

/**
 * The writes every new place ends with: what gave it (an event with an admission mode), a pending invite marked
 * accepted, and (Part 3 Task 3) the person's waiting row ended.
 */
async function finishPlace(client: PoolClient, sessionId: string, userId: string, admittedVia: AdmittedVia | null): Promise<void> {
  // Part 2 Task 4: what gave this place on an event with an admission mode. The first answer is kept (a later
  // re-register after leaving keeps how they first came in). An event with no mode writes nothing, as before.
  if (admittedVia) {
    await client.query(
      `UPDATE session_participants SET admitted_via = $3 WHERE session_id = $1 AND user_id = $2 AND admitted_via IS NULL`,
      [sessionId, userId, admittedVia],
    );
  }

  // Sync invite status: if user had a pending invite for this session, mark it accepted
  await client.query(
    `UPDATE invites SET status = 'accepted', accepted_by_user_id = COALESCE(accepted_by_user_id, $1), accepted_at = COALESCE(accepted_at, NOW())
     WHERE session_id = $2 AND status = 'pending' AND (invitee_email = (SELECT email FROM users WHERE id = $1) OR accepted_by_user_id = $1)`,
    [userId, sessionId]
  );

  await endWaiting(client, sessionId, userId);
}

/**
 * Part 3 Task 3: a place given ends the person's waiting row (promoted), so nobody is both waiting and holding a place.
 * A place taken back (left, no-show, a removal lifted by a personal invite) runs only this, as it ran nothing before.
 */
async function endWaiting(client: PoolClient, sessionId: string, userId: string): Promise<void> {
  await client.query(
    `UPDATE event_waitlist SET status = 'promoted', decided_at = NOW(), updated_at = NOW()
      WHERE session_id = $1 AND user_id = $2 AND status = 'waiting'`,
    [sessionId, userId],
  );
}

/**
 * Phase 2A (5 May spec) — if the session is currently live (has an active orchestrator), sync the in-memory state
 * machine so reads observe the (re-)registration immediately. The DB row is already written; persistToDb:false avoids a
 * redundant UPDATE. Failure here is logged-but-ignored because the periodic reconciler will catch any drift on its next
 * tick. Call it after the place's transaction has committed (registerParticipant, the waiting list's promotion).
 */
export async function syncLiveRegistration(sessionId: string, userId: string): Promise<void> {
  try {
    const { activeSessions } = await import('../orchestration/state/session-state');
    if (activeSessions.has(sessionId)) {
      // A removal memory holds is lifted by the invite path once its own writes are done (readmitAfterPersonalInvite):
      // the transition below is refused for it, as every way out of REMOVED is.
      const { transitionParticipant, ParticipantState } = await import('../orchestration/state/participant-state-machine');
      await transitionParticipant(sessionId, userId, ParticipantState.REGISTERED, { persistToDb: false });
    }
  } catch (err) {
    logger.warn({ err, sessionId, userId }, 'registerParticipant: in-memory state-machine sync failed (DB write committed; reconciler will fix on next tick)');
  }
}

export async function unregisterParticipant(sessionId: string, userId: string): Promise<void> {
  const session = await getSessionById(sessionId);

  // Block unregister only for completed/cancelled events
  if (session.status === SessionStatus.COMPLETED || session.status === SessionStatus.CANCELLED) {
    throw new AppError(400, 'SESSION_IN_PROGRESS', 'Cannot unregister from a completed or cancelled event');
  }

  // Actually DELETE the row — user is fully unregistered, must re-register to rejoin
  const result = await query(
    `DELETE FROM session_participants
     WHERE session_id = $1 AND user_id = $2 AND status != 'removed'`,
    [sessionId, userId]
  );

  if (result.rowCount === 0) {
    throw new NotFoundError('Registration');
  }

  logger.info({ sessionId, userId }, 'Participant unregistered (row deleted)');
}

export async function getSessionParticipants(
  sessionId: string,
  status?: ParticipantStatus
): Promise<(SessionParticipant & { displayName?: string; email?: string; avatarUrl?: string; jobTitle?: string; company?: string })[]> {
  // S16 — isCohost lets pre-event surfaces (SessionDetailPage) render the
  // Co-Host badge + toggle without a second round-trip. session_cohosts is
  // the canonical cohost source (Phase R6).
  let sql = `SELECT ${PARTICIPANT_COLUMNS}, u.display_name AS "displayName", u.email,
                    u.avatar_url AS "avatarUrl", u.job_title AS "jobTitle", u.company,
                    EXISTS(SELECT 1 FROM session_cohosts sc
                           WHERE sc.session_id = session_participants.session_id
                             AND sc.user_id = session_participants.user_id) AS "isCohost"
             FROM session_participants
             JOIN users u ON u.id = session_participants.user_id
             WHERE session_id = $1 AND ${activeMemberSql('u')}`;
  // T2 (1 Nov 2026): an account an admin removed, suspended or banned is not listed (nor counted, below).
  const values: unknown[] = [sessionId];

  if (status) {
    sql += ' AND session_participants.status = $2';
    values.push(status);
  }

  sql += ' ORDER BY session_participants.created_at ASC';
  const result = await query<SessionParticipant & { displayName?: string; email?: string; avatarUrl?: string; jobTitle?: string; company?: string }>(sql, values);
  return result.rows;
}

export async function getParticipantCount(sessionId: string): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*) as count FROM session_participants sp JOIN users u ON u.id = sp.user_id
     WHERE sp.session_id = $1 AND sp.status NOT IN ('removed', 'left', 'no_show') AND ${activeMemberSql('u')}`,
    [sessionId]
  );
  return parseInt(result.rows[0].count, 10);
}

// ─── Session State Changes ──────────────────────────────────────────────────

// Valid session status transitions — prevents illegal state jumps
const VALID_SESSION_TRANSITIONS: Record<string, string[]> = {
  // An in-person event never opens a lobby: it goes from scheduled to completed at its end time (30 Oct 2026).
  [SessionStatus.SCHEDULED]: [SessionStatus.LOBBY_OPEN, SessionStatus.COMPLETED, SessionStatus.CANCELLED],
  [SessionStatus.LOBBY_OPEN]: [SessionStatus.ROUND_ACTIVE, SessionStatus.COMPLETED, SessionStatus.CANCELLED],
  [SessionStatus.ROUND_ACTIVE]: [SessionStatus.ROUND_RATING, SessionStatus.COMPLETED, SessionStatus.CANCELLED],
  [SessionStatus.ROUND_RATING]: [SessionStatus.ROUND_TRANSITION, SessionStatus.CLOSING_LOBBY, SessionStatus.COMPLETED],
  [SessionStatus.ROUND_TRANSITION]: [SessionStatus.ROUND_ACTIVE, SessionStatus.COMPLETED, SessionStatus.CANCELLED],
  [SessionStatus.CLOSING_LOBBY]: [SessionStatus.COMPLETED],
  [SessionStatus.COMPLETED]: [],
  [SessionStatus.CANCELLED]: [],
};

export async function updateSessionStatus(
  sessionId: string,
  status: SessionStatus,
  updates?: Partial<{ currentRound: number; lobbyRoomId: string; startedAt: Date; endedAt: Date }>
): Promise<Session> {
  // Validate state transition
  const currentResult = await query<{ status: string }>(`SELECT status FROM sessions WHERE id = $1`, [sessionId]);
  if (currentResult.rows.length > 0) {
    const currentStatus = currentResult.rows[0].status;
    // S18 (live-test 2026-06-06, event b1) — TERMINAL states are terminal.
    // The "allow as safety fallback" below let an in-flight round-end write
    // completed → round_rating three seconds AFTER End Event ran: recap
    // emails were already out and one client was on the recap page while
    // another stayed stranded in the main room of a half-alive event.
    // A completed/cancelled session never transitions again — refuse and
    // return the row untouched.
    const TERMINAL = [SessionStatus.COMPLETED, SessionStatus.CANCELLED] as string[];
    if (TERMINAL.includes(currentStatus) && currentStatus !== status) {
      logger.warn({ sessionId, from: currentStatus, to: status }, 'Refused status transition out of a terminal session state');
      return getSessionById(sessionId);
    }
    const validNextStates = VALID_SESSION_TRANSITIONS[currentStatus];
    if (validNextStates && !validNextStates.includes(status)) {
      logger.warn({ sessionId, from: currentStatus, to: status }, 'Invalid session status transition — allowing as safety fallback');
      // Log but allow — orchestration may have legitimate edge cases
      // In future, this should throw to enforce strict state machine
    }
  }

  const setClauses = ['status = $1'];
  const values: unknown[] = [status];
  let paramIdx = 2;

  if (updates?.currentRound !== undefined) {
    setClauses.push(`current_round = $${paramIdx}`);
    values.push(updates.currentRound);
    paramIdx++;
  }

  if (updates?.lobbyRoomId !== undefined) {
    setClauses.push(`lobby_room_id = $${paramIdx}`);
    values.push(updates.lobbyRoomId);
    paramIdx++;
  } else if (status === SessionStatus.COMPLETED || status === SessionStatus.CANCELLED) {
    // Phase A4 (10 May spec) — atomically null lobby_room_id when the session
    // ends, so an orphan LiveKit room id can never be queried back into a
    // completed event. Pre-fix, completeSession marked the session COMPLETED
    // but left lobby_room_id populated; if a client later fetched a token
    // for that session it tried to join a room that no longer existed (or
    // worse, still existed because LiveKit cleanup also lagged — Stefan's
    // #17 "lobby from May 7 still open"). Caller can override by passing
    // updates.lobbyRoomId explicitly.
    setClauses.push(`lobby_room_id = NULL`);
  }

  if (updates?.startedAt !== undefined) {
    setClauses.push(`started_at = $${paramIdx}`);
    values.push(updates.startedAt);
    paramIdx++;
  }

  if (updates?.endedAt !== undefined) {
    setClauses.push(`ended_at = $${paramIdx}`);
    values.push(updates.endedAt);
    paramIdx++;
  }

  values.push(sessionId);
  const result = await query<SessionRow>(
    `UPDATE sessions SET ${setClauses.join(', ')} WHERE id = $${paramIdx} RETURNING ${SESSION_COLUMNS}`,
    values
  );

  logger.info({ sessionId, status }, 'Session status updated');
  // A row that is gone answers nothing, as before (no address to make).
  const row = result.rows[0];
  return (row ? withEventImageUrl(row) : row) as Session;
}

// Valid participant status transitions. A null source means "from any state".
const VALID_STATUS_TRANSITIONS: Record<string, string[] | null> = {
  [ParticipantStatus.REGISTERED]: null, // initial state only
  [ParticipantStatus.CHECKED_IN]: [ParticipantStatus.REGISTERED, ParticipantStatus.DISCONNECTED],
  [ParticipantStatus.IN_LOBBY]: [ParticipantStatus.REGISTERED, ParticipantStatus.CHECKED_IN, ParticipantStatus.IN_ROUND, ParticipantStatus.DISCONNECTED],
  [ParticipantStatus.IN_ROUND]: [ParticipantStatus.IN_LOBBY, ParticipantStatus.CHECKED_IN, ParticipantStatus.DISCONNECTED],
  [ParticipantStatus.DISCONNECTED]: null, // can disconnect from any state
  [ParticipantStatus.LEFT]: null, // can leave from any state
  [ParticipantStatus.REMOVED]: null, // host can remove from any state
  [ParticipantStatus.NO_SHOW]: [ParticipantStatus.REGISTERED, ParticipantStatus.CHECKED_IN, ParticipantStatus.IN_LOBBY, ParticipantStatus.IN_ROUND, ParticipantStatus.DISCONNECTED],
};

/**
 * Phase 1 (1 May spec) — participant state mutation.
 *
 * This function now DELEGATES to the participant state machine
 * (services/orchestration/state/participant-state-machine.ts) when an
 * ActiveSession exists for the given sessionId. The state machine is the
 * architectural chokepoint: in-memory canonical state, transition table
 * validation, atomic DB projection.
 *
 * If the session is NOT active (no in-memory ActiveSession entry — e.g.
 * called from REST routes for a session that hasn't started, or for a
 * completed session), falls back to the legacy direct DB UPDATE so callers
 * outside the orchestration layer keep working.
 */
export async function updateParticipantStatus(
  sessionId: string,
  userId: string,
  status: ParticipantStatus,
  roomId?: string
): Promise<void> {
  // Try state-machine delegation first. Imported lazily to avoid a circular
  // dependency between session.service and orchestration.state modules.
  try {
    const { activeSessions } = await import('../orchestration/state/session-state');
    if (activeSessions.has(sessionId)) {
      const { transitionParticipant, liftFromDbStatus } = await import('../orchestration/state/participant-state-machine');
      const lifted = liftFromDbStatus(status);
      const result = await transitionParticipant(sessionId, userId, lifted, {
        currentRoomId: roomId ?? null,
      });
      if (!result.ok && result.reason === 'ILLEGAL_TRANSITION') {
        // The state machine refused the transition — log but fall back to
        // legacy write so we don't break currently-working flows. As Phase 1
        // matures and we trust the table, this fallback can be removed.
        logger.warn(
          { sessionId, userId, status, fromState: result.fromState },
          'updateParticipantStatus: state machine rejected, falling back to legacy DB write',
        );
      } else {
        // State machine handled it (succeeded or fell back internally).
        return;
      }
    }
  } catch (smErr) {
    logger.warn({ smErr, sessionId, userId, status },
      'updateParticipantStatus: state machine threw, falling back to legacy DB write');
  }

  // Legacy path — used when no ActiveSession exists OR when state machine
  // refused/failed. Same behaviour as pre-Phase-1.
  const validFrom = VALID_STATUS_TRANSITIONS[status];
  if (validFrom !== null && validFrom !== undefined) {
    const currentResult = await query<{ status: string }>(
      `SELECT status FROM session_participants WHERE session_id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    if (currentResult.rows.length > 0) {
      const currentStatus = currentResult.rows[0].status;
      if (!validFrom.includes(currentStatus as ParticipantStatus)) {
        logger.warn({ sessionId, userId, from: currentStatus, to: status },
          'Invalid participant status transition — allowing as fallback');
      }
    }
  }

  const setClauses = ['status = $1'];
  const values: unknown[] = [status];
  let paramIdx = 2;

  if (roomId !== undefined) {
    setClauses.push(`current_room_id = $${paramIdx}`);
    values.push(roomId);
    paramIdx++;
  }

  if (status === ParticipantStatus.IN_LOBBY || status === ParticipantStatus.CHECKED_IN) {
    setClauses.push(`joined_at = COALESCE(joined_at, NOW())`);
  }

  if (status === ParticipantStatus.LEFT || status === ParticipantStatus.REMOVED) {
    setClauses.push(`left_at = NOW()`);
  }

  if (status === ParticipantStatus.NO_SHOW) {
    setClauses.push(`is_no_show = TRUE`);
  }

  values.push(sessionId, userId);
  // H1 fix round 1 — a removal is terminal: no write but the removal itself touches a removed row. The state
  // machine refuses every move out of REMOVED, and this fallback used to make it anyway, so a kicked member's
  // page leaving (session:leave) turned "removed" into "left" and let them back in. Re-admission by a fresh
  // personal invite goes through registerParticipant's own UPDATE.
  await query(
    `UPDATE session_participants SET ${setClauses.join(', ')} WHERE session_id = $${paramIdx} AND user_id = $${paramIdx + 1} AND status <> 'removed'`,
    values
  );
}

export async function incrementRoundsCompleted(sessionId: string, userId: string): Promise<void> {
  await query(
    `UPDATE session_participants SET rounds_completed = rounds_completed + 1
     WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId]
  );
}

/**
 * Tier-1 A2 — batch-increment rounds_completed for many participants in one
 * query. Replaces N sequential `incrementRoundsCompleted` calls at round-end.
 *
 * Accepts a Map<userId, increment-count>. Each user's counter is bumped by
 * the given count (preserves the pre-batch behavior where a user appearing
 * in multiple matches in the same round was incremented once per match —
 * rare, but not a refactor we should bundle into this perf change).
 *
 * Uses a VALUES subquery joined against session_participants so it's a
 * single server round-trip regardless of participant count.
 */
export async function incrementRoundsCompletedBatch(
  sessionId: string,
  userCounts: Map<string, number>
): Promise<void> {
  if (userCounts.size === 0) return;

  const valuePlaceholders: string[] = [];
  const values: unknown[] = [sessionId];
  let idx = 2;
  for (const [userId, count] of userCounts) {
    valuePlaceholders.push(`($${idx}::uuid, $${idx + 1}::int)`);
    values.push(userId, count);
    idx += 2;
  }

  await query(
    `UPDATE session_participants sp
     SET rounds_completed = sp.rounds_completed + v.cnt
     FROM (VALUES ${valuePlaceholders.join(', ')}) AS v(user_id, cnt)
     WHERE sp.session_id = $1 AND sp.user_id = v.user_id`,
    values
  );
}

// ─── LiveKit Token Generation ──────────────────────────────────────────────

// ─── Delete Session ─────────────────────────────────────────────────────────

export async function deleteSession(sessionId: string, userId: string, userRole?: UserRole): Promise<void> {
  const session = await getSessionById(sessionId);

  // Admin/super_admin can delete any session; otherwise only session host
  const isAdmin = userRole && hasRoleAtLeast(userRole, UserRole.ADMIN);
  if (!isAdmin && session.hostUserId !== userId) {
    // Part 2 Task 2, fix round 1: someone who does not run a draft is answered as for an id that names nothing.
    if (session.publication === 'draft' && !(await isCohostOf(sessionId, userId))) {
      throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
    }
    throw new ForbiddenError('Only the host of the event can delete it');
  }

  // Admins can delete in any state; non-admins only scheduled or completed
  if (!isAdmin && session.status !== SessionStatus.SCHEDULED && session.status !== SessionStatus.COMPLETED) {
    throw new AppError(400, 'SESSION_IN_PROGRESS', 'Cannot delete an event that is currently in progress');
  }

  // 26 Oct 2026 — marking a LIVE event cancelled told nobody in it and closed none of its rooms (only End
  // Event, through completeSession, does that), and admins attend events as ordinary participants. A platform
  // admin is refused; a super_admin keeps the override for an emergency.
  if (isAdmin && userRole !== UserRole.SUPER_ADMIN && LIVE_STATUSES.includes(session.status)) {
    throw new ConflictError(
      ErrorCodes.SESSION_IN_PROGRESS,
      'This event is live. End it from the live event first, then delete it.',
    );
  }

  // Soft-delete: mark as cancelled. Part 2 Task 2, fix round 1: the same record as the lifecycle's cancel (when and by
  // whom, and the event.cancelled audit row, in one transaction), so every cancellation reads the same in the trail.
  // It still sends no notice (controller ruling, 11 Nov 2026: production's client uses this path, and ringing and
  // emailing the attendees from it is the owner's decision); the notices stay on POST /sessions/:id/cancel. Its other
  // behaviour is as before, a completed event included. An event already cancelled is answered as before and keeps
  // its first cancellation's stamp and row.
  const cancelledNow = await transaction(async (client) => {
    const updated = await client.query<{ id: string }>(
      `UPDATE sessions SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $2, updated_at = NOW()
        WHERE id = $1 AND status <> 'cancelled'
        RETURNING id`,
      [sessionId, userId],
    );
    if (updated.rows.length === 0) return false;
    await recordEventAudit({
      sessionId, actorId: userId, action: 'event.cancelled', automatic: false,
      before: { status: session.status }, after: { status: SessionStatus.CANCELLED, via: 'DELETE /sessions/:id' },
    }, client);
    return true;
  });
  if (cancelledNow) await emitEventAuditChanged(sessionId);
  logger.info({ sessionId, userId }, 'Session deleted (cancelled)');
}

/** Whether the person is one of the event's co-hosts (session_cohosts). */
async function isCohostOf(sessionId: string, userId: string): Promise<boolean> {
  const found = await query(`SELECT 1 FROM session_cohosts WHERE session_id = $1 AND user_id = $2 LIMIT 1`, [sessionId, userId]);
  return found.rows.length > 0;
}

// ─── Hard Delete Session (super_admin only) ─────────────────────────────────

/** What the audit trail keeps of an event deleted for good (Part 2 Task 2): enough to say what it was and who was in it. */
export interface DeletedEventSnapshot {
  title: string;
  scheduledAt: string | null;
  hostUserId: string | null;
  podId: string | null;
  participantUserIds: string[];
  status: string;
}

/**
 * Deletes the event and everything that hangs off it, in one transaction. `audit` (Part 2 Task 2): the person deleting
 * it; an `event.deleted` row with the event's snapshot is written in the same transaction, so the trail outlives the
 * event (audit_log has no foreign key on the event) and a delete that fails leaves no row saying it happened.
 * `refuseWhileLive`: the lifecycle's delete, read under the same row lock, refuses an event that has gone live.
 */
export async function hardDeleteSession(
  sessionId: string,
  audit?: { actorId: string; refuseWhileLive?: boolean },
): Promise<void> {
  await getSessionById(sessionId); // Verify exists

  await transaction(async (client) => {
    if (audit) {
      const snapshot = await readDeletedEventSnapshot(client, sessionId);
      if (!snapshot) throw new NotFoundError('Session', sessionId, "We couldn't find that event.");
      if (audit.refuseWhileLive && LIVE_STATUSES.includes(snapshot.status as SessionStatus)) {
        throw new ConflictError(ErrorCodes.SESSION_IN_PROGRESS, 'This event is live. End it from the live event first, then delete it.');
      }
      await recordEventAudit({
        sessionId, actorId: audit.actorId, action: 'event.deleted', automatic: false,
        subjectUserIds: snapshot.participantUserIds, before: snapshot,
      }, client);
    }
    await client.query(`DELETE FROM ratings WHERE match_id IN (SELECT id FROM matches WHERE session_id = $1)`, [sessionId]);
    await client.query(`DELETE FROM matches WHERE session_id = $1`, [sessionId]);
    await client.query(`DELETE FROM session_participants WHERE session_id = $1`, [sessionId]);
    await client.query(`DELETE FROM invites WHERE session_id = $1`, [sessionId]);
    await client.query(`DELETE FROM sessions WHERE id = $1`, [sessionId]);
  });

  logger.info({ sessionId }, 'Session permanently deleted by admin');
}

/** The event as the audit trail keeps it once it is gone, read under a row lock in the deleting transaction. */
async function readDeletedEventSnapshot(
  client: PoolClient,
  sessionId: string,
): Promise<DeletedEventSnapshot | null> {
  const found = await client.query<{
    title: string; scheduled_at: Date | null; host_user_id: string | null; pod_id: string | null; status: string;
    participant_user_ids: string[] | null;
  }>(
    `SELECT s.title, s.scheduled_at, s.host_user_id, s.pod_id, s.status::text AS status,
            ARRAY(SELECT sp.user_id FROM session_participants sp WHERE sp.session_id = s.id ORDER BY sp.created_at) AS participant_user_ids
       FROM sessions s
      WHERE s.id = $1
      FOR UPDATE OF s`,
    [sessionId],
  );
  const row = found.rows[0];
  if (!row) return null;
  return {
    title: row.title,
    scheduledAt: row.scheduled_at ? new Date(row.scheduled_at).toISOString() : null,
    hostUserId: row.host_user_id,
    podId: row.pod_id,
    participantUserIds: row.participant_user_ids ?? [],
    status: row.status,
  };
}

/**
 * How long a LiveKit token for this event lives: the event's remaining time plus 10 minutes, kept between 30
 * minutes and 4 hours. Speed networking counts the rounds left, exactly as it always has. A meeting counts its
 * length down from its start (26 Oct 2026: the rounds formula gave a 90-minute meeting a 55-minute token).
 */
export function livekitTokenTtlSeconds(
  session: { format?: unknown; config?: unknown; currentRound?: number | null; startedAt?: Date | string | null },
  nowMs: number = Date.now(),
): number {
  const sessionConfig = (typeof session.config === 'string' ? JSON.parse(session.config) : session.config ?? {}) as Partial<SessionConfig>;
  const format = resolveEventFormat({ format: session.format, config: sessionConfig });
  let estimatedRemainingSeconds: number;
  if (liveKindOf(format) === 'rounds') {
    const roundsRemaining = Math.max(1, (sessionConfig.numberOfRounds || 5) - (session.currentRound || 0));
    const roundDuration = sessionConfig.roundDurationSeconds || 480;
    // F5 (21 May Ali) — fallback aligned with DEFAULT_SESSION_CONFIG (30 s).
    const ratingWindow = sessionConfig.ratingWindowSeconds || 30;
    estimatedRemainingSeconds = roundsRemaining * (roundDuration + ratingWindow + 30) + 600;
  } else {
    const elapsedSeconds = session.startedAt
      ? Math.max(0, (nowMs - new Date(session.startedAt).getTime()) / 1000)
      : 0;
    estimatedRemainingSeconds = Math.round(eventDurationMinutes(format, sessionConfig) * 60 - elapsedSeconds + 600);
  }
  return Math.max(1800, Math.min(14400, estimatedRemainingSeconds)); // 30 min to 4 hours
}

export async function generateLiveKitToken(sessionId: string, userId: string, roomId?: string): Promise<{ token: string; livekitUrl: string }> {
  const { AccessToken } = await import('livekit-server-sdk');
  const config = (await import('../../config')).default;

  // Verify session exists
  const session = await getSessionById(sessionId);
  // 30 Oct 2026 — an in-person event has no video room, so no token into one (409 in a sentence).
  assertVideoRoom(resolveEventFormat(session));

  // Verify user is an ACTIVE participant or the host.
  const participantResult = await query<SessionParticipant>(
    `SELECT * FROM session_participants WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId]
  );

  // June-11 — a KICKED user keeps their session_participants ROW (status
  // 'removed'). The old existence-only check still minted them a video token on
  // reconnect/refresh — via state:resync, the synthetic-resync path, AND the
  // REST /token fallback — so a removed user rejoined the SFU and reappeared in
  // the main room. Gate on STATUS so a removed member can't mint a token.
  //
  // June-12 (Stefan's event) — ONLY 'removed' is terminal here. 'left' is a
  // RECOVERABLE state in RSN: an explicit leave-and-rejoin, or a stale leave
  // after a network drop. The participant-flow reconnect path resets
  // LEFT → IN_MAIN_ROOM (FIX A), so a returning 'left' participant MUST still be
  // able to mint a lobby token to land back in the main room. Barring 'left'
  // here stranded every returning participant — they got no main-room video and
  // were stuck (and handleResync evicted them to the recap).
  const membership = participantResult.rows[0];
  const isActiveMember = !!membership && membership.status !== 'removed';
  if (!isActiveMember && session.hostUserId !== userId) {
    throw new ForbiddenError('User is not a participant in this event');
  }

  try {
    // Fetch fresh display name from DB for LiveKit participant name
    const nameResult = await query<{ display_name: string }>(
      `SELECT display_name FROM users WHERE id = $1`, [userId]
    );
    const displayName = nameResult.rows[0]?.display_name || 'User';

    // Dynamic TTL: remaining event time + 10 min buffer (minimum 30 min, max 4 hours)
    const ttl = livekitTokenTtlSeconds(session);

    // Generate LiveKit access token
    const at = new AccessToken(config.livekitApiKey, config.livekitApiSecret, {
      identity: userId,
      name: displayName,
      ttl,
    });

    // Authorize the requested room (2026-06-08 security audit). The roomId comes
    // from the client and was previously used verbatim — a participant could
    // request a token for ANY room name (a breakout they're not in, or another
    // session's room) and join the video. Grant only: this session's lobby, OR
    // a breakout in THIS session the caller is a member of, OR (host/cohost) any
    // room in their own session (monitoring/producer). Anything else falls back
    // to the caller's own lobby — legit clients always pass an allowed room, so
    // their behaviour is unchanged.
    //
    // 2 Nov 2026 — with no lobby room id stored (the Start gap, a REST start) the fallback is the lobby every
    // other path sends people to, never a room of its own (`session-<id>` stranded the person alone). Before
    // Go Live it is still the isolated `session-<id>`, as before.
    const lobbyRoomName = tokenMainRoomOf(sessionId, session);
    let roomName = lobbyRoomName;
    if (roomId && roomId !== lobbyRoomName) {
      // June-14 (Stefan + Ali live test) — STALE-BREAKOUT HEAL for the REST
      // /token rail. This is the analog of the June-13 handleResync heal, on the
      // rail that was missed. When a round ends the match is set 'completed' and
      // LiveKit auto-deletes the now-empty breakout room. But the client's backup
      // token fetch (VideoRoom) still passes the stale `currentRoomId`, so minting
      // a token for that DEAD room walks the client into a deleted room →
      // "invalid token: revoked" → retry → (multi-tab) 429 storm → stranded, and a
      // refresh re-requests the same dead room. Gate EVERY breakout grant on the
      // match still being ACTIVE; otherwise fall back to the lobby so the stranded
      // client lands back in the main room. Critically this also covers a
      // HOST/COHOST (the old host/cohost branch granted any room unconditionally —
      // a co-host's own stale breakout is just as dead; this was the exact trigger
      // when Ali made Waseem a co-host before the final round).
      const activeMatch = await query(
        `SELECT 1 FROM matches WHERE session_id = $1 AND room_id = $2 AND status = 'active' LIMIT 1`,
        [sessionId, roomId],
      );
      if (activeMatch.rows.length === 0) {
        logger.warn({ sessionId, userId, requestedRoomId: roomId },
          'LiveKit token: requested breakout has no ACTIVE match — granting lobby instead (stale-breakout heal)');
      } else {
        const isHostOrCohost =
          session.hostUserId === userId ||
          (await query(
            `SELECT 1 FROM session_cohosts WHERE session_id = $1 AND user_id = $2 LIMIT 1`,
            [sessionId, userId],
          )).rows.length > 0;
        if (isHostOrCohost) {
          roomName = roomId;
        } else {
          const memberOfRoom = await query(
            `SELECT 1 FROM matches
               WHERE session_id = $1 AND room_id = $2
                 AND ($3 = participant_a_id OR $3 = participant_b_id OR $3 = participant_c_id
                      OR $3 = ANY(departed_user_ids))
               LIMIT 1`,
            [sessionId, roomId, userId],
          );
          if (memberOfRoom.rows.length > 0) {
            roomName = roomId;
          } else {
            logger.warn({ sessionId, userId, requestedRoomId: roomId },
              'LiveKit token: unauthorized roomId — granting lobby instead');
          }
        }
      }
    }
    at.addGrant({ room: roomName, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });

    const token = await at.toJwt();
    logger.info(`Generated LiveKit token for user ${userId} in room ${roomName}`);

    return { token, livekitUrl: config.livekitUrl };
  } catch (err) {
    logger.error('Failed to generate LiveKit token:', err);
    throw new AppError(500, 'LIVEKIT_TOKEN_ERROR', 'Failed to generate video room access token');
  }
}

// ─── Check if user is a participant in a session ──────────────────────────

export async function getParticipantStatusCounts(sessionId: string): Promise<{
  registered: number;
  checked_in: number;
  in_lobby: number;
  in_round: number;
  left: number;
  removed: number;
  disconnected: number;
  no_show: number;
  total: number;
  pendingInvites: number;
}> {
  // Bug 37.3 (19 May Ali) — include the director exactly once. Pre-fix
  // the host was excluded entirely (`user_id != $2`), so HCC counts and
  // any "Total attendees" surface read N-1. The director attends their
  // own event — they should appear in the count. They appear once and
  // only once: if a session_participants row exists for them, count
  // that row's status; if not, synthesize one as IN_LOBBY (mirrors the
  // host-participants-view UNION ALL fallback for the same case).
  const sessionResult = await query<{ host_user_id: string }>(
    `SELECT host_user_id FROM sessions WHERE id = $1`, [sessionId]
  );
  const hostUserId = sessionResult.rows[0]?.host_user_id;

  const statusResult = await query<{ status: string; count: string }>(
    `SELECT sp.status, COUNT(*)::text AS count
     FROM session_participants sp JOIN users u ON u.id = sp.user_id
     WHERE sp.session_id = $1 AND ${activeMemberSql('u')}
     GROUP BY sp.status`,
    [sessionId]
  );

  const counts: Record<string, number> = {};
  let activeTotal = 0;
  for (const row of statusResult.rows) {
    counts[row.status] = parseInt(row.count, 10);
    if (row.status !== 'removed') {
      activeTotal += parseInt(row.count, 10);
    }
  }

  // Synthesize the director row when missing. Counted once: either we
  // already counted them above (the SELECT used to filter them out,
  // post-fix it doesn't) OR we add one IN_LOBBY here when they have
  // no session_participants row yet. The EXISTS check below is the
  // dedupe — never both.
  if (hostUserId) {
    const hostRow = await query<{ status: string }>(
      `SELECT status::text AS status FROM session_participants
        WHERE session_id = $1 AND user_id = $2`,
      [sessionId, hostUserId],
    );
    if (hostRow.rows.length === 0) {
      counts['in_lobby'] = (counts['in_lobby'] || 0) + 1;
      activeTotal += 1;
    }
  }

  // Count pending invites for this session
  const inviteResult = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
     FROM invites
     WHERE session_id = $1 AND status = 'pending' AND (expires_at IS NULL OR expires_at > NOW())`,
    [sessionId]
  );
  const pendingInvites = parseInt(inviteResult.rows[0]?.count || '0', 10);

  // "All" = active participants + pending invites (everyone involved in the event)
  const total = activeTotal + pendingInvites;

  return {
    registered: counts['registered'] || 0,
    checked_in: counts['checked_in'] || 0,
    in_lobby: counts['in_lobby'] || 0,
    in_round: counts['in_round'] || 0,
    left: counts['left'] || 0,
    removed: counts['removed'] || 0,
    disconnected: counts['disconnected'] || 0,
    no_show: counts['no_show'] || 0,
    total,
    pendingInvites,
  };
}

export async function isSessionParticipant(sessionId: string, userId: string): Promise<boolean> {
  const result = await query(
    `SELECT 1 FROM session_participants WHERE session_id = $1 AND user_id = $2 AND status NOT IN ('removed', 'left')`,
    [sessionId, userId]
  );
  return result.rows.length > 0;
}

// ─── Premium Selections ───────────────────────────────────────────────────────

export async function getPremiumSelections(sessionId: string, userId: string) {
  return query<{ selectedUserId: string; displayName: string; avatarUrl: string | null }>(
    `SELECT ps.selected_user_id AS "selectedUserId",
            u.display_name AS "displayName", u.avatar_url AS "avatarUrl"
     FROM premium_selections ps
     JOIN users u ON u.id = ps.selected_user_id
     WHERE ps.session_id = $1 AND ps.user_id = $2
     ORDER BY ps.created_at`,
    [sessionId, userId]
  );
}

export async function setPremiumSelections(sessionId: string, userId: string, selectedUserIds: string[]): Promise<void> {
  await transaction(async (client) => {
    // Clear existing selections for this user+session
    await client.query(
      `DELETE FROM premium_selections WHERE user_id = $1 AND session_id = $2`,
      [userId, sessionId]
    );
    // Insert new selections
    for (const selectedId of selectedUserIds) {
      if (selectedId === userId) continue; // skip self (constraint would catch it, but be safe)
      await client.query(
        `INSERT INTO premium_selections (user_id, session_id, selected_user_id) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, session_id, selected_user_id) DO NOTHING`,
        [userId, sessionId, selectedId]
      );
    }
  });
}

// ─── Phase M (12 May spec item 1) — acting-as-host opt-in/opt-out ──────────
//
// Per-event toggle that lets a user override their role-derived host
// status. NULL row in session_participants.acting_as_host means "use the
// role default"; TRUE means "act as host on this event"; FALSE means
// "join as participant".
//
// Consumed by:
//   - getEffectiveRole (effective-role.service.ts) — read for the role
//     resolution layer 1-4 path so canActAsHost stays in sync.
//   - getAllHostIds (orchestration handlers/host-actions.ts) — read so
//     matching exclusion respects the opt-out / opt-in.
//   - session-state-snapshot — exposed as actingAsHostOverrides so
//     clients see the map on cold-start / reconnect.

export async function getActingAsHostOverride(
  sessionId: string,
  userId: string,
): Promise<boolean | null> {
  const result = await query<{ acting_as_host: boolean | null }>(
    `SELECT acting_as_host FROM session_participants
     WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  if (result.rows.length === 0) return null;
  return result.rows[0].acting_as_host;
}

export async function getActingAsHostOverrides(
  sessionId: string,
): Promise<Record<string, boolean>> {
  const result = await query<{ user_id: string; acting_as_host: boolean | null }>(
    `SELECT user_id, acting_as_host FROM session_participants
     WHERE session_id = $1 AND acting_as_host IS NOT NULL`,
    [sessionId],
  );
  const out: Record<string, boolean> = {};
  for (const row of result.rows) {
    if (row.acting_as_host !== null) out[row.user_id] = row.acting_as_host;
  }
  return out;
}

export async function setActingAsHost(
  sessionId: string,
  userId: string,
  value: boolean | null,
): Promise<void> {
  // Upsert: the user must be a session_participant for the row to exist.
  // If they're not registered, this is a no-op (handler should pre-check).
  await query(
    `UPDATE session_participants SET acting_as_host = $3
     WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId, value],
  );
}
