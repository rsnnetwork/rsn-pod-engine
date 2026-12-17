// ─── A 1:1 call room's joins and leaves, as LiveKit tells them (17 Dec 2026) ─────────────────────────────────────────
jest.mock('../../../config/logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
const mockList = jest.fn();
jest.mock('../../../services/video/video.service', () => ({ __esModule: true, getVideoProvider: () => ({ listParticipants: (...a: unknown[]) => mockList(...a) }) }));
const mockLeft = jest.fn();
const mockBack = jest.fn();
jest.mock('../../../services/meetings/meeting.service', () => ({
  __esModule: true, bothLeftMeeting: async (...a: unknown[]) => mockLeft(...a), backInMeeting: async (...a: unknown[]) => mockBack(...a),
}));
import { callRoomEvent } from '../../../services/dm/call-room-events';

const CONV = 'cccccccc-0000-4000-8000-000000000003';
const ROOM = `dm-${CONV}`;
beforeEach(() => { jest.resetAllMocks(); mockList.mockResolvedValue([]); });

it('the first of the two out ends nothing; the last does, even while LiveKit still lists that very connection', async () => {
  mockList.mockResolvedValue([{ userId: 'bo', sid: 'PA_bo' }]);
  await callRoomEvent('participant_left', ROOM, 'PA_ana');
  expect(mockLeft).not.toHaveBeenCalled();
  await callRoomEvent('participant_left', ROOM, 'PA_bo');
  expect(mockLeft).toHaveBeenCalledWith(CONV);
});

it('someone back on a newer connection is in: their old one leaving ends nothing', async () => {
  mockList.mockResolvedValue([{ userId: 'bo', sid: 'PA_bo2' }]);
  await callRoomEvent('participant_left', ROOM, 'PA_bo1');
  expect(mockLeft).not.toHaveBeenCalled();
});

it('a finished room ends it too, unless someone has opened it again; a lost connection counts as a leave', async () => {
  await callRoomEvent('room_finished', ROOM);
  await callRoomEvent('participant_connection_aborted', `${ROOM}-2`, 'PA_bo');
  expect(mockLeft.mock.calls).toEqual([[CONV], [CONV]]);
  mockList.mockResolvedValue([{ userId: 'bo', sid: 'PA_new' }]);
  await callRoomEvent('room_finished', ROOM);
  expect(mockLeft).toHaveBeenCalledTimes(2);
});

it('a join takes it back', async () => {
  await callRoomEvent('participant_joined', ROOM, 'PA_ana');
  expect(mockBack).toHaveBeenCalledWith(CONV);
  expect(mockList).not.toHaveBeenCalled();
});

it('an event\'s rooms, other names and other events are nothing to it', async () => {
  for (const room of ['lobby-s1', 'match-s1-r1-abc', 'dm-x', `dm-${CONV}-x`]) await callRoomEvent('participant_left', room, 'PA_1');
  await callRoomEvent('track_published', ROOM, 'PA_1');
  expect(mockList).not.toHaveBeenCalled();
  expect(mockLeft).not.toHaveBeenCalled();
});

it('a room that cannot be read ends nothing and fails nothing', async () => {
  mockList.mockRejectedValue(new Error('timeout'));
  await expect(callRoomEvent('participant_left', ROOM, 'PA_1')).resolves.toBeUndefined();
  expect(mockLeft).not.toHaveBeenCalled();
});
