// ─── Meeting Windows (REASON v1 Phase 2, 19 Jul 2026) ────────────────────────
//
// "Setup availability to be introduced": each side of a conversation picks
// time windows, overlap is computed, either side confirms an overlap window.
// Confirming writes the conversation columns, drops a message in the thread,
// and bell-notifies the partner.

const mockQuery = jest.fn();
const mockSendMessage = jest.fn();
// 26 Oct 2026: a booking writes the meetings row and the conversation's meeting_* columns together.
// Every statement is answered by mockQuery; these record where it ran, so a test can tell the
// transaction's writes from a statement run on the pool outside it.
const mockTxSql: string[] = [];
const mockPoolSql: string[] = [];

jest.mock('../../../db', () => ({
  query: (...args: unknown[]) => { mockPoolSql.push(args[0] as string); return mockQuery(...args); },
  transaction: (cb: Function) => cb({ query: (...a: unknown[]) => { mockTxSql.push(a[0] as string); return mockQuery(...a); } }),
  __esModule: true,
}));
jest.mock('../../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
// 21 Sep 2026: the meeting loop now writes its own lines into the thread
// ("X shared times they can meet", "you are both free…", "meeting confirmed"),
// and the confirmed one is written INSIDE the confirm transaction so a meeting
// can never exist without the card that tells both people about it.
const mockInsertOn = jest.fn().mockResolvedValue({ message: { id: 'm1' }, conversationId: 'conv-1' });
jest.mock('../../../services/dm/dm.service', () => ({
  sendMessage: (...args: unknown[]) => mockSendMessage(...args),
  insertDirectMessageOn: (...args: unknown[]) => mockInsertOn(...args),
  __esModule: true,
}));
const mockAreBlocked = jest.fn().mockResolvedValue(false);
jest.mock('../../../services/block/block.service', () => ({
  areBlocked: (...args: unknown[]) => mockAreBlocked(...args),
  __esModule: true,
}));
/** What reached each socket room, as [room, event, payload]. */
const mockEmits: Array<[string, string, unknown]> = [];
jest.mock('../../../index', () => ({
  io: { to: (room: string) => ({ emit: (event: string, payload: unknown) => { mockEmits.push([room, event, payload]); } }) },
  __esModule: true,
}));
// confirmWindow now fans the confirmation message out through broadcastDmMessage
// (notify:false — the meeting_confirmed bell is inserted separately). acceptPoke
// does the same for its intro; mock it here so importing poke.service is safe.
const mockBroadcastDm = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../services/orchestration/handlers/dm-handlers', () => ({
  broadcastDmMessage: (...args: unknown[]) => mockBroadcastDm(...args),
  __esModule: true,
}));

// W6: an exact-time confirm emails both people an .ics invite. Mock the
// calendar + email services so we can assert the invite is sent without hitting
// Resend.
const mockSendMtgEmail = jest.fn().mockResolvedValue({ sent: true });
// 11 Nov 2026 (RSN 09): whether a mail provider is set up decides what the sent-invitation log records.
const mockProviderReady = jest.fn().mockReturnValue(true);
// What the calendar entry is asked to say, kept so a test can read the words (21 Oct 2026: REASON).
const mockIcsInputs: Array<Record<string, unknown>> = [];
const mockGoogleInputs: Array<Record<string, unknown>> = [];
jest.mock('../../../services/calendar/calendar.service', () => ({
  generateIcsContent: (input: Record<string, unknown>) => { mockIcsInputs.push(input); return 'ICSCONTENT'; },
  buildGoogleCalendarUrl: (input: Record<string, unknown>) => { mockGoogleInputs.push(input); return 'https://calendar.google.com/x'; },
  meetingCalendarUid: (meetingId: string) => `meeting-${meetingId}`,
  __esModule: true,
}));
// 1 Nov 2026: the scheduling answer says whether this pair can ring each other for video (call-eligibility.ts).
const mockCanCall = jest.fn().mockResolvedValue(true);
jest.mock('../../../services/dm/call-eligibility', () => ({
  canVideoCall: (...args: unknown[]) => mockCanCall(...args),
  __esModule: true,
}));
jest.mock('../../../services/email/email.service', () => ({
  sendMeetingConfirmedEmail: (...args: unknown[]) => mockSendMtgEmail(...args),
  emailProviderReady: () => mockProviderReady(),
  __esModule: true,
}));

import config from '../../../config';
import {
  isValidWindowKey, windowLabel, getScheduling, setAvailability, confirmWindow,
  markSchedulerSeen, HORIZON_DAYS, isMeetingOver, isPastKey,
} from '../../../services/dm/meeting-windows.service';

const NOW = new Date('2026-07-19T12:00:00Z');
const key = (offsetDays: number, part = 'morning') => {
  const d = new Date(NOW.getTime() + offsetDays * 86_400_000);
  return `${d.toISOString().slice(0, 10)}:${part}`;
};

// Service tests validate against the real clock, not the injected NOW. Compute dates dynamically.
const futureKey = (daysAhead: number, part: 'morning' | 'afternoon' | 'evening' = 'morning') => {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  return `${d.toISOString().slice(0, 10)}:${part}`;
};

const CONV = {
  id: 'conv-1', user_a_id: 'u-a', user_b_id: 'u-b',
  meeting_confirmed_window: null, meeting_confirmed_by: null, meeting_confirmed_at: null,
};

function armConv(availRows: Array<{ user_id: string; window_key: string }>, conv: any = CONV) {
  mockQuery.mockImplementation((sql: string) => {
    if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [conv] });
    if (/FROM meeting_availability/.test(sql)) return Promise.resolve({ rows: availRows });
    if (/SELECT id, display_name, email, timezone FROM users/.test(sql)) return Promise.resolve({ rows: [
      { id: 'u-a', display_name: 'A', email: null, timezone: 'Asia/Karachi' },
      { id: 'u-b', display_name: 'B', email: null, timezone: 'Europe/Berlin' },
    ] });
    return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
  });
}

beforeEach(() => {
  mockQuery.mockReset();
  mockTxSql.length = 0;
  mockPoolSql.length = 0;
  mockEmits.length = 0;
  mockSendMessage.mockReset();
  mockInsertOn.mockClear();
  mockInsertOn.mockResolvedValue({ message: { id: 'm1' }, conversationId: 'conv-1' });
  mockAreBlocked.mockClear();
  mockAreBlocked.mockResolvedValue(false);
  mockCanCall.mockReset().mockResolvedValue(true);
  mockSendMtgEmail.mockReset().mockResolvedValue({ sent: true });
  mockProviderReady.mockReset().mockReturnValue(true);
});

/**
 * setAvailability reads the table, writes, then reads again to see whether the
 * overlap just came into existence. A static mock cannot tell those apart, so
 * this one answers the FIRST read with what was there before and every later
 * read with what my save leaves behind.
 */
function armSave(before: Array<{ user_id: string; window_key: string }>, after: Array<{ user_id: string; window_key: string }>, conv: any = CONV) {
  let reads = 0;
  mockQuery.mockImplementation((sql: string) => {
    if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [conv] });
    if (/FROM meeting_availability/.test(sql)) {
      reads += 1;
      return Promise.resolve({ rows: reads === 1 ? before : after });
    }
    if (/SELECT display_name FROM users WHERE id/.test(sql)) return Promise.resolve({ rows: [{ display_name: 'Ana' }] });
    if (/SELECT id, display_name, email, timezone FROM users/.test(sql)) return Promise.resolve({ rows: [
      { id: 'u-a', display_name: 'A', email: null, timezone: 'Asia/Karachi' },
      { id: 'u-b', display_name: 'B', email: null, timezone: 'Europe/Berlin' },
    ] });
    return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
  });
}

/** The content of the Nth system card written into the thread. */
const cardContent = (n = 0) => (mockInsertOn.mock.calls[n] as unknown[])[3] as string;
/** The system_meta of the Nth card. */
const cardMeta = (n = 0) => ((mockInsertOn.mock.calls[n] as unknown[])[5] as { systemMeta?: unknown }).systemMeta;

/** A concrete 30-minute slot key, `daysAhead` days from the real clock, at hh:mm UTC. */
const futureSlot = (daysAhead: number, hh: number, mm = 0) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hh, mm, 0, 0);
  return d.toISOString().replace('.000Z', 'Z');
};

/** Every write that books (or moves) a meeting onto the conversation. */
const confirmations = () => mockQuery.mock.calls.filter(c => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(c[0] as string));

/** The bell rows written, as [user, type, title, body, link]. */
const bellsWritten = () => mockQuery.mock.calls
  .filter(c => /INSERT INTO notifications/.test(c[0] as string))
  .map(c => c[1] as unknown[]);

/**
 * Like armSave, and the conversation row follows the writes: once a save books a meeting, reading
 * the conversation back shows it, as the database would. Both people have an email address and a
 * time zone (Copenhagen, where the 25 Oct walkthrough happened), so emails and bell times can be read.
 */
function armBooking(
  before: Array<{ user_id: string; window_key: string }>,
  after: Array<{ user_id: string; window_key: string }>,
  conv: Record<string, unknown> = CONV,
  meetings: {
    /** The accepted request that connected the pair, if any (26 Oct 2026: the meeting's context). */
    request?: { id: string; message: string | null } | null;
    /** What moving the standing meetings row returns; nothing when it is no longer scheduled. */
    moved?: { id: string; calendar_sequence: number; confirmed_by: string | null } | null;
  } = {},
) {
  const row: Record<string, unknown> = { ...conv };
  let reads = 0;
  mockQuery.mockImplementation((sql: string, params: unknown[] = []) => {
    if (/UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(sql)) {
      const [, window, by, startAt, durationMin, type, currentMeetingId] = params;
      Object.assign(row, {
        meeting_confirmed_window: window, meeting_confirmed_by: by, meeting_confirmed_at: new Date(),
        meeting_start_at: startAt, meeting_duration_min: durationMin, meeting_type: type, meeting_proposed_key: null,
        current_meeting_id: currentMeetingId,
      });
      return Promise.resolve({ rows: [] });
    }
    if (/FROM user_pokes/.test(sql)) return Promise.resolve({ rows: meetings.request ? [meetings.request] : [] });
    if (/INSERT INTO meetings/.test(sql)) {
      return Promise.resolve({ rows: [{ id: 'mtg-new', calendar_sequence: 0, confirmed_by: params[8] }] });
    }
    if (/UPDATE meetings/.test(sql)) return Promise.resolve({ rows: meetings.moved ? [meetings.moved] : [] });
    if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [{ ...row }] });
    if (/FROM meeting_availability/.test(sql)) {
      reads += 1;
      return Promise.resolve({ rows: reads === 1 ? before : after });
    }
    if (/SELECT display_name FROM users WHERE id/.test(sql)) return Promise.resolve({ rows: [{ display_name: 'Claus' }] });
    if (/FROM users WHERE id = ANY/.test(sql)) return Promise.resolve({ rows: [
      { id: 'u-a', display_name: 'Claus', email: 'claus@example.com', timezone: 'Europe/Copenhagen' },
      { id: 'u-b', display_name: 'Stefan', email: 'stefan@example.com', timezone: 'Europe/Copenhagen' },
    ] });
    return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
  });
  return row;
}

