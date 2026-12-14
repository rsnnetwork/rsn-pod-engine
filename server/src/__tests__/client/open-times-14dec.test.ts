// server/src/__tests__/client/open-times-14dec.test.ts
// Open meeting times (Shradha 11 Dec, Stefan's yes 13 Dec): the scheduler's cells for the other person's open times,
// the member's own and a time booked elsewhere, what a Confirm may book, and the Edit profile form's rules. Executed.
import * as fs from 'fs';
import * as path from 'path';
import {
  OWN_OPEN_TIME, TAKEN_TIME, bookableTimes, cellAriaLabel, cellState, cellText,
} from '../../../../client/src/features/messages/scheduler-flow';
import {
  END_TIMES, START_TIMES, nextRange, openTimesBody, openTimesProblem, openTimesSchema, openTimesValues,
} from '../../../../client/src/features/profile/open-times-form';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../../client/src', rel), 'utf8').replace(/\r\n/g, '\n');
const S = (...keys: string[]) => new Set(keys);
const K = '2030-01-07T10:00:00Z';
const none = S();
const cell = (o: { mine?: Set<string>; saved?: Set<string>; theirs?: Set<string>; mineOpen?: Set<string>; theirsOpen?: Set<string>; taken?: Set<string>; booked?: string | null }) =>
  cellState({
    key: K, mine: o.mine ?? none, saved: o.saved ?? none, theirs: o.theirs ?? none, booked: o.booked ?? null,
    open: { mineOpen: o.mineOpen ?? none, theirsOpen: o.theirsOpen ?? none, taken: o.taken ?? none },
  });

describe('scheduler cells with open times', () => {
  it('one of their open times is Open, and a tap books it (it is not a pick of mine)', () => {
    expect(cell({ theirsOpen: S(K) })).toBe('open');
    expect(cellText('open')).toBe('Open');
    expect(cellAriaLabel('open', '10:00')).toBe('Book 10:00, one of their open times');
  });

  it('a time both offer is green, whether picked or open, on either side', () => {
    expect(cell({ mineOpen: S(K), theirsOpen: S(K) })).toBe('agreed');
    expect(cell({ mineOpen: S(K), theirs: S(K) })).toBe('agreed');
    expect(cell({ mine: S(K), saved: S(K), theirsOpen: S(K) })).toBe('agreed');
    // My own pick on their picked time, not sent yet, stays mine to take back, as before.
    expect(cell({ mine: S(K), theirs: S(K) })).toBe('unsent-both');
  });

  it('one of my own open times says so; a time I am booked at elsewhere is taken, whatever else is true', () => {
    expect(cell({ mineOpen: S(K) })).toBe('own-open');
    expect(cellText('own-open')).toBe('Your open time');
    expect(cell({ taken: S(K), theirsOpen: S(K), mineOpen: S(K) })).toBe('taken');
    expect(cellText('taken')).toBe('Booked elsewhere');
    expect(cell({ booked: K, taken: S(K) })).toBe('booked');
  });

  it('without open times every cell reads as it did', () => {
    expect(cellState({ key: K, mine: S(K), saved: S(K), theirs: S(K), booked: null })).toBe('agreed');
    expect(cellState({ key: K, mine: none, saved: none, theirs: S(K), booked: null })).toBe('theirs');
    expect(cellState({ key: K, mine: none, saved: none, theirs: none, booked: null })).toBe('free');
  });

  it('a Confirm may book what both offer and the other person\'s open times, still ahead, each once', () => {
    const now = Date.parse('2030-01-07T09:00:00Z');
    expect(bookableTimes({ overlap: [K, '2030-01-07T08:00:00Z'], theirsOpen: [K, '2030-01-07T11:00:00Z'] }, now))
      .toEqual([K, '2030-01-07T11:00:00Z']);
    expect(bookableTimes(undefined, now)).toEqual([]);
  });

  it('the scheduler wires them: Open cells open the confirm card, own ones explain, taken ones explain or drop my pick', () => {
    const actions = read('features/messages/useSchedulerActions.ts');
    expect(actions).toContain("if (state === 'own-open') { addToast(OWN_OPEN_TIME, 'info'); return; }");
    // A pick of mine at a time I am now booked elsewhere can still be taken off (review, 14 Dec).
    expect(actions).toContain("if (state === 'taken') { if (mine.has(key)) toggle(key); else addToast(TAKEN_TIME, 'info'); return; }");
    expect(actions).toContain("return state === 'agreed' || state === 'open' ? openConfirm(key) : toggle(key);");
    expect(actions).toContain('if (!bookableTimes(data, Date.now()).includes(slot) || slot === bookedKey) {');
    expect(OWN_OPEN_TIME).toMatch(/Edit profile/);
    expect(TAKEN_TIME).toMatch(/already have a meeting/);
    const panel = read('features/messages/MeetingScheduler.tsx');
    expect(panel).toContain('open={open}');
    expect(panel).toContain('<SchedulerOpenTimesLine');
  });
});

