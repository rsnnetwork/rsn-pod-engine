// ─── Open meeting times: the pure part (14 Dec 2026; any five minutes since 15 Dec) ───────────────────────────────
//
// Shradha (11 Dec): "create meeting slot at once and share the same to all ... so we can track what is already booked."
// And on 15 Dec: "it must let me type my options too like 18:00 then in case i want 15 or 20 mins slot".
// A member keeps weekly ranges on their own clock ("Monday 18:00 to 18:20"). Here they become stretches of real time
// (openSpans), less the member's meetings (freeSpans), and the times the scheduler shows (spanSlots: UTC instants,
// 'YYYY-MM-DDTHH:MM:00Z', migration 098). Nothing here reads the database or the clock.
//
// A range is cut into 30-minute slots from its own start, and what is left at its end is a shorter one: 18:00 to 18:20
// is one slot of 20 minutes. Two ranges that touch stay two, so 18:00 to 18:20 and 18:20 to 18:40 are two slots.
import { OPEN_TIME_LEAST_MIN, TIME_STEP_MIN, type OpenSpan } from '@rsn/shared';

/** One weekly range on the member's clock. weekday: 0 = Sunday ... 6 = Saturday. Minutes from midnight, end exclusive. */
export interface OpenRange {
  weekday: number;
  startMin: number;
  endMin: number;
}

/** A stretch of time, in milliseconds, end exclusive. */
export interface Span { start: number; end: number }

/** The length of a slot where its open time is long enough. */
export const OPEN_SLOT_MIN = 30;
/** At most this many ranges on one weekday. */
export const OPEN_TIMES_PER_DAY = 3;
/** How far ahead the open times are offered. The scheduler shows a week. */
export const OPEN_TIMES_DAYS = 14;

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const SLOT_MS = OPEN_SLOT_MIN * MIN_MS;
const DAY_MIN = 24 * 60;
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The stored shape of a slot: '2026-12-14T10:30:00Z'. */
export function slotKey(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

const clocks = new Map<string, Intl.DateTimeFormat | null>();

/** A formatter for the zone's weekday and time, or null when the runtime does not know the zone. Kept per zone. */
function clockFor(zone: string): Intl.DateTimeFormat | null {
  if (!clocks.has(zone)) {
    try {
      clocks.set(zone, new Intl.DateTimeFormat('en-US', {
        timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }));
    } catch {
      clocks.set(zone, null);
    }
  }
  return clocks.get(zone) ?? null;
}

/** The weekday and minute of the day an instant falls on, on the zone's clock. */
function wallClock(ms: number, clock: Intl.DateTimeFormat): { weekday: number; minute: number } {
  const parts = clock.formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: WEEKDAY_INDEX[get('weekday')] ?? -1, minute: Number(get('hour')) * 60 + Number(get('minute')) };
}

/**
 * The stretches of time the ranges cover that end after `from` and start within `days` days of it, earliest first. A
 * stretch that has begun keeps its true start, so its slots do not shift as the day goes on.
 *
 * Found by walking UTC's half hours and reading each on the member's wall clock: every zone's offset is a whole number
 * of quarter hours and changes on a half hour of UTC, so inside one the clock just runs on. A spring-forward hour is
 * simply missing and an autumn hour is there twice. Empty for no ranges or an unknown zone.
 */
export function openSpans(ranges: readonly OpenRange[], zone: string, from: number, days: number = OPEN_TIMES_DAYS): Span[] {
  const clock = ranges.length ? clockFor(zone) : null;
  if (!clock) return [];
  const horizon = from + days * DAY_MS;
  const found: Span[][] = ranges.map(() => []);
  // A range lasts a day at most, 25 hours when the clocks go back: start and stop that far outside.
  const margin = 25 * 60 * MIN_MS;
  for (let t = Math.floor((from - margin) / SLOT_MS) * SLOT_MS; t < horizon + margin; t += SLOT_MS) {
    const w = wallClock(t, clock);
    ranges.forEach((r, i) => {
      // This half hour may run past midnight, into the first minutes of the range's day.
      const base = w.weekday === r.weekday ? w.minute : (w.weekday + 1) % 7 === r.weekday ? w.minute - DAY_MIN : null;
      if (base === null) return;
      const start = Math.max(0, r.startMin - base);
      const end = Math.min(OPEN_SLOT_MIN, r.endMin - base);
      if (start >= end) return;
      const piece = { start: t + start * MIN_MS, end: t + end * MIN_MS };
      const last = found[i][found[i].length - 1];
      if (last && last.end === piece.start) last.end = piece.end;
      else found[i].push(piece);
    });
  }
  return found.flat().filter((s) => s.end > from && s.start < horizon).sort((a, b) => a.start - b.start);
}

