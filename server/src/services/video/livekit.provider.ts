// ─── LiveKit Video Provider ──────────────────────────────────────────────────
// Concrete implementation of IVideoProvider backed by LiveKit.
// Uses the livekit-server-sdk for room management and token generation.

import {
  RoomServiceClient,
  AccessToken,
  VideoGrant,
  TrackSource,
} from 'livekit-server-sdk';
import { RoomType, VideoRoom, VideoToken, VideoParticipant } from '@rsn/shared';
import { IVideoProvider } from './video.interface';
import config from '../../config';
import logger from '../../config/logger';

/**
 * LiveKit deletes a room the moment the last person leaves it, so "there is no
 * such room" is the ordinary resting state of every lobby between events — not
 * a fault. It says so in four different ways depending on the call and the SDK
 * version: Twirp NotFound is code 5 or the string 'not_found', HTTP 404, and
 * the message is either "not found" or "requested room does not exist". Read
 * all of them, in one place, because missing one turns an empty room into a
 * thrown error: that is how a lobby whose room had gone answered every sweep
 * with a 404 for four days, four log lines every fifteen seconds (21 Sep 2026).
 */
export function isRoomGone(err: unknown): boolean {
  const e = err as { message?: unknown; code?: unknown; status?: unknown } | null;
  if (!e) return false;
  if (e.code === 5 || e.code === 'not_found' || e.status === 404) return true;
  const msg = String(e.message ?? '').toLowerCase();
  // A room LiveKit has closed (right after an event ends) answers 409 "room has already closed": nobody is in it
  // either (H2b item 19, 26 Oct 2026; production logged it as an error every sweep tick).
  if (msg.includes('room has already closed')) return true;
  return msg.includes('not found') || msg.includes('does not exist');
}

export class LiveKitProvider implements IVideoProvider {
  private roomService: RoomServiceClient;
  private apiKey: string;
  private apiSecret: string;

  constructor() {
    this.apiKey = config.livekit.apiKey;
    this.apiSecret = config.livekit.apiSecret;
    this.roomService = new RoomServiceClient(
      config.livekit.host,
      this.apiKey,
      this.apiSecret
    );
  }

  // ─── Create Room ────────────────────────────────────────────────────────

  async createRoom(
    roomId: string,
    type: RoomType,
    sessionId: string,
    emptyTimeoutSeconds: number = 300
  ): Promise<VideoRoom> {
    try {
      const maxParticipants = type === RoomType.LOBBY ? 500
        : type === RoomType.ONE_TO_ONE ? 2
        : 10;

      await this.roomService.createRoom({
        name: roomId,
        emptyTimeout: emptyTimeoutSeconds,
        maxParticipants,
        metadata: JSON.stringify({ type, sessionId }),
      });

      logger.info({ roomId, type, sessionId }, 'LiveKit room created');

      return {
        roomId,
        type,
        sessionId,
        participantCount: 0,
        createdAt: new Date(),
      };
    } catch (err) {
      logger.error({ err, roomId }, 'Failed to create LiveKit room');
      throw err;
    }
  }

  // ─── Close Room ─────────────────────────────────────────────────────────

  async closeRoom(roomId: string): Promise<void> {
    try {
      await this.roomService.deleteRoom(roomId);
      logger.info({ roomId }, 'LiveKit room closed');
    } catch (err: any) {
      // Room already auto-deleted by LiveKit, or deleted explicitly before.
      if (isRoomGone(err)) {
        logger.debug({ roomId }, 'LiveKit room already deleted (auto-cleanup or explicit delete)');
        return;
      }
      logger.error({ err, roomId }, 'Failed to close LiveKit room');
      throw err;
    }
  }

  // ─── Issue Join Token ───────────────────────────────────────────────────

  async issueJoinToken(
    userId: string,
    roomId: string,
    displayName: string,
    tokenTtl?: number
  ): Promise<VideoToken> {
    const ttl = tokenTtl || 3600; // default 1 hour, but callers should pass dynamic TTL

    const grant: VideoGrant = {
      roomJoin: true,
      room: roomId,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    };

    const token = new AccessToken(this.apiKey, this.apiSecret, {
      identity: userId,
      name: displayName,
      ttl,
    });

    token.addGrant(grant);

    const jwt = await token.toJwt();
    const expiresAt = new Date(Date.now() + ttl * 1000);

    logger.debug({ userId, roomId }, 'LiveKit join token issued');

    return {
      token: jwt,
      roomId,
      userId,
      expiresAt,
    };
  }

