// client/src/features/meet/call-reactions.ts
// Emoji reactions in the 1:1 meeting room (20 Dec 2026, Shradha). They travel on the call's own data channel, as the
// goodbye does (call-presence.ts): they matter only to the two people in the room, right then, so nothing is stored and
// the server is not involved. No React here, so a test can run it:
// server/src/__tests__/client/d20-meeting-background-reactions.test.ts.

import { RoomEvent, type LocalParticipant, type RemoteParticipant, type Room } from 'livekit-client';
import { reactionOf, type Reaction, type ReactionType } from '../../lib/reactions';

/** The data topic a reaction is sent on. */
export const REACTION_TOPIC = 'reason:reaction';
/** How long a reaction stays on the tile of the person who sent it. */
export const REACTION_SHOW_MS = 5_000;
/** The longest reaction name there is room for: anything longer is not one of ours and is not decoded. */
const MAX_BYTES = 32;

export type ReactionRoom = Pick<Room, 'on' | 'off' | 'remoteParticipants'>;
export type ReactingRoom = { localParticipant: Pick<LocalParticipant, 'publishData'> };

/** Send one to the other person. Rejects when the room could not send it. */
export async function sendReaction(room: ReactingRoom, type: ReactionType): Promise<void> {
  await room.localParticipant.publishData(new TextEncoder().encode(type), { reliable: true, topic: REACTION_TOPIC });
}

/** What arrived, or undefined when it is not a reaction we know. */
export function readReaction(payload: Uint8Array): Reaction | undefined {
  if (payload.byteLength === 0 || payload.byteLength > MAX_BYTES) return undefined;
  return reactionOf(new TextDecoder().decode(payload));
}

/**
 * Report each reaction the other person sends. livekit-client names the sender from the identity the server stamps on
 * the packet; without it, in a 1:1 room it can only be the one other person. Returns the function that stops listening.
 */
export function watchReactions(room: ReactionRoom, onReaction: (identity: string, name: string, reaction: Reaction) => void): () => void {
  const received = (payload: Uint8Array, sender?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    if (topic !== REACTION_TOPIC) return;
    const from = sender ?? (room.remoteParticipants.size === 1 ? room.remoteParticipants.values().next().value : undefined);
    const reaction = readReaction(payload);
    if (from && reaction) onReaction(from.identity, from.name ?? '', reaction);
  };
  room.on(RoomEvent.DataReceived, received);
  return () => { room.off(RoomEvent.DataReceived, received); };
}
