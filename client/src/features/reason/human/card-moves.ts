// client/src/features/reason/human/card-moves.ts
// The two quieter answers a For You card gives (Shradha, 11 Dec 2026, from the last event: "ignore or already met").
// Both existed on the profile only: Already met in its More menu (10 Nov 2026) and Remove on its bar (the stored
// response is still 'passed'). Each takes the person off the member's For You; both are undone on the profile.
import type { RelationshipState } from '@rsn/shared';

export type CardMove = 'met' | 'pass';

export const CARD_MOVE_LABEL: Record<CardMove, string> = { met: 'Already met', pass: 'Not for me' };

/** Which of the two a card offers. Once you are connected or have met on the platform there is nothing to hide
 *  and nothing to mark, as on the profile, so the card keeps its three buttons. */
export function cardMovesFor(state: RelationshipState): CardMove[] {
  return state === 'connected' || state === 'met' ? [] : ['met', 'pass'];
}

/** What the member is told after a move, by the person's name (never a pronoun). */
export function cardMoveToast(move: CardMove, name: string): { message: string; type: 'success' } {
  const lead = move === 'met' ? `${name} is marked as met and leaves your For You.` : `${name} is removed from your For You.`;
  return { message: `${lead} You can undo this on their profile.`, type: 'success' };
}