describe('Your open times: the form', () => {
  const r = (weekday: number, start: string, end: string) => ({ weekday, start, end });

  it('offers every half hour, ending at midnight at the latest', () => {
    expect(START_TIMES[0]).toBe('00:00');
    expect(START_TIMES).toHaveLength(48);
    expect(END_TIMES[END_TIMES.length - 1]).toBe('24:00');
  });

  it('names the day of a problem: reversed, overlapping, more than three', () => {
    expect(openTimesProblem([r(1, '09:00', '12:00'), r(1, '13:00', '17:00')])).toBeNull();
    expect(openTimesProblem([r(1, '12:00', '09:00')])).toBe('Monday: each open time must end after it starts.');
    expect(openTimesProblem([r(3, '09:00', '12:00'), r(3, '11:00', '13:00')])).toBe('Wednesday: two open times overlap.');
    expect(openTimesProblem([r(0, '08:00', '09:00'), r(0, '10:00', '11:00'), r(0, '12:00', '13:00'), r(0, '14:00', '15:00')]))
      .toBe('Sunday: up to three open times a day.');
    const parsed = openTimesSchema.safeParse({ ranges: [r(5, '10:00', '09:00')] });
    expect(parsed.success).toBe(false);
  });

  it('Add time starts a day at 09:00 to 17:00, then an hour after its last time, and stops at three or at midnight', () => {
    expect(nextRange([], 2)).toEqual(r(2, '09:00', '17:00'));
    expect(nextRange([r(2, '09:00', '17:00')], 2)).toEqual(r(2, '17:00', '18:00'));
    expect(nextRange([r(2, '09:00', '10:00'), r(2, '11:00', '12:00'), r(2, '13:00', '14:00')], 2)).toBeNull();
    expect(nextRange([r(2, '20:00', '24:00')], 2)).toBeNull();
    expect(nextRange([r(2, '23:00', '23:30')], 2)).toEqual(r(2, '23:30', '24:00'));
  });

  it('reads saved minutes Monday first and sends minutes back with the zone', () => {
    const values = openTimesValues({ timeZone: 'Europe/Copenhagen', ranges: [
      { weekday: 0, startMin: 600, endMin: 660 }, { weekday: 1, startMin: 840, endMin: 1440 }, { weekday: 1, startMin: 540, endMin: 600 },
    ] });
    expect(values.ranges).toEqual([r(1, '09:00', '10:00'), r(1, '14:00', '24:00'), r(0, '10:00', '11:00')]);
    expect(openTimesBody(values, 'Asia/Kathmandu')).toEqual({ timeZone: 'Asia/Kathmandu', ranges: [
      { weekday: 1, startMin: 540, endMin: 600 }, { weekday: 1, startMin: 840, endMin: 1440 }, { weekday: 0, startMin: 600, endMin: 660 },
    ] });
  });

  it('Edit profile shows the section under Your meeting request', () => {
    const page = read('features/profile/ProfilePage.tsx');
    expect(page.indexOf('<OpenTimesSection />')).toBeGreaterThan(page.indexOf('<MeetRequestSection />'));
  });
});
