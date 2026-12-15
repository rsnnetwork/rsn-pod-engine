import {
  OPEN_TIMES_DAYS, busySlots, clashes, freeSpans, meetingSpans, openSpans, openTimesProblem, slotKey, spanSlots, spansToAnswer,
  type OpenRange, type Span,
} from '../../../services/meetings/open-times';

const at = (iso: string) => Date.parse(iso);
const range = (weekday: number, start: string, end: string): OpenRange => {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return { weekday, startMin: mins(start), endMin: mins(end) };
};

/** The times offered from `from`, as the service reads them when there are no meetings. */
const openSlots = (ranges: OpenRange[], zone: string, from: number, days = OPEN_TIMES_DAYS) =>
  spanSlots(openSpans(ranges, zone, from, days), [], from, days);
const meeting = (iso: string, durationMin: number): Span => meetingSpans([{ startAt: new Date(iso), durationMin }])[0];

describe('openSlots: weekly ranges on the member clock become the half hours they cover', () => {
  // Sunday 13 Dec 2026, 12:00 UTC: Monday 14 Dec is the first Monday ahead.
  const sunday = at('2026-12-13T12:00:00Z');

  it('London in winter is UTC: Monday 09:00 to 10:00 is 09:00Z and 09:30Z', () => {
    const slots = openSlots([range(1, '09:00', '10:00')], 'Europe/London', sunday, 7);
    expect(slots).toEqual(['2026-12-14T09:00:00Z', '2026-12-14T09:30:00Z']);
  });

  it('Copenhagen is an hour ahead in winter', () => {
    const slots = openSlots([range(1, '09:00', '10:00')], 'Europe/Copenhagen', sunday, 7);
    expect(slots).toEqual(['2026-12-14T08:00:00Z', '2026-12-14T08:30:00Z']);
  });

  it('Kathmandu (+5:45) is offered from 09:00 on its own clock', () => {
    const slots = openSlots([range(1, '09:00', '10:30')], 'Asia/Kathmandu', sunday, 7);
    expect(slots).toEqual(['2026-12-14T03:15:00Z', '2026-12-14T03:45:00Z', '2026-12-14T04:15:00Z']);
    // And a range from midnight starts with the day, though UTC's half hours fall on :15 and :45 there.
    expect(openSlots([range(1, '00:00', '00:30')], 'Asia/Kathmandu', sunday - 86_400_000, 7)).toEqual(['2026-12-13T18:15:00Z']);
  });

  it('a range running to midnight takes the last half hour of the day', () => {
    const slots = openSlots([range(1, '23:00', '24:00')], 'UTC', sunday, 7);
    expect(slots).toEqual(['2026-12-14T23:00:00Z', '2026-12-14T23:30:00Z']);
  });

  it('the spring clock change: the missing hour is simply not offered, nothing doubles', () => {
    // Sunday 29 Mar 2026, London jumps from 01:00 to 02:00.
    const slots = openSlots([range(0, '00:00', '04:00')], 'Europe/London', at('2026-03-28T12:00:00Z'), 2);
    expect(slots).toEqual([
      '2026-03-29T00:00:00Z', '2026-03-29T00:30:00Z', // 00:00, 00:30 GMT
      '2026-03-29T01:00:00Z', '2026-03-29T01:30:00Z', '2026-03-29T02:00:00Z', '2026-03-29T02:30:00Z', // 02:00 to 03:30 BST
    ]);
    expect(new Set(slots).size).toBe(slots.length);
  });

  it('never offers a half hour that has started, and stops at the horizon', () => {
    const mondayNine = at('2026-12-14T09:10:00Z');
    const slots = openSlots([range(1, '09:00', '10:00')], 'UTC', mondayNine, 14);
    // Fourteen days from 09:10 run to 09:10 on the 28th, so that morning's 09:00 is in and its 09:30 is not.
    expect(slots).toEqual(['2026-12-14T09:30:00Z', '2026-12-21T09:00:00Z', '2026-12-21T09:30:00Z', '2026-12-28T09:00:00Z']);
    expect(openSlots([range(1, '09:00', '10:00')], 'UTC', mondayNine, 7)).toEqual(['2026-12-14T09:30:00Z', '2026-12-21T09:00:00Z']);
  });

  it('nothing for no ranges or a zone the runtime does not know', () => {
    expect(openSlots([], 'UTC', sunday, 7)).toEqual([]);
    expect(openSlots([range(1, '09:00', '10:00')], 'Not/AZone', sunday, 7)).toEqual([]);
  });

  it('looks two weeks ahead by default', () => {
    expect(OPEN_TIMES_DAYS).toBe(14);
    const all = openSlots([range(1, '09:00', '09:30')], 'UTC', sunday);
    expect(all).toEqual(['2026-12-14T09:00:00Z', '2026-12-21T09:00:00Z']);
  });
});

