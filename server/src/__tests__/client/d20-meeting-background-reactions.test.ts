// server/src/__tests__/client/d20-meeting-background-reactions.test.ts
// Background change/blur and emoji reactions in the 1:1 meeting room (20 Dec 2026, Shradha). call-reactions.ts has no
// React in it and runs here; the wiring is read from source. Two real browsers: e2e/tests/meeting-background.spec.ts.

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import { RoomEvent } from 'livekit-client';
import { REACTIONS, reactionOf } from '../../../../client/src/lib/reactions';
import {
  readReaction, REACTION_TOPIC, sendReaction, watchReactions, type ReactionRoom,
} from '../../../../client/src/features/meet/call-reactions';
import { GOODBYE_TOPIC } from '../../../../client/src/features/messages/call-presence';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../../client/src', rel), 'utf8').replace(/\r\n/g, '\n');
const bytes = (text: string) => new TextEncoder().encode(text);

class StubRoom extends EventEmitter {
  remoteParticipants = new Map<string, { identity: string; name?: string }>();
  asRoom(): ReactionRoom { return this as unknown as ReactionRoom; }
}
const pia = { identity: 'u-pia', name: 'Pia Holm' };

describe('a reaction between the two people in the room', () => {
  it('what one side sends is what the other side reads, for every reaction there is', async () => {
    for (const r of REACTIONS) {
      const publishData = jest.fn().mockResolvedValue(undefined);
      await sendReaction({ localParticipant: { publishData } }, r.type);
      const [payload, options] = publishData.mock.calls[0];
      expect(options).toEqual({ reliable: true, topic: REACTION_TOPIC });
      expect(readReaction(payload)).toBe(r);
    }
  });

  it('a room that cannot send says so to the caller', async () => {
    const publishData = jest.fn().mockRejectedValue(new Error('closed'));
    await expect(sendReaction({ localParticipant: { publishData } }, 'heart')).rejects.toThrow('closed');
  });

  it('anything that is not one of ours is ignored, never shown as text', () => {
    for (const junk of ['', 'HEART', '<b>hi</b>', '❤️', 'constructor', 'heart'.repeat(50)]) expect(readReaction(bytes(junk))).toBeUndefined();
  });

  it('names who sent it, and stops when the room is left', () => {
    const room = new StubRoom();
    const got: string[] = [];
    const stop = watchReactions(room.asRoom(), (id, name, r) => got.push(`${id}|${name}|${r.emoji}`));
    room.emit(RoomEvent.DataReceived, bytes('fire'), pia, undefined, REACTION_TOPIC);
    stop();
    room.emit(RoomEvent.DataReceived, bytes('fire'), pia, undefined, REACTION_TOPIC);
    expect(got).toEqual(['u-pia|Pia Holm|🔥']);
  });

  it('a packet with no sender is the one other person\'s; with nobody else there it is nobody\'s', () => {
    const room = new StubRoom();
    const got: string[] = [];
    watchReactions(room.asRoom(), (id) => got.push(id));
    room.emit(RoomEvent.DataReceived, bytes('clap'), undefined, undefined, REACTION_TOPIC);
    expect(got).toEqual([]);
    room.remoteParticipants.set(pia.identity, pia);
    room.emit(RoomEvent.DataReceived, bytes('clap'), undefined, undefined, REACTION_TOPIC);
    expect(got).toEqual(['u-pia']);
  });

  it('the goodbye and a reaction never pass for each other', () => {
    expect(REACTION_TOPIC).not.toBe(GOODBYE_TOPIC);
    const room = new StubRoom();
    const onReaction = jest.fn();
    watchReactions(room.asRoom(), onReaction);
    room.emit(RoomEvent.DataReceived, bytes('heart'), pia, undefined, GOODBYE_TOPIC);
    expect(onReaction).not.toHaveBeenCalled();
  });

  it('events and meetings offer the same list, and every type the events\' server accepts is still in it', () => {
    expect(REACTIONS.map((r) => r.type)).toEqual(['raise_hand', 'heart', 'clap', 'thumbs_up', 'fire', 'laugh', 'surprise', 'wave', 'party', 'hundred']);
    expect(reactionOf('nope')).toBeUndefined();
    expect(read('features/live/ReactionBar.tsx')).toMatch(/import \{ REACTIONS, reactionOf \} from '@\/lib\/reactions';/);
  });
});

describe('the camera of a meeting', () => {
  const page = read('features/messages/MeetPage.tsx');
  const camera = read('features/meet/CallCamera.tsx');
  const engine = read('lib/bgEngine.ts');
  const publisher = read('features/live/BgCameraPublisher.tsx');

  it('is the engine\'s, and LiveKit never opens one of its own', () => {
    expect(page).toMatch(/video=\{false\}/);
    expect(page).toMatch(/<CallCamera autoStart=\{kind === 'video'\} \/>/);
    expect(page).not.toMatch(/source=\{Track\.Source\.Camera\}/);
    expect(camera).toMatch(/await turnCameraOn\(room\)/);
  });

  it('a camera turned off stays off through a reconnect', () => {
    expect(camera).toMatch(/wasIn\.current \? \{ keepMute: true \} : \{ forceOn: true \}/);
    expect(publisher).toMatch(/opts\.keepMute \? !track\.isMuted : opts\.forceOn \|\|/);
  });

  it('is let go with the room, and one still opening when the person leaves is let go as it opens', () => {
    expect(camera).toMatch(/room\.on\(RoomEvent\.Disconnected, letGo\)/);
    expect(camera).toMatch(/void destroyBgEngine\(\);/);
    expect(engine).toMatch(/if \(this\.destroyed\) \{\s*track\.stop\(\);\s*return null;/);
  });

  it('waits for a remembered background before the picture is sent, but not for ever', () => {
    expect(engine).toMatch(/this\.savedApply = this\.apply\(pref\)/);
    expect(camera).toMatch(/const BACKGROUND_WAIT_MS = 5_000;/);
    expect(camera).toMatch(/await engine\.ensureTrack\(\);\s*await engine\.savedBackgroundReady\(BACKGROUND_WAIT_MS\);/);
    expect(camera).toMatch(/if \(!wasIn\.current\) await openCamera\(\);/);
  });

  it('goes out at full quality until a background is used; events keep their own size', () => {
    expect(camera).toMatch(/getBgEngine\(\)\.preferFullCapture\(\)/);
    expect(engine).toMatch(/resolution: full \? VideoPresets\.h720\.resolution : this\.backgroundCapture\(\)/);
    expect(engine).toMatch(/await this\.useBackgroundCapture\(track\);\s*await track\.setProcessor\(proc\);/);
    for (const f of ['features/live/Lobby.tsx', 'features/live/VideoRoom.tsx', 'features/live/LiveSessionPage.tsx']) expect(read(f)).not.toMatch(/preferFullCapture/);
  });
});
