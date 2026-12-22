// client/src/features/messages/scheduler-flow.ts
// The scheduler's rules (26 Oct 2026). Pure on purpose (no React, axios, store, router or alias), so a test can run
// them: server/src/__tests__/client/scheduler-flow.test.ts.
//
// Every time is stored as a UTC instant ("2026-10-25T12:00:00Z"): the grid's half hours, and since 15 Dec 2026 any five
// minutes a person typed or keeps open (Shradha: "in case i want 15 or 20 mins slot"). So two people in different zones
// land on the same moment. A person sees that instant on their own clock, 24-hour, in the form the emails and bells
// use ("Sun 25 Oct, 13:00"), with the zone named on screen.

import {
  MEETING_DAYS_AHEAD, MEETING_GRACE_MIN, OPEN_TIME_LEAST_MIN, TIME_STEP_MIN, openMinutesLeft, type InviteEmailState, type OpenSpan,
} from '@rsn/shared';
import { errorMessage } from '../reason/errors';
import { bookedSentence } from '../../components/calendar/invite-words';

export const SLOT_MINUTES = 30;
const SLOT_MS = SLOT_MINUTES * 60_000;
const HOUR_MS = 3_600_000;
const SLOT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/;
const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Written out, not asked of Intl: en-GB writes September as "Sept" in newer runtimes and not in older ones.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// ---- words -------------------------------------------------------------------------------------------------------

export const SAVE_SENT = 'Sent. They can see when you are free.';
export const SAVE_OVERLAP = 'You can both meet. Confirm a time.';
export const ASK_SEND = 'Send your times?';
export const NOT_SHARED = 'That time is no longer free for both of you.';
export const STARTED_TIME = 'That time has started. Pick a later one.';

// ---- slots -------------------------------------------------------------------------------------------------------

/** A concrete time, as opposed to a legacy day part ("2026-10-25:evening"). */
export function isSlotKey(key: string): boolean {
  return SLOT_RE.test(key);
}

function slotKey(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

/** The zone the browser is in, or UTC when the runtime cannot say. */
export function viewerZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** A zone this runtime can draw a clock in (a saved profile zone might not be one). */
export function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

interface WallClock { year: number; month: number; day: number; hour: number; minute: number; weekday: number }

const clocks = new Map<string, Intl.DateTimeFormat>();
function clockFor(zone: string): Intl.DateTimeFormat {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    });
    clocks.set(zone, clock);
  }
  return clock;
}

