// The answer of GET/PUT /dm/conversations/:id/scheduling, as the scheduler, the thread banner and the call page read
// it. One query key, ['meetingScheduling', conversationId], with the dm-conversation entity tag.

import type { InviteEmailState, OpenSpan } from '@rsn/shared';

export interface Scheduling {
  conversationId: string;
  partnerId: string;
  mine: string[];
  theirs: string[];
  overlap: string[];
  confirmed: {
    window: string; byUserId: string; at: string; startAt: string | null; durationMin: number | null;
    type: 'audio' | 'video' | null;
    /** The meeting's own record (26 Oct 2026), for a link to its page. Null for a legacy day part. */
    meetingId?: string | null;
    /** Whether my calendar invitation for this time went by email (11 Nov 2026, RSN 09). */
    inviteEmail?: InviteEmailState | null;
  } | null;
  /** The partner changed availability since I last opened the scheduler. */
  schedulingUpdated?: boolean;
  /** Calls unlock once this pair's first scheduled meeting has happened. */
  callsUnlocked?: boolean;
  /** The zone saved on the other person's profile (29 Nov 2026): a real zone, or null when unknown. */
  partnerTimeZone?: string | null;
  /** Open meeting times (14 Dec 2026): mine and theirs as slots of the next two weeks, less times either is booked
   *  elsewhere; `busy` is the times I am booked at in another conversation. Absent from a conflict's details. */
  mineOpen?: string[];
  theirsOpen?: string[];
  busy?: string[];
  /** The open time behind those (15 Dec 2026): a meeting booked on an open time alone stays inside one of these. */
  mineOpenSpans?: OpenSpan[];
  theirsOpenSpans?: OpenSpan[];
  /** I have open times saved (else the scheduler says where to set them). */
  hasOpenTimes?: boolean;
}

export const schedulingKey = (conversationId: string) => ['meetingScheduling', conversationId] as const;
