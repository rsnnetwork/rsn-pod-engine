// "Your open times" on Edit profile (14 Dec 2026, Shradha: "create meeting slot at once and share the same to all"):
// weekly ranges on the member's own clock, offered in every conversation's scheduler. Its rules, words and what a save
// sends. Pure (zod and shared values only), so a test can run it. The server holds the same rules
// (services/meetings/open-times.ts) and migrations 165 and 166 the same limits. Times are typed or picked since 15 Dec.
import { z } from 'zod';
import { OPEN_TIME_LEAST_MIN, TIME_STEP_MIN } from '@rsn/shared';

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

const DAY_MIN = 24 * 60;
const TYPED_RE = /^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm)?$/i;

/** A typed time in minutes from midnight: 18:15, 18.15, 1815, 815, 18, 6pm, 6:15 pm. Null when it is not one. */
function typedMinutes(text: string): number | null {
  const m = TYPED_RE.exec(text.trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'pm' ? 12 : 0);
  }
  const total = hour * 60 + minute;
  return minute > 59 || total > DAY_MIN ? null : total;
}

/** What a member typed as a start, as "18:15", or null when it is not a time of day. */
export function readStart(text: string): string | null {
  const minutes = typedMinutes(text);
  return minutes === null || minutes === DAY_MIN ? null : clockOf(minutes);
}

/** The same for an end, where midnight is the end of the day: "24:00". */
export function readEnd(text: string): string | null {
  if (/^midnight$/i.test(text.trim())) return '24:00';
  const minutes = typedMinutes(text);
  return minutes === null ? null : clockOf(minutes || DAY_MIN);
}

/** A time as the form shows it. Text that is not a time stays as it was typed. */
export const showTime = (clock: string) => (clock === '24:00' ? 'midnight' : clock);

/** One time in a list, with how long the open time would be when it is an end. */
export interface TimeOption { value: string; note?: string }

/** Every half hour a range may start at. Any five minutes can be typed. */
export const START_OPTIONS: readonly TimeOption[] = Array.from({ length: 48 }, (_, i) => ({ value: clockOf(i * 30) }));

/** "15 min", "1 h", "1 h 30". */
function lengthNote(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours} h${rest ? ` ${rest}` : ''}` : `${rest} min`;
}

/** The ends offered for a start, each with its length: 15, 20, 30, 45 and 60 minutes on, then every half hour. */
export function endOptions(start: string): readonly TimeOption[] {
  const read = readStart(start);
  const from = read === null ? 0 : minutesOf(read);
  const lengths = [...(read === null ? [30] : [15, 20, 30, 45]), ...Array.from({ length: 47 }, (_, i) => 60 + i * 30)];
  const ends = lengths.filter((n) => from + n <= DAY_MIN);
  // A start that is not on the half hour still gets the day's end.
  if (ends.length && from + ends[ends.length - 1] < DAY_MIN) ends.push(DAY_MIN - from);
  return ends.map((n) => ({ value: clockOf(from + n), ...(read === null ? {} : { note: lengthNote(n) }) }));
}

export interface OpenRangeValue { weekday: number; start: string; end: string }
export interface OpenTimesValues { ranges: OpenRangeValue[] }

/** What GET /open-times/me answers. */
export interface OpenTimesSaved {
  timeZone: string | null;
  ranges: Array<{ weekday: number; startMin: number; endMin: number }>;
}

/** A range whose two times read as times, in minutes. */
const rangeMinutes = (r: OpenRangeValue) => ({ start: minutesOf(readStart(r.start) ?? ''), end: minutesOf(readEnd(r.end) ?? '') });

/** Why these ranges cannot be saved, naming the day, or null. */
export function openTimesProblem(ranges: readonly OpenRangeValue[]): string | null {
  for (const d of WEEK) {
    const typed = ranges.filter((r) => r.weekday === d.weekday);
    if (typed.some((r) => readStart(r.start) === null || readEnd(r.end) === null)) return `${d.name}: enter each time like 18:15.`;
    const day = typed.map(rangeMinutes).sort((a, b) => a.start - b.start);
    if (day.some((r) => r.start % TIME_STEP_MIN || r.end % TIME_STEP_MIN)) {
      return `${d.name}: times go in steps of ${TIME_STEP_MIN} minutes, like 18:15 or 18:20.`;
    }
    if (day.some((r) => r.end <= r.start)) return `${d.name}: each open time must end after it starts.`;
    if (day.some((r) => r.end - r.start < OPEN_TIME_LEAST_MIN)) {
      return `${d.name}: each open time is at least ${OPEN_TIME_LEAST_MIN} minutes long.`;
    }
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
    start: z.string(),
    end: z.string(),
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
    ranges: values.ranges.map((r) => {
      const { start, end } = rangeMinutes(r);
      return { weekday: r.weekday, startMin: start, endMin: end };
    }),
  };
}

/** The next free range for a day: after its last one, an hour long where it fits, else null (the day is full). */
export function nextRange(ranges: readonly OpenRangeValue[], weekday: number): OpenRangeValue | null {
  const day = ranges.filter((r) => r.weekday === weekday);
  if (day.length >= OPEN_TIMES_PER_DAY) return null;
  if (!day.length) return { weekday, start: '09:00', end: '17:00' };
  // A time still being typed has no end to follow: the next one goes after those that do.
  const last = Math.max(0, ...day.map((r) => rangeMinutes(r).end).filter((end) => !Number.isNaN(end)));
  if (last > DAY_MIN - OPEN_TIME_LEAST_MIN) return null;
  return { weekday, start: clockOf(last), end: clockOf(Math.min(DAY_MIN, last + 60)) };
}

/** The zone this browser is on, or UTC when it cannot say. */
export function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