describe('isValidWindowKey', () => {
  it('accepts today through the horizon, all dayparts', () => {
    expect(isValidWindowKey(key(0), NOW)).toBe(true);
    expect(isValidWindowKey(key(7, 'evening'), NOW)).toBe(true);
    expect(isValidWindowKey(key(HORIZON_DAYS, 'afternoon'), NOW)).toBe(true);
  });
  it('rejects the past, beyond-horizon, bad formats, and impossible dates', () => {
    expect(isValidWindowKey(key(-1), NOW)).toBe(false);
    expect(isValidWindowKey(key(HORIZON_DAYS + 1), NOW)).toBe(false);
    expect(isValidWindowKey('2026-07-20:night', NOW)).toBe(false);
    expect(isValidWindowKey('2026-02-31:morning', NOW)).toBe(false);
    expect(isValidWindowKey('garbage', NOW)).toBe(false);
  });
});

describe('windowLabel', () => {
  it('renders a human label', () => {
    expect(windowLabel('2026-07-22:evening')).toBe('Wed 22 Jul, evening');
  });
});

describe('getScheduling', () => {
  it('splits mine/theirs and computes the overlap', async () => {
    armConv([
      { user_id: 'u-a', window_key: key(1) },
      { user_id: 'u-a', window_key: key(2, 'evening') },
      { user_id: 'u-b', window_key: key(2, 'evening') },
      { user_id: 'u-b', window_key: key(3) },
    ]);
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.partnerId).toBe('u-b');
    expect(s.mine).toEqual([key(1), key(2, 'evening')].sort());
    expect(s.theirs).toEqual([key(2, 'evening'), key(3)].sort());
    expect(s.overlap).toEqual([key(2, 'evening')]);
    expect(s.confirmed).toBeNull();
  });

  it('a stranger to the conversation is rejected', async () => {
    armConv([]);
    await expect(getScheduling('conv-1', 'u-intruder')).rejects.toMatchObject({ statusCode: 403 });
    expect(mockCanCall).not.toHaveBeenCalled();
  });

  // 1 Nov 2026 (L12): callsUnlocked keeps its 9 Sep meaning, because production's thread hides its scheduler
  // once it is true; the new canCall beside it says whether the two can ring each other for video now.
  it('callsUnlocked is still only a held meeting: false for a pair that never held one, true once calls_unlocked_at is set', async () => {
    armConv([], { ...CONV, calls_unlocked_at: null });
    expect(await getScheduling('conv-1', 'u-a')).toMatchObject({ callsUnlocked: false, canCall: true });
    armConv([], { ...CONV, calls_unlocked_at: new Date('2026-10-30T16:40:00Z') });
    expect(await getScheduling('conv-1', 'u-a')).toMatchObject({ callsUnlocked: true, canCall: true });
  });

  it('canCall asks whether the viewer may ring the other person, and is false when they may not (blocked, removed, not connected)', async () => {
    armConv([], { ...CONV, calls_unlocked_at: new Date() });
    mockCanCall.mockResolvedValue(false);
    const s = await getScheduling('conv-1', 'u-b');
    expect(mockCanCall).toHaveBeenCalledWith('u-b', 'u-a');
    expect(s).toMatchObject({ callsUnlocked: true, canCall: false });
  });
});

// 29 Nov 2026 (Shradha): the scheduler shows the other person's local time too, so the answer carries the zone saved
// on THEIR profile: a real zone, spelled as the runtime spells it, or null.
describe('getScheduling partnerTimeZone', () => {
  /** Arm the conversation with the partner's users row answering the zone read (or no row: not an active member). */
  function armPartner(row: { timezone: string | null } | null) {
    const zoneReads: Array<{ sql: string; params: unknown[] }> = [];
    mockQuery.mockImplementation((sql: string, params: unknown[] = []) => {
      if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [CONV] });
      if (/FROM meeting_availability/.test(sql)) return Promise.resolve({ rows: [] });
      if (/SELECT u\.timezone FROM users u/.test(sql)) {
        zoneReads.push({ sql, params });
        return Promise.resolve({ rows: row ? [row] : [] });
      }
      return Promise.resolve({ rows: [] });
    });
    return zoneReads;
  }

  it("is the other participant's saved zone, read for the partner and only while they are an active member", async () => {
    const reads = armPartner({ timezone: 'America/New_York' });
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.partnerTimeZone).toBe('America/New_York');
    expect(reads).toHaveLength(1);
    expect(reads[0].params).toEqual(['u-b']);
    expect(reads[0].sql).toMatch(/u\.status = 'active'/);
  });

  it('reads the other side for side B', async () => {
    const reads = armPartner({ timezone: 'Asia/Kolkata' });
    expect((await getScheduling('conv-1', 'u-b')).partnerTimeZone).toBe('Asia/Kolkata');
    expect(reads[0].params).toEqual(['u-a']);
  });

  it('is spelled as the runtime spells the zone', async () => {
    armPartner({ timezone: 'europe/berlin' });
    expect((await getScheduling('conv-1', 'u-a')).partnerTimeZone).toBe('Europe/Berlin');
  });

  it.each([
    ['no saved zone', { timezone: null }],
    ['an empty zone', { timezone: '' }],
    ['a zone that is not one', { timezone: 'Mars/Olympus_Mons' }],
    ['an offset, not a zone', { timezone: '+05:30' }],
    ['a former member (no active row)', null],
  ])('is null for %s', async (_label, row) => {
    armPartner(row);
    expect((await getScheduling('conv-1', 'u-a')).partnerTimeZone).toBeNull();
  });

  it('a stranger to the conversation gets no zone read at all', async () => {
    const reads = armPartner({ timezone: 'America/New_York' });
    await expect(getScheduling('conv-1', 'u-intruder')).rejects.toMatchObject({ statusCode: 403 });
    expect(reads).toHaveLength(0);
  });
});

// ── Availability-change dot (W-meet, 8 Sep 2026) ─────────────────────────────
describe('schedulingUpdated dot', () => {
  const older = new Date('2026-09-07T10:00:00Z');
  const newer = new Date('2026-09-07T11:00:00Z');

  it('is TRUE for me when the partner changed availability since I last looked', async () => {
    // I am side A. Partner (B) updated at `newer`; I last opened at `older`.
    armConv([], { ...CONV, avail_updated_at_b: newer, scheduler_seen_at_a: older });
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.schedulingUpdated).toBe(true);
  });

  it('is FALSE once I have opened the scheduler more recently than their change', async () => {
    armConv([], { ...CONV, avail_updated_at_b: older, scheduler_seen_at_a: newer });
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.schedulingUpdated).toBe(false);
  });

  it('is TRUE when the partner changed and I have never opened the scheduler', async () => {
    armConv([], { ...CONV, avail_updated_at_b: newer, scheduler_seen_at_a: null });
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.schedulingUpdated).toBe(true);
  });

  it('does not fire from MY OWN change (only the partner\'s counts)', async () => {
    // I am side A and only A has an update stamp — B (partner) never changed.
    armConv([], { ...CONV, avail_updated_at_a: newer, scheduler_seen_at_a: null });
    const s = await getScheduling('conv-1', 'u-a');
    expect(s.schedulingUpdated).toBe(false);
  });
});

// ── Concrete 30-minute slots (Stefan, 9 Sep 2026) ────────────────────────────
describe('time slots (UTC instants)', () => {
  const slotAt = (daysAhead: number, hh: number, mm: number) => {
    const d = new Date(NOW.getTime() + daysAhead * 86_400_000);
    d.setUTCHours(hh, mm, 0, 0);
    return d.toISOString().replace('.000Z', 'Z');
  };

  it('accepts a time on any five minutes from now up to the horizon', () => {
    expect(isValidWindowKey(slotAt(1, 13, 30), NOW)).toBe(true);
    expect(isValidWindowKey(slotAt(1, 9, 0), NOW)).toBe(true);
    expect(isValidWindowKey(slotAt(1, 18, 15), NOW)).toBe(true);
    expect(isValidWindowKey(slotAt(1, 18, 20), NOW)).toBe(true);
    expect(isValidWindowKey(slotAt(HORIZON_DAYS, 9, 0), NOW)).toBe(true);
  });
  it('rejects minutes off the five, the past beyond one slot of grace, and beyond the horizon', () => {
    expect(isValidWindowKey(slotAt(1, 13, 17), NOW)).toBe(false);
    expect(isValidWindowKey(slotAt(-1, 13, 30), NOW)).toBe(false);
    expect(isValidWindowKey(slotAt(HORIZON_DAYS + 2, 9, 0), NOW)).toBe(false);
    expect(isValidWindowKey('2026-07-20T13:30:00', NOW)).toBe(false); // no Z
  });
  it("labels a slot in the reader's timezone, UTC when unknown or invalid", () => {
    expect(windowLabel('2026-07-22T13:30:00Z', 'Europe/Berlin')).toBe('Wed 22 Jul, 15:30 CEST');
    expect(windowLabel('2026-07-22T13:30:00Z', 'Asia/Karachi')).toMatch(/^Wed 22 Jul, 18:30 (PKT|GMT\+5)$/);
    expect(windowLabel('2026-07-22T13:30:00Z')).toBe('Wed 22 Jul, 13:30 UTC');
    expect(windowLabel('2026-07-22T13:30:00Z', 'Mars/Olympus')).toBe('Wed 22 Jul, 13:30 UTC');
  });
  // 26 Oct 2026 (H2a): the confirmed-meeting bell read "Thu 05 Nov": en-GB's numeric date pattern
  // pads the day. Every other date the server writes says "5".
  it('writes a single-digit day as one digit, as every other date the server writes', () => {
    expect(windowLabel('2026-11-05T17:00:00Z', 'Europe/Berlin')).toMatch(/^Thu 5 Nov, 18:00 (CET|GMT\+1)$/);
    expect(windowLabel('2026-11-01T09:30:00Z')).toBe('Sun 1 Nov, 09:30 UTC');
  });
  it('confirming a slot uses the slot itself as the start time, with a custom length', async () => {
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 2); d.setUTCHours(13, 30, 0, 0);
    const SLOT = d.toISOString().replace('.000Z', 'Z');
    armConv([{ user_id: 'u-a', window_key: SLOT }, { user_id: 'u-b', window_key: SLOT }]);
    await confirmWindow('conv-1', 'u-a', SLOT, { durationMin: 20, type: 'audio' });
    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(c[0] as string))!;
    const params = upd[1] as unknown[];
    expect((params[3] as Date).toISOString()).toBe(d.toISOString()); // startAt = the slot
    expect(params[4]).toBe(20);                                       // custom minutes
    expect(params[5]).toBe('audio');
    // Shared thread line embeds the instant (each client localises it) + the
    // length, and carries the meta the card draws itself from.
    expect(cardContent()).toBe(`📅 Meeting confirmed: ${SLOT} · 20 min audio call`);
    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed', durationMin: 20, meetingType: 'audio' });
    // The partner's bell is in THEIR timezone (Berlin), not UTC. The type is a
    // bound parameter now, so the body sits at index 3: [user, type, title, body, link].
    const bell = mockQuery.mock.calls.find(c => /INSERT INTO notifications/.test(c[0] as string))!;
    expect((bell[1] as unknown[])[1]).toBe('meeting_confirmed');
    expect((bell[1] as unknown[])[3]).toMatch(/^\w{3} \d{1,2} \w{3}, \d{2}:\d{2} (CEST|CET|GMT\+[12]) · 20 min audio call$/);
  });
  it('a custom length as short as 5 minutes is allowed', async () => {
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 2); d.setUTCHours(9, 0, 0, 0);
    const SLOT = d.toISOString().replace('.000Z', 'Z');
    armConv([{ user_id: 'u-a', window_key: SLOT }, { user_id: 'u-b', window_key: SLOT }]);
    await confirmWindow('conv-1', 'u-a', SLOT, { durationMin: 5, type: 'video' });
    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(c[0] as string))!;
    expect((upd[1] as unknown[])[4]).toBe(5);
  });
  it('legacy day-part keys still validate and confirm (existing rows keep working)', () => {
    expect(isValidWindowKey(key(2, 'evening'), NOW)).toBe(true);
    expect(windowLabel('2026-07-22:evening')).toBe('Wed 22 Jul, evening');
  });
});