/** What a clock in the zone reads at an instant. */
function wallClock(ms: number, zone: string): WallClock {
  const parts: Record<string, string> = {};
  for (const p of clockFor(zone).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(parts.weekday),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
const instant = (at: number | string) => (typeof at === 'string' ? Date.parse(at) : at);

/** The calendar day an instant falls on in a zone, as 'YYYY-MM-DD'. */
export function dayKeyOf(at: number | string, zone: string): string {
  const w = wallClock(instant(at), zone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** A calendar day `n` days on: calendar arithmetic, the same in every zone. */
export function addDays(dayKey: string, n: number): string {
  const m = DAY_KEY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/**
 * Every half hour of one calendar day in a zone, as slot keys, earliest first: the cells the grid always shows.
 *
 * A day is not always 48 half hours. On 29 March 2026 the clocks in Europe went forward and the day had 23 hours; on
 * 25 October 2026 they went back and it had 25, with 02:00 and 02:30 happening twice. Building each time from the
 * wall clock (new Date(y, m, d, h, mm)) gave the spring day two cells for one instant, so one tap toggled both, and
 * left the autumn day's second 02:00 out. So this walks the half-hour instants (on UTC's half hours, the only ones
 * the server stores) and keeps those that fall on this day in the zone: every instant of the day, each once.
 */
export function daySlots(dayKey: string, zone: string): string[] {
  const m = DAY_KEY_RE.exec(dayKey);
  if (!m || addDays(dayKey, 0) !== dayKey) return [];
  const midnightUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Clocks run from 12 hours behind UTC to 14 ahead, so the day lies inside this window wherever it is.
  const out: string[] = [];
  for (let t = midnightUtc - 14 * HOUR_MS; t < midnightUtc + 36 * HOUR_MS; t += SLOT_MS) {
    if (dayKeyOf(t, zone) === dayKey) out.push(slotKey(t));
  }
  return out;
}

/** The day's cells: its half hours, and any other time on that day someone picked, keeps open or has booked. */
export function dayTimes(slots: readonly string[], offered: Iterable<string>, dayKey: string, zone: string): string[] {
  const all = new Set(slots);
  for (const k of offered) if (!all.has(k) && isSlotKey(k) && dayKeyOf(k, zone) === dayKey) all.add(k);
  return all.size === slots.length ? [...slots] : [...all].sort();
}

/** A slot is past once it has started: it can no longer be picked or confirmed. */
export function hasStarted(key: string, now: number): boolean {
  return Date.parse(key) <= now;
}

/** The next `count` days in the zone that still have a time to offer, starting today (late at night, tomorrow). */
export function upcomingDays(now: number, zone: string, count: number): string[] {
  const out: string[] = [];
  for (let day = dayKeyOf(now, zone); out.length < count; day = addDays(day, 1)) {
    if (daySlots(day, zone).some((k) => !hasStarted(k, now))) out.push(day);
  }
  return out;
}

/** The first and last day a date can be picked from: today (late at night, tomorrow) to about six months on. */
export function dateRange(now: number, zone: string): { first: string; last: string } {
  return { first: upcomingDays(now, zone, 1)[0], last: addDays(dayKeyOf(now, zone), MEETING_DAYS_AHEAD - 1) };
}

/** A date the picker may open. Its field holds half-typed years ("0002-01-14") while someone types. */
export function pickableDay(dayKey: string, now: number, zone: string): boolean {
  const { first, last } = dateRange(now, zone);
  return DAY_KEY_RE.test(dayKey) && dayKey >= first && dayKey <= last;
}

/**
 * The days on the strip: the next seven, then every later day that has a time on it or is open on screen, in order. A
 * time offered for a day in March is on the other person's strip too, or they would never know to look there.
 */
export function stripDays(next: readonly string[], times: Iterable<string>, open: string | null, now: number, zone: string): string[] {
  const last = next[next.length - 1];
  const later = new Set<string>();
  for (const k of times) if (isSlotKey(k) && !hasStarted(k, now)) later.add(dayKeyOf(k, zone));
  if (open) later.add(open);
  return [...next, ...[...later].filter((d) => d > last).sort()];
}

// ---- words for times ---------------------------------------------------------------------------------------------

/** A slot's time on the zone's clock, 24-hour: "13:00". */
export function slotTime(at: string, zone: string): string {
  const w = wallClock(Date.parse(at), zone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/** An instant's day and time on the zone's clock: "Sun 25 Oct, 13:00". */
export function slotLabel(at: string, zone: string): string {
  const w = wallClock(Date.parse(at), zone);
  return `${WEEKDAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}, ${pad(w.hour)}:${pad(w.minute)}`;
}

/** The zone's short name at an instant: "CET", "CEST", "GMT+5". Empty when the runtime has none. */
function shortZone(ms: number, zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** "Sun 25 Oct, 13:00 CET": a meeting's time where no line around it names the zone. */
export function whenWithZone(at: string, zone: string): string {
  return `${slotLabel(at, zone)} ${shortZone(Date.parse(at), zone)}`.trim();
}

// A slot as the server writes it into a thread line, with or without milliseconds.
const ISO_INSTANT_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z/g;

/**
 * A thread line like "📅 Meeting confirmed: 2026-09-10T13:30:00Z · 20 min video call" is one shared text for both
 * people; each reader sees the instant on their own clock, with the zone. The thread bubble and the inbox preview.
 * With the other person's clock (the thread, 29 Nov 2026) and a different time there, their time follows in brackets:
 * "Sun 25 Oct, 13:00 CET (08:00 for Christof)".
 */
export function localizeMeetingText(text: string, zone: string = viewerZone(), partner?: PartnerClock | null): string {
  return text.replace(ISO_INSTANT_RE, (iso) => {
    const theirs = partnerTime(iso, zone, partner);
    return theirs ? `${whenWithZone(iso, zone)} (${theirs})` : whenWithZone(iso, zone);
  });
}

// ---- the other person's clock (29 Nov 2026, Shradha: "convert the time to the other person's time zone too") -------

/** The other person in a conversation, for their local time beside the reader's: their first name and saved zone. */
export interface PartnerClock { name: string; zone: string }

/** How many minutes the zone's clock is ahead of UTC at this instant (negative behind), summer time as it is then. */
export function zoneOffsetMinutes(ms: number, zone: string): number {
  const w = wallClock(ms, zone);
  const minute = Math.floor(ms / 60_000) * 60_000;
  return Math.round((Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - minute) / 60_000);
}

/** The place a zone is named after: "New York" for America/New_York, "Buenos Aires" for America/Argentina/Buenos_Aires. */
export function zoneCity(zone: string): string {
  return (zone.split('/').pop() || zone).replace(/_/g, ' ');
}

/** "6 hours behind you", "1 hour ahead of you", "4 hours 30 minutes ahead of you". */
export function offsetPhrase(diffMinutes: number): string {
  const size = Math.abs(diffMinutes);
  const hours = Math.floor(size / 60);
  const minutes = size % 60;
  const amount = [
    hours ? `${hours} hour${hours === 1 ? '' : 's'}` : '',
    minutes ? `${minutes} minute${minutes === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' ');
  return `${amount} ${diffMinutes > 0 ? 'ahead of' : 'behind'} you`;
}

/** The partner's clock, when it is one this runtime can read and they have a name to be called by. */
function readableClock(partner: PartnerClock | null | undefined): PartnerClock | null {
  if (!partner || !partner.name.trim() || !partner.zone || !knownZone(partner.zone)) return null;
  return partner;
}

/** How far the partner's clock is from the reader's at this instant, in minutes; 0 when they read the same. */
function clockGap(ms: number, zone: string, partner: PartnerClock): number {
  return zoneOffsetMinutes(ms, partner.zone) - zoneOffsetMinutes(ms, zone);
}

/**
 * The partner's local time at an instant, for a line under the reader's own: "15:00 for Christof", or "09:00 Wed for
 * Christof" when it is another day there. Null when their clock reads the same as the reader's at that instant (Berlin
 * and Paris, or one zone), when there is no partner zone, or when it is not one this runtime knows.
 */
export function partnerTime(at: string | number, zone: string, partner: PartnerClock | null | undefined): string | null {
  const clock = readableClock(partner);
  const ms = instant(at);
  if (!clock || Number.isNaN(ms) || clockGap(ms, zone, clock) === 0) return null;
  const theirs = wallClock(ms, clock.zone);
  const otherDay = dayKeyOf(ms, clock.zone) !== dayKeyOf(ms, zone);
  return `${pad(theirs.hour)}:${pad(theirs.minute)}${otherDay ? ` ${WEEKDAYS[theirs.weekday]}` : ''} for ${clock.name.trim()}`;
}

/** The line under the reader's own zone: "Christof is in New York (6 hours behind you)." Null when the clocks agree. */
export function partnerZoneLine(zone: string, partner: PartnerClock | null | undefined, at: number): string | null {
  const clock = readableClock(partner);
  if (!clock) return null;
  const gap = clockGap(at, zone, clock);
  if (gap === 0) return null;
  return `${clock.name.trim()} is in ${zoneCity(clock.zone)} (${offsetPhrase(gap)}).`;
}

/** A calendar day on the day strip: "Sun" over "25 Oct". */
export function dayParts(dayKey: string): { weekday: string; date: string } {
  const m = DAY_KEY_RE.exec(dayKey);
  if (!m) return { weekday: '', date: dayKey };
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return { weekday: WEEKDAYS[d.getUTCDay()], date: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` };
}

/** A calendar day in a sentence: "Sun 25 Oct". */
export function dayLabel(dayKey: string): string {
  const { weekday, date } = dayParts(dayKey);
  return `${weekday} ${date}`.trim();
}

/**
 * The words on each cell of a day, in order. A time that happens twice (02:00 and 02:30 on the night the clocks go
 * back) carries its zone, so the two read "02:00 CEST" and "02:00 CET".
 */
export function cellLabels(slots: readonly string[], zone: string): string[] {
  const plain = slots.map((k) => slotTime(k, zone));
  const count = new Map<string, number>();
  for (const t of plain) count.set(t, (count.get(t) ?? 0) + 1);
  return plain.map((t, i) => ((count.get(t) ?? 0) > 1 ? `${t} ${shortZone(Date.parse(slots[i]), zone)}`.trim() : t));
}

/** The zone, named the way a person would: "Central European Time (CET)". */
export function zoneName(zone: string, at: number): string {
  const named = (style: 'longGeneric' | 'long'): string | null => {
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: style })
        .formatToParts(new Date(at)).find((p) => p.type === 'timeZoneName')?.value ?? null;
    } catch {
      return null; // a runtime without generic names (Safari before 15.4) refuses the option
    }
  };
  const generic = named('longGeneric');
  // A zone with no generic name is given one like "GMT+00:00"; its long name says more ("Coordinated Universal Time").
  const long = generic && !/^GMT/.test(generic) ? generic : named('long');
  const short = shortZone(at, zone);
  if (!long) return short || zone;
  return short && short !== long ? `${long} (${short})` : long;
}

/** The line over the times. */
export function zoneLine(zone: string, at: number): string {
  return `Times in your time zone: ${zoneName(zone, at)}`;
}

/**
 * A time typed into "Another time" ("13:00", "9:30", "18:15") as the slot it means on that day, or null when it is not
 * a time. It stays the time that was typed, to the nearest five minutes (until 15 Dec 2026 18:15 became 18:30). A time
 * the clocks skip that night goes to the nearest half hour that exists, and one that happens twice to the first.
 */
export function typedSlot(dayKey: string, typed: string, zone: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(typed.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  const lastOfDay = 24 * 60 - TIME_STEP_MIN;
  const wanted = Math.min(lastOfDay, Math.round((hour * 60 + minute) / TIME_STEP_MIN) * TIME_STEP_MIN);
  const slots = daySlots(dayKey, zone);
  if (!slots.length) return null;
  const minutesAt = (ms: number) => { const w = wallClock(ms, zone); return w.hour * 60 + w.minute; };
  // Inside one of UTC's half hours the clock just runs on. The one before the day's first may hold its first minutes
  // (Kathmandu's midnight is 18:15 UTC).
  const starts = slots.map((k) => Date.parse(k));
  for (const start of [starts[0] - SLOT_MS, ...starts]) {
    const ms = start + ((wanted - minutesAt(start) + 24 * 60) % (24 * 60)) * 60_000;
    if (ms < start + SLOT_MS && dayKeyOf(ms, zone) === dayKey) return slotKey(ms);
  }
  const gapOf = (key: string) => Math.abs(minutesAt(Date.parse(key)) - wanted);
  return slots.reduce((best, key) => (gapOf(key) < gapOf(best) ? key : best));
}

// ---- meetings ----------------------------------------------------------------------------------------------------

export const MIN_DURATION = 5;
export const MAX_DURATION = 240;

/** A typed meeting length in whole minutes, 5 to 240 (the server's bounds) or to `most`, or null. */
export function meetingLength(text: string, most: number | null = null): number | null {
  const minutes = Number(text);
  const longest = Math.min(MAX_DURATION, most ?? MAX_DURATION);
  return Number.isInteger(minutes) && minutes >= MIN_DURATION && minutes <= longest ? minutes : null;
}

/** The part of the scheduling answer these rules read. */
export interface ConfirmedLike {
  window: string; startAt: string | null; durationMin: number | null;
  /** Who booked it (or last moved it), as the server says. */
  byUserId?: string;
  type?: 'audio' | 'video' | null;
}
export interface SchedulingLike { overlap: string[]; confirmed: ConfirmedLike | null }

/** Times that can still be confirmed: shared, a real slot, starting after now (the server refuses any other). */
export function confirmable(overlap: readonly string[], now: number): string[] {
  return overlap.filter((k) => isSlotKey(k) && !hasStarted(k, now)).sort();
}

/** A meeting with a time is over 30 minutes after its end (the room stays open that long for overruns). */
export function isMeetingOver(startAt: string | null | undefined, durationMin: number | null | undefined, now = Date.now()): boolean {
  if (!startAt) return false;
  return now > Date.parse(startAt) + ((durationMin ?? 30) + MEETING_GRACE_MIN) * 60_000;
}

/** A meeting stands until it is over. One agreed as a day part has no time, so it stands. */
export function meetingStands(confirmed: ConfirmedLike | null | undefined, now: number): boolean {
  return !!confirmed && !isMeetingOver(confirmed.startAt, confirmed.durationMin, now);
}

/**
 * The toast once a meeting is booked or moved (11 Nov 2026, Shirley Palmer's RSN 09): "Meeting booked. Calendar
 * invitation sent by email." only when the server's answer says it went, else what is true (invite-words.ts). The time
 * is on the card and the summary; the toast says what happened.
 */
export function confirmedMessage(inviteEmail: InviteEmailState | null | undefined, moved: boolean): string {
  return bookedSentence(inviteEmail, moved, 'toast');
}

export type SaveOutcome =
  | { kind: 'confirmed'; startAt: string }
  | { kind: 'move'; to: string }
  | { kind: 'move-choice' }
  | { kind: 'overlap' }
  | { kind: 'sent' };

export const MOVE_CHOICE = 'You can both meet at other times too. Pick one to move the meeting.';

/** What a save knows besides the server's answer: who is saving, the meeting the panel showed, and the times added. */
export interface SaveContext {
  me: string | null | undefined;
  known: ConfirmedLike | null | undefined;
  added: readonly string[];
}

/**
 * What a Save did, read from the server's own answer to it. Since 25 Oct 2026 a save that leaves exactly one shared
 * time books it: the answer then carries a standing meeting that THIS member booked (the server names who), and the
 * panel did not show it yet: "confirmed". A meeting the partner booked or moved in the meantime is theirs, never
 * "confirmed" for this person. With no meeting standing and times both can still confirm, it is "overlap", and the
 * confirm step stays in front of the person. Anything else only sent their times.
 *
 * A save never moves a meeting (the server's rule, S1): moving one is a Confirm. With a meeting standing, the save
 * that makes ONE time shared, of the times this member just added, is "move": the panel opens the Move card on that
 * time and asks. Two or more such times are "move-choice", with the move step open to pick from.
 */
export function saveOutcome(after: SchedulingLike, ctx: SaveContext, now: number): SaveOutcome {
  const meeting = after.confirmed;
  if (meeting?.startAt && meetingStands(meeting, now)) {
    const known = ctx.known;
    const already = !!known && meetingStands(known, now) && known.window === meeting.window;
    if (!already && !!ctx.me && meeting.byUserId === ctx.me) return { kind: 'confirmed', startAt: meeting.startAt };
    const added = new Set(ctx.added);
    const fresh = confirmable(after.overlap, now).filter((k) => k !== meeting.window && added.has(k));
    if (fresh.length === 1) return { kind: 'move', to: fresh[0] };
    return fresh.length > 1 ? { kind: 'move-choice' } : { kind: 'sent' };
  }
  if (!meetingStands(meeting, now) && confirmable(after.overlap, now).length > 0) return { kind: 'overlap' };
  return { kind: 'sent' };
}

/** The toast after a Save. "move" and "move-choice" ask; nothing has moved. A booking says what its invitation did. */
export function saveMessage(outcome: SaveOutcome, zone: string, inviteEmail?: InviteEmailState | null): string {
  switch (outcome.kind) {
    case 'confirmed': return confirmedMessage(inviteEmail, false);
    case 'move': return `You can both meet at ${slotLabel(outcome.to, zone)}. Move the meeting there?`;
    case 'move-choice': return MOVE_CHOICE;
    case 'overlap': return SAVE_OVERLAP;
    default: return SAVE_SENT;
  }
}

/**
 * The length and kind the confirm card opens with. Moving a meeting that stands keeps its own (a 45-minute audio
 * meeting stays 45 minutes, audio) unless the member changes them; with none standing, the card keeps what the member
 * chose last (null).
 */
export function cardSeed(
  meeting: ConfirmedLike | null | undefined, now: number,
): { duration: string; kind: 'audio' | 'video' } | null {
  if (!meeting || !meetingStands(meeting, now)) return null;
  return { duration: String(meeting.durationMin ?? 30), kind: meeting.type === 'audio' ? 'audio' : 'video' };
}

/** The meeting is as it was: the same time, length and kind, or none on either side (one that has ended is none). */
export function sameMeeting(a: ConfirmedLike | null | undefined, b: ConfirmedLike | null | undefined, now: number): boolean {
  const x = a && meetingStands(a, now) ? a : null;
  const y = b && meetingStands(b, now) ? b : null;
  if (!x || !y) return !x && !y;
  return x.window === y.window && x.startAt === y.startAt
    && (x.durationMin ?? null) === (y.durationMin ?? null) && (x.type ?? null) === (y.type ?? null);
}

/**
 * Why an open card closed itself: the meeting changed under it (booked, moved, changed or cancelled, usually by the
 * partner), so its choice is gone. "Booked for {time}." when the meeting landed on the card's own time.
 */
export function cardClosedText(slot: string, meeting: ConfirmedLike | null | undefined, zone: string, now: number): string {
  if (!meeting || !meetingStands(meeting, now)) return 'Your meeting was cancelled.';
  if (meeting.window === slot) return `Booked for ${slotLabel(slot, zone)}.`;
  return `Your meeting is now on ${slotLabel(meeting.startAt ?? meeting.window, zone)}.`;
}

/**
 * What stands in the way of the card's button, or null. A time that has started cannot be booked. "No longer free for
 * both" is said only when an answer from the server newer than the card shows one of them no longer has it saved: the
 * answer the card opened on (a save whose refetch failed, say) is no evidence either way.
 */
export function cardBlock(slot: string, c: { now: number; bothSaved: boolean; freshSinceOpen: boolean }): string | null {
  if (hasStarted(slot, c.now)) return STARTED_TIME;
  return c.freshSinceOpen && !c.bothSaved ? NOT_SHARED : null;
}

// ---- cells -------------------------------------------------------------------------------------------------------

/**
 * What a cell is. "agreed" (green) is a time BOTH people have saved: tapping it opens the confirm card. Their time that
 * I tapped but have not sent is "unsent-both": still my pick until I send it, so a second tap takes it back, exactly
 * like any other pick of mine. On 25 Oct the green cell was a toggle, and tapping "the green" removed the pick that
 * had made it green.
 */
export type CellState = 'free' | 'mine' | 'theirs' | 'unsent-both' | 'agreed' | 'booked' | 'open' | 'own-open' | 'taken';

/**
 * Open meeting times (14 Dec 2026): "open" is one of the other person's open times, booked with a tap and Confirm (it
 * was their yes); "own-open" is one of mine, set on Edit profile and not changed here; "taken" is a time I am booked at
 * in another conversation, which nobody can book here. A time both offer, by picking it or as an open time, is green.
 */
export interface OpenCells {
  mineOpen: ReadonlySet<string>;
  theirsOpen: ReadonlySet<string>;
  taken: ReadonlySet<string>;
  /** The open time behind them (15 Dec 2026): how long each lasts, and whether a typed time falls inside one. */
  mineSpans?: readonly OpenSpan[];
  theirsSpans?: readonly OpenSpan[];
}

/** This time lies in one of these open times, with enough of it left to meet in. */
const inOpenTime = (spans: readonly OpenSpan[] | undefined, key: string) => openMinutesLeft(spans, key) >= OPEN_TIME_LEAST_MIN;

const NO_OPEN_CELLS: OpenCells = { mineOpen: new Set(), theirsOpen: new Set(), taken: new Set() };

export function cellState(c: {
  key: string; mine: ReadonlySet<string>; saved: ReadonlySet<string>; theirs: ReadonlySet<string>; booked: string | null;
  open?: OpenCells;
}): CellState {
  if (c.booked === c.key) return 'booked';
  const open = c.open ?? NO_OPEN_CELLS;
  if (open.taken.has(c.key)) return 'taken';
  const minePicked = c.mine.has(c.key);
  const theirsPicked = c.theirs.has(c.key);
  // A time one of us picked or typed inside the other's open time is one they offer, though it is no cell of theirs.
  const inMine = open.mineOpen.has(c.key) || (theirsPicked && inOpenTime(open.mineSpans, c.key));
  const inTheirs = open.theirsOpen.has(c.key) || (minePicked && inOpenTime(open.theirsSpans, c.key));
  const iOffer = minePicked || inMine;
  const theyOffer = theirsPicked || inTheirs;
  if (iOffer && theyOffer) return c.saved.has(c.key) || inMine || inTheirs ? 'agreed' : 'unsent-both';
  if (open.theirsOpen.has(c.key)) return 'open';
  if (minePicked) return 'mine';
  if (open.mineOpen.has(c.key)) return 'own-open';
  return theyOffer ? 'theirs' : 'free';
}

/** The times the member can book now: those both offer, and the other person's open times, still ahead. */
export function bookableTimes(data: { overlap: readonly string[]; theirsOpen?: readonly string[] } | undefined, now: number): string[] {
  return [...new Set(confirmable([...(data?.overlap ?? []), ...(data?.theirsOpen ?? [])], now))].sort();
}

/** What a Confirm can book, as the answer says it. */
interface BookableLike { overlap: readonly string[]; theirsOpen?: readonly string[]; theirsOpenSpans?: readonly OpenSpan[] }

/** A Confirm can book this time: one both offer, one of their open times, or a time typed inside one of those. */
export function canBook(data: BookableLike | undefined, key: string, now: number): boolean {
  return bookableTimes(data, now).includes(key)
    || (isSlotKey(key) && !hasStarted(key, now) && inOpenTime(data?.theirsOpenSpans, key));
}

/** The part of the answer that says how long a meeting at a time may be. */
export interface LengthLike {
  mine: readonly string[];
  theirs: readonly string[];
  mineOpenSpans?: readonly OpenSpan[];
  theirsOpenSpans?: readonly OpenSpan[];
}

/**
 * How long a meeting at this time can be (15 Dec 2026: 18:00 to 18:20 is a 20-minute slot).
 *   most   the minutes left of their open time, when that alone is what they offer (the server refuses more); null
 *          when they picked the time themselves, or an older server does not say.
 *   usual  what the card opens with at most: also no longer than my own open time, when I did not pick the time here.
 */
export function slotLength(data: LengthLike | undefined, key: string): { most: number | null; usual: number | null } {
  if (!data) return { most: null, usual: null };
  const left = (picked: readonly string[], spans: readonly OpenSpan[] | undefined) =>
    (picked.includes(key) ? null : openMinutesLeft(spans, key) || null);
  const most = left(data.theirs, data.theirsOpenSpans);
  const own = left(data.mine, data.mineOpenSpans);
  return { most, usual: most !== null && own !== null ? Math.min(most, own) : most ?? own };
}

/** The length the card shows until the member types one: what they chose last, or the slot's own when that is shorter. */
export function cardDuration(chosen: string, usual: number | null): string {
  const minutes = meetingLength(chosen);
  return usual !== null && (minutes === null || minutes > usual) ? String(usual) : chosen;
}

/** The minutes left on an open cell shorter than a half hour, for its words; null on any other. */
export function shortSlot(state: CellState, key: string, open: OpenCells | undefined): number | null {
  const spans = state === 'open' ? open?.theirsSpans : state === 'own-open' ? open?.mineSpans : undefined;
  const left = openMinutesLeft(spans, key);
  return left > 0 && left < SLOT_MINUTES ? left : null;
}

export const OWN_OPEN_TIME = 'This is one of your open times. You can change them on Edit profile.';
export const TAKEN_TIME = 'You already have a meeting at this time.';

const CELL_TEXT: Record<CellState, string> = {
  free: '', mine: 'You', theirs: 'They can', 'unsent-both': 'Both can', agreed: 'Both can', booked: 'Booked',
  open: 'Open', 'own-open': 'Your open time', taken: 'Booked elsewhere',
};

/** The small word under a cell's time. */
export function cellText(state: CellState): string {
  return CELL_TEXT[state];
}

/** What a screen reader says for a cell: the green one names what a tap does. */
export function cellAriaLabel(state: CellState, time: string): string {
  switch (state) {
    case 'agreed': return `Confirm ${time}, you both can`;
    case 'unsent-both': return `${time}, you both can, not sent yet`;
    case 'booked': return `${time}, your meeting`;
    case 'mine': return `${time}, you can`;
    case 'theirs': return `${time}, they can`;
    case 'open': return `Book ${time}, one of their open times`;
    case 'own-open': return `${time}, one of your open times`;
    case 'taken': return `${time}, you have another meeting then`;
    default: return time;
  }
}

// ---- failures ----------------------------------------------------------------------------------------------------

interface FailedRequest {
  response?: { status?: number; data?: { error?: { code?: unknown; message?: unknown; details?: unknown } } };
}

/** The 409 a confirm gets when the time stopped being free for both while the card was open. */
export const CHANGED_SINCE_SEEN = 'The meeting time changed a moment ago.';

export function isTimeNotShared(err: unknown): boolean {
  const failed = (err ?? {}) as FailedRequest;
  return failed.response?.status === 409 && failed.response.data?.error?.code === 'MEETING_TIME_NOT_SHARED';
}

/** 409 MEETING_CHANGED_SINCE_SEEN: the meeting the Move or Confirm was pressed on is no longer the one that stands. */
export function isChangedSinceSeen(err: unknown): boolean {
  const failed = (err ?? {}) as FailedRequest;
  return failed.response?.status === 409 && failed.response.data?.error?.code === 'MEETING_CHANGED_SINCE_SEEN';
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * A refusal that pressing again would only repeat (a block, a time in the past, a request the server will not take):
 * its reason, for the card to keep showing, with its button waiting, until something changes. No answer, the server's
 * own fault and too many tries are worth another press; a time taken back the card states itself.
 */
export function lastingRefusal(err: unknown): string | null {
  const response = ((err ?? {}) as FailedRequest).response;
  const status = response?.status ?? 0;
  if (!response || status < 400 || status >= 500 || status === 429 || isTimeNotShared(err) || isChangedSinceSeen(err)) return null;
  return sentence(errorMessage(err, 'That time cannot be booked.'));
}

/** What this member's own Confirm or Move just sent: the meeting the server has now, before the panel has heard. */
export interface OwnConfirm { window: string; durationMin: number; type: 'audio' | 'video' }

/** The meeting the panel reads is the one this member just sent: the same time, length and kind. */
export function isOwnConfirm(meeting: ConfirmedLike | null | undefined, own: OwnConfirm | null, now: number): boolean {
  if (!own || !meeting || !meetingStands(meeting, now)) return false;
  return meeting.window === own.window && meeting.durationMin === own.durationMin && (meeting.type ?? 'video') === own.type;
}

/**
 * The sentence for a Confirm or a Move that failed. Nothing changed on the server.
 *   - The time was taken back (409): where the meeting is, as the refusal itself says in `details.scheduling` (the
 *     panel's cached meeting may be what is out of date): "That time is no longer free for both of you. Your meeting
 *     is on Fri 30 Oct, 12:00."
 *   - No answer, or the server's own fault: "Could not move the meeting. It stays on Thu 29 Oct, 10:00. Try again."
 *   - Any other refusal (blocked, a time in the past, too many tries): the server's own reason, through the one shared
 *     extractor, and for a Move where the meeting stays. Trying again would not help, so it does not say to.
 */
export function confirmFailure(
  err: unknown, c: { moving: boolean; stays: string | null; zone: string; now: number },
): string {
  const response = ((err ?? {}) as FailedRequest).response;
  // The other person moved or cancelled it a moment before (H2b item 9; P1 item 36): where it stands now, from the
  // refusal itself, never "stays".
  if (isChangedSinceSeen(err)) {
    const now = (response?.data?.error?.details as { scheduling?: SchedulingLike } | undefined)?.scheduling?.confirmed;
    const meeting = now && meetingStands(now, c.now) ? now : null;
    return meeting
      ? `${CHANGED_SINCE_SEEN} Your meeting is now on ${slotLabel(meeting.startAt ?? meeting.window, c.zone)}.`
      : `${CHANGED_SINCE_SEEN} No meeting is booked now.`;
  }
  if (isTimeNotShared(err)) {
    const told = (response?.data?.error?.details as { scheduling?: SchedulingLike } | undefined)?.scheduling?.confirmed;
    const meeting = told && meetingStands(told, c.now) ? told : null;
    return meeting ? `${NOT_SHARED} Your meeting is on ${slotLabel(meeting.startAt ?? meeting.window, c.zone)}.` : NOT_SHARED;
  }
  const where = c.stays ? `on ${slotLabel(c.stays, c.zone)}` : 'where it was';
  if (!response || (response.status ?? 0) >= 500) {
    return c.moving
      ? `Could not move the meeting. It stays ${where}. Try again.`
      : errorMessage(err, 'Could not confirm that time. Try again.');
  }
  const why = sentence(errorMessage(err, c.moving ? 'Could not move the meeting.' : 'Could not confirm that time.'));
  return c.moving ? `${why} Your meeting stays ${where}.` : why;
}
