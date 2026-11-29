// ─── Pinned chats (29 Nov 2026) ──────────────────────────────────────────────
//
// Shradha: "Pin the chat option." A member pins chats to the top of their Messages: one-to-one conversations and group
// chats together, at most CHAT_PINS_MAX of them (WhatsApp's rule). A pin is private: only the person who pinned sees it.

/** The most chats a member can have pinned at once, conversations and group chats together. */
export const CHAT_PINS_MAX = 3;

/** What a member is told when they pin one more than CHAT_PINS_MAX (the server's 409, and the client's own check). */
export const CHAT_PINS_FULL_MESSAGE = `You can pin up to ${CHAT_PINS_MAX} chats. Unpin one first.`;

/** PUT and DELETE /api/dm/conversations/:id/pin and /api/groups/:id/pin answer the chat's pin as it is now. */
export interface ChatPinState {
  /** When the member pinned it (ISO); null when it is not pinned. Pinning again keeps the first time. */
  pinnedAt: string | null;
}