describe('markSchedulerSeen', () => {
  it('stamps side A\'s seen column for user_a', async () => {
    armConv([]);
    await markSchedulerSeen('conv-1', 'u-a');
    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations SET scheduler_seen_at_a/.test(c[0] as string));
    expect(upd).toBeTruthy();
  });
  it('stamps side B\'s seen column for user_b', async () => {
    armConv([]);
    await markSchedulerSeen('conv-1', 'u-b');
    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations SET scheduler_seen_at_b/.test(c[0] as string));
    expect(upd).toBeTruthy();
  });
});

describe('setAvailability', () => {
  it('replaces my selection: DELETE mine, then ONE insert for all of them', async () => {
    armConv([]);
    await setAvailability('conv-1', 'u-a', [futureKey(1), futureKey(2, 'evening')]);
    const sqls = mockQuery.mock.calls.map(c => c[0] as string);
    expect(sqls.some(s => /DELETE FROM meeting_availability/.test(s))).toBe(true);
    // One statement for the whole set, not one per time (a week of 30-minute
    // slots used to be 200 round trips inside the transaction).
    const inserts = sqls.filter(s => /INSERT INTO meeting_availability/.test(s));
    expect(inserts.length).toBe(1);
    expect(inserts[0]).toMatch(/unnest/);
  });

  it('rejects a window beyond the horizon with a 400', async () => {
    armConv([]);
    await expect(setAvailability('conv-1', 'u-a', [futureKey(HORIZON_DAYS + 5)]))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  // 19 Sep, latent: the client re-sends every saved time on each save and
  // cannot untick one that has passed, so rejecting the payload meant that the
  // morning after you first saved, saving failed for good.
  it('DROPS times that have already passed instead of failing the whole save', async () => {
    armConv([]);
    const good = futureKey(2);
    await expect(setAvailability('conv-1', 'u-a', [futureKey(-3), good])).resolves.toBeTruthy();
    const insert = mockQuery.mock.calls.find(c => /INSERT INTO meeting_availability/.test(c[0] as string))!;
    expect((insert[1] as unknown[])[2]).toEqual([good]);
  });

  it('stamps MY availability-changed time so the partner\'s dot can fire', async () => {
    armConv([]);
    await setAvailability('conv-1', 'u-a', [futureKey(1)]);
    const sqls = mockQuery.mock.calls.map(c => c[0] as string);
    expect(sqls.some(s => /UPDATE dm_conversations SET avail_updated_at_a = NOW\(\)/.test(s))).toBe(true);
  });

  it('tells the other person the first time I share anything', async () => {
    armSave([], [{ user_id: 'u-a', window_key: futureKey(1) }]); // nobody had anything
    await setAvailability('conv-1', 'u-a', [futureKey(1)]);
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
    expect(cardContent()).toMatch(/shared times they can meet/);
    expect(cardMeta()).toMatchObject({ type: 'availability_shared' });
  });

  it('says nothing on a later save that changes no overlap', async () => {
    // I already have times saved, so this is not my first share.
    armConv([{ user_id: 'u-a', window_key: futureKey(1) }], { ...CONV, avail_shared_at_a: new Date() });
    await setAvailability('conv-1', 'u-a', [futureKey(1), futureKey(2)]);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  // The second person to save is the one who creates the overlap, and before
  // this nobody was told: "we both have saved our availability?" / "no clue!!!"
  // 26 Oct 2026: a save that leaves exactly ONE shared time books it (the suite
  // below); two or more still get one proposal card, and nothing is booked.
  it('two shared slots still post one proposal card and confirm nothing', async () => {
    const first = futureSlot(2, 13);
    const second = futureSlot(2, 14, 30);
    // Partner already saved both; my save is what makes them an overlap.
    armSave(
      [{ user_id: 'u-b', window_key: first }, { user_id: 'u-b', window_key: second }],
      [
        { user_id: 'u-b', window_key: first }, { user_id: 'u-b', window_key: second },
        { user_id: 'u-a', window_key: first }, { user_id: 'u-a', window_key: second },
      ],
    );
    mockSendMtgEmail.mockClear();
    await setAvailability('conv-1', 'u-a', [first, second]);
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
    expect(cardMeta()).toMatchObject({ type: 'meeting_proposal', slots: [first, second] });
    // …and the partner is rung, with a link to this thread, not just /messages.
    const bell = mockQuery.mock.calls.find(c => /INSERT INTO notifications/.test(c[0] as string))!;
    expect(bell[0]).toMatch(/\$2/);
    expect((bell[1] as unknown[])[1]).toBe('meeting_proposed');
    expect((bell[1] as unknown[])[4]).toBe('/messages/conv-1');
    // Nothing was booked: no meeting written, no confirmation emails.
    expect(confirmations()).toHaveLength(0);
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
  });

  // 26 Oct 2026: the inbox shows a proposal's text, and the client puts every ISO instant in it
  // into the reader's own time. A label written here was UTC: Stefan read "Sun 25 Oct, 12:00 UTC"
  // and took it as "we meet Sunday at 12" when he had picked 13:00.
  it('the proposal text carries ISO instants', async () => {
    const first = futureSlot(3, 11);
    const second = futureSlot(3, 15);
    armSave(
      [{ user_id: 'u-b', window_key: first }, { user_id: 'u-b', window_key: second }],
      [
        { user_id: 'u-b', window_key: first }, { user_id: 'u-b', window_key: second },
        { user_id: 'u-a', window_key: first }, { user_id: 'u-a', window_key: second },
      ],
    );
    await setAvailability('conv-1', 'u-a', [first, second]);
    // 26 Oct 2026 (H2a): joined as a list is said, so it still reads once each instant is localised.
    expect(cardContent()).toBe(`You are both free: ${first} and ${second}. Pick one to confirm.`);
    expect(cardContent()).not.toMatch(/UTC/);
  });

  // Each instant becomes "Mon 2 Nov, 10:00" or the like on screen, which has a comma of its own, so
  // ", " between the instants read as one run of commas.
  it('three shared times read as a list: the first two by a comma, the last by "and"', async () => {
    const [first, second, third] = [futureSlot(3, 10), futureSlot(4, 14), futureSlot(5, 9)];
    const all = [first, second, third];
    armSave(
      all.map(window_key => ({ user_id: 'u-b', window_key })),
      [...all.map(window_key => ({ user_id: 'u-b', window_key })), ...all.map(window_key => ({ user_id: 'u-a', window_key }))],
    );
    await setAvailability('conv-1', 'u-a', all);
    expect(cardContent()).toBe(`You are both free: ${first}, ${second} and ${third}. Pick one to confirm.`);
  });

  it('a shared day part (no time of its own) is never booked: it still gets the proposal card, labelled as before', async () => {
    const shared = futureKey(2, 'evening');
    armSave(
      [{ user_id: 'u-b', window_key: shared }],
      [{ user_id: 'u-b', window_key: shared }, { user_id: 'u-a', window_key: shared }],
    );
    await setAvailability('conv-1', 'u-a', [shared]);
    expect(cardMeta()).toMatchObject({ type: 'meeting_proposal', slots: [shared] });
    expect(cardContent()).toBe(`You are both free: ${windowLabel(shared)}. Pick one to confirm.`);
    expect(confirmations()).toHaveLength(0);
  });

  it('does not post a second proposal when the same overlap is re-saved', async () => {
    const shared = futureKey(2, 'evening');
    // Both already have it: the overlap did not just come into existence.
    armConv(
      [{ user_id: 'u-a', window_key: shared }, { user_id: 'u-b', window_key: shared }],
      { ...CONV, meeting_proposed_key: shared, meeting_proposed_at: new Date() },
    );
    await setAvailability('conv-1', 'u-a', [shared, futureKey(3)]);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  it('says nothing once a meeting is already set', async () => {
    const shared = futureKey(2, 'evening');
    armSave(
      [{ user_id: 'u-b', window_key: shared }],
      [{ user_id: 'u-b', window_key: shared }, { user_id: 'u-a', window_key: shared }],
      { ...CONV, meeting_confirmed_window: shared },
    );
    await setAvailability('conv-1', 'u-a', [shared]);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  it('a meeting that stands is never moved by a save: one new shared time books nothing', async () => {
    const standing = futureSlot(2, 13);
    const other = futureSlot(3, 10);
    armSave(
      [{ user_id: 'u-b', window_key: other }],
      [{ user_id: 'u-b', window_key: other }, { user_id: 'u-a', window_key: other }],
      { ...CONV, meeting_confirmed_window: standing, meeting_start_at: new Date(standing), meeting_duration_min: 30 },
    );
    await setAvailability('conv-1', 'u-a', [other]);
    expect(confirmations()).toHaveLength(0);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  it('refuses to schedule with someone a block stands between', async () => {
    armConv([]);
    mockAreBlocked.mockResolvedValue(true);
    await expect(setAvailability('conv-1', 'u-a', [futureKey(1)]))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(mockInsertOn).not.toHaveBeenCalled();
  });
});

// ── Agreeing a time books it (25 Oct 2026) ───────────────────────────────────
//
// Stefan saved 2026-10-25T12:00:00Z (13:00 in Copenhagen) and Claus saved the same slot.
// The server posted "You are both free … Pick one to confirm", both panels had closed on
// Save, nobody found the one control that books, and no meeting existed (walkthrough
// 2:45:09: "press the green, and nothing happens"). The same time picked by both is now
// the agreement: the save that leaves exactly one shared future time confirms it, in the
// same transaction, exactly as Confirm would.
describe('setAvailability — agreeing a time books it', () => {
  afterEach(() => jest.useRealTimers());

  const both = (slot: string) => [{ user_id: 'u-b', window_key: slot }, { user_id: 'u-a', window_key: slot }];

  it('a save that creates exactly one shared future slot confirms it', async () => {
    const slot = futureSlot(2, 12);
    const conv = armBooking([{ user_id: 'u-b', window_key: slot }], both(slot));
    mockSendMtgEmail.mockClear();
    mockBroadcastDm.mockClear();

    const scheduling = await setAvailability('conv-1', 'u-a', [slot]);

    // The meeting is written: this slot is its start, 30 minutes, a video call, booked by the saver.
    expect(confirmations()).toHaveLength(1);
    const [, window, by, startAt, durationMin, type] = confirmations()[0][1] as unknown[];
    expect([window, by, (startAt as Date).toISOString(), durationMin, type])
      .toEqual([slot, 'u-a', new Date(slot).toISOString(), 30, 'video']);
    // One card in the thread, and it is the confirmed meeting, not a proposal.
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
    expect(cardContent()).toBe(`📅 Meeting confirmed: ${slot} · 30 min video call`);
    expect(cardMeta()).toEqual({
      type: 'meeting_confirmed', startAt: new Date(slot).toISOString(), durationMin: 30,
      meetingType: 'video', joinPath: '/meet/conv-1?scheduled=1&kind=video', meetingId: 'mtg-new',
    });
    expect(mockBroadcastDm).toHaveBeenCalledTimes(1);
    // The partner's bell says the time is confirmed; there is no "pick a time" bell at all.
    expect(bellsWritten()).toEqual([
      ['u-b', 'meeting_confirmed', 'Meeting time confirmed', expect.stringMatching(/ · 30 min video call$/), '/messages/conv-1'],
    ]);
    // Both people get the invite.
    expect(mockSendMtgEmail.mock.calls.map(c => c[0]).sort()).toEqual(['claus@example.com', 'stefan@example.com']);
    // The answer to the save says so: production's scheduler draws its confirmed card and Join from it.
    expect(scheduling.confirmed).toMatchObject({ window: slot, byUserId: 'u-a', durationMin: 30, type: 'video' });
    expect(conv.meeting_proposed_key).toBeNull();
  });

  it('the length and kind sent with the save are the ones booked', async () => {
    const slot = futureSlot(2, 16, 30);
    armBooking([{ user_id: 'u-b', window_key: slot }], both(slot));

    await setAvailability('conv-1', 'u-a', [slot], { durationMin: 45, type: 'audio' });

    const [, , , , durationMin, type] = confirmations()[0][1] as unknown[];
    expect([durationMin, type]).toEqual([45, 'audio']);
    expect(cardContent()).toBe(`📅 Meeting confirmed: ${slot} · 45 min audio call`);
    expect(cardMeta()).toMatchObject({ durationMin: 45, meetingType: 'audio', joinPath: '/meet/conv-1?scheduled=1&kind=audio' });
  });

  it('a legacy availability body { windows } with no durationMin/type is accepted, and books 30 minutes of video', async () => {
    // What the route passes for production's body, which has neither field.
    const slot = futureSlot(4, 8);
    armBooking([{ user_id: 'u-b', window_key: slot }], both(slot));

    await expect(setAvailability('conv-1', 'u-a', [slot], { durationMin: undefined, type: undefined })).resolves.toBeTruthy();

    const [, , , , durationMin, type] = confirmations()[0][1] as unknown[];
    expect([durationMin, type]).toEqual([30, 'video']);
  });

  it('auto-confirm on 2026-10-25 (EU clock change) stores 2026-10-25T12:00:00Z', async () => {
    // The moment of Claus's save in the walkthrough.
    jest.useFakeTimers({ now: new Date('2026-10-25T11:45:47Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const slot = '2026-10-25T12:00:00Z';
    armBooking([{ user_id: 'u-b', window_key: slot }], both(slot));

    const scheduling = await setAvailability('conv-1', 'u-a', [slot]);

    expect((confirmations()[0][1] as unknown[])[3]).toEqual(new Date('2026-10-25T12:00:00Z'));
    expect(cardContent()).toBe('📅 Meeting confirmed: 2026-10-25T12:00:00Z · 30 min video call');
    expect(cardMeta()).toMatchObject({ startAt: '2026-10-25T12:00:00.000Z' });
    // Copenhagen left summer time at 01:00 UTC that morning, so 12:00 UTC is 13:00 CET: the hour they picked.
    expect(bellsWritten()[0][3]).toMatch(/^Sun 25 Oct, 13:00 (CET|GMT\+1) · 30 min video call$/);
    expect(scheduling.confirmed?.startAt).toEqual(new Date('2026-10-25T12:00:00Z'));
  });

  it('a later save that leaves the one shared time as it was books nothing: only the save that makes it shared does', async () => {
    // Both have had this time since before (an older conversation, or one whose meeting was cancelled since):
    // adding another time of my own must not quietly book it.
    const slot = futureSlot(2, 12);
    const extra = futureSlot(2, 18);
    armBooking(
      both(slot),
      [...both(slot), { user_id: 'u-a', window_key: extra }],
    );

    await setAvailability('conv-1', 'u-a', [slot, extra]);

    expect(confirmations()).toHaveLength(0);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  it('a time that passes while the save runs does not make it look like a new agreement', async () => {
    // Both share 12:00 and 13:00, and the save changes neither. 12:00 goes by between the
    // two reads of the table: judged by two different clocks, the shared times would look
    // as if they had narrowed to 13:00 alone, which would book it. One save, one clock.
    jest.useFakeTimers({ now: new Date('2026-11-02T11:59:59.500Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const passing = '2026-11-02T12:00:00Z';
    const later = '2026-11-02T13:00:00Z';
    const rows = [...both(passing), ...both(later)];
    let reads = 0;
    mockQuery.mockImplementation((sql: string) => {
      if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [CONV] });
      if (/FROM meeting_availability/.test(sql)) {
        reads += 1;
        if (reads === 2) jest.setSystemTime(new Date('2026-11-02T12:00:01Z'));
        return Promise.resolve({ rows });
      }
      return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
    });

    await setAvailability('conv-1', 'u-a', [passing, later]);

    expect(confirmations()).toHaveLength(0);
    expect(mockInsertOn).not.toHaveBeenCalled();
  });

  it('narrowing two shared times down to one books the one left', async () => {
    const keep = futureSlot(2, 12);
    const drop = futureSlot(2, 13);
    armBooking(
      [...both(keep), ...both(drop)],
      [...both(keep), { user_id: 'u-b', window_key: drop }],
    );

    await setAvailability('conv-1', 'u-a', [keep]);

    expect(confirmations()).toHaveLength(1);
    expect((confirmations()[0][1] as unknown[])[1]).toBe(keep);
  });

  it('once the earlier meeting is over, a save that makes one new shared time books the next one', async () => {
    const next = futureSlot(3, 9);
    const longGone = new Date(Date.now() - 4 * 3_600_000);
    armBooking(
      [{ user_id: 'u-b', window_key: next }],
      both(next),
      { ...CONV, meeting_confirmed_window: longGone.toISOString().replace('.000Z', 'Z'), meeting_start_at: longGone, meeting_duration_min: 30 },
    );

    await setAvailability('conv-1', 'u-a', [next]);

    expect(confirmations()).toHaveLength(1);
    // A new meeting, not a move: the one it replaces had already ended.
    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed' });
    expect((cardMeta() as { movedFrom?: string }).movedFrom).toBeUndefined();
  });
});

describe('confirmWindow', () => {
  // H2b item 9 (26 Oct 2026): the client says which meeting it saw (expectedWindow: the standing meeting's window
  // key, or null for none). A standing meeting that no longer matches is refused with where things stand.
  describe('the meeting the client saw', () => {
    const standing = (window: string | null) => ({
      ...CONV,
      meeting_confirmed_window: window,
      meeting_start_at: window ? new Date(Date.now() + 3 * 86_400_000) : null,
      meeting_duration_min: window ? 30 : null,
    });
    const wanted = () => futureSlot(5, 9);
    const both = (slot: string) => [{ user_id: 'u-a', window_key: slot }, { user_id: 'u-b', window_key: slot }];

    it('a Move that names a meeting the partner has since moved is refused (409) with where things stand, and writes nothing', async () => {
      const slot = wanted();
      armConv(both(slot), standing('the-partner-moved-it'));
      await expect(confirmWindow('conv-1', 'u-a', slot, { expectedWindow: 'what-i-saw' })).rejects.toMatchObject({
        statusCode: 409,
        code: 'MEETING_CHANGED_SINCE_SEEN',
        message: 'The meeting time changed a moment ago. Here is where it stands now.',
        details: { scheduling: { conversationId: 'conv-1', partnerId: 'u-b' } },
      });
      expect(confirmations()).toHaveLength(0);
      expect(mockInsertOn).not.toHaveBeenCalled();
    });

    it('expecting no meeting while one now stands is refused the same way', async () => {
      const slot = wanted();
      armConv(both(slot), standing('booked-meanwhile'));
      await expect(confirmWindow('conv-1', 'u-a', slot, { expectedWindow: null })).rejects.toMatchObject({ statusCode: 409, code: 'MEETING_CHANGED_SINCE_SEEN' });
      expect(confirmations()).toHaveLength(0);
    });

    it('expecting no meeting when none stands books as before', async () => {
      const slot = wanted();
      armConv(both(slot), standing(null));
      await confirmWindow('conv-1', 'u-a', slot, { expectedWindow: null });
      expect(confirmations()).toHaveLength(1);
    });

    it('a Move that names the standing meeting goes through', async () => {
      const slot = wanted();
      armConv(both(slot), standing('what-i-saw'));
      await confirmWindow('conv-1', 'u-a', slot, { expectedWindow: 'what-i-saw' });
      expect(confirmations()).toHaveLength(1);
    });

    it('a meeting that is over is still what the client saw: naming its window books afresh, no 409 (review M3)', async () => {
      // The client is shown the confirmed window even once the meeting is over, so that is what it names.
      const slot = wanted();
      armConv(both(slot), {
        ...CONV, meeting_confirmed_window: 'over-and-done', meeting_start_at: new Date(Date.now() - 2 * 86_400_000), meeting_duration_min: 30,
      });
      await confirmWindow('conv-1', 'u-a', slot, { expectedWindow: 'over-and-done' });
      expect(confirmations()).toHaveLength(1);
    });

    it('a legacy day part the conversation holds (no time of its own) is matched by its key: naming it goes through, naming another is refused (review M3)', async () => {
      const dayPart = futureKey(2, 'evening');
      const dayPartHeld = { ...CONV, meeting_confirmed_window: dayPart, meeting_start_at: null, meeting_duration_min: null };
      const slot = wanted();
      armConv(both(slot), dayPartHeld);
      await confirmWindow('conv-1', 'u-a', slot, { expectedWindow: dayPart });
      expect(confirmations()).toHaveLength(1);

      armConv(both(slot), dayPartHeld);
      await expect(confirmWindow('conv-1', 'u-a', slot, { expectedWindow: futureKey(3, 'morning') }))
        .rejects.toMatchObject({ statusCode: 409, code: 'MEETING_CHANGED_SINCE_SEEN' });
    });

    it('without the field (production\'s client) nothing is checked', async () => {
      const slot = wanted();
      armConv(both(slot), standing('the-partner-moved-it'));
      await confirmWindow('conv-1', 'u-a', slot);
      expect(confirmations()).toHaveLength(1);
    });
  });

  it('rejects a window only ONE side selected', async () => {
    const windowKey = futureKey(2);
    armConv([{ user_id: 'u-a', window_key: windowKey }]); // partner never picked it
    await expect(confirmWindow('conv-1', 'u-a', windowKey))
      .rejects.toMatchObject({ statusCode: 409 });
  });

  // 26 Oct 2026: the time was shared when the screen was drawn, and the partner has taken it off
  // since. A 409 with where both people's times stand now lets the client redraw instead of
  // showing a dead end.
  it('confirm on a slot no longer shared throws ConflictError with the current scheduling in details', async () => {
    const slot = futureSlot(2, 13);
    const mine = futureSlot(2, 15);
    armConv([{ user_id: 'u-a', window_key: slot }, { user_id: 'u-a', window_key: mine }, { user_id: 'u-b', window_key: futureSlot(4, 9) }]);
    mockSendMtgEmail.mockClear();

    await expect(confirmWindow('conv-1', 'u-a', slot)).rejects.toMatchObject({
      statusCode: 409,
      code: 'MEETING_TIME_NOT_SHARED',
      message: 'That time is no longer free for both of you.',
      details: {
        scheduling: {
          conversationId: 'conv-1', partnerId: 'u-b',
          mine: [slot, mine].sort(), theirs: [futureSlot(4, 9)], overlap: [], confirmed: null,
        },
      },
    });
    expect(confirmations()).toHaveLength(0);
    expect(mockInsertOn).not.toHaveBeenCalled();
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
  });

  it('confirms an overlap window: updates the conversation, drops a thread message, notifies the partner', async () => {
    const windowKey = futureKey(2, 'evening');
    armConv([
      { user_id: 'u-a', window_key: windowKey },
      { user_id: 'u-b', window_key: windowKey },
    ]);
    mockBroadcastDm.mockClear();

    await confirmWindow('conv-1', 'u-a', windowKey);

    const sqls = mockQuery.mock.calls.map(c => c[0] as string);
    expect(sqls.some(s => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(s))).toBe(true);
    // The card is written by the confirmer, inside the same transaction.
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
    const call = mockInsertOn.mock.calls[0] as unknown[];
    expect(call[1]).toBe('u-a');
    expect(call[2]).toBe('u-b');
    expect(call[3]).toMatch(/Meeting confirmed/);
    expect((call[5] as { kind: string }).kind).toBe('system');
    // …and it is fanned out to both inboxes/threads in real time (notify:false —
    // the meeting_confirmed bell below covers the notification).
    expect(mockBroadcastDm).toHaveBeenCalledTimes(1);
    const bcall = mockBroadcastDm.mock.calls[0] as unknown[];
    expect(bcall[1]).toBe('u-a');
    expect(bcall[2]).toBe('u-b');
    expect(bcall[3]).toBe('conv-1');
    expect(bcall[5]).toMatchObject({ notify: false });
    // Bell notification for the partner, linking to THIS thread.
    const notif = mockQuery.mock.calls.find(c => /INSERT INTO notifications/.test(c[0] as string))!;
    expect((notif[1] as unknown[])[0]).toBe('u-b');
    expect((notif[1] as unknown[])[1]).toBe('meeting_confirmed');
    expect((notif[1] as unknown[])[4]).toBe('/messages/conv-1');
  });

  it('an exact time is stored and emailed to both people as a calendar invite (W6)', async () => {
    const windowKey = futureKey(3, 'afternoon');
    const day = windowKey.split(':')[0];
    const startAt = new Date(`${day}T14:00:00Z`).toISOString();
    // Answer the users lookup with two real emails; everything else as before.
    mockQuery.mockImplementation((sql: string) => {
      if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [CONV] });
      if (/FROM meeting_availability/.test(sql)) return Promise.resolve({ rows: [
        { user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey },
      ] });
      if (/FROM users WHERE id = ANY/.test(sql)) return Promise.resolve({ rows: [
        { id: 'u-a', display_name: 'Ana', email: 'ana@example.com', timezone: 'Europe/Berlin' },
        { id: 'u-b', display_name: 'Bo', email: 'bo@example.com', timezone: 'America/New_York' },
      ] });
      return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
    });
    mockSendMtgEmail.mockClear();

    await confirmWindow('conv-1', 'u-a', windowKey, { startAt, durationMin: 45 });

    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(c[0] as string))!;
    expect(String(upd[0])).toMatch(/meeting_start_at = \$4, meeting_duration_min = \$5/);
    expect((upd[1] as unknown[])[3]).toBeInstanceOf(Date);       // startAt
    expect((upd[1] as unknown[])[4]).toBe(45);                    // durationMin
    // Both people get the invite, each with their own timezone.
    expect(mockSendMtgEmail).toHaveBeenCalledTimes(2);
    const recipients = mockSendMtgEmail.mock.calls.map(c => c[0]).sort();
    expect(recipients).toEqual(['ana@example.com', 'bo@example.com']);
  });

  // 21 Oct 2026 (the client, 19 Oct): "Call it REASON everywhere". The entry that lands in each
  // person's calendar is a "REASON meeting", arranged on REASON, organised by the person who confirmed it.
  describe('the calendar entry the two people get says REASON', () => {
    async function confirmWithEmails(confirmerName: string | null) {
      const windowKey = futureKey(3, 'afternoon');
      const day = windowKey.split(':')[0];
      const startAt = new Date(`${day}T14:00:00Z`).toISOString();
      mockQuery.mockImplementation((sql: string) => {
        if (/FROM dm_conversations WHERE id/.test(sql)) return Promise.resolve({ rows: [CONV] });
        if (/FROM meeting_availability/.test(sql)) return Promise.resolve({ rows: [
          { user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey },
        ] });
        if (/FROM users WHERE id = ANY/.test(sql)) return Promise.resolve({ rows: [
          { id: 'u-a', display_name: confirmerName, email: 'ana@example.com', timezone: 'Europe/Berlin' },
          { id: 'u-b', display_name: 'Bo', email: 'bo@example.com', timezone: 'America/New_York' },
        ] });
        return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
      });
      mockIcsInputs.length = 0;
      mockGoogleInputs.length = 0;
      await confirmWindow('conv-1', 'u-a', windowKey, { startAt, durationMin: 45 });
    }

    // 1 Nov 2026 (T7, 30 Oct review 5b): the file's DESCRIPTION gains the join link (its SUMMARY and LOCATION are
    // unchanged), and each person's Google and Outlook.com links are "Meeting with {the other} on REASON", with the
    // join link in the details and as where, so the entry they make has a way into the call.
    it('the file is a "REASON meeting" arranged on REASON whose description carries the join link', async () => {
      await confirmWithEmails('Ana');

      const joinUrl = `${config.clientUrl}/meet/conv-1?scheduled=1&kind=video`;
      expect(mockIcsInputs.map(i => i.title)).toEqual(['REASON meeting', 'REASON meeting']);
      expect(mockIcsInputs.map(i => i.description)).toEqual([
        `A 1:1 meeting arranged on REASON with Bo. Join: ${config.clientUrl}/meet/conv-1?scheduled=1&kind=video`,
        `A 1:1 meeting arranged on REASON with Ana. Join: ${config.clientUrl}/meet/conv-1?scheduled=1&kind=video`,
      ]);
      expect(mockIcsInputs.map(i => i.location)).toEqual([joinUrl, joinUrl]);
    });

    // 11 Nov 2026 (Shirley Palmer's RSN 09): the email carries the attached invitation only, no Google or Outlook link.
    it('each email carries the attached invitation and no Google or Outlook.com link', async () => {
      await confirmWithEmails('Ana');
      expect(mockGoogleInputs).toHaveLength(0);
      expect(mockSendMtgEmail).toHaveBeenCalledTimes(2);
      for (const call of mockSendMtgEmail.mock.calls) {
        const data = call[2] as Record<string, unknown>;
        expect(data.icsContent).toBe('ICSCONTENT');
        expect(data).not.toHaveProperty('googleCalendarUrl');
        expect(data).not.toHaveProperty('outlookCalendarUrl');
      }
    });

    it('a person with no name on file is "your match" in the other\'s invitation, as in the email', async () => {
      await confirmWithEmails(null);
      const byRecipient = Object.fromEntries(mockSendMtgEmail.mock.calls.map(c => [c[0], c[2] as Record<string, unknown>]));
      expect(byRecipient['bo@example.com']).toMatchObject({ partnerName: 'your match' });
      expect(byRecipient['ana@example.com']).toMatchObject({ partnerName: 'Bo' });
    });

    it('is organised by the person who confirmed it', async () => {
      await confirmWithEmails('Ana');
      expect(mockIcsInputs.map(i => i.organizerName)).toEqual(['Ana', 'Ana']);
    });

    it('is organised by REASON when the person who confirmed it has no name on file', async () => {
      await confirmWithEmails(null);
      expect(mockIcsInputs.map(i => i.organizerName)).toEqual(['REASON', 'REASON']);
    });
  });

  it('rejects an exact time in the past', async () => {
    const windowKey = futureKey(3, 'afternoon');
    armConv([
      { user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey },
    ]);
    await expect(confirmWindow('conv-1', 'u-a', windowKey, { startAt: '2020-01-01T10:00:00Z', durationMin: 30 }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  // Replaces "a failed thread message does not lose the confirmation itself".
  // That was the old shape: the meeting was saved and the card was best-effort,
  // so a meeting could exist that neither person was ever told about. They now
  // land together or not at all.
  it('a meeting is never stored without the card that announces it', async () => {
    const windowKey = futureKey(2);
    armConv([
      { user_id: 'u-a', window_key: windowKey },
      { user_id: 'u-b', window_key: windowKey },
    ]);
    mockInsertOn.mockRejectedValue(new Error('dm down'));
    await expect(confirmWindow('conv-1', 'u-a', windowKey)).rejects.toThrow('dm down');
  });

  it('pressing Confirm twice books ONE meeting, with no second card, bell or email', async () => {
    const windowKey = futureKey(2, 'evening');
    // Second press: the row already carries this very window.
    armConv(
      [{ user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey }],
      { ...CONV, meeting_confirmed_window: windowKey, meeting_start_at: null, meeting_duration_min: null },
    );
    mockSendMtgEmail.mockClear();
    const res = await confirmWindow('conv-1', 'u-a', windowKey);
    expect(res.confirmed?.window).toBe(windowKey);
    expect(mockInsertOn).not.toHaveBeenCalled();
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
    const sqls = mockQuery.mock.calls.map(c => c[0] as string);
    expect(sqls.some(s => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(s))).toBe(false);
  });

  // Refusing a different time looked like the careful choice, and it was the
  // wrong one: nothing cancels a meeting, so a pair who needed Thursday instead
  // of Tuesday had no way out at all. Moving it is allowed; what matters is
  // that the person counting on the old time is told (21 Sep 2026).
  it('moves the meeting to a DIFFERENT time, and says it moved', async () => {
    const standing = futureKey(2, 'evening');
    const other = futureKey(3, 'morning');
    const start = new Date(Date.now() + 2 * 86_400_000);
    armConv(
      [{ user_id: 'u-a', window_key: other }, { user_id: 'u-b', window_key: other }],
      { ...CONV, meeting_confirmed_window: standing, meeting_start_at: start, meeting_duration_min: 30 },
    );
    const newStart = new Date(Date.now() + 3 * 86_400_000);
    await confirmWindow('conv-1', 'u-a', other, { startAt: newStart.toISOString(), durationMin: 30 });
    // The write happens (the mocked row is static, so read it off the UPDATE).
    const upd = mockQuery.mock.calls.find(c => /UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(c[0] as string));
    expect(upd).toBeTruthy();
    expect((upd![1] as unknown[])[1]).toBe(other);
    // One card, carrying the time it replaced so the card can say so.
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed', movedFrom: start.toISOString() });
    // And the bell does not arrive wearing the original's words.
    const bell = mockQuery.mock.calls.find(c => /INSERT INTO notifications/.test(c[0] as string));
    expect(bell).toBeTruthy(); // the partner is told
    expect((bell![1] as unknown[])[0]).toBe('u-b');
    expect((bell![1] as unknown[])[2]).toBe('Meeting time changed');
  });

  // The card renders movedFrom in the reader's own time, so it has to be an
  // instant. A meeting agreed as a day part has no instant to show, and a key
  // like "2026-09-24:evening" would land on a member's screen raw.
  it('carries no movedFrom when the meeting it replaced had no exact time', async () => {
    const standing = futureKey(2, 'evening');
    const other = futureKey(3, 'morning');
    armConv(
      [{ user_id: 'u-a', window_key: other }, { user_id: 'u-b', window_key: other }],
      { ...CONV, meeting_confirmed_window: standing, meeting_start_at: null, meeting_duration_min: null },
    );
    const newStart = new Date(Date.now() + 3 * 86_400_000);
    await confirmWindow('conv-1', 'u-a', other, { startAt: newStart.toISOString(), durationMin: 30 });
    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed' });
    expect((cardMeta() as { movedFrom?: string }).movedFrom).toBeUndefined();
  });

  it('lets them pick again once the earlier meeting is over', async () => {
    const stale = futureKey(1);
    const next = futureKey(3, 'morning');
    const longGone = new Date(Date.now() - 4 * 3_600_000);
    armConv(
      [{ user_id: 'u-a', window_key: next }, { user_id: 'u-b', window_key: next }],
      { ...CONV, meeting_confirmed_window: stale, meeting_start_at: longGone, meeting_duration_min: 30 },
    );
    await expect(confirmWindow('conv-1', 'u-a', next)).resolves.toBeTruthy();
    expect(mockInsertOn).toHaveBeenCalledTimes(1);
  });

  it('refuses to confirm with someone a block stands between', async () => {
    const windowKey = futureKey(2);
    armConv([
      { user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey },
    ]);
    mockAreBlocked.mockResolvedValue(true);
    await expect(confirmWindow('conv-1', 'u-a', windowKey)).rejects.toMatchObject({ statusCode: 403 });
  });
});

// ── A confirmed meeting is a row of its own (26 Oct 2026, CON-04/05) ─────────
//
// Stefan and Claus agreed a time and nothing appeared under Events. Every booking (Confirm, or a save
// that agrees a time) now writes one meetings row, in the SAME transaction as the conversation's
// meeting_* columns that production's client reads, and points the conversation at it. A move updates
// that row (same calendar identity, one SEQUENCE up) instead of overwriting the meeting's history.
describe('the meetings row a booking writes', () => {
  const both = (slot: string) => [{ user_id: 'u-b', window_key: slot }, { user_id: 'u-a', window_key: slot }];
  /** The statements matching `pattern`, with the parameters each was run with. */
  const sqlCalls = (pattern: RegExp) => mockQuery.mock.calls.filter(c => pattern.test(c[0] as string));
  /** What the Nth confirmation email was asked to say. */
  const emailData = (n = 0) => mockSendMtgEmail.mock.calls[n][2] as Record<string, unknown>;
  /** The entity tags each user's room was sent, in order. */
  const tagsSentTo = (userId: string) => mockEmits
    .filter(([room, event]) => room === `user:${userId}` && event === 'entity:changed')
    .map(([, , payload]) => (payload as { entities: string[] }).entities);

  beforeEach(() => {
    mockSendMtgEmail.mockClear();
    mockIcsInputs.length = 0;
  });

  it('confirm writes one meetings row (context = the accepted request\'s message, request_id) and points the conversation at it, in the same transaction as meeting_*', async () => {
    const slot = futureSlot(2, 13);
    armBooking(both(slot), both(slot), CONV, { request: { id: 'poke-9', message: 'Coffee about your seed round?' } });

    await confirmWindow('conv-1', 'u-a', slot);

    // The request that connected the pair, whichever of them sent it.
    const lookup = sqlCalls(/FROM user_pokes/);
    expect(lookup).toHaveLength(1);
    expect(String(lookup[0][0])).toMatch(/status = 'accepted'/);
    expect(String(lookup[0][0])).toMatch(/sender_id = \$1 AND recipient_id = \$2\) OR \(sender_id = \$2 AND recipient_id = \$1/);
    expect(lookup[0][1]).toEqual(['u-a', 'u-b']);
    // One row: the pair, the request and its note, the time, 30 minutes of video, booked by the confirmer.
    const inserts = sqlCalls(/INSERT INTO meetings/);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][1]).toEqual(['conv-1', 'u-a', 'u-b', 'poke-9', 'Coffee about your seed round?', new Date(slot), 30, 'video', 'u-a', null]);
    // The conversation's columns are written as before, and now name the meeting they describe.
    expect(confirmations()).toHaveLength(1);
    expect((confirmations()[0][1] as unknown[]).slice(1, 7)).toEqual([slot, 'u-a', new Date(slot), 30, 'video', 'mtg-new']);
    // All of it inside the one transaction: the meeting never exists without the conversation saying so.
    const booking = /FROM user_pokes|INSERT INTO meetings|UPDATE dm_conversations\s+SET meeting_confirmed_window|INSERT INTO direct_messages/;
    expect(mockTxSql.filter(s => /FROM user_pokes|INSERT INTO meetings|UPDATE dm_conversations\s+SET meeting_confirmed_window/.test(s))).toHaveLength(3);
    expect(mockPoolSql.filter(s => booking.test(s))).toEqual([]);
  });

  it('a save that agrees a time (the auto-confirm) writes the same row, inside the save\'s own transaction', async () => {
    const slot = futureSlot(3, 9, 30);
    armBooking([{ user_id: 'u-b', window_key: slot }], both(slot), CONV, { request: { id: 'poke-2', message: 'Hello' } });

    await setAvailability('conv-1', 'u-a', [slot], { durationMin: 20, type: 'audio' });

    const inserts = sqlCalls(/INSERT INTO meetings/);
    expect(inserts).toHaveLength(1);
    expect(inserts[0][1]).toEqual(['conv-1', 'u-a', 'u-b', 'poke-2', 'Hello', new Date(slot), 20, 'audio', 'u-a', null]);
    expect(mockTxSql.filter(s => /INSERT INTO meetings/.test(s))).toHaveLength(1);
    expect((confirmations()[0][1] as unknown[])[6]).toBe('mtg-new');
  });

  it('a pair connected without a request (they met at an event) gets a meeting with no context', async () => {
    const slot = futureSlot(2, 15);
    armBooking(both(slot), both(slot), CONV, { request: null });

    await confirmWindow('conv-1', 'u-a', slot);

    const [params] = sqlCalls(/INSERT INTO meetings/).map(c => c[1] as unknown[]);
    expect(params.slice(3, 5)).toEqual([null, null]);
  });

  it('a request note made of spaces is no context at all', async () => {
    const slot = futureSlot(2, 16);
    armBooking(both(slot), both(slot), CONV, { request: { id: 'poke-3', message: '   ' } });

    await confirmWindow('conv-1', 'u-a', slot);

    const [params] = sqlCalls(/INSERT INTO meetings/).map(c => c[1] as unknown[]);
    expect(params.slice(3, 5)).toEqual(['poke-3', null]);
  });

  it('the card in the thread and the scheduling both name the meeting, so a screen can open its page', async () => {
    const slot = futureSlot(2, 17);
    armBooking(both(slot), both(slot));

    const scheduling = await confirmWindow('conv-1', 'u-a', slot);

    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed', meetingId: 'mtg-new' });
    expect(scheduling.confirmed?.meetingId).toBe('mtg-new');
  });

  it('a move updates the same row: the new time, length and kind, moved_from the old start, one SEQUENCE up and a reminder again; no second row', async () => {
    const standingStart = new Date(Date.now() + 2 * 86_400_000);
    standingStart.setUTCMinutes(0, 0, 0);
    const standing = standingStart.toISOString().replace('.000Z', 'Z');
    const next = futureSlot(4, 10);
    armBooking(
      both(next), both(next),
      { ...CONV, meeting_confirmed_window: standing, meeting_start_at: standingStart, meeting_duration_min: 30, current_meeting_id: 'mtg-1' },
      { moved: { id: 'mtg-1', calendar_sequence: 2, confirmed_by: 'u-b' } },
    );

    await confirmWindow('conv-1', 'u-a', next, { durationMin: 45, type: 'audio' });

    expect(sqlCalls(/INSERT INTO meetings/)).toHaveLength(0);
    const moves = sqlCalls(/UPDATE meetings/);
    expect(moves).toHaveLength(1);
    const move = String(moves[0][0]).replace(/\s+/g, ' ');
    expect(move).toMatch(/SET start_at = \$2, duration_min = \$3, kind = \$4, moved_from = start_at, calendar_sequence = calendar_sequence \+ 1, reminder_sent_at = NULL, updated_at = NOW\(\)/);
    expect(move).toMatch(/WHERE id = \$1 AND status = 'scheduled'/);
    expect(moves[0][1]).toEqual(['mtg-1', new Date(next), 45, 'audio']);
    // The conversation goes on naming the same meeting; the move happened in the booking's transaction.
    expect((confirmations()[0][1] as unknown[])[6]).toBe('mtg-1');
    expect(mockTxSql.filter(s => /UPDATE meetings/.test(s))).toHaveLength(1);
    // The card and the bell say it moved, as before.
    expect(cardMeta()).toMatchObject({ type: 'meeting_confirmed', movedFrom: standingStart.toISOString(), meetingId: 'mtg-1' });
  });

  it('a moved meeting\'s invite keeps its calendar identity, goes one SEQUENCE up, and stays organised by whoever booked it first', async () => {
    const standingStart = new Date(Date.now() + 2 * 86_400_000);
    standingStart.setUTCMinutes(30, 0, 0);
    const next = futureSlot(5, 11);
    armBooking(
      both(next), both(next),
      { ...CONV, meeting_confirmed_window: standingStart.toISOString().replace('.000Z', 'Z'), meeting_start_at: standingStart, meeting_duration_min: 30, current_meeting_id: 'mtg-1' },
      { moved: { id: 'mtg-1', calendar_sequence: 1, confirmed_by: 'u-b' } },
    );

    await confirmWindow('conv-1', 'u-a', next);

    expect(mockIcsInputs).toHaveLength(2);
    for (const ics of mockIcsInputs) {
      expect(ics).toMatchObject({ uid: 'meeting-mtg-1', sequence: 1, organizerName: 'Stefan', organizerEmail: 'stefan@example.com' });
    }
    // Both people are told it moved.
    expect(mockSendMtgEmail).toHaveBeenCalledTimes(2);
    expect(emailData(0)).toMatchObject({ moved: true });
    expect(emailData(1)).toMatchObject({ moved: true });
  });

  it('a new meeting\'s invite is meeting-<id> at SEQUENCE 0, and the email links Events', async () => {
    const slot = futureSlot(2, 18);
    armBooking(both(slot), both(slot));

    await confirmWindow('conv-1', 'u-a', slot);

    expect(mockIcsInputs.map(i => [i.uid, i.sequence])).toEqual([['meeting-mtg-new', 0], ['meeting-mtg-new', 0]]);
    expect(emailData(0)).toMatchObject({ moved: false, eventsUrl: expect.stringMatching(/\/sessions$/) });
  });

  it('tells both people\'s screens: each gets their own meetings list and the meeting', async () => {
    const slot = futureSlot(2, 19);
    armBooking(both(slot), both(slot));

    await confirmWindow('conv-1', 'u-a', slot);

    expect(tagsSentTo('u-a')).toContainEqual(['user:u-a:meetings', 'meeting:mtg-new']);
    expect(tagsSentTo('u-b')).toContainEqual(['user:u-b:meetings', 'meeting:mtg-new']);
    // Neither is sent the other's list.
    expect(tagsSentTo('u-a').flat()).not.toContain('user:u-b:meetings');
  });

  it('confirming the meeting that already stands writes no meetings row and tells nobody again', async () => {
    const slot = futureSlot(2, 20);
    armBooking(both(slot), both(slot), {
      ...CONV, meeting_confirmed_window: slot, meeting_start_at: new Date(slot), meeting_duration_min: 30, current_meeting_id: 'mtg-1',
    });

    await confirmWindow('conv-1', 'u-a', slot);

    expect(sqlCalls(/INSERT INTO meetings|UPDATE meetings/)).toHaveLength(0);
    expect(tagsSentTo('u-a')).toEqual([]);
  });

  it('a legacy day-part confirm has no time to put under Events: no row, and the conversation names no meeting', async () => {
    const windowKey = futureKey(2, 'evening');
    armBooking(both(windowKey), both(windowKey));

    await confirmWindow('conv-1', 'u-a', windowKey);

    expect(sqlCalls(/INSERT INTO meetings|UPDATE meetings/)).toHaveLength(0);
    expect((confirmations()[0][1] as unknown[])[6]).toBeNull();
  });

  it('a day part confirmed over a timed meeting that still stands cancels that meeting\'s row, so Events never shows it as coming', async () => {
    const windowKey = futureKey(3, 'morning');
    const standingStart = new Date(Date.now() + 86_400_000);
    armBooking(both(windowKey), both(windowKey), {
      ...CONV, meeting_confirmed_window: standingStart.toISOString(), meeting_start_at: standingStart, meeting_duration_min: 30, current_meeting_id: 'mtg-1',
    });

    await confirmWindow('conv-1', 'u-a', windowKey);

    const cancels = sqlCalls(/UPDATE meetings/);
    expect(cancels).toHaveLength(1);
    expect(String(cancels[0][0]).replace(/\s+/g, ' ')).toMatch(/SET status = 'cancelled', cancelled_by = \$2, cancelled_at = NOW\(\), updated_at = NOW\(\) WHERE id = \$1 AND status = 'scheduled'/);
    expect(cancels[0][1]).toEqual(['mtg-1', 'u-a']);
    expect((confirmations()[0][1] as unknown[])[6]).toBeNull();
  });

  it('a timed meeting that stands without a row of its own (booked by the old server while this one deployed) is booked as a new row that says what it moved from', async () => {
    const standingStart = new Date(Date.now() + 2 * 86_400_000);
    standingStart.setUTCMinutes(0, 0, 0);
    const next = futureSlot(4, 14);
    armBooking(both(next), both(next), {
      ...CONV, meeting_confirmed_window: standingStart.toISOString().replace('.000Z', 'Z'), meeting_start_at: standingStart, meeting_duration_min: 30, current_meeting_id: null,
    });

    await confirmWindow('conv-1', 'u-a', next);

    expect(sqlCalls(/UPDATE meetings/)).toHaveLength(0);
    const [params] = sqlCalls(/INSERT INTO meetings/).map(c => c[1] as unknown[]);
    expect(params[9]).toEqual(standingStart);
  });

  // 26 Oct 2026 (H2a): the server before 26 Oct books and moves meetings on the conversation alone. While it
  // still answers during a deploy, or after a rollback, it leaves current_meeting_id naming a row that no
  // longer describes the meeting (over, cancelled, or at the time it moved away from). Every read of the
  // pointer takes it through a guard, so such a row is never moved, linked or stamped as the meeting.
  it('the scheduling read and the booking\'s read take the pointer only while its row is scheduled at the conversation\'s time', async () => {
    const slot = futureSlot(2, 13);
    armBooking(both(slot), both(slot));

    await getScheduling('conv-1', 'u-a');
    await confirmWindow('conv-1', 'u-a', slot);

    const reads = mockQuery.mock.calls.map(c => String(c[0]).replace(/\s+/g, ' '))
      .filter(s => /FROM dm_conversations WHERE id = \$1/.test(s) && /current_meeting_id/.test(s));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const sql of reads) {
      expect(sql).toMatch(/\(SELECT m\.id FROM meetings m WHERE m\.id = dm_conversations\.current_meeting_id AND m\.status = 'scheduled' AND m\.start_at = dm_conversations\.meeting_start_at\) AS current_meeting_id/);
      expect(sql).not.toMatch(/calls_unlocked_at, current_meeting_id/);
    }
  });

  // 26 Oct 2026 (H2a review): a statement that waits for the row lock re-reads the conversation at its newest
  // version but the meetings as they were when it began, so with the guard inside it a Confirm that waited
  // behind another booking read that booking's meeting as stale and wrote a second one. The lock is a
  // statement of its own; the guarded read is the next one (the two-session proof: booking-waits.sql.test.ts).
  it('locks the conversation in a statement of its own, then reads it with the guard: no statement does both', async () => {
    const slot = futureSlot(2, 13);
    armBooking(both(slot), both(slot));

    await confirmWindow('conv-1', 'u-a', slot);

    const tx = mockTxSql.map(s => s.replace(/\s+/g, ' ').trim());
    const lockAt = tx.indexOf('SELECT 1 FROM dm_conversations WHERE id = $1 FOR UPDATE');
    const readAt = tx.findIndex(s => /FROM dm_conversations WHERE id = \$1$/.test(s) && /AS current_meeting_id/.test(s));
    expect(lockAt).toBeGreaterThanOrEqual(0);
    expect(readAt).toBe(lockAt + 1);
    expect(tx.filter(s => /FOR UPDATE/.test(s) && /current_meeting_id/.test(s))).toEqual([]);
  });
});

describe('isMeetingOver', () => {
  it('stands until 30 minutes after it should have ended', () => {
    const start = new Date('2026-09-24T13:00:00Z');
    expect(isMeetingOver(start, 30, new Date('2026-09-24T13:45:00Z'))).toBe(false);
    expect(isMeetingOver(start, 30, new Date('2026-09-24T14:01:00Z'))).toBe(true);
    expect(isMeetingOver(null, 30, new Date('2030-01-01T00:00:00Z'))).toBe(false);
  });
});

describe('isPastKey', () => {
  it('knows a slot by its instant and a daypart by the end of its day', () => {
    expect(isPastKey('2026-09-24T13:00:00Z', new Date('2026-09-24T14:00:00Z'))).toBe(true);
    expect(isPastKey('2026-09-24T13:00:00Z', new Date('2026-09-24T12:00:00Z'))).toBe(false);
    expect(isPastKey('2026-09-24:evening', new Date('2026-09-25T13:00:00Z'))).toBe(true);
    expect(isPastKey('2026-09-24:evening', new Date('2026-09-24T23:00:00Z'))).toBe(false);
  });
});

// ── acceptPoke seeds the introduction into the new thread ────────────────────
// (REASON Phase 2 — "we introduce them to each other". The poke's message
// becomes the first DM instead of dying with the accepted poke.)

describe('acceptPoke intro seeding', () => {
  // block.service is mocked ONCE at the top of this file (mockAreBlocked).
  // A second jest.mock for the same path here would be hoisted above it and
  // silently win, which is what made the scheduling block tests pass by
  // accident: they were asserting against this always-false stub.

  function armAccept(message: string | null) {
    const request = {
      id: 'poke-1', sender_id: 'u-send', recipient_id: 'u-recv',
      status: 'pending', message, responded_at: null as Date | null, created_at: new Date(), preferred_format: null,
    };
    mockQuery.mockImplementation((sql: string, params: unknown[] = []) => {
      // The accept is a claim: only a pending request sent to this member changes, and it comes back whole.
      if (/UPDATE user_pokes[\s\S]*WHERE id = \$1/.test(sql)) {
        if (request.status !== 'pending' || params[1] !== request.recipient_id) return Promise.resolve({ rows: [] });
        Object.assign(request, { status: params[2], responded_at: new Date() });
        return Promise.resolve({ rows: [{ ...request }] });
      }
      if (/FROM user_pokes WHERE id/.test(sql)) return Promise.resolve({ rows: [{ ...request }] });
      if (/UPDATE user_pokes/.test(sql)) return Promise.resolve({ rows: [] }); // no request the other way
      if (/SELECT status(?:, account_kind)? FROM users WHERE id/.test(sql)) return Promise.resolve({ rows: [{ status: 'active', account_kind: 'member' }] });
      if (/INSERT INTO dm_conversations/.test(sql)) return Promise.resolve({ rows: [{ id: 'conv-9' }] });
      if (/SELECT display_name FROM users WHERE id/.test(sql)) return Promise.resolve({ rows: [{ display_name: 'Recv Person' }] });
      if (/INSERT INTO notifications/.test(sql)) return Promise.resolve({ rows: [{ id: 'notif-1', created_at: new Date() }] });
      if (/INSERT INTO direct_messages/.test(sql)) return Promise.resolve({ rows: [{
        id: 'dm-1', conversation_id: 'conv-9', from_user_id: 'u-send',
        content: message ?? "You're connected. Say hello.", read_at: null, created_at: new Date(),
        attachment_url: null, attachment_type: null, attachment_meta: null,
      }] });
      return Promise.resolve({ rows: [] });
    });
  }

  // 30 Oct 2026: the thread opens with REASON's introduction card (a system row from the sender, so
  // unread counts are as before), and REASON's line is on the card, not in a bubble of the sender's.
  it('a poke WITH REASON\'s sentence opens the thread with the introduction card carrying it', async () => {
    const pokeService = await import('../../../services/poke/poke.service');
    armAccept('You fit what they want. We think you two should meet.');
    await pokeService.acceptPoke('poke-1', 'u-recv');
    const dmInserts = mockQuery.mock.calls.filter(c => /INSERT INTO direct_messages/.test(c[0] as string));
    expect(dmInserts).toHaveLength(1); // the card only: the request carried no note of the member's own
    const params = dmInserts[0][1] as string[];
    expect(params[1]).toBe('conv-9');            // conversation
    expect(params[2]).toBe('u-send');            // from the sender
    expect(params[3]).toMatch(/accepted\. Why REASON suggested this: You fit what they want\.$/);
    expect(params[4]).toBe('system');
  });

  // Task F3 (23 Jul 2026) — a message-less poke used to seed nothing, leaving
  // a 0-message conversation canMessage()'s grandfather clause could never
  // open. It now seeds a fallback line instead, sender-authored, so the
  // thread is always usable. Full coverage of this edge lives in
  // __tests__/services/poke/poke.service.test.ts; this pin just confirms
  // the old "seeds nothing" behavior is gone.
  it('a message-less poke seeds the fallback intro instead of nothing', async () => {
    const pokeService = await import('../../../services/poke/poke.service');
    armAccept(null);
    await pokeService.acceptPoke('poke-1', 'u-recv');
    const dmInsert = mockQuery.mock.calls.find(c => /INSERT INTO direct_messages/.test(c[0] as string));
    expect(dmInsert).toBeTruthy();
    const params = dmInsert![1] as string[];
    expect(params[2]).toBe('u-send');
    expect(params[3]).toBe("You're connected. Say hello.");
  });
});

// ── 11 Nov 2026 (Shirley Palmer's RSN 09): the sent-invitation log ──────────────────────────────────────
// "Meeting booked. Calendar invitation sent by email." only when it went, and a retried booking never emails twice:
// each person's invitation is claimed in meeting_invite_emails BEFORE it is offered to the provider, the provider's
// answer is written back, and both people's screens are told once it is known.
describe('the sent-invitation log (RSN 09)', () => {
  interface Ledger { claimable: Record<string, boolean>; status?: string; stale?: boolean; claimFails?: string[] }
  async function book(opts: { emails?: [string | null, string | null]; ledger?: Ledger } = {}) {
    const windowKey = futureKey(3, 'afternoon');
    const day = windowKey.split(':')[0];
    const startAt = new Date(`${day}T14:00:00Z`).toISOString();
    const [ana, bo] = opts.emails ?? ['ana@example.com', 'bo@example.com'];
    const ledger = opts.ledger ?? { claimable: { 'u-a': true, 'u-b': true } };
    // The conversation as the booking leaves it, so the answer read after it shows the meeting.
    let current: Record<string, unknown> = { ...CONV };
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
      const s = String(sql).replace(/\s+/g, ' ');
      if (/UPDATE dm_conversations SET meeting_confirmed_window/.test(s)) {
        const p = params as unknown[];
        current = {
          ...current, meeting_confirmed_window: p[1], meeting_confirmed_by: p[2], meeting_confirmed_at: NOW,
          meeting_start_at: p[3], meeting_duration_min: p[4], meeting_type: p[5], current_meeting_id: p[6],
        };
        return Promise.resolve({ rows: [] });
      }
      if (/FROM dm_conversations WHERE id/.test(s)) return Promise.resolve({ rows: [current] });
      if (/FROM meeting_availability/.test(s)) return Promise.resolve({ rows: [
        { user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey },
      ] });
      if (/FROM users WHERE id = ANY/.test(s)) return Promise.resolve({ rows: [
        { id: 'u-a', display_name: 'Ana', email: ana, timezone: 'Europe/Berlin' },
        { id: 'u-b', display_name: 'Bo', email: bo, timezone: 'America/New_York' },
      ] });
      if (/INSERT INTO meeting_invite_emails/.test(s)) {
        if (ledger.claimFails?.includes(String(params?.[1]))) return Promise.reject(new Error('connection lost'));
        return Promise.resolve({ rows: ledger.claimable[String(params?.[1])] ? [{ id: `log-${String(params?.[1])}` }] : [] });
      }
      if (/FROM meeting_invite_emails e JOIN meetings m/.test(s)) {
        return Promise.resolve({ rows: ledger.status ? [{ status: ledger.status, stale: !!ledger.stale }] : [] });
      }
      if (/INSERT INTO meetings/.test(s)) return Promise.resolve({ rows: [{ id: 'mtg-1' }] });
      return Promise.resolve({ rows: [{ id: 'n1', created_at: NOW }] });
    });
    mockSendMtgEmail.mockClear();
    return confirmWindow('conv-1', 'u-a', windowKey, { startAt, durationMin: 30 });
  }
  const claims = () => mockQuery.mock.calls.filter(c => /INSERT INTO meeting_invite_emails/.test(String(c[0])));
  const settles = () => mockQuery.mock.calls.filter(c => /UPDATE meeting_invite_emails SET status/.test(String(c[0])));

  it('claims each person\'s invitation for this meeting time before sending, then writes what the provider said', async () => {
    await book();
    const sql = String(claims()[0][0]).replace(/\s+/g, ' ');
    expect(sql).toContain("INSERT INTO meeting_invite_emails (meeting_id, user_id, sequence, method, status) VALUES ($1, $2, $3, 'REQUEST', $4)");
    // Only a row that never went may be claimed again: one sent or on its way never is, unless "on its way" has
    // stood longer than SENDING_STALE_MINUTES (a restart mid-send; fix round 1).
    expect(sql).toContain("ON CONFLICT (meeting_id, user_id, sequence, method) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW() WHERE meeting_invite_emails.status IN ('failed', 'no_provider', 'no_address') OR (meeting_invite_emails.status = 'sending' AND meeting_invite_emails.updated_at < NOW() - ($5::int * INTERVAL '1 minute')) RETURNING id");
    expect(claims().map(c => c[1])).toEqual([['mtg-1', 'u-a', 0, 'sending', 2], ['mtg-1', 'u-b', 0, 'sending', 2]]);
    expect(mockSendMtgEmail).toHaveBeenCalledTimes(2);
    expect(settles().map(c => (c[1] as unknown[]).slice(0, 4))).toEqual([['mtg-1', 'u-a', 0, 'sent'], ['mtg-1', 'u-b', 0, 'sent']]);
    expect(String(settles()[0][0])).toMatch(/AND status = 'sending'/);
  });

  it('a second dispatch for the same meeting time finds the claim taken and sends nothing again', async () => {
    await book({ ledger: { claimable: { 'u-a': false, 'u-b': false } } });
    expect(claims()).toHaveLength(2);
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
    expect(settles()).toHaveLength(0);
  });

  it('only the person whose invitation never went is sent one', async () => {
    await book({ ledger: { claimable: { 'u-a': false, 'u-b': true } } });
    expect(mockSendMtgEmail.mock.calls.map(c => c[0])).toEqual(['bo@example.com']);
  });

  it('no email address: recorded as no_address, nothing sent to them; the other still gets theirs', async () => {
    await book({ emails: [null, 'bo@example.com'] });
    expect(claims().map(c => (c[1] as unknown[])[3])).toEqual(['no_address', 'sending']);
    expect(mockSendMtgEmail.mock.calls.map(c => c[0])).toEqual(['bo@example.com']);
  });

  it('no mail provider: recorded as no_provider for both, nothing offered to send', async () => {
    mockProviderReady.mockReturnValue(false);
    await book();
    expect(claims().map(c => (c[1] as unknown[])[3])).toEqual(['no_provider', 'no_provider']);
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
  });

  it('a refusal or a throw from the provider is written as failed, never as sent', async () => {
    mockSendMtgEmail.mockResolvedValueOnce({ sent: false }).mockRejectedValueOnce(new Error('network'));
    await book();
    expect(settles().map(c => (c[1] as unknown[])[3])).toEqual(['failed', 'failed']);
  });

  it('once the provider has answered, both people\'s thread, scheduler and meeting page are told to read it again', async () => {
    await book();
    const tags = mockEmits.filter(([, event]) => event === 'entity:changed').map(([room, , payload]) => [room, (payload as { entities: string[] }).entities]);
    for (const room of ['user:u-a', 'user:u-b']) {
      expect(tags.filter(([r]) => r === room).flatMap(([, e]) => e as string[])).toEqual(expect.arrayContaining(['meeting:mtg-1', 'dm-conversation:conv-1']));
    }
  });

  it('the booking\'s own answer says whether MY invitation went (the log, at the meeting\'s current SEQUENCE)', async () => {
    const after = await book({ ledger: { claimable: { 'u-a': true, 'u-b': true }, status: 'sent' } });
    expect(after.confirmed?.inviteEmail).toBe('sent');
    const read = mockQuery.mock.calls.find(c => /FROM meeting_invite_emails e/.test(String(c[0])))!;
    expect(String(read[0]).replace(/\s+/g, ' ')).toContain('JOIN meetings m ON m.id = e.meeting_id AND m.calendar_sequence = e.sequence');
    expect(String(read[0]).replace(/\s+/g, ' ')).toContain("e.updated_at < NOW() - ($3::int * INTERVAL '1 minute') AS stale");
    expect(read[1]).toEqual(['mtg-1', 'u-a', 2]);
  });

  it.each([
    ['sending', 'sending'], ['failed', 'not_sent'], ['no_provider', 'not_sent'], ['no_address', 'no_address'], [undefined, null],
  ])('a log row "%s" reads as %s', async (status, state) => {
    const after = await book({ ledger: { claimable: { 'u-a': true, 'u-b': true }, status } });
    expect(after.confirmed?.inviteEmail).toBe(state);
  });

  // Fix round 1 (I-3): a send cut off by a restart left the row 'sending' for good.
  it('a "sending" row older than two minutes reads as not sent, never "emailing now" forever', async () => {
    const after = await book({ ledger: { claimable: { 'u-a': true, 'u-b': true }, status: 'sending', stale: true } });
    expect(after.confirmed?.inviteEmail).toBe('not_sent');
  });

  // Fix round 1 (M-9): an invitation that cannot be logged is not sent (it could go twice), and the booking says so.
  it('a claim that cannot be written sends nothing to that person, and the booking\'s own answer says not sent', async () => {
    const after = await book({ ledger: { claimable: { 'u-a': true, 'u-b': true }, status: 'sent', claimFails: ['u-a'] } });
    expect(mockSendMtgEmail.mock.calls.map(c => c[0])).toEqual(['bo@example.com']);
    expect(after.confirmed?.inviteEmail).toBe('not_sent');
  });

  it('pressing Confirm again on the same time claims nothing and sends nothing', async () => {
    const windowKey = futureKey(2, 'evening');
    armConv(
      [{ user_id: 'u-a', window_key: windowKey }, { user_id: 'u-b', window_key: windowKey }],
      { ...CONV, meeting_confirmed_window: windowKey, meeting_start_at: null, meeting_duration_min: null },
    );
    mockSendMtgEmail.mockClear();
    await confirmWindow('conv-1', 'u-a', windowKey);
    expect(claims()).toHaveLength(0);
    expect(mockSendMtgEmail).not.toHaveBeenCalled();
  });
});
