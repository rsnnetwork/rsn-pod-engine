// ─── Realtime entity vocabulary (server-side) ────────────────────────────────
//
// Centralised entity-string builders so server emit sites and client queries
// stay in lockstep. Both sides should import from the matching `entities.ts`
// (server/src/realtime/entities.ts ↔ client/src/realtime/entities.ts) so
// typos like `pod:abc` vs `pods:abc` are caught at compile time.
//
// See: ENTITIES.md at repo root for the canonical list and rationale.
// See: docs/superpowers/plans/2026-05-19-realtime-architecture-migration.md
//      for the full migration plan.

export const E = {
  // Pod
  pod: (podId: string) => `pod:${podId}`,
  podMembers: (podId: string) => `pod:${podId}:members`,
  podInvites: (podId: string) => `pod:${podId}:invites`,
  podSessions: (podId: string) => `pod:${podId}:sessions`,
  // Pods inside pods (22 Nov 2026): the pods inside a main pod (made, put in, taken out, renamed, archived, joined)
  podInnerPods: (podId: string) => `pod:${podId}:inner-pods`,

  // Pod wall (26 Oct 2026): a pod's discussion feed, and one post's thread on it
  podWall: (podId: string) => `pod:${podId}:wall`,
  podWallPost: (postId: string) => `pod-wall-post:${postId}`,

  // User-scoped
  user: (userId: string) => `user:${userId}`,
  userPods: (userId: string) => `user:${userId}:pods`,
  userInvites: (userId: string) => `user:${userId}:invites`,
  userSessions: (userId: string) => `user:${userId}:sessions`,
  userBlocks: (userId: string) => `user:${userId}:blocks`,
  userDms: (userId: string) => `user:${userId}:dms`,
  /** The city a member is listed in on People, Your city (16 Dec 2026): their own screens only. */
  userCity: (userId: string) => `user:${userId}:city`,
  /** Everyone listed in one city: someone joined it, left it or moved. */
  city: (cityKey: string) => `city:${cityKey}`,
  userNotifications: (userId: string) => `user:${userId}:notifications`,
  /** The entities (companies, funds…) a member is linked to. */
  userEntities: (userId: string) => `user:${userId}:entities`,
  /** Shirley pilot S8 (12 Nov 2026): the member's own connected calendars (connect, disconnect, needs reconnecting). */
  userCalendars: (userId: string) => `user:${userId}:calendars`,
  /** 22 Nov 2026: the member's own notification settings (the switches, away-only, most emails a day, weekly digest). */
  userNotificationPrefs: (userId: string) => `user:${userId}:notification-prefs`,
  /** 14 Dec 2026: the member's own open meeting times (Edit profile, "Your open times"). */
  userOpenTimes: (userId: string) => `user:${userId}:open-times`,

  // Entity: an organisation members create (a company, a fund…), not this file's realtime "entities"
  entity: (entityId: string) => `entity:${entityId}`,

  // Circle (1 Nov 2026): a community of members. The detail, who is in it, its pending invites, and a
  // member's own circles list
  circle: (circleId: string) => `circle:${circleId}`,
  circleMembers: (circleId: string) => `circle:${circleId}:members`,
  circleInvites: (circleId: string) => `circle:${circleId}:invites`,
  // T14: the asks waiting to join a closed circle, for the people who run it
  circleRequests: (circleId: string) => `circle:${circleId}:requests`,
  userCircles: (userId: string) => `user:${userId}:circles`,
  /** A member's own asks for a new circle and their answers. */
  userCircleRequests: (userId: string) => `user:${userId}:circle-requests`,
  // Circle wall (S4, 11 Nov 2026): a circle's discussion feed, and one post's thread on it (the pod wall's pair)
  circleWall: (circleId: string) => `circle:${circleId}:wall`,
  circleWallPost: (postId: string) => `circle-wall-post:${postId}`,

  // Session
  session: (sessionId: string) => `session:${sessionId}`,
  sessionParticipants: (sessionId: string) => `session:${sessionId}:participants`,
  sessionInvites: (sessionId: string) => `session:${sessionId}:invites`,
  /** T11 (1 Nov 2026): requests to join an event that asks the host to approve each place. */
  sessionJoinRequests: (sessionId: string) => `session:${sessionId}:join-requests`,
  /** Part 2 Task 4 (10 Nov 2026): the event's admission mode, allowed emails and codes (its organisers). */
  sessionAdmission: (sessionId: string) => `session:${sessionId}:admission`,
  sessionMatches: (sessionId: string) => `session:${sessionId}:matches`,
  sessionPlan: (sessionId: string) => `session:${sessionId}:plan`,
  sessionChat: (sessionId: string) => `session:${sessionId}:chat`,
  sessionReactions: (sessionId: string) => `session:${sessionId}:reactions`,
  /** Part 2 (10 Nov 2026): who did what to an event, for its organisers. */
  sessionAudit: (sessionId: string) => `session:${sessionId}:audit`,
  /** 10 Nov 2026 spec, Part 2 Task 5: the event's matching groups, round rules and who is in which group. */
  sessionGroups: (sessionId: string) => `session:${sessionId}:groups`,
  /** Part 2 Task 6 (11 Nov 2026): the event's RSN Call link (its code), for its organisers. */
  sessionCallLink: (sessionId: string) => `session:${sessionId}:call-link`,
  /** 10 Nov 2026 spec, Part 2 Task 8: the organisers' private matching-board draft (seats, locks, absences). */
  sessionSchedule: (sessionId: string) => `session:${sessionId}:schedule`,
  /** 10 Nov 2026 spec, Part 2 Task 9: the event's published schedule (a new version), for its participants and organisers. */
  sessionPublishedSchedule: (sessionId: string) => `session:${sessionId}:published-schedule`,
  /** 10 Nov 2026 spec, Part 3 Task 4: the event's ratings and who met whom changed, for its organisers' report. */
  sessionRatings: (sessionId: string) => `session:${sessionId}:ratings`,
  /** 10 Nov 2026 spec, Part 3 Task 3: the event's waiting list (who is in line, in order), for its organisers and the line. */
  sessionWaitlist: (sessionId: string) => `session:${sessionId}:waitlist`,
  /**
   * 10 Nov 2026 spec, Part 3 Task 5: the event's extra matching questions, and the answers to them (the people running the
   * event see everyone's; a person sees their own).
   */
  sessionQuestions: (sessionId: string) => `session:${sessionId}:questions`,

  // Match (in-event)
  match: (matchId: string) => `match:${matchId}`,
  matchChat: (matchId: string) => `match:${matchId}:chat`,

  // DM
  dmConversation: (convId: string) => `dm-conversation:${convId}`,
  /** 14 Dec 2026: the times a conversation's scheduler offers changed (open times saved, a meeting of either person
   *  booked, moved or cancelled anywhere). Read by the scheduling query only. */
  dmSchedule: (convId: string) => `dm-conversation:${convId}:schedule`,

  // Meetings (26 Oct 2026): a member's confirmed 1:1 meetings, and one meeting
  userMeetings: (userId: string) => `user:${userId}:meetings`,
  meeting: (meetingId: string) => `meeting:${meetingId}`,

  // Calls (1 Nov 2026): a call ringing the member, or one they rang, changed (rung, answered, declined,
  // cancelled, lapsed)
  userCalls: (userId: string) => `user:${userId}:calls`,

  // Presence (11 Nov 2026, Shirley Palmer's RSN 07): the member came online, stepped away or went offline. Sent to
  // their conversation partners (never across a block), so a thread header, an inbox dot and a call button redraw
  // without polling
  userPresence: (userId: string) => `user:${userId}:presence`,

  // 21 Dec 2026: the answer a member typed before signing in arrived, or they kept or discarded it
  userReasonDraft: (userId: string) => `user:${userId}:reason-draft`,

  // Support
  supportTicket: (ticketId: string) => `support-ticket:${ticketId}`,

  // Group chat (26 Oct 2026): its thread, details and members
  dmGroup: (groupId: string) => `dm-group:${groupId}`,

  // Admin (global-scoped, sent to every admin's user-room)
  adminPods: 'admin:pods',
  adminSessions: 'admin:sessions',
  /** The staff People workspace (21 Dec 2026): prepared profiles, follow-ups, corrections and suggestions. */
  adminPeople: 'admin:people',
  adminUsers: 'admin:users',
  adminJoinRequests: 'admin:join-requests',
  /** Asks for a new circle (Ben field test, 13 Nov 2026): the admins' review queue. */
  adminCircleRequests: 'admin:circle-requests',
  adminViolations: 'admin:violations',
  adminSupportTickets: 'admin:support-tickets',
  adminAnalytics: 'admin:analytics',
  // 30 Oct 2026 — matching templates and the speed-networking presets (fanoutAdminEntities('templates')).
  adminTemplates: 'admin:templates',
  /** Feedback after meetings (30 Oct 2026): the admin feedback list. */
  adminMeetingFeedback: 'admin:meeting-feedback',
} as const;