/** The meetings as stretches of time. */
export function meetingSpans(meetings: ReadonlyArray<{ startAt: Date; durationMin: number }>): Span[] {
  return meetings.map((m) => ({ start: m.startAt.getTime(), end: m.startAt.getTime() + m.durationMin * MIN_MS }));
}

/** Whether a stretch of `minutes` from `start` touches any of these. */
export function clashes(start: number, minutes: number, busy: readonly Span[]): boolean {
  return busy.some((b) => start < b.end && b.start < start + minutes * MIN_MS);
}

/** What is left of each stretch once these meetings are taken out of it. */
export function freeSpans(spans: readonly Span[], busy: readonly Span[]): Span[] {
  return spans.flatMap((span) => busy.reduce<Span[]>((left, b) => left.flatMap((s) => {
    if (b.end <= s.start || b.start >= s.end) return [s];
    return [{ start: s.start, end: b.start }, { start: b.end, end: s.end }].filter((p) => p.end > p.start);
  }), [span]));
}

/**
 * The times to offer, as slot keys from `from` for `days` days, earliest first: each stretch's 30-minute slots counted
 * from its own start, less the meetings. A slot a meeting covers only in part is offered from the first free five
 * minutes, where at least OPEN_TIME_LEAST_MIN of it are left.
 */
export function spanSlots(spans: readonly Span[], busy: readonly Span[], from: number, days: number = OPEN_TIMES_DAYS): string[] {
  const horizon = from + days * DAY_MS;
  const step = TIME_STEP_MIN * MIN_MS;
  const out = new Set<number>();
  for (const span of spans) {
    for (let t = span.start; t < span.end; t += SLOT_MS) {
      const slot = { start: t, end: Math.min(t + SLOT_MS, span.end) };
      const piece = freeSpans([slot], busy)
        .map((p) => ({ start: Math.ceil(p.start / step) * step, end: p.end }))
        .find((p) => p.end - p.start >= OPEN_TIME_LEAST_MIN * MIN_MS);
      if (piece && piece.start >= from && piece.start < horizon) out.add(piece.start);
    }
  }
  return [...out].sort((a, b) => a - b).map(slotKey);
}

/** The stretches as an answer carries them, from `from` on: what is past is over. */
export function spansToAnswer(spans: readonly Span[], from: number): OpenSpan[] {
  // Keys are whole minutes; a stretch that has begun is offered from the next one.
  const now = Math.ceil(from / MIN_MS) * MIN_MS;
  return spans
    .map((s) => ({ start: Math.max(s.start, now), end: s.end }))
    .filter((s) => s.end > s.start)
    .map((s) => ({ from: slotKey(s.start), to: slotKey(s.end) }));
}

/** The half-hour cells a member is busy at: every half hour one of their meetings touches. */
export function busySlots(busy: readonly Span[]): Set<string> {
  const out = new Set<string>();
  for (const b of busy) {
    for (let t = Math.floor(b.start / SLOT_MS) * SLOT_MS; t < b.end; t += SLOT_MS) out.add(slotKey(t));
  }
  return out;
}

/** Why a set of ranges cannot be saved, in a member's words, or null when it can. */
export function openTimesProblem(ranges: readonly OpenRange[]): string | null {
  for (const r of ranges) {
    if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) return 'Pick a day of the week for each time.';
    if (![r.startMin, r.endMin].every((m) => Number.isInteger(m) && m % TIME_STEP_MIN === 0)) {
      return 'Open times go in steps of 5 minutes, like 18:15.';
    }
    if (r.startMin < 0 || r.endMin > DAY_MIN || r.endMin <= r.startMin) return 'Each open time ends after it starts.';
    if (r.endMin - r.startMin < OPEN_TIME_LEAST_MIN) return `Each open time is at least ${OPEN_TIME_LEAST_MIN} minutes long.`;
  }
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const day = ranges.filter((r) => r.weekday === weekday).sort((a, b) => a.startMin - b.startMin);
    if (day.length > OPEN_TIMES_PER_DAY) return 'Up to three open times a day.';
    for (let i = 1; i < day.length; i += 1) {
      if (day[i].startMin < day[i - 1].endMin) return 'Two open times on the same day overlap.';
    }
  }
  return null;
}
