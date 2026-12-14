import {
  OPEN_TIMES_DAYS, busySlots, openSlots, openTimesProblem, slotKey, type OpenRange,
} from '../../../services/meetings/open-times';

const at = (iso: string) => Date.parse(iso);
const range = (weekday: number, start: string, end: string): OpenRange => {
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return { weekday, startMin: mins(start), endMin: mins(end) };
};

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

  it('Kathmandu (+5:45) keeps only half hours wholly inside the range', () => {
    // 09:00-12:00 local: UTC half hours land on :15 and :45 local, so 09:15 ... 11:15 start inside and end by 12:00.
    const slots = openSlots([range(1, '09:00', '12:00')], 'Asia/Kathmandu', sunday, 7);
    expect(slots).toEqual([
      '2026-12-14T03:30:00Z', '2026-12-14T04:00:00Z', '2026-12-14T04:30:00Z', '2026-12-14T05:00:00Z', '2026-12-14T05:30:00Z',
    ]);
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

describe('busySlots: a standing meeting takes every half hour it touches', () => {
  it('10:00 for 45 minutes takes 10:00 and 10:30, not 09:30 or 11:00', () => {
    const busy = busySlots([{ startAt: new Date('2026-12-14T10:00:00Z'), durationMin: 45 }]);
    expect([...busy].sort()).toEqual(['2026-12-14T10:00:00Z', '2026-12-14T10:30:00Z']);
  });

  it('a meeting starting off the half hour takes both half hours it crosses', () => {
    const busy = busySlots([{ startAt: new Date('2026-12-14T10:15:00Z'), durationMin: 30 }]);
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

  it('refuses times off the half hour, empty or reversed ranges, and days outside the week', () => {
    expect(openTimesProblem([range(1, '09:15', '10:00')])).toMatch(/half hour/);
    expect(openTimesProblem([range(1, '10:00', '10:00')])).toMatch(/ends after/);
    expect(openTimesProblem([range(1, '11:00', '10:00')])).toMatch(/ends after/);
    expect(openTimesProblem([{ weekday: 7, startMin: 540, endMin: 600 }])).toMatch(/day/);
    expect(openTimesProblem([{ weekday: 1, startMin: 540, endMin: 1470 }])).toMatch(/half hour|ends after/);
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
