// ─── Opening a pod's chat: the route (decision 18, 29 Nov 2026) ──────────────
//
// POST /groups/for-pod/:podId opens the pod's chat for an active member: 201 when this open made it, 200 after. It is
// signed in, its id is checked before anything is read, and the service's refusals come back as they are (403 for
// someone outside the pod, 404 for a pod that is not there, 409 for an archived pod with no chat). When the open made
// the chat (or put the opener back in it), every member is told the chat's tag with their own Messages tag; an open
// that changed nothing tells nobody. The real route and the real fanout run; the database and the pod chat's rules are
// stand-ins (its rules run on Postgres in services/dm/pod-chat.sql.test.ts).

import express from 'express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';

const JWT_SECRET = 'test-jwt-secret';
jest.mock('../../config', () => ({
  default: { jwtSecret: JWT_SECRET, env: 'test', isDev: false, isProd: false, isTest: true, rateLimitWindowMs: 60000, rateLimitMaxRequests: 1000 },
  __esModule: true,
}));
jest.mock('../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
const mockQuery = jest.fn();
jest.mock('../../db', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  transaction: jest.fn(),
  __esModule: true,
}));
const mockOpen = jest.fn();
jest.mock('../../services/dm/pod-chat.service', () => {
  const actual = jest.requireActual('../../services/dm/pod-chat.service');
  return { ...actual, openPodChat: (...a: unknown[]) => mockOpen(...a), __esModule: true };
});
jest.mock('../../services/dm/group.service');

const mockIo = { name: 'the socket server' };
const mockEmitEntities = jest.fn();
jest.mock('../../realtime/emit', () => ({
  emitEntities: (...args: unknown[]) => mockEmitEntities(...args),
  getRealtimeIo: () => mockIo,
  setRealtimeIo: jest.fn(),
  __esModule: true,
}));

import groupRoutes from '../../routes/groups';
import { errorHandler, notFoundHandler } from '../../middleware/errorHandler';
import { ConflictError, ForbiddenError, NotFoundError } from '../../middleware/errors';
import { E } from '../../realtime/entities';
import { ErrorCodes } from '@rsn/shared';
import { POD_CHAT_COPY } from '../../services/dm/pod-chat.service';

const POD = '3f0c3a3e-8d7b-4a57-9d0e-1f2a3b4c5d6e';
const CHAT = '9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const ANA = 'u-ana';
const BEN = 'u-ben';
const DIR = 'u-dir';

const app = express();
app.use(express.json());
app.use('/groups', groupRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const as = (sub: string) => ({
  Authorization: `Bearer ${jwt.sign({ sub, email: `${sub}@example.com`, role: 'member', sessionId: 's-1' }, JWT_SECRET, { expiresIn: '1h' })}`,
});
const settle = () => new Promise((r) => setImmediate(r));
const emits = () => mockEmitEntities.mock.calls.map((c) => [c[1], c[2]]);
const toEachMember = (ids: string[]) => ids.map((id) => [[id], [E.dmGroup(CHAT), E.userDms(id)]]);
const chat = (created: boolean) => ({ id: CHAT, name: 'Founders', podId: POD, created });

beforeEach(() => {
  jest.clearAllMocks();
  mockEmitEntities.mockResolvedValue(undefined);
  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    const text = String(sql).replace(/\s+/g, ' ');
    if (/SELECT status, account_kind FROM users/.test(text)) return { rows: [{ status: 'active', account_kind: 'member' }] };
    if (/SELECT user_id FROM dm_group_members WHERE group_id = \$1/.test(text)) {
      return { rows: params[0] === CHAT ? [DIR, ANA, BEN].map((user_id) => ({ user_id })) : [] };
    }
    return { rows: [] };
  });
});

describe('POST /groups/for-pod/:podId', () => {
  it('the first open makes the chat (201) and tells everyone in the pod, each with their own Messages tag', async () => {
    mockOpen.mockResolvedValue({ chat: chat(true), change: { groupId: CHAT, added: [DIR, ANA, BEN], removed: [], roleChanged: [] } });
    const res = await request(app).post(`/groups/for-pod/${POD}`).set(as(ANA));
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual(chat(true));
    expect(mockOpen).toHaveBeenCalledWith(POD, ANA);
    await settle();
    expect(emits()).toEqual(toEachMember([DIR, ANA, BEN]));
  });

  it('a later open answers the same chat (200) and, having changed nothing, tells nobody', async () => {
    mockOpen.mockResolvedValue({ chat: chat(false), change: { groupId: CHAT, added: [], removed: [], roleChanged: [] } });
    const res = await request(app).post(`/groups/for-pod/${POD}`).set(as(BEN));
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(CHAT);
    await settle();
    expect(mockEmitEntities).not.toHaveBeenCalled();
  });

  it('lower-cases the id, so the service compares one spelling', async () => {
    mockOpen.mockResolvedValue({ chat: chat(false), change: null });
    await request(app).post(`/groups/for-pod/${POD.toUpperCase()}`).set(as(BEN));
    expect(mockOpen).toHaveBeenCalledWith(POD, BEN);
  });

  it('is for signed-in people only, and checks the id before anything is read', async () => {
    expect((await request(app).post(`/groups/for-pod/${POD}`)).status).toBe(401);
    const bad = await request(app).post('/groups/for-pod/not-a-pod').set(as(ANA));
    expect(bad.status).toBe(400);
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it.each([
    ['someone outside the pod', new ForbiddenError(POD_CHAT_COPY.notMember), 403],
    ['a pod that is not there', new NotFoundError('Pod', POD, POD_CHAT_COPY.podNotFound), 404],
    ['an archived pod with no chat yet', new ConflictError(ErrorCodes.POD_CHAT_READ_ONLY, POD_CHAT_COPY.archived), 409],
  ])('answers %s with the service\'s own words, and tells nobody', async (_who, err, status) => {
    mockOpen.mockRejectedValue(err);
    const res = await request(app).post(`/groups/for-pod/${POD}`).set(as(ANA));
    expect(res.status).toBe(status);
    expect(res.body.error.message).toBe(err.message);
    await settle();
    expect(mockEmitEntities).not.toHaveBeenCalled();
  });
});
