// ─── Open meeting times (14 Dec 2026) against a real Postgres ─────────────────────────────────────────────────────
//
// open-times.service.ts and meeting-windows.service.ts unchanged, their SQL run on a Postgres with migration 165
// applied, inside one transaction rolled back at the end (no row is left). Pinned on the real statements:
//   - a member's weekly open times are saved and read back; a bad zone is refused;
//   - another member's scheduler offers them (theirsOpen), and one can be booked with the booker's Confirm alone;
//   - once booked, that half hour is busy for the member everywhere: gone from their offer in their other
//     conversations, and a booking there at that time is refused (409 MEETING_TIME_NOT_SHARED), also for a time both
//     picked by hand;
//   - a save that picks exactly one of the other person's open times books it, as a save that agrees on one time does;
//   - a short or odd open time (18:00 to 18:20) is one slot of its length, booked inside it and to the minute (15 Dec);
//   - the migrations' checks (165, 166) refuse a time off the five minutes and an empty range.
//
// Opt-in, because it needs the local scratch database (it refuses anything else):
//   OPEN_TIMES_SQL_TEST_DB=postgresql://…@127.0.0.1:54329/rsn_c2 npx jest src/__tests__/services/meetings/open-times.sql.test.ts

import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const url = process.env.OPEN_TIMES_SQL_TEST_DB;
const suite = url ? describe : describe.skip;

let mockClient: Client | null = null;
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params),
  transaction: (run: (client: unknown) => Promise<unknown>) => run(mockClient),
}));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
// No socket server in a test: every emit is best-effort and returns at once without one.
jest.mock('../../../index', () => ({ __esModule: true, io: null }));
jest.mock('../../../services/email/email.service', () => ({
  __esModule: true,
  emailProviderReady: () => false,
  sendMeetingConfirmedEmail: jest.fn(),
}));

import { getOpenTimes, saveOpenTimes } from '../../../services/meetings/open-times.service';
import { confirmInTx, getScheduling, setAvailability } from '../../../services/dm/meeting-windows.service';

