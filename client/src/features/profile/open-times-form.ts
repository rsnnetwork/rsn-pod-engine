// "Your open times" on Edit profile (14 Dec 2026, Shradha: "create meeting slot at once and share the same to all"):
// weekly ranges on the member's own clock, offered in every conversation's scheduler. Its rules, words and what a save
// sends. Pure (zod only), so a test can run it. The server holds the same rules (services/meetings/open-times.ts) and
// migration 165 the same limits.
import { z } from 'zod';

/** Where the scheduler's "Set your open times" link lands. */
export const OPEN_TIMES_ANCHOR = 'open-times';
export const OPEN_TIMES_PER_DAY = 3;
export const OPEN_TIMES_SAVE_FAILED = 'Your open times could not be saved. Try again.';

/** The week as members read it, Monday first. weekday: 0 = Sunday ... 6 = Saturday, as stored. */
export const WEEK: ReadonlyArray<{ weekday: number; name: string; short: string }> = [
  { weekday: 1, name: 'Monday', short: 'Mon' },
  { weekday: 2, name: 'Tuesday', short: 'Tue' },
  { weekday: 3, name: 'Wednesday', short: 'Wed' },
  { weekday: 4, name: 'Thursday', short: 'Thu' },
  { weekday: 5, name: 'Friday', short: 'Fri' },
  { weekday: 6, name: 'Saturday', short: 'Sat' },
  { weekday: 0, name: 'Sunday', short: 'Sun' },
];

const pad = (n: number) => String(n).padStart(2, '0');
/** "09:30" for 570; "24:00" for the day's end. */
export const clockOf = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
export const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** Every half hour a range may start at, and end at. */
export const START_TIMES = Array.from({ length: 48 }, (_, i) => clockOf(i * 30));
export const END_TIMES = Array.from({ length: 48 }, (_, i) => clockOf((i + 1) * 30));

export interface OpenRangeValue { weekday: number; start: string; end: string }
export interface OpenTimesValues { ranges: OpenRangeValue[] }

/** What GET /open-times/me answers. */
export interface OpenTimesSaved {
  timeZone: string | null;
  ranges: Array<{ weekday: number; startMin: number; endMin: number }>;
}

/** Why these ranges cannot be saved, naming the day, or null. */
export function openTimesProblem(ranges: readonly OpenRangeValue[]): string | null {
  for (const d of WEEK) {
    const day = ranges
      .filter((r) => r.weekday === d.weekday)
      .map((r) => ({ start: minutesOf(r.start), end: minutesOf(r.end) }))
      .sort((a, b) => a.start - b.start);
    if (day.some((r) => r.end <= r.start)) return `${d.name}: each open time must end after it starts.`;
    if (day.length > OPEN_TIMES_PER_DAY) return `${d.name}: up to three open times a day.`;
    for (let i = 1; i < day.length; i += 1) {
      if (day[i].start < day[i - 1].end) return `${d.name}: two open times overlap.`;
    }
  }
  return null;
}

export const openTimesSchema = z.object({
  ranges: z.array(z.object({
    weekday: z.number().int().min(0).max(6),
    start: z.enum(START_TIMES as [string, ...string[]]),
    end: z.enum(END_TIMES as [string, ...string[]]),
  })),
}).superRefine((v, ctx) => {
  const problem = openTimesProblem(v.ranges);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ranges'], message: problem });
});

/** The form's values from what is saved, Monday first, earliest first within a day. */
export function openTimesValues(saved: OpenTimesSaved | undefined): OpenTimesValues {
  const order = (weekday: number) => WEEK.findIndex((d) => d.weekday === weekday);
  const ranges = [...(saved?.ranges ?? [])]
    .sort((a, b) => order(a.weekday) - order(b.weekday) || a.startMin - b.startMin)
    .map((r) => ({ weekday: r.weekday, start: clockOf(r.startMin), end: clockOf(r.endMin) }));
  return { ranges };
}

/** What a save sends to PUT /open-times/me: the member's ranges on the clock they are on now. */
export function openTimesBody(values: OpenTimesValues, timeZone: string): OpenTimesSaved & { timeZone: string } {
  return {
    timeZone,
    ranges: values.ranges.map((r) => ({ weekday: r.weekday, startMin: minutesOf(r.start), endMin: minutesOf(r.end) })),
  };
}

/** The next free range for a day: after its last one, an hour long where it fits, else null (the day is full). */
export function nextRange(ranges: readonly OpenRangeValue[], weekday: number): OpenRangeValue | null {
  const day = ranges.filter((r) => r.weekday === weekday);
  if (day.length >= OPEN_TIMES_PER_DAY) return null;
  if (!day.length) return { weekday, start: '09:00', end: '17:00' };
  const last = Math.max(...day.map((r) => minutesOf(r.end)));
  if (last >= 24 * 60) return null;
  return { weekday, start: clockOf(last), end: clockOf(Math.min(24 * 60, last + 60)) };
}

/** The zone this browser is on, or UTC when it cannot say. */
export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
