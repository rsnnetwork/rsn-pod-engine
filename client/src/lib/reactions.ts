// The emoji reactions a person can send on a live call: the events' reaction bar and the 1:1 meeting room read this one
// list. `type` is what travels, so a reaction the other side does not know is ignored instead of shown as text.

export const REACTIONS = [
  { type: 'raise_hand', label: 'Raise Hand', emoji: '✋' },
  { type: 'heart', label: 'Heart', emoji: '❤️' },
  { type: 'clap', label: 'Clap', emoji: '👏' },
  { type: 'thumbs_up', label: 'Thumbs Up', emoji: '👍' },
  { type: 'fire', label: 'Fire', emoji: '🔥' },
  { type: 'laugh', label: 'Laugh', emoji: '😂' },
  { type: 'surprise', label: 'Wow', emoji: '😮' },
  { type: 'wave', label: 'Wave', emoji: '👋' },
  { type: 'party', label: 'Party', emoji: '🎉' },
  { type: 'hundred', label: '100', emoji: '💯' },
] as const;

export type Reaction = (typeof REACTIONS)[number];
export type ReactionType = Reaction['type'];

export function reactionOf(type: string): Reaction | undefined {
  return REACTIONS.find((r) => r.type === type);
}
