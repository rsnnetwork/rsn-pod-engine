// ─── Pinning a chat: the routes (29 Nov 2026) ────────────────────────────────
//
// Shradha: "Pin the chat option." PUT pins and DELETE unpins, for a conversation (/dm/conversations/:id/pin) and for a
// group chat (/groups/:id/pin). Each is signed in, checks its id before the service is reached, is rate limited per
// member, and on success tells only the pinner's own tabs and devices (user:<id>:dms, which the Messages list and its
// group rows read), since a pin is private. A refusal (the 4th pin, a chat one is not in) tells nobody. Deleting a
// conversation from one's own view now tells one's other tabs too: the conversation, and its pin, leave their list.
//
// These go through express with the real routers, the real fanout helpers and the real sign-in; the services are
// stand-ins (their rules are tested on a real Postgres in services/dm/chat-pins.sql.test.ts).

import express from 'express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';

const JWT_SECRET = 'test-jwt-secret';
jest.mock('../../config', () => ({
  default: { jwtSecret: JWT_SECRET, env: 'test', isDev: false, isProd: false, isTest: true, rateLimitWindowMs: 60000, rateLimitMaxRequests: 1000, clientUrl: 'https://app.rsn.network' },
  __esModule: true,
}));
jest.mock('../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
jest.mock('../../db', () => ({
  query: jest.fn().mockResolvedValue({ rows: [{ status: 'active', account_kind: 'member' }] }),
  transaction: jest.fn(),
  __esModule: true,
}));
jest.mock('../../services/dm/chat-pin.service');
jest.mock('../../services/dm/group.service');
jest.mock('../../services/dm/dm.service', () => ({ __esModule: true, deleteConversation: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services/orchestration/handlers/dm-handlers', () => ({ __esModule: true, broadcastDmMessage: jest.fn() }));
const mockEmitEntities = jest.fn();
jest.mock('../../realtime/emit', () => ({
  emitEntities: (...args: unknown[]) => mockEmitEntities(...args),
  getRealtimeIo: () => ({ name: 'the socket server' }),
  setRealtimeIo: jest.fn(),
  __esModule: true,
}));

import * as pinService from '../../services/dm/chat-pin.service';
import * as dmService from '../../services/dm/dm.service';
import dmRoutes from '../../routes/dm';
import groupRoutes from '../../routes/groups';
import { authenticate } from '../../middleware/auth';
import { chatPinLimiter } from '../../middleware/rateLimit';
import { errorHandler, notFoundHandler } from '../../middleware/errorHandler';
import { ConflictError, ForbiddenError } from '../../middleware/errors';
import { CHAT_PINS_FULL_MESSAGE, ErrorCodes } from '@rsn/shared';

const pins = pinService as jest.Mocked<typeof pinService>;

const app = express();
app.use(express.json());
app.use('/dm', dmRoutes);
app.use('/groups', groupRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const CONV = 'cccccccc-0000-4000-8000-0000000000aa';
const GROUP = '9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const PINNED = '2026-11-29T10:00:00.000Z';

const as = (sub: string) => ({
  Authorization: `Bearer ${jwt.sign({ sub, email: `${sub}@example.com`, role: 'member', sessionId: 's-1' }, JWT_SECRET, { expiresIn: '1h' })}`,
});
const settle = () => new Promise((r) => setImmediate(r));
const emits = () => mockEmitEntities.mock.calls.map((c) => [c[1], c[2]]);

beforeEach(() => {
  jest.clearAllMocks();
  mockEmitEntities.mockResolvedValue(undefined);
  pins.pinConversation.mockResolvedValue({ pinnedAt: PINNED });
  pins.unpinConversation.mockResolvedValue({ pinnedAt: null });
  pins.pinGroup.mockResolvedValue({ pinnedAt: PINNED });
  pins.unpinGroup.mockResolvedValue({ pinnedAt: null });
});

const cases = [
  { label: 'PUT /dm/conversations/:id/pin', method: 'put' as const, path: (id: string) => `/dm/conversations/${id}/pin`, id: CONV, service: 'pinConversation' as const, answer: PINNED },
  { label: 'DELETE /dm/conversations/:id/pin', method: 'delete' as const, path: (id: string) => `/dm/conversations/${id}/pin`, id: CONV, service: 'unpinConversation' as const, answer: null },
  { label: 'PUT /groups/:id/pin', method: 'put' as const, path: (id: string) => `/groups/${id}/pin`, id: GROUP, service: 'pinGroup' as const, answer: PINNED },
  { label: 'DELETE /groups/:id/pin', method: 'delete' as const, path: (id: string) => `/groups/${id}/pin`, id: GROUP, service: 'unpinGroup' as const, answer: null },
];

describe.each(cases)('$label', ({ method, path, id, service, answer }) => {
  it('answers the pin as it is now and tells only the pinner\'s own Messages list', async () => {
    const res = await request(app)[method](path(id.toUpperCase())).set(as(ME));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { pinnedAt: answer } });
    expect(pins[service]).toHaveBeenCalledWith(id, ME);
    await settle();
    expect(emits()).toEqual([[[ME], [`user:${ME}:dms`]]]);
  });

  it('refuses an id that is not one, and the service is never reached', async () => {
    const res = await request(app)[method](path('undefined')).set(as(ME));
    expect(res.status).toBe(400);
    expect(pins[service]).not.toHaveBeenCalled();
  });

  it('refuses someone signed out', async () => {
    const res = await request(app)[method](path(id));
    expect(res.status).toBe(401);
    expect(pins[service]).not.toHaveBeenCalled();
  });

  it('a refusal from the service is answered as it is, and tells nobody', async () => {
    pins[service].mockRejectedValue(new ForbiddenError('You are not in this chat.'));
    const res = await request(app)[method](path(id)).set(as(ME));
    expect(res.status).toBe(403);
    await settle();
    expect(mockEmitEntities).not.toHaveBeenCalled();
  });
});

describe('the cap', () => {
  it.each([cases[0], cases[2]])('$label: a 4th pin is a 409 in a member\'s words, and tells nobody', async ({ method, path, id, service }) => {
    pins[service].mockRejectedValue(new ConflictError(ErrorCodes.CHAT_PINS_FULL, CHAT_PINS_FULL_MESSAGE));
    const res = await request(app)[method](path(id)).set(as(ME));
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'CHAT_PINS_FULL', message: 'You can pin up to 3 chats. Unpin one first.' });
    await settle();
    expect(mockEmitEntities).not.toHaveBeenCalled();
  });
});

describe('the pin routes are rate limited', () => {
  type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
  const handlersOf = (router: unknown, method: string, routePath: string) =>
    (router as { stack: Layer[] }).stack
      .filter((layer) => layer.route?.path === routePath && layer.route.methods[method])
      .flatMap((layer) => layer.route!.stack.map((s) => s.handle));

  it.each([
    ['dm', 'put', '/conversations/:id/pin'],
    ['dm', 'delete', '/conversations/:id/pin'],
    ['groups', 'put', '/:id/pin'],
    ['groups', 'delete', '/:id/pin'],
  ])('%s %s %s carries the pin limiter, after authenticate and ahead of its handler', (which, method, routePath) => {
    const handlers = handlersOf(which === 'dm' ? dmRoutes : groupRoutes, method, routePath);
    expect(handlers.length).toBeGreaterThan(2);
    const signedIn = handlers.indexOf(authenticate);
    const at = handlers.indexOf(chatPinLimiter);
    expect(signedIn).toBeGreaterThanOrEqual(0);
    expect(at).toBeGreaterThan(signedIn);
    expect(at).toBeLessThan(handlers.length - 1);
  });

  it('refuses the 31st pin or unpin in a minute with a friendly 429, for that member only', async () => {
    const busy = as('u-busy-pinner');
    for (let i = 0; i < 30; i += 1) {
      const res = i % 2 === 0
        ? await request(app).put(`/dm/conversations/${CONV}/pin`).set(busy)
        : await request(app).delete(`/groups/${GROUP}/pin`).set(busy);
      expect(res.status).toBe(200);
    }
    const refused = await request(app).put(`/groups/${GROUP}/pin`).set(busy);
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    expect((await request(app).put(`/groups/${GROUP}/pin`).set(as('u-calm-pinner'))).status).toBe(200);
  });
});

describe('DELETE /dm/conversations/:id (deleting it from one\'s own view)', () => {
  it('tells the member\'s own Messages list, so their other tabs drop it (and its pin) without a refresh', async () => {
    const res = await request(app).delete(`/dm/conversations/${CONV}`).set(as(ME));
    expect(res.status).toBe(200);
    expect(dmService.deleteConversation).toHaveBeenCalledWith(CONV, ME);
    await settle();
    expect(emits()).toEqual([[[ME], [`user:${ME}:dms`]]]);
  });
});
