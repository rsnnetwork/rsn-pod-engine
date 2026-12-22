// ─── Events by month, and the shared part of a day's names (Shradha, 22 Dec 2026) ────────────────────────────────────
import { eventZone } from './event-time';

export interface MonthGroup<T> {
  /** The label, or "" for the events with no date yet. */
  key: string;
  /** "January 2027"; "No date yet". */
  label: string;
  items: T[];
}

const NO_DATE = 'No date yet';

/**
 * Events under the month they fall in on their own clock, in date order: soonest first, or latest first. Events with no
 * date come last.
 */
export function groupByMonth<T>(
  items: readonly T[], when: (item: T) => { at: string | null | undefined; zone: string | null | undefined }, order: 'soonest' | 'latest' = 'soonest',
): MonthGroup<T>[] {
  const dated = items.map((item) => {
    const { at, zone } = when(item);
    const time = at ? Date.parse(at) : NaN;
    return { item, zone, time: Number.isNaN(time) ? null : time };
  });
  dated.sort((a, b) => {
    if (a.time === null || b.time === null) return (a.time === null ? 1 : 0) - (b.time === null ? 1 : 0);
    return order === 'soonest' ? a.time - b.time : b.time - a.time;
  });
  const groups = new Map<string, MonthGroup<T>>();
  for (const { item, zone, time } of dated) {
    const label = time === null ? NO_DATE
      : new Intl.DateTimeFormat('en-GB', { timeZone: eventZone(zone), month: 'long', year: 'numeric' }).format(time);
    const key = time === null ? '' : label;
    const group = groups.get(key) ?? { key, label, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * "Raw Speed Networking - EUROPE" and "Raw Speed Networking - AMERICAS" are one name with a part each:
 * { name: 'Raw Speed Networking', parts: ['EUROPE', 'AMERICAS'] }. Null when the titles are not that.
 */
export function sharedTitle(titles: readonly string[]): { name: string; parts: string[] } | null {
  if (titles.length < 2) return null;
  const split = titles.map((t) => { const i = t.lastIndexOf(' - '); return i > 0 ? [t.slice(0, i).trim(), t.slice(i + 3).trim()] : null; });
  const name = split[0]?.[0];
  if (!name || !split.every((s) => s && s[0] === name && s[1])) return null;
  return { name, parts: split.map((s) => s![1]) };
}

/** One of the next highlighted day's events: GET /sessions/highlights. */
export interface HighlightedEvent {
  id: string;
  title: string;
  scheduledAt: string;
  timezone: string;
  /** "first Thursday" */
  repeats: string;
  /** The reader holds a place in it, or hosts it. */
  going: boolean;
}
