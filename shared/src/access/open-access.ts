// ─── Open access (Stefan's brief, 20 Dec 2026, pages 2 and 3) ───────────────────────────────────────────────────────
// What the front page, the sign-up and the public events list share with the server.

import type { EventFormat } from '../events/definitions';

/** The most a first answer may hold: onboarding's own words box holds the same (users.meet_other). */
export const REASON_DRAFT_MAX_LEN = 500;

/** Words someone typed before signing in, waiting for them to keep or discard. */
export interface ReasonDraft {
  id: string;
  text: string;
  createdAt: string;
}

/** GET /api/reason-drafts/mine and POST /api/reason-drafts. */
export interface ReasonDraftState {
  draft: ReasonDraft | null;
}

/** How many places an event has, in words: never a count, so nobody reads who is going from it. */
export type PublicEventPlaces = 'open' | 'few' | 'full';

/** One event on the public Events page: only what someone needs to choose it. */
export interface PublicEvent {
  title: string;
  startsAt: string;
  /** The organiser's own time zone. */
  timezone: string;
  durationMinutes: number | null;
  format: EventFormat;
  places: PublicEventPlaces;
  /** The host approves each person. */
  approval: boolean;
  /** Set while registration has not opened yet. */
  opensAt: string | null;
  imageUrl: string | null;
  /** The event's own link, where a visitor joins it. */
  path: string;
}