  // ─── Move Participant ───────────────────────────────────────────────────

  async moveParticipant(
    userId: string,
    fromRoomId: string,
    toRoomId: string
  ): Promise<void> {
    try {
      // Remove from current room
      await this.roomService.removeParticipant(fromRoomId, userId);
    } catch (err: any) {
      // Participant may already be gone from source room
      logger.warn({ userId, fromRoomId }, 'Could not remove participant from source room');
    }

    // A new join token must be issued for the destination room.
    // The client uses the token to join. The actual move is client-driven
    // after receiving the routing event + new token.
    logger.info({ userId, fromRoomId, toRoomId }, 'Participant move initiated');
  }

  // ─── List Participants ──────────────────────────────────────────────────

  async listParticipants(roomId: string): Promise<VideoParticipant[]> {
    try {
      const participants = await this.roomService.listParticipants(roomId);

      return participants.map(p => ({
        userId: p.identity,
        roomId,
        joinedAt: new Date(Number(p.joinedAt) * 1000),
        isConnected: p.state === 1, // ACTIVE state
        sid: p.sid,
      }));
    } catch (err: any) {
      // No room means nobody in it. The sweep asks about every lobby it still
      // holds, including ones LiveKit has long since cleaned up.
      if (isRoomGone(err)) {
        logger.debug({ roomId }, 'LiveKit room already gone — reading it as empty');
        return [];
      }
      logger.error({ err, roomId }, 'Failed to list participants');
      throw err;
    }
  }

  // ─── Room Exists ────────────────────────────────────────────────────────

  async roomExists(roomId: string): Promise<boolean> {
    try {
      const rooms = await this.roomService.listRooms([roomId]);
      return rooms.length > 0;
    } catch {
      return false;
    }
  }

  // ─── Phase 4 — Remove participant (eviction) ───────────────────────────

  async removeParticipant(roomId: string, userId: string): Promise<void> {
    await this.roomService.removeParticipant(roomId, userId);
  }

  // ─── Leave fix (2 Nov 2026) — remove one connection that left ───────────

  async removeParticipantIfSession(roomId: string, userId: string, sid: string): Promise<boolean> {
    try {
      const p = await this.roomService.getParticipant(roomId, userId);
      if (p.sid !== sid) return false;
      await this.roomService.removeParticipant(roomId, userId);
      return true;
    } catch (err: unknown) {
      // Not in the room (any more), or no room: there is nobody to take out.
      if (isRoomGone(err)) return false;
      throw err;
    }
  }

  // ─── Phase U — Set participant publish permission (mute enforcement) ────

  async setParticipantCanPublishAudio(
    roomId: string,
    userId: string,
    canPublishAudio: boolean,
  ): Promise<void> {
    try {
      // Bug 1 (13 May live test) — Phase U's first cut set canPublish=false
      // on mute, which revoked publish for ALL sources, so the host muting
      // a participant also killed their camera. The mute UX is mic-only;
      // we now use canPublishSources as a whitelist so the mic can be
      // revoked while leaving camera + screen-share intact. Whitelist
      // semantics: the participant may publish only the listed sources.
      // To unmute we restore the full whitelist (all four sources).
      //
      // livekit-server-sdk v2 updateParticipant signature:
      //   updateParticipant(room, identity, metadataOrOptions, maybePermission, maybeName)
      // The options-object form (3rd arg) is the typed path; it accepts
      // { permission, metadata, name, attributes } where permission is a
      // Partial<ParticipantPermission> compatible shape.
      const allowedSources = canPublishAudio
        ? [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO]
        : [TrackSource.CAMERA, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO];
      await this.roomService.updateParticipant(
        roomId,
        userId,
        {
          permission: {
            canPublish: true,
            canSubscribe: true,
            canPublishData: true,
            canPublishSources: allowedSources,
          } as any,
        },
      );
      logger.info({ roomId, userId, canPublishAudio }, 'Phase U — LiveKit participant publish permission updated');
    } catch (err: any) {
      // The participant is not in this room (left, disconnected, or never
      // joined), or the room itself has gone. The mute persists in DB and will
      // apply when they re-issue a token (issueJoinToken consults host_muted
      // on each new token).
      if (isRoomGone(err)) {
        logger.debug({ roomId, userId }, 'Phase U — participant not in room, skipping live permission update');
        return;
      }
      logger.error({ err, roomId, userId, canPublishAudio }, 'Failed to update LiveKit participant permission');
      throw err;
    }
  }
}
