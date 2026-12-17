// ─── What LiveKit says about a 1:1 call room (17 Dec 2026) ─────────────────────────────────────────────────────────
//
// The Events count lets go of a meeting once both people have left it, and takes it back when one returns. LiveKit tells
// us of every join and every leave by webhook (routes/webhooks.ts), a closed tab and a lost connection included, which
// the app's own "I have left" does not. When someone leaves, the room is read: LiveKit may still list that very
// connection for a moment, so it is left out by its sid. "Room finished" follows an empty room by some seconds and is
// the second chance when that read failed.

import logger from '../../config/logger';
import { getVideoProvider } from '../video/video.service';
import { backInMeeting, bothLeftMeeting } from '../meetings/meeting.service';

/** "dm-<conversation id>", with "-<epoch>" after a block (callRoomId). */
const CALL_ROOM = /^dm-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:-\d+)?$/i;

const ENDINGS = new Set(['participant_left', 'participant_connection_aborted', 'room_finished']);

export async function callRoomEvent(event: string, room: string, sid?: string): Promise<void> {
  const conversationId = CALL_ROOM.exec(room)?.[1];
  if (!conversationId) return;
  try {
    if (event === 'participant_joined') {
      await backInMeeting(conversationId);
    } else if (ENDINGS.has(event)) {
      const inside = await getVideoProvider().listParticipants(room);
      if (inside.every((p) => sid !== undefined && p.sid === sid)) await bothLeftMeeting(conversationId);
    }
  } catch (err) {
    logger.warn({ err, event, conversationId }, 'call room event not applied to its meeting (non-fatal): the count waits for the planned end');
  }
}
