// client/src/features/messages/thread/dm-reactions.ts
// The reactions a one-to-one message takes (Phase E, 3 May 2026): the server stores the type, the client draws the
// glyph. One list for the picker beside a bubble (a screen that can hover) and the long press's sheet (a touch screen),
// so the two always offer the same six (29 Nov 2026).

export interface DmReaction { type: string; emoji: string; label: string }

export const DM_REACTIONS: ReadonlyArray<DmReaction> = [
  { type: 'heart', emoji: '❤️', label: 'Love' },
  { type: 'clap', emoji: '👏', label: 'Clap' },
  { type: 'thumbs_up', emoji: '👍', label: 'Thumbs up' },
  { type: 'laugh', emoji: '😂', label: 'Laugh' },
  { type: 'fire', emoji: '🔥', label: 'Fire' },
  { type: 'wow', emoji: '😮', label: 'Wow' },
];

/** The glyph for a stored type; an unknown type is shown as it is. */
export function emojiForType(type: string): string {
  return DM_REACTIONS.find((r) => r.type === type)?.emoji || type;
}
