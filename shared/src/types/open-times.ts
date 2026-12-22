// Open meeting times (14 and 15 Dec 2026): what the server and the screens must agree on about a time's length.
// Shradha, 15 Dec: "it must let me type my options too like 18:00 then in case i want 15 or 20 mins slot".

/** Times a member types, and the times a scheduler stores, go in steps of five minutes. */
export const TIME_STEP_MIN = 5;
/** The shortest open time, and the shortest piece of one worth offering. */
export const OPEN_TIME_LEAST_MIN = 10;

/** How far ahead a meeting can be offered or booked: about six months (Shradha, 22 Dec 2026: "meetings after months"). */
export const MEETING_DAYS_AHEAD = 180;

/** One stretch of open time, as instants ("2026-12-21T17:00:00Z"). A meeting booked on it stays inside it. */
export interface OpenSpan { from: string; to: string }

/** How many minutes are left from this instant to the end of the open time it lies in; 0 when it lies in none. */
export function openMinutesLeft(spans: readonly OpenSpan[] | undefined, at: string): number {
  const t = Date.parse(at);
  let most = 0;
  for (const s of spans ?? []) {
    const end = Date.parse(s.to);
    if (Date.parse(s.from) <= t && t < end) most = Math.max(most, Math.floor((end - t) / 60_000));
  }
  return most;
}
