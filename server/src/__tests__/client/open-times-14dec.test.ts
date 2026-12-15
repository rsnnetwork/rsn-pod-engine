// server/src/__tests__/client/open-times-14dec.test.ts
// Open meeting times (Shradha 11 Dec, Stefan's yes 13 Dec): the scheduler's cells for the other person's open times,
// the member's own and a time booked elsewhere, what a Confirm may book, and the Edit profile form's rules. Executed.
import * as fs from 'fs';
import * as path from 'path';
import {
  OWN_OPEN_TIME, TAKEN_TIME, bookableTimes, canBook, cardDuration, cellAriaLabel, cellState, cellText, dayTimes,
  meetingLength, shortSlot, slotLength,
} from '../../../../client/src/features/messages/scheduler-flow';
import {
  START_OPTIONS, endOptions, nextRange, openTimesBody, openTimesProblem, openTimesSchema, openTimesValues, readEnd, readStart,
  showTime,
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
    expect(actions).toContain('if (!canBook(data, slot, Date.now()) || slot === bookedKey) {');
    expect(OWN_OPEN_TIME).toMatch(/Edit profile/);
    expect(TAKEN_TIME).toMatch(/already have a meeting/);
    const panel = read('features/messages/MeetingScheduler.tsx');
    expect(panel).toContain('open={open}');
    expect(panel).toContain('<SchedulerOpenTimesLine');
  });
});

describe('short and typed times in the scheduler (15 Dec 2026)', () => {
  const T = (hm: string) => `2030-01-07T${hm}:00Z`;
  const now = Date.parse(T('09:00'));
  const theirsOpenSpans = [{ from: T('18:00'), to: T('18:20') }, { from: T('19:00'), to: T('21:00') }];
  const open = { mineOpen: none, theirsOpen: S(T('18:00'), T('19:00')), taken: none, theirsSpans: theirsOpenSpans };

  it('an 18:00 to 18:20 cell says 20 min, a longer one nothing', () => {
    expect(shortSlot('open', T('18:00'), open)).toBe(20);
    expect(shortSlot('open', T('19:00'), open)).toBeNull();
    expect(shortSlot('free', T('18:00'), open)).toBeNull();
    expect(shortSlot('open', T('18:00'), { ...open, theirsSpans: undefined })).toBeNull(); // an older server
  });

  it('the card opens at the slot\'s length and cannot run past it, unless they picked the time themselves', () => {
    const data = { mine: [] as string[], theirs: [] as string[], theirsOpenSpans };
    expect(slotLength(data, T('18:00'))).toEqual({ most: 20, usual: 20 });
    expect(cardDuration('30', 20)).toBe('20');
    expect(cardDuration('15', 20)).toBe('15');
    expect(cardDuration('45', 120)).toBe('45');
    expect(cardDuration('45', null)).toBe('45');
    expect(meetingLength('25', 20)).toBeNull();
    expect(meetingLength('20', 20)).toBe(20);
    expect(slotLength({ ...data, theirs: [T('18:00')] }, T('18:00'))).toEqual({ most: null, usual: null });
    // Their pick on my own short open time: it opens at my length, and I may choose another.
    expect(slotLength({ mine: [], theirs: [T('18:00')], mineOpenSpans: [{ from: T('18:00'), to: T('18:15') }] }, T('18:00')))
      .toEqual({ most: null, usual: 15 });
    expect(slotLength(undefined, T('18:00'))).toEqual({ most: null, usual: null });
  });

  it('a time typed inside their open time is one you both can, and can be booked; outside it is only mine', () => {
    const typed = (key: string) => cellState({ key, mine: S(key), saved: none, theirs: none, booked: null, open });
    expect(typed(T('19:15'))).toBe('agreed');
    expect(typed(T('18:15'))).toBe('mine'); // five minutes are left of 18:00 to 18:20
    expect(typed(T('17:45'))).toBe('mine');
    // A half hour nobody picked is not marked, though it lies in their open time.
    expect(cellState({ key: T('19:15'), mine: none, saved: none, theirs: none, booked: null, open })).toBe('free');
    const data = { overlap: [], theirsOpen: [T('18:00'), T('19:00')], theirsOpenSpans };
    expect(canBook(data, T('19:15'), now)).toBe(true);
    expect(canBook(data, T('18:15'), now)).toBe(false);
    expect(canBook(data, T('19:15'), Date.parse(T('19:15')))).toBe(false);
  });

  it('a time off the half hour gets its own cell on its day, in its place', () => {
    const day = [T('18:00'), T('18:30')];
    expect(dayTimes(day, [T('18:20'), T('18:00'), '2030-01-08T18:20:00Z', '2030-01-07:evening'], '2030-01-07', 'UTC'))
      .toEqual([T('18:00'), T('18:20'), T('18:30')]);
  });
});

