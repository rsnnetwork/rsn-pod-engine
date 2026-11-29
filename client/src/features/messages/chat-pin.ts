// ─── Pinned chats in Messages: words and rules (29 Nov 2026) ───
//
// Shradha: "Pin the chat option." A member pins up to CHAT_PINS_MAX chats (conversations and group chats together) to
// the top of Messages; the pin is theirs alone. The inbox order itself is mergeInbox's (group-chat-text.ts).
//
// Pure (no React, axios or store), so the server's jest runs it: server/src/__tests__/client/chat-pins-client.test.ts.
import { CHAT_PINS_FULL_MESSAGE } from '@rsn/shared';
import type { DmGroupSummary } from '@rsn/shared';
import { groupErrorSentence } from './group-chat-text';

export const PIN_CHAT = 'Pin chat';
export const UNPIN_CHAT = 'Unpin chat';
/** The label of the small pin on a pinned row. */
export const PINNED = 'Pinned';
export const PINNED_TOAST = 'Chat pinned to the top.';
export const UNPINNED_TOAST = 'Chat unpinned.';
export const PIN_FAILED = 'The chat could not be pinned. Try again.';
export const UNPIN_FAILED = 'The chat could not be unpinned. Try again.';
export { CHAT_PINS_FULL_MESSAGE };

/** A chat in the inbox: a one-to-one conversation (its conversation id) or a group chat (its group id). */
export type ChatTarget = { kind: 'dm'; id: string } | { kind: 'group'; id: string };

/** PUT pins it, DELETE unpins it. */
export function pinPath(target: ChatTarget): string {
  const id = encodeURIComponent(target.id);
  return target.kind === 'dm' ? `/dm/conversations/${id}/pin` : `/groups/${id}/pin`;
}

/** The row's "⋯" button, named for the chat it belongs to. */
export function rowMenuLabel(chatName: string): string {
  return `More actions for ${chatName}`;
}

/** How many chats the member has pinned, both lists together. */
export function pinnedCount(
  conversations: ReadonlyArray<{ pinnedAt?: string | null }> | undefined,
  groups: ReadonlyArray<{ pinnedAt?: string | null }> | undefined,
): number {
  const pinned = (list: ReadonlyArray<{ pinnedAt?: string | null }> | undefined) => (list ?? []).filter((c) => !!c.pinnedAt).length;
  return pinned(conversations) + pinned(groups);
}

/** The conversations with one conversation's pin set to `pinnedAt` (null unpins); a new list, the old one untouched. */
export function withConversationPin<C extends { conversationId: string; pinnedAt?: string | null }>(
  list: C[] | undefined,
  conversationId: string,
  pinnedAt: string | null,
): C[] | undefined {
  return list?.map((c) => (c.conversationId === conversationId ? { ...c, pinnedAt } : c));
}

/** The groups with one group's pin set to `pinnedAt` (null unpins); a new list, the old one untouched. */
export function withGroupPin(list: DmGroupSummary[], groupId: string, pinnedAt: string | null): DmGroupSummary[];
export function withGroupPin(list: DmGroupSummary[] | undefined, groupId: string, pinnedAt: string | null): DmGroupSummary[] | undefined;
export function withGroupPin(list: DmGroupSummary[] | undefined, groupId: string, pinnedAt: string | null): DmGroupSummary[] | undefined {
  return list?.map((g) => (g.id === groupId ? { ...g, pinnedAt } : g));
}

/** A pin or unpin that failed: the server's own sentence (the 4th pin, not in the chat, slow down), else a plain one. */
export function pinFailedSentence(err: unknown, pinning: boolean): string {
  return groupErrorSentence(err, pinning ? PIN_FAILED : UNPIN_FAILED);
}