describe('short and odd open times (Shradha, 15 Dec 2026: "in case i want 15 or 20 mins slot")', () => {
  const sunday = at('2026-12-13T12:00:00Z');
  const M = (hm: string) => `2026-12-14T${hm}:00Z`;
  const spansOf = (...ranges: OpenRange[]) => openSpans(ranges, 'UTC', sunday, 7);
  const slots = (spans: Span[], busy: Span[] = []) => spanSlots(spans, busy, sunday, 7);

  it('18:00 to 18:15 is one slot, and 18:00 to 18:20 and 18:20 to 18:40 are two', () => {
    expect(slots(spansOf(range(1, '18:00', '18:15')))).toEqual([M('18:00')]);
    const two = spansOf(range(1, '18:00', '18:20'), range(1, '18:20', '18:40'));
    expect(slots(two)).toEqual([M('18:00'), M('18:20')]);
    expect(spansToAnswer(two, sunday)).toEqual([{ from: M('18:00'), to: M('18:20') }, { from: M('18:20'), to: M('18:40') }]);
  });

  it('a range is cut from its own start, its end a shorter slot when ten minutes or more are left', () => {
    expect(slots(spansOf(range(1, '18:15', '19:30')))).toEqual([M('18:15'), M('18:45'), M('19:15')]);
    expect(slots(spansOf(range(1, '18:00', '18:35')))).toEqual([M('18:00')]);
  });

  it('a meeting takes its own minutes only: 18:00 to 18:15 booked leaves 18:15', () => {
    const open = spansOf(range(1, '18:00', '19:00'));
    const busy = [meeting(M('18:00'), 15)];
    expect(slots(open, busy)).toEqual([M('18:15'), M('18:30')]);
    expect(spansToAnswer(freeSpans(open, busy), sunday)).toEqual([{ from: M('18:15'), to: M('19:00') }]);
    expect(slots(open, [meeting(M('18:00'), 30)])).toEqual([M('18:30')]);
    // Under ten minutes left of a slot is not offered.
    expect(slots(open, [meeting(M('18:00'), 25)])).toEqual([M('18:30')]);
  });

  it('a meeting in the middle leaves both sides open', () => {
    const left = freeSpans(spansOf(range(1, '18:00', '19:00')), [meeting(M('18:20'), 20)]);
    expect(spansToAnswer(left, sunday)).toEqual([{ from: M('18:00'), to: M('18:20') }, { from: M('18:40'), to: M('19:00') }]);
  });

  it('a range that has begun keeps its slots where they were, and offers from now on', () => {
    const now = at(M('18:20'));
    const open = openSpans([range(1, '18:15', '19:15')], 'UTC', now, 1);
    expect(spanSlots(open, [], now, 1)).toEqual([M('18:45')]);
    expect(spansToAnswer(open, now)).toEqual([{ from: M('18:20'), to: M('19:15') }]);
  });

  it('clashes() judges the minutes: touching is fine', () => {
    const busy = [meeting(M('18:00'), 15)];
    expect(clashes(at(M('18:15')), 30, busy)).toBe(false);
    expect(clashes(at(M('17:45')), 15, busy)).toBe(false);
    expect(clashes(at(M('18:10')), 15, busy)).toBe(true);
  });
});

describe('busySlots: a standing meeting takes every half hour it touches', () => {
  it('10:00 for 45 minutes takes 10:00 and 10:30, not 09:30 or 11:00', () => {
    const busy = busySlots([meeting('2026-12-14T10:00:00Z', 45)]);
    expect([...busy].sort()).toEqual(['2026-12-14T10:00:00Z', '2026-12-14T10:30:00Z']);
  });

  it('a meeting starting off the half hour takes both half hours it crosses', () => {
    const busy = busySlots([meeting('2026-12-14T10:15:00Z', 30)]);
    expect([...busy].sort()).toEqual(['2026-12-14T10:00:00Z', '2026-12-14T10:30:00Z']);
  });

  it('slotKey writes the stored shape', () => {
    expect(slotKey(at('2026-12-14T10:30:00.000Z'))).toBe('2026-12-14T10:30:00Z');
  });
});

describe('openTimesProblem: what a save may hold', () => {
  it('accepts a normal week', () => {
    expect(openTimesProblem([range(1, '09:00', '12:00'), range(1, '14:00', '17:00'), range(4, '18:30', '20:00')])).toBeNull();
    expect(openTimesProblem([])).toBeNull();
  });

  it('takes any five minutes, ten minutes long at least (Shradha, 15 Dec 2026)', () => {
    expect(openTimesProblem([range(1, '18:00', '18:15'), range(1, '18:15', '18:35')])).toBeNull();
    expect(openTimesProblem([range(1, '18:00', '18:10')])).toBeNull();
    expect(openTimesProblem([range(1, '18:00', '18:05')])).toMatch(/at least 10 minutes/);
  });

  it('refuses minutes off the five, empty or reversed ranges, and days outside the week', () => {
    expect(openTimesProblem([range(1, '09:17', '10:00')])).toMatch(/steps of 5 minutes/);
    expect(openTimesProblem([range(1, '10:00', '10:00')])).toMatch(/ends after/);
    expect(openTimesProblem([range(1, '11:00', '10:00')])).toMatch(/ends after/);
    expect(openTimesProblem([{ weekday: 7, startMin: 540, endMin: 600 }])).toMatch(/day/);
    expect(openTimesProblem([{ weekday: 1, startMin: 540, endMin: 1470 }])).toMatch(/ends after/);
  });

  it('refuses overlapping ranges on one day and more than three a day', () => {
    expect(openTimesProblem([range(2, '09:00', '11:00'), range(2, '10:30', '12:00')])).toMatch(/overlap/);
    expect(openTimesProblem([
      range(3, '08:00', '09:00'), range(3, '10:00', '11:00'), range(3, '12:00', '13:00'), range(3, '14:00', '15:00'),
    ])).toMatch(/three/);
  });

  it('touching ranges are fine (09:00-10:00 and 10:00-11:00)', () => {
    expect(openTimesProblem([range(5, '09:00', '10:00'), range(5, '10:00', '11:00')])).toBeNull();
  });
});
