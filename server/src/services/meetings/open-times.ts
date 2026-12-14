// ─── Open meeting times: the pure part (14 Dec 2026) ──────────────────────────────────────────────────────────────
//
// Shradha (11 Dec): "create meeting slot at once and share the same to all ... so we can track what is already booked."
// A member keeps weekly ranges on their own clock ("Monday 09:00 to 12:00"). Here they become the 30-minute slots the
// scheduler stores and shows (UTC instants, 'YYYY-MM-DDTHH:MM:00Z', migration 098), and a member's standing meetings
// become the slots they are busy at. Nothing here reads the database or the clock.
//
// The slots are found by walking UTC's half hours and reading each one on the member's wall clock, the way the client's
// daySlots does: a spring-forward hour is simply missing, an autumn hour is offered once per instant, and a zone off the
// half hour (Kathmandu, +5:45) keeps the half hours that lie wholly inside the range.

/** One weekly range on the member's clock. weekday: 0 = Sunday ... 6 = Saturday. Minutes from midnight, end exclusive. */
export interface OpenRange {
  weekday: number;
  startMin: number;
  endMin: number;
}

export const OPEN_TIMES_STEP_MIN = 30;
/** At most this many ranges on one weekday. */
export const OPEN_TIMES_PER_DAY = 3;
/** How far ahead the open times are offered. The scheduler shows a week. */
export const OPEN_TIMES_DAYS = 14;

const SLOT_MS = OPEN_TIMES_STEP_MIN * 60_000;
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
 * Every slot the ranges cover from `from` for `days` days, earliest first: a half hour that has not started and lies
 * wholly inside one range on the member's clock. Empty for no ranges or an unknown zone.
 */
export function openSlots(ranges: readonly OpenRange[], zone: string, from: number, days: number = OPEN_TIMES_DAYS): string[] {
  const clock = ranges.length ? clockFor(zone) : null;
  if (!clock) return [];
  const byDay = new Map<number, OpenRange[]>();
  for (const r of ranges) byDay.set(r.weekday, [...(byDay.get(r.weekday) ?? []), r]);

  const out: string[] = [];
  const first = Math.ceil(from / SLOT_MS) * SLOT_MS;
  const end = from + days * 86_400_000;
  for (let t = first; t < end; t += SLOT_MS) {
    const w = wallClock(t, clock);
    const day = byDay.get(w.weekday);
    if (day?.some((r) => w.minute >= r.startMin && w.minute + OPEN_TIMES_STEP_MIN <= r.endMin)) out.push(slotKey(t));
  }
  return out;
}

/** The slots a member is busy at: every half hour one of their meetings touches. */
export function busySlots(meetings: ReadonlyArray<{ startAt: Date; durationMin: number }>): Set<string> {
  const out = new Set<string>();
  for (const m of meetings) {
    const start = m.startAt.getTime();
    const stop = start + m.durationMin * 60_000;
    for (let t = Math.floor(start / SLOT_MS) * SLOT_MS; t < stop; t += SLOT_MS) out.add(slotKey(t));
  }
  return out;
}

/** Why a set of ranges cannot be saved, in a member's words, or null when it can. */
export function openTimesProblem(ranges: readonly OpenRange[]): string | null {
  for (const r of ranges) {
    if (!Number.isInteger(r.weekday) || r.weekday < 0 || r.weekday > 6) return 'Pick a day of the week for each time.';
    if (![r.startMin, r.endMin].every((m) => Number.isInteger(m) && m % OPEN_TIMES_STEP_MIN === 0)) {
      return 'Open times start and end on the hour or half hour.';
    }
    if (r.startMin < 0 || r.endMin > DAY_MIN || r.endMin <= r.startMin) return 'Each open time ends after it starts.';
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