describe('Your open times: the form', () => {
  const r = (weekday: number, start: string, end: string) => ({ weekday, start, end });

  it('lists every half hour to start at, and ends counted from the start: 15, 20, 30, 45, 60 minutes, then half hours', () => {
    expect(START_OPTIONS[0].value).toBe('00:00');
    expect(START_OPTIONS).toHaveLength(48);
    const ends = endOptions('18:00');
    expect(ends.slice(0, 6)).toEqual([
      { value: '18:15', note: '15 min' }, { value: '18:20', note: '20 min' }, { value: '18:30', note: '30 min' },
      { value: '18:45', note: '45 min' }, { value: '19:00', note: '1 h' }, { value: '19:30', note: '1 h 30' },
    ]);
    expect(ends[ends.length - 1].value).toBe('24:00');
    // An odd start still reaches the day's end, once; a late one has what is left; an unread one has every half hour.
    expect(endOptions('22:50').map((o) => o.value)).toEqual(['23:05', '23:10', '23:20', '23:35', '23:50', '24:00']);
    expect(endOptions('23:50').map((o) => o.value)).toEqual([]);
    expect(endOptions('soon')).toHaveLength(48);
    for (const start of START_OPTIONS) {
      const values = endOptions(start.value).map((o) => o.value);
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it('reads a time however it is typed (Shradha, 15 Dec: "it must let me type my options too like 18:00")', () => {
    for (const typed of ['18:00', '1800', '18.00', '18', '6pm', '6 PM', '6:00 pm', ' 18:00 ', '18h00']) expect(readStart(typed)).toBe('18:00');
    expect(readStart('815')).toBe('08:15');
    expect(readStart('12am')).toBe('00:00');
    expect(readStart('12:20pm')).toBe('12:20');
    for (const typed of ['', 'soon', '25', '18:60', '24:00', '18:1', '13pm', '0am', '24:15']) expect(readStart(typed)).toBeNull();
    for (const typed of ['24:00', '00:00', '0', 'midnight', '12am']) expect(readEnd(typed)).toBe('24:00');
    expect(readEnd('18:20')).toBe('18:20');
    expect(showTime('24:00')).toBe('midnight');
    expect(showTime('18:1')).toBe('18:1');
  });

  it('a short open time is saved to the minute; what cannot be is said for its day', () => {
    expect(openTimesProblem([r(1, '18:00', '18:15'), r(1, '18:15', '18:35')])).toBeNull();
    expect(openTimesProblem([r(1, '18:00', '18:05')])).toBe('Monday: each open time is at least 10 minutes long.');
    expect(openTimesProblem([r(2, '18:07', '19:00')])).toBe('Tuesday: times go in steps of 5 minutes, like 18:15 or 18:20.');
    expect(openTimesProblem([r(2, '18:1', '19:00')])).toBe('Tuesday: enter each time like 18:15.');
    expect(openTimesBody({ ranges: [r(1, '18:00', '18:20')] }, 'UTC').ranges).toEqual([{ weekday: 1, startMin: 1080, endMin: 1100 }]);
    // Another time added while one is half typed still has somewhere to go.
    expect(nextRange([r(1, '09:00', '10:00'), r(1, '18:00', '18:')], 1)).toEqual(r(1, '10:00', '11:00'));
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
