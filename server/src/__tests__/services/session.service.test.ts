// ─── Session Service Tests ───────────────────────────────────────────────────
import { SessionStatus, DEFAULT_SESSION_CONFIG, ParticipantStatus } from '@rsn/shared';

const mockQuery = jest.fn();
const mockTransaction = jest.fn();

// The pod chat's sync after each pod write (decision 18) is tested in services/dm/pod-chat.*.test.ts; this file's
// scripted database answers are the pod rules' own.
jest.mock('../../services/dm/pod-chat.service', () => ({
  syncPodChat: jest.fn(async () => null), syncPodChats: jest.fn(async () => []), tellPodChatChange: jest.fn(),
  tellPodChatOf: jest.fn(async () => undefined), podChatMembersOf: jest.fn(async () => null), tellPodChatGone: jest.fn(),
  __esModule: true,
}));
jest.mock('../../db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  transaction: (cb: Function) => mockTransaction(cb),
  __esModule: true,
}));

// Every person registered here is a member: the event-guest check (guest-registration.ts) has its own tests.
jest.mock('../../services/session/guest-registration', () => ({
  ...jest.requireActual('../../services/session/guest-registration'),
  assertGuestMayRegister: jest.fn(async () => ({ isGuest: false })),
}));
jest.mock('../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));

import * as sessionService from '../../services/session/session.service';

const mockSession = {
  id: 'session-123',
  podId: 'pod-123',
  title: 'Test Session',
  description: null,
  scheduledAt: new Date('2025-01-15T18:00:00Z'),
  startedAt: null,
  endedAt: null,
  status: SessionStatus.SCHEDULED,
  currentRound: 0,
  config: DEFAULT_SESSION_CONFIG,
  hostUserId: 'user-host',
  lobbyRoomId: null,
  timezone: 'UTC',
  hasImage: false,
  imageUpdatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
// Part 3 Task 1: what a Session-shaped answer is made of the row: the image's address instead of the two image columns.
const { hasImage: _hasImage, imageUpdatedAt: _imageUpdatedAt, ...answeredSession } = mockSession;
const expectedSession = { ...answeredSession, imageUrl: null };

describe('Session Service', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockTransaction.mockReset();
    mockTransaction.mockImplementation(async (cb: Function) => cb({ query: mockQuery }));
  });

  describe('getSessionById', () => {
    it('should return session when found', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      const session = await sessionService.getSessionById('session-123');
      expect(session).toEqual(expectedSession);
    });

    it('a missing event is a 404 that says "event" in words, with the code production\'s client knows and no id (H2b review M8)', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      await expect(sessionService.getSessionById('missing'))
        .rejects.toMatchObject({ statusCode: 404, code: 'SESSION_NOT_FOUND', message: "We couldn't find that event." });
    });
  });

  describe('listSessions', () => {
    it('should return sessions for a pod', async () => {
      // COUNT query first
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 });
      // Data query second
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      const result = await sessionService.listSessions({ podId: 'pod-123' });
      expect(result.sessions).toHaveLength(1);
    });
  });

  describe('createSession', () => {
    it('should create a session with default config', async () => {
      // podService.getPodById — SELECT pods
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'pod-123', name: 'Test', status: 'active', maxMembers: 50, createdBy: 'user-host' }], rowCount: 1 });
      // podService.getMemberRole — SELECT pod_members
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'director' }], rowCount: 1 });
      // Part 3 Task 1: the host's own zone, for an event sent without one (none on file: UTC)
      mockQuery.mockResolvedValueOnce({ rows: [{ timezone: null }], rowCount: 1 });
      // INSERT INTO sessions RETURNING
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      const session = await sessionService.createSession('user-host', {
        podId: 'pod-123',
        title: 'Test Session',
        scheduledAt: '2025-01-15T18:00:00Z',
      });

      expect(session).toEqual(expectedSession);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO sessions'),
        expect.any(Array),
      );
    });

    // H2b item 5 (26 Oct 2026): the forms only offer active pods, but the server never checked, so an event could be
    // scheduled in an archived, suspended or draft pod by anyone who kept the id.
    it.each([
      ['archived', 'This pod is archived, so no new events can be scheduled in it.'],
      ['suspended', 'This pod is suspended, so no new events can be scheduled in it.'],
      ['draft', 'This pod is not open yet, so no events can be scheduled in it.'],
    ])('refuses to schedule an event in a pod that is %s, in a member\'s words, and writes nothing', async (status, sentence) => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'pod-123', name: 'Test', status, maxMembers: 50, createdBy: 'user-host' }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'director' }], rowCount: 1 });

      await expect(sessionService.createSession('user-host', { podId: 'pod-123', title: 'Test Session', scheduledAt: '2025-01-15T18:00:00Z' }))
        .rejects.toMatchObject({ statusCode: 409, code: 'POD_NOT_ACTIVE', message: sentence });
      expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO sessions'))).toBe(false);
    });

    // H2b item 4: what the refusals say. A member reads these as a toast, so they say "event", never "session".
    it('refuses a plain member in a word a member reads: events, not sessions', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'pod-123', name: 'Test', status: 'active', maxMembers: 50, createdBy: 'user-host' }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'member' }], rowCount: 1 });

      await expect(sessionService.createSession('user-member', { podId: 'pod-123', title: 'Test Session', scheduledAt: '2025-01-15T18:00:00Z' }))
        .rejects.toMatchObject({ statusCode: 403, message: 'Only pod directors and hosts can create events' });
    });

    it('no sentence a member reads from this service says "session"', () => {
      const src = require('fs').readFileSync(require('path').join(__dirname, '../../services/session/session.service.ts'), 'utf8') as string;
      // Every thrown sentence: the quoted arguments of a new *Error(...), in either quotes.
      // (A code such as SESSION_FULL is not a sentence; a member never reads it. Nor is the entity of a
      // NotFoundError(entity, id, message) given its own message: it only names the code, SESSION_NOT_FOUND.)
      const sentences = [...src.matchAll(/new (Forbidden|NotFound|Conflict|Validation|App)Error\(([^)]*)\)/g)]
        .flatMap((m) => {
          const quoted = [...m[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map((q) => q[1] ?? q[2]);
          return m[1] === 'NotFound' && quoted.length > 1 ? quoted.slice(1) : quoted;
        })
        .filter((s) => !/^[A-Z_]+$/.test(s));
      expect(sentences.length).toBeGreaterThan(0);
      expect(sentences.filter((s) => /session/i.test(s))).toEqual([]);
      expect(sentences).toEqual(expect.arrayContaining([
        "We couldn't find that event.",
        'Only pod directors and hosts can create events',
        'Only the host of the event can change it',
        'Only the host of the event can delete it',
        'You must be a pod member to register for events in a private pod',
      ]));
    });
  });

  describe('registerParticipant', () => {
    it('should register a participant for a session', async () => {
      // getSessionById — SELECT sessions
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      // Get pod visibility
      mockQuery.mockResolvedValueOnce({ rows: [{ visibility: 'public' }], rowCount: 1 });
      // Check membership
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // Shirley pilot S2 fix round 2: not a member of the public pod, so whether an organiser removed them is read
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // 22 Nov 2026: the pod is inside no members-only main pod (pod-parent-gate.ts), so nothing keeps them out
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // Check existing registration — none found (Part 3 Task 3: read before capacity)
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // Part 3 Task 3 (K3): a new place is given under the event's capacity lock, after the person's row is read again
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // and the places held are counted against the capacity (host and co-hosts not counted)
      mockQuery.mockResolvedValueOnce({ rows: [{ taken: 5, capacity: 500, ahead: 0, runs: false }], rowCount: 1 });
      // Auto-add to pod (public pod, not a member) - INSERT INTO pod_members, after the lock (fix round 1, review I-3)
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
      // INSERT session_participants
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'sp-1', sessionId: 'session-123', userId: 'user-new', status: 'registered' }], rowCount: 1 });

      const participant = await sessionService.registerParticipant('session-123', 'user-new');
      expect(participant).toBeDefined();
      // S2 fix round 2: the auto-add never reactivates a row an organiser removed.
      expect(String(mockQuery.mock.calls.find(([sql]) => /INSERT INTO pod_members/.test(String(sql)))![0]))
        .toMatch(/WHERE pod_members\.removal_kind IS DISTINCT FROM 'removed'/);
      // S15 — a fresh INSERT is the only path that earns the confirmation email.
      expect(participant.isNewRegistration).toBe(true);
      // Fix round 1 (review I-3): the lock comes before the pod row, as on every other path that gives a place.
      const sqls = mockQuery.mock.calls.map(([sql]) => String(sql));
      const lockAt = sqls.findIndex((sql) => sql.includes('pg_advisory_xact_lock'));
      const podAt = sqls.findIndex((sql) => sql.includes('INSERT INTO pod_members'));
      expect(lockAt).toBeGreaterThan(-1);
      expect(podAt).toBeGreaterThan(lockAt);
    });

    // Shirley pilot S2 fix round 2: registering for an event of a public pod is no way back into the pod for someone an
    // organiser removed from it. Refused in words; no place given and no pod row written.
    it('refuses someone an organiser removed from the public pod, and writes nothing', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ visibility: 'public' }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });                                 // not an active member
      mockQuery.mockResolvedValueOnce({ rows: [{ removal_kind: 'removed' }], rowCount: 1 });      // removed by an organiser
      await expect(sessionService.registerParticipant('session-123', 'user-removed')).rejects.toMatchObject({
        statusCode: 403, message: "This event belongs to a pod you were removed from. Ask the pod's director for an invitation.",
      });
      const sqls = mockQuery.mock.calls.map(([sql]) => String(sql));
      expect(sqls.some((sql) => /INSERT INTO pod_members|INSERT INTO session_participants/.test(sql))).toBe(false);
      expect(sqls.find((sql) => /SELECT removal_kind FROM pod_members/.test(sql))).toMatch(/WHERE pod_id = \$1 AND user_id = \$2/);
    });
  });

  describe('updateSessionStatus', () => {
    it('should update session status', async () => {
      // SELECT for validation + UPDATE ... RETURNING query
      mockQuery.mockResolvedValueOnce({ rows: [{ status: SessionStatus.SCHEDULED }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });

      const session = await sessionService.updateSessionStatus(
        'session-123',
        SessionStatus.LOBBY_OPEN,
      );

      expect(session.status).toBe(SessionStatus.LOBBY_OPEN);
    });
  });

  describe('getSessionParticipants', () => {
    it('should return participants for a session', async () => {
      const mockParticipant = {
        id: 'sp-1',
        sessionId: 'session-123',
        userId: 'user-1',
        status: ParticipantStatus.REGISTERED,
        joinedAt: null,
        leftAt: null,
        currentRoomId: null,
        isNoShow: false,
        roundsCompleted: 0,
      };
      mockQuery.mockResolvedValueOnce({ rows: [mockParticipant], rowCount: 1 });

      const participants = await sessionService.getSessionParticipants('session-123');
      expect(participants).toHaveLength(1);
      expect(participants[0].userId).toBe('user-1');
    });

    it('should filter participants by status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const result = await sessionService.getSessionParticipants('session-123', ParticipantStatus.IN_LOBBY);
      expect(result).toHaveLength(0);
      expect(mockQuery.mock.calls[0][0]).toContain('status = $2');
    });
  });

  describe('registerParticipant - edge cases', () => {
    it('should throw when session is not open for registration', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ ...mockSession, status: SessionStatus.COMPLETED }],
        rowCount: 1,
      });

      await expect(sessionService.registerParticipant('session-123', 'user-new'))
        .rejects.toThrow('no longer accepting participants');
    });

    it('should throw ConflictError when already registered', async () => {
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      // Get pod visibility
      mockQuery.mockResolvedValueOnce({ rows: [{ visibility: 'public' }], rowCount: 1 });
      // Check membership
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'member' }], rowCount: 1 });
      // Check existing — already registered (Part 3 Task 3: read before capacity; a held place is never counted)
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'sp-1', status: 'registered' }], rowCount: 1 });

      await expect(sessionService.registerParticipant('session-123', 'user-existing'))
        .rejects.toThrow('already registered');
    });

    it('returns existing row when concurrent INSERT wins the race (ON CONFLICT)', async () => {
      // Pre-fix (incident 2026-04-28 11:00:48 UTC): the SELECT-existing
      // check at L281-298 would pass with no row, then the INSERT at
      // L301-306 (no ON CONFLICT) would 500 with a unique-constraint
      // violation when a concurrent caller had already inserted between
      // our SELECT and our INSERT. Post-fix: ON CONFLICT DO NOTHING +
      // follow-up SELECT returns the existing row idempotently.
      const existingParticipant = {
        id: 'sp-from-concurrent-insert',
        sessionId: 'session-123',
        userId: 'user-new',
        status: 'registered',
      };
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      // visibility
      mockQuery.mockResolvedValueOnce({ rows: [{ visibility: 'public' }], rowCount: 1 });
      // membership check
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'member' }], rowCount: 1 });
      // existing check — none yet (concurrent caller hasn't inserted yet from our perspective)
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // Part 3 Task 3 (K3): a new place is given under the event's capacity lock, after the person's row is read again
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // and the places held are counted against the capacity (host and co-hosts not counted)
      mockQuery.mockResolvedValueOnce({ rows: [{ taken: 5, capacity: 500, runs: false }], rowCount: 1 });
      // INSERT … ON CONFLICT DO NOTHING — returns 0 rows (concurrent INSERT won)
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
      // Follow-up SELECT — returns the row the concurrent caller inserted
      mockQuery.mockResolvedValueOnce({ rows: [existingParticipant], rowCount: 1 });
      // Sync invite status (always runs)
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const participant = await sessionService.registerParticipant('session-123', 'user-new');
      expect(participant.id).toBe('sp-from-concurrent-insert');
      // S15 — losing the race is NOT a fresh registration (the winner emails).
      expect(participant.isNewRegistration).toBe(false);
      // Verify the INSERT actually used ON CONFLICT DO NOTHING
      const insertCall = mockQuery.mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && (c[0] as string).includes('INSERT INTO session_participants')
      );
      expect(insertCall).toBeDefined();
      expect(insertCall![0]).toMatch(/ON CONFLICT \(session_id, user_id\) DO NOTHING/);
    });

    it('should re-register a previously left participant', async () => {
      const reregistered = { id: 'sp-1', sessionId: 'session-123', userId: 'user-left', status: 'registered' };
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      // Get pod visibility
      mockQuery.mockResolvedValueOnce({ rows: [{ visibility: 'public' }], rowCount: 1 });
      // Check membership
      mockQuery.mockResolvedValueOnce({ rows: [{ role: 'member' }], rowCount: 1 });
      // Check existing — left status (Part 3 Task 3: a left place is kept, so no capacity count and no lock)
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'sp-1', status: 'left' }], rowCount: 1 });
      // UPDATE session_participants RETURNING
      mockQuery.mockResolvedValueOnce({ rows: [reregistered], rowCount: 1 });

      const result = await sessionService.registerParticipant('session-123', 'user-left');
      expect(result.status).toBe('registered');
      // S15 (live-test 2026-06-06) — re-activating a 'left' row must NOT count
      // as a new registration; the live page auto-registers on every mount, so
      // this path used to re-send the confirmation email on every rejoin.
      expect(result.isNewRegistration).toBe(false);
    });
  });

  describe('unregisterParticipant', () => {
    it('should unregister a participant from a scheduled session', async () => {
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });
      // UPDATE
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      await expect(sessionService.unregisterParticipant('session-123', 'user-1'))
        .resolves.toBeUndefined();
    });

    it('should throw when session is completed', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ ...mockSession, status: SessionStatus.COMPLETED }],
        rowCount: 1,
      });

      await expect(sessionService.unregisterParticipant('session-123', 'user-1'))
        .rejects.toThrow('Cannot unregister');
    });

    it('should throw NotFoundError when registration not found', async () => {
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });
      // DELETE rowCount = 0
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      await expect(sessionService.unregisterParticipant('session-123', 'user-ghost'))
        .rejects.toThrow('not found');
    });
  });

  describe('updateSession', () => {
    it('should update session fields when user is host', async () => {
      const updatedSession = { ...mockSession, title: 'Updated Title' };
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });
      // UPDATE sessions RETURNING
      mockQuery.mockResolvedValueOnce({ rows: [updatedSession], rowCount: 1 });

      const result = await sessionService.updateSession('session-123', 'user-host', { title: 'Updated Title' });
      expect(result.title).toBe('Updated Title');
    });

    it('should throw ForbiddenError when user is not the host', async () => {
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      await expect(sessionService.updateSession('session-123', 'user-other', { title: 'X' }))
        .rejects.toThrow('Only the host of the event');
    });

    it('should throw when session is already started', async () => {
      mockQuery.mockResolvedValueOnce({
        rows: [{ ...mockSession, status: SessionStatus.ROUND_ACTIVE }],
        rowCount: 1,
      });

      await expect(sessionService.updateSession('session-123', 'user-host', { title: 'X' }))
        .rejects.toThrow('already started');
    });

    it('should return unchanged session when no fields provided', async () => {
      // getSessionById
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      const result = await sessionService.updateSession('session-123', 'user-host', {});
      expect(result).toEqual(expectedSession);
    });
  });

  describe('listSessions - with filters', () => {
    it('should filter by status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      const result = await sessionService.listSessions({ status: SessionStatus.COMPLETED });
      expect(result.total).toBe(0);
      expect(mockQuery.mock.calls[0][0]).toContain('status =');
    });

    it('should paginate results', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '50' }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [mockSession], rowCount: 1 });

      const result = await sessionService.listSessions({ page: 3, pageSize: 10 });
      expect(result.total).toBe(50);
    });
  });

  describe('getParticipantCount', () => {
    it('should return count of active participants', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '8' }], rowCount: 1 });

      const count = await sessionService.getParticipantCount('session-123');
      expect(count).toBe(8);
    });
  });

  describe('updateParticipantStatus', () => {
    it('should update participant status', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ status: ParticipantStatus.REGISTERED }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      await sessionService.updateParticipantStatus('session-123', 'user-1', ParticipantStatus.IN_LOBBY);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE session_participants'),
        expect.any(Array)
      );
    });

    it('should set is_no_show when marking as no-show', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ status: ParticipantStatus.IN_ROUND }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      await sessionService.updateParticipantStatus('session-123', 'user-1', ParticipantStatus.NO_SHOW);
      expect(mockQuery.mock.calls.at(-1)?.[0]).toContain('is_no_show = TRUE');
    });

    it('should set left_at when marking as left', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [{ status: ParticipantStatus.IN_LOBBY }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      await sessionService.updateParticipantStatus('session-123', 'user-1', ParticipantStatus.LEFT);
      expect(mockQuery.mock.calls.at(-1)?.[0]).toContain('left_at = NOW()');
    });
  });

  describe('incrementRoundsCompleted', () => {
    it('should increment rounds for a participant', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });

      await sessionService.incrementRoundsCompleted('session-123', 'user-1');
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('rounds_completed = rounds_completed + 1'),
        ['session-123', 'user-1']
      );
    });
  });

  describe('updateSessionStatus - with extra updates', () => {
    it('should update status with currentRound', async () => {
      // SELECT for validation + UPDATE
      mockQuery.mockResolvedValueOnce({ rows: [{ status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.ROUND_ACTIVE, currentRound: 2 }], rowCount: 1 });

      const result = await sessionService.updateSessionStatus('session-123', SessionStatus.ROUND_ACTIVE, { currentRound: 2 });
      expect(result.status).toBe(SessionStatus.ROUND_ACTIVE);
      expect(mockQuery.mock.calls[1][0]).toContain('current_round');
    });

    it('should update status with startedAt', async () => {
      const now = new Date();
      // SELECT for validation + UPDATE
      mockQuery.mockResolvedValueOnce({ rows: [{ status: SessionStatus.LOBBY_OPEN }], rowCount: 1 });
      mockQuery.mockResolvedValueOnce({ rows: [{ ...mockSession, status: SessionStatus.ROUND_ACTIVE }], rowCount: 1 });

      await sessionService.updateSessionStatus('session-123', SessionStatus.ROUND_ACTIVE, { startedAt: now });
      expect(mockQuery.mock.calls[1][0]).toContain('started_at');
    });
  });
});
