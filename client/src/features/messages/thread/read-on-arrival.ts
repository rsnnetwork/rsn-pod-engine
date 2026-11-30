// Which message an open 1:1 thread still has to mark read (30 Nov 2026, the production sweep): a message the other
// person sends while the member has the conversation open is read on arrival, as the pod chat already did.

import type { DmMessage } from './dm-message';

/** The newest message the other person wrote that is still unread, or null. The thread comes newest first. */
export function newestUnreadFromOther(messages: DmMessage[] | undefined, me: string | undefined): string | null {
  if (!messages || !me) return null;
  return messages.find((m) => m.fromUserId !== me && !m.readAt)?.id ?? null;
}