suite('open meeting times on a real Postgres (one rolled-back transaction)', () => {
  const tag = Date.now().toString(36);
  const ids = { ana: randomUUID(), ben: randomUUID(), cleo: randomUUID() };
  const conv = { anaBen: '', anaCleo: '' };
  const sql = async (text: string, params: unknown[] = []) => (await mockClient!.query(text, params)).rows;

  // Two days ahead at 10:00 and 11:00 UTC: always ahead of now, always inside a 09:00 to 17:00 UTC range.
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const T10 = `${day}T10:00:00Z`;
  const T11 = `${day}T11:00:00Z`;
  const T14 = `${day}T14:00:00Z`;
  const allWeek = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 9 * 60, endMin: 17 * 60 }));
  const book = (conversationId: string, actor: string, window: string) => confirmInTx(
    mockClient as never, conversationId, actor, { window, startAt: window, durationMin: 30, type: 'video' },
  );

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:5433[0-9]\/|@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: OPEN_TIMES_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    for (const [name, id] of Object.entries(ids)) {
      await sql(
        `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, timezone)
         VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', 'UTC')`,
        [id, `${name}-${tag}@getreason.app`, name],
      );
    }
    const pair = (x: string, y: string) => (x < y ? [x, y] : [y, x]);
    conv.anaBen = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(ids.ana, ids.ben)))[0].id;
    conv.anaCleo = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(ids.ana, ids.cleo)))[0].id;
  });

  afterAll(async () => {
    if (!mockClient) return;
    await sql('ROLLBACK');
    await mockClient.end();
  });

  it('saves a week of open times and reads them back; a zone nobody knows is refused', async () => {
    const saved = await saveOpenTimes(ids.ana, 'UTC', allWeek);
    expect(saved.timeZone).toBe('UTC');
    expect(saved.ranges).toHaveLength(7);
    expect(await getOpenTimes(ids.ana)).toEqual(saved);
    await expect(saveOpenTimes(ids.ana, 'Not/AZone', allWeek)).rejects.toMatchObject({ statusCode: 400 });
    expect((await getOpenTimes(ids.ana)).ranges).toHaveLength(7);
    expect(await getOpenTimes(ids.cleo)).toEqual({ timeZone: null, ranges: [] });
  });

  it('the other person sees them in every conversation; the owner sees them as their own', async () => {
    const benView = await getScheduling(conv.anaBen, ids.ben);
    expect(benView.theirsOpen).toEqual(expect.arrayContaining([T10, T11, T14]));
    expect(benView.mineOpen).toEqual([]);
    expect(benView.hasOpenTimes).toBe(false);
    expect(benView.overlap).toEqual([]);
    const anaView = await getScheduling(conv.anaCleo, ids.ana);
    expect(anaView.mineOpen).toEqual(expect.arrayContaining([T10, T11]));
    expect(anaView.hasOpenTimes).toBe(true);
    expect(anaView.busy).toEqual([]);
  });

  it('Ben books one of Ana\'s open times with his Confirm alone', async () => {
    const done = await book(conv.anaBen, ids.ben, T10);
    expect(done.already).toBe(false);
    const [meeting] = await sql(`SELECT start_at, status FROM meetings WHERE conversation_id = $1`, [conv.anaBen]);
    expect(meeting).toEqual({ start_at: new Date(T10), status: 'scheduled' });
  });

  it('that half hour is now busy for Ana everywhere: Cleo is not offered it, and cannot book it', async () => {
    const cleoView = await getScheduling(conv.anaCleo, ids.cleo);
    expect(cleoView.theirsOpen).not.toContain(T10);
    expect(cleoView.theirsOpen).toContain(T11);
    const anaView = await getScheduling(conv.anaCleo, ids.ana);
    expect(anaView.busy).toContain(T10);
    expect(anaView.mineOpen).not.toContain(T10);
    // Even a time both picked by hand: Ana is already booked then.
    await sql(
      `INSERT INTO meeting_availability (conversation_id, user_id, window_key) VALUES ($1, $2, $4), ($1, $3, $4)`,
      [conv.anaCleo, ids.ana, ids.cleo, T10],
    );
    expect((await getScheduling(conv.anaCleo, ids.cleo)).overlap).not.toContain(T10);
    await expect(book(conv.anaCleo, ids.cleo, T10)).rejects.toMatchObject({ statusCode: 409, code: 'MEETING_TIME_NOT_SHARED' });
    // A 60-minute meeting at 09:30 would run into it too.
    await expect(confirmInTx(mockClient as never, conv.anaCleo, ids.cleo, { window: `${day}T09:30:00Z`, startAt: `${day}T09:30:00Z`, durationMin: 60, type: 'video' }))
      .rejects.toMatchObject({ statusCode: 409 });
    await sql(`DELETE FROM meeting_availability WHERE conversation_id = $1`, [conv.anaCleo]);
  });

  it('a meeting months ahead keeps that time too: nobody else can book Ana then (22 Dec 2026)', async () => {
    // 20:00 is outside Ana's open times, so only the picks make it bookable. 45 days was as far as bookings were read.
    const far = `${new Date(Date.now() + 170 * 86_400_000).toISOString().slice(0, 10)}T20:00:00Z`;
    await setAvailability(conv.anaCleo, ids.cleo, [far]);
    await sql(`INSERT INTO meeting_availability (conversation_id, user_id, window_key) VALUES ($1, $2, $3)`, [conv.anaCleo, ids.ana, far]);
    await sql(
      `INSERT INTO meetings (conversation_id, user_a_id, user_b_id, start_at, duration_min, status, kind, source, confirmed_by) VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid), $4, 30, 'scheduled', 'video', 'scheduled', $2)`,
      [conv.anaBen, ids.ana, ids.ben, far],
    );
    const view = await getScheduling(conv.anaCleo, ids.ana);
    expect(view.busy).toContain(far);
    expect(view.overlap).not.toContain(far);
    await expect(book(conv.anaCleo, ids.cleo, far)).rejects.toMatchObject({ statusCode: 409, code: 'MEETING_TIME_NOT_SHARED' });
    await sql(`DELETE FROM meetings WHERE conversation_id = $1 AND start_at = $2`, [conv.anaBen, far]);
    await sql(`DELETE FROM meeting_availability WHERE conversation_id = $1`, [conv.anaCleo]);
  });

  it('a time Cleo offers that Ana does not is not bookable by Cleo', async () => {
    await expect(book(conv.anaCleo, ids.cleo, `${day}T20:00:00Z`)).rejects.toMatchObject({ statusCode: 409 });
  });

  it('Cleo picking exactly one of Ana\'s open times and sending books it', async () => {
    const after = await setAvailability(conv.anaCleo, ids.cleo, [T11]);
    expect(after.confirmed?.window).toBe(T11);
    const rows = await sql(`SELECT start_at FROM meetings WHERE conversation_id = $1 AND status = 'scheduled'`, [conv.anaCleo]);
    expect(rows).toEqual([{ start_at: new Date(T11) }]);
    // And Ben's scheduler no longer offers 11:00 either.
    expect((await getScheduling(conv.anaBen, ids.ben)).theirsOpen).not.toContain(T11);
  });

  it('moving a meeting within its own conversation is not a clash with itself', async () => {
    const moved = await book(conv.anaBen, ids.ben, `${day}T10:30:00Z`);
    expect(moved.already).toBe(false);
    const rows = await sql(`SELECT start_at FROM meetings WHERE conversation_id = $1 AND status = 'scheduled'`, [conv.anaBen]);
    expect(rows).toEqual([{ start_at: new Date(`${day}T10:30:00Z`) }]);
  });

  it('clearing open times takes them off every scheduler', async () => {
    await saveOpenTimes(ids.ana, 'UTC', []);
    expect((await getScheduling(conv.anaBen, ids.ben)).theirsOpen).toEqual([]);
  });

  describe('review of 14 Dec: what a booking on an open time may and may not do', () => {
    const more = { dan: randomUUID(), eve: randomUUID(), fay: randomUUID() };
    const c = { danEve: '', danFay: '' };
    // Dan is open 13:00 to 14:00 only, and has a meeting elsewhere (with Fay) at 13:30 on the second day.
    const D13 = `${day}T13:00:00Z`;
    const D1330 = `${day}T13:30:00Z`;

    beforeAll(async () => {
      for (const [name, id] of Object.entries(more)) {
        await sql(
          `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, timezone)
           VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', 'UTC')`,
          [id, `${name}-${tag}@getreason.app`, name],
        );
      }
      const pair = (x: string, y: string) => (x < y ? [x, y] : [y, x]);
      c.danEve = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(more.dan, more.eve)))[0].id;
      c.danFay = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(more.dan, more.fay)))[0].id;
      await saveOpenTimes(more.dan, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 13 * 60, endMin: 14 * 60 })));
    });

    it('an open half hour cannot be stretched past what Dan offers, nor moved to another start', async () => {
      await expect(confirmInTx(mockClient as never, c.danEve, more.eve, { window: D13, startAt: D13, durationMin: 240, type: 'video' }))
        .rejects.toMatchObject({ statusCode: 409 });
      await expect(confirmInTx(mockClient as never, c.danEve, more.eve, { window: D13, startAt: `${day}T20:00:00Z`, durationMin: 30, type: 'video' }))
        .rejects.toMatchObject({ statusCode: 409 });
      // An hour inside his open hour is fine; undone here so the next case starts clean.
      await sql('SAVEPOINT hour');
      expect((await confirmInTx(mockClient as never, c.danEve, more.eve, { window: D13, startAt: D13, durationMin: 60, type: 'video' })).already).toBe(false);
      await sql('ROLLBACK TO SAVEPOINT hour');
    });

    it('a save whose one shared time clashes for its length still saves the picks and books nothing', async () => {
      // Fay books Dan at 13:30 elsewhere; Eve then picks 13:00 with a 60-minute length.
      expect((await setAvailability(c.danFay, more.fay, [D1330])).confirmed?.window).toBe(D1330);
      const after = await setAvailability(c.danEve, more.eve, [D13], { durationMin: 60 });
      expect(after.confirmed).toBeNull();
      expect(after.mine).toEqual([D13]);
      expect(await sql(`SELECT 1 FROM meetings WHERE conversation_id = $1`, [c.danEve])).toHaveLength(0);
    });

    it('two members whose open times overlap: no save books or announces a time neither picked', async () => {
      await saveOpenTimes(more.eve, 'UTC', [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 13 * 60, endMin: 14 * 60 })));
      const cards = async () => (await sql(
        `SELECT count(*)::int AS n FROM direct_messages WHERE conversation_id = $1 AND kind = 'system'`, [c.danEve]))[0].n;
      const before = await cards();
      // Eve takes her pick away: only open/open overlap is left, and nothing is booked or posted.
      const after = await setAvailability(c.danEve, more.eve, []);
      expect(after.confirmed).toBeNull();
      expect(after.overlap).toContain(D13);
      expect(await cards()).toBe(before);
      // Picking that one time is a press: it books, for 30 minutes inside both open hours.
      const booked = await setAvailability(c.danEve, more.eve, [D13], { durationMin: 30 });
      expect(booked.confirmed?.window).toBe(D13);
    });
  });

  describe('short and typed open times (Shradha, 15 Dec 2026)', () => {
    const p = { gil: randomUUID(), hal: randomUUID(), ivy: randomUUID() };
    const c = { gilHal: '', gilIvy: '' };
    const E = (hm: string) => `${day}T${hm}:00Z`;
    const week = (...ranges: Array<[number, number]>) => [0, 1, 2, 3, 4, 5, 6]
      .flatMap((weekday) => ranges.map(([startMin, endMin]) => ({ weekday, startMin, endMin })));
    const confirm = (conversation: string, actor: string, at: string, durationMin: number) => confirmInTx(
      mockClient as never, conversation, actor, { window: at, startAt: at, durationMin, type: 'video' });
    const onlyToday = (keys: string[]) => keys.filter((k) => k.startsWith(day));

    beforeAll(async () => {
      for (const [name, id] of Object.entries(p)) {
        await sql(
          `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, timezone)
           VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', 'UTC')`,
          [id, `${name}-${tag}@getreason.app`, name],
        );
      }
      const pair = (x: string, y: string) => (x < y ? [x, y] : [y, x]);
      c.gilHal = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(p.gil, p.hal)))[0].id;
      c.gilIvy = (await sql(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, pair(p.gil, p.ivy)))[0].id;
      // Gil: 18:00 to 18:20, 18:20 to 18:35, and 19:00 to 20:00, every day.
      await saveOpenTimes(p.gil, 'UTC', week([1080, 1100], [1100, 1115], [1140, 1200]));
    });

    it('each short time is one slot, and the answer says how long it lasts', async () => {
      const hal = await getScheduling(c.gilHal, p.hal);
      expect(onlyToday(hal.theirsOpen)).toEqual([E('18:00'), E('18:20'), E('19:00'), E('19:30')]);
      expect(hal.theirsOpenSpans.filter((s) => s.from.startsWith(day))).toEqual([
        { from: E('18:00'), to: E('18:20') }, { from: E('18:20'), to: E('18:35') }, { from: E('19:00'), to: E('20:00') },
      ]);
    });

    it('it is booked for its length or less, never past its end, though the next open time follows at once', async () => {
      await expect(confirm(c.gilHal, p.hal, E('18:00'), 30)).rejects.toMatchObject({ statusCode: 409, code: 'MEETING_TIME_NOT_SHARED' });
      await sql('SAVEPOINT short');
      expect((await confirm(c.gilHal, p.hal, E('18:00'), 20)).already).toBe(false);
      await sql('ROLLBACK TO SAVEPOINT short');
      expect((await confirm(c.gilHal, p.hal, E('18:00'), 15)).already).toBe(false);
    });

    it('the meeting takes its own minutes only: 18:20 is still open to Ivy, and 18:00 is not', async () => {
      const ivy = await getScheduling(c.gilIvy, p.ivy);
      expect(onlyToday(ivy.theirsOpen)).toEqual([E('18:20'), E('19:00'), E('19:30')]);
      expect((await getScheduling(c.gilIvy, p.gil)).busy).toEqual([E('18:00')]);
      await expect(confirm(c.gilIvy, p.ivy, E('18:10'), 10)).rejects.toMatchObject({ statusCode: 409 });
    });

    it('sending a pick on a 15-minute time books 15 minutes, not the usual 30', async () => {
      const after = await setAvailability(c.gilIvy, p.ivy, [E('18:20')], { durationMin: 30 });
      expect(after.confirmed).toMatchObject({ window: E('18:20'), durationMin: 15 });
      await sql(`UPDATE meetings SET status = 'cancelled' WHERE conversation_id = $1`, [c.gilIvy]);
      await sql(`UPDATE dm_conversations SET meeting_confirmed_window = NULL, meeting_start_at = NULL, current_meeting_id = NULL WHERE id = $1`, [c.gilIvy]);
      await sql(`DELETE FROM meeting_availability WHERE conversation_id = $1`, [c.gilIvy]);
    });

    it('a time typed inside an open time (19:15 in 19:00 to 20:00) is one Gil offers', async () => {
      await expect(confirm(c.gilIvy, p.ivy, E('19:15'), 60)).rejects.toMatchObject({ statusCode: 409 });
      const after = await setAvailability(c.gilIvy, p.ivy, [E('19:15')], { durationMin: 30 });
      expect(after.confirmed).toMatchObject({ window: E('19:15'), durationMin: 30 });
      // Hal's view: the first slot keeps the fifteen minutes before it, the second the fifteen after.
      const hal = await getScheduling(c.gilHal, p.hal);
      expect(onlyToday(hal.theirsOpen)).toEqual([E('18:00'), E('18:20'), E('19:00'), E('19:45')]);
      expect(hal.theirsOpenSpans.filter((s) => s.from.startsWith(`${day}T19`))).toEqual([
        { from: E('19:00'), to: E('19:15') }, { from: E('19:45'), to: E('20:00') },
      ]);
    });
  });

  it('migration 166 takes five minutes, and is safe to run twice', async () => {
    await sql(readFileSync(join(__dirname, '../../../db/migrations/166_open_times_five_minutes.sql'), 'utf8'));
    await sql('SAVEPOINT five');
    await sql(`INSERT INTO member_open_times (user_id, weekday, start_min, end_min, time_zone) VALUES ($1, 1, 545, 560, 'UTC')`, [ids.ben]);
    await sql('ROLLBACK TO SAVEPOINT five');
  });

  it('the checks refuse a time off the five minutes and an empty range', async () => {
    await sql('SAVEPOINT bad');
    await expect(sql(`INSERT INTO member_open_times (user_id, weekday, start_min, end_min, time_zone) VALUES ($1, 1, 547, 600, 'UTC')`, [ids.ben]))
      .rejects.toThrow(/check/i);
    await sql('ROLLBACK TO SAVEPOINT bad');
    await expect(sql(`INSERT INTO member_open_times (user_id, weekday, start_min, end_min, time_zone) VALUES ($1, 1, 600, 600, 'UTC')`, [ids.ben]))
      .rejects.toThrow(/check/i);
    await sql('ROLLBACK TO SAVEPOINT bad');
  });
});
