// The words on a public event (no React, so the server's test suite can run it).
import { formatEventTime, type PublicEvent } from '@rsn/shared';

/**
 * The button that takes a place without stopping at the event's page (Shradha, 23 Dec 2026: "just register and move
 * on"): a full event offers its waiting list, one whose host approves people asks. Null while registration is not open.
 */
export function eventAction(e: Pick<PublicEvent, 'places' | 'approval' | 'opensAt'>): string | null {
  if (e.opensAt) return null;
  if (e.places === 'full') return 'Join the waiting list';
  return e.approval ? 'Ask to join' : 'Register';
}

export function eventNotes(e: Pick<PublicEvent, 'places' | 'approval' | 'opensAt' | 'timezone'>): string[] {
  const notes: string[] = [];
  if (e.opensAt) notes.push(`registration opens ${formatEventTime(e.opensAt, e.timezone, 'long')}`);
  if (e.places === 'full') notes.push('full');
  if (e.places === 'few') notes.push('a few places left');
  if (e.approval) notes.push('the host approves each person');
  return notes;
}

const clock = (iso: string, zone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** The reader's own clock, when it reads differently from the event's. */
export function localTimeLabel(iso: string, zone: string, mine: string = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  try {
    if (!mine || clock(iso, mine) === clock(iso, zone)) return null;
    return `${formatEventTime(iso, mine, 'long')}, your time`;
  } catch {
    return null; // a zone this browser does not know: the event's own clock is still shown
  }
}
