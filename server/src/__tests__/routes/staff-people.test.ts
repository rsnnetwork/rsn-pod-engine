// ─── The staff People workspace's routes (21 Dec 2026): the switch, who gets in, and what is refused ─────────────
import express from 'express';
import request from 'supertest';
import * as jwt from 'jsonwebtoken';

const JWT_SECRET = 'test-jwt-secret';
const mockConfig = {
  jwtSecret: JWT_SECRET, env: 'test', isDev: false, isProd: false, isTest: true, rateLimitWindowMs: 60000, rateLimitMaxRequests: 1000, staffProfiles: true,
};
jest.mock('../../config', () => ({ __esModule: true, get default() { return mockConfig; } }));
jest.mock('../../config/logger', () => ({ __esModule: true, default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));
const mockQuery = jest.fn();
jest.mock('../../db', () => ({ __esModule: true, query: (...a: unknown[]) => mockQuery(...a), transaction: jest.fn() }));
jest.mock('../../services/staff-people/members.service', () => ({
  __esModule: true, PEOPLE_VIEWS: ['all', 'prepared', 'missing_reason', 'review', 'mine', 'duplicates', 'closed'],
  listPeople: jest.fn(async () => ({ people: [] })), listStaff: jest.fn(async () => []), getMemberDetail: jest.fn(async () => ({})),
  correctFacts: jest.fn(async () => ({})), suggest: jest.fn(async () => ({})), withdrawSuggestion: jest.fn(async () => ({})), saveCare: jest.fn(async () => ({})),
}));
jest.mock('../../services/staff-people/prepared.service', () => ({
  __esModule: true, OFFERED_FIELDS: ['displayName', 'jobTitle', 'company', 'location', 'linkedinUrl', 'experience', 'meet', 'offer', 'conditions'],
  createPrepared: jest.fn(async () => ({})), updatePrepared: jest.fn(async () => ({})), getPreparedDetail: jest.fn(async () => ({})), setPreparedArchived: jest.fn(async () => ({})),
}));
jest.mock('../../services/staff-people/my-review.service', () => ({
  __esModule: true, getMyPreparedProfile: jest.fn(async () => null), acceptMyPreparedProfile: jest.fn(async () => undefined), discardMyPreparedProfile: jest.fn(),
  listMyProfileChanges: jest.fn(async () => []), undoCorrection: jest.fn(), keepCorrection: jest.fn(), declineSuggestion: jest.fn(),
  suggestionField: jest.fn(async () => 'offer'), acceptSuggestion: jest.fn(),
}));

import staffRoutes from '../../routes/staff-people';
import myRoutes from '../../routes/my-profile-review';
import { errorHandler, notFoundHandler } from '../../middleware/errorHandler';
import * as members from '../../services/staff-people/members.service';
import * as prepared from '../../services/staff-people/prepared.service';
import * as review from '../../services/staff-people/my-review.service';

const app = express();
app.use(express.json());
app.use('/api/admin/people', staffRoutes);
app.use('/api/me', myRoutes);
app.use(notFoundHandler);
app.use(errorHandler);

const token = (sub: string, role: string) => `Bearer ${jwt.sign({ sub, email: `${sub}@example.com`, role, type: 'access' }, JWT_SECRET, { expiresIn: '1h' })}`;
const ADMIN = token('u-admin', 'admin');
const MEMBER = token('u-member', 'member');
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WHY = { source: 'LinkedIn', reason: 'Spelling' };

beforeEach(() => {
  mockConfig.staffProfiles = true;
  mockQuery.mockResolvedValue({ rows: [{ status: 'active', account_kind: 'member' }], rowCount: 1 });
});

describe('while STAFF_PROFILES is off', () => {
  it('every route answers the 404 of a route that does not exist, to an admin too, and nothing runs', async () => {
    mockConfig.staffProfiles = false;
    for (const url of ['/api/admin/people', `/api/admin/people/members/${ID}`, '/api/me/prepared-profile', '/api/me/profile-changes']) {
      const res = await request(app).get(url).set('Authorization', ADMIN);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, error: { code: 'NOT_FOUND', message: `Route GET ${url} not found` } });
    }
    expect(members.listPeople).not.toHaveBeenCalled();
    expect(review.getMyPreparedProfile).not.toHaveBeenCalled();
  });
});

describe('who gets in', () => {
  it('an admin and a super admin do; a member, a host and nobody do not', async () => {
    expect((await request(app).get('/api/admin/people').set('Authorization', ADMIN)).status).toBe(200);
    expect((await request(app).get('/api/admin/people').set('Authorization', token('u-s', 'super_admin'))).status).toBe(200);
    for (const role of ['member', 'host', 'pro']) expect((await request(app).get('/api/admin/people').set('Authorization', token('u-x', role))).status).toBe(403);
    expect((await request(app).get('/api/admin/people')).status).toBe(401);
    expect((await request(app).get('/api/me/prepared-profile')).status).toBe(401);
  });
});

describe('what staff send', () => {
  it('a prepared profile needs a name and a source, and its values are cleaned', async () => {
    const bad = await request(app).post('/api/admin/people/prepared').set('Authorization', ADMIN).send({ displayName: ' ', email: 'nope', source: '' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['displayName', 'email', 'source']);
    const ok = await request(app).post('/api/admin/people/prepared').set('Authorization', ADMIN)
      .send({ displayName: '  Ana   Holm ', email: ' Ana@Example.COM ', source: 'A call', company: '', reviewOn: '' });
    expect(ok.status).toBe(201);
    expect(prepared.createPrepared).toHaveBeenCalledWith('u-admin', expect.objectContaining({ displayName: 'Ana Holm', email: 'ana@example.com', company: null, reviewOn: null, staffNote: null }), false);
  });

  it('refuses an unknown field, a date that is no day, and an edit with no version', async () => {
    const send = (body: object) => request(app).put(`/api/admin/people/prepared/${ID}`).set('Authorization', ADMIN).send({ displayName: 'Ana', source: 'x', version: 1, ...body });
    expect((await send({ status: 'claimed' })).status).toBe(400);
    expect((await send({ reviewOn: '2026-02-31' })).status).toBe(400);
    expect((await send({ version: undefined })).status).toBe(400);
    expect((await send({})).status).toBe(200);
  });

  it('a correction needs a source and a reason, and can touch neither the email nor what the member wants', async () => {
    const send = (body: object) => request(app).put(`/api/admin/people/members/${ID}/facts`).set('Authorization', ADMIN).send(body);
    const company = { field: 'company', seen: 'Old', value: ' New  Ltd ' };
    expect((await send({ ...WHY, changes: [company] })).status).toBe(200);
    expect(members.correctFacts).toHaveBeenCalledWith('u-admin', ID, [{ field: 'company', seen: 'Old', value: 'New Ltd' }], 'LinkedIn', 'Spelling');
    expect((await send({ source: 'x', changes: [company] })).status).toBe(400);
    expect((await send({ reason: 'x', changes: [company] })).status).toBe(400);
    expect((await send({ ...WHY, changes: [] })).status).toBe(400);
    expect((await send({ ...WHY, changes: [company, company] })).status).toBe(400);
    for (const field of ['email', 'meet', 'role', 'offer']) expect((await send({ ...WHY, changes: [{ field, seen: null, value: 'x' }] })).status).toBe(400);
    expect((await send({ ...WHY, changes: [{ field: 'displayName', seen: 'Ana', value: '' }] })).status).toBe(400);
    expect((await send({ ...WHY, changes: [{ company }] })).status).toBe(400);
  });

  it('a suggestion is about what they want only, and says something', async () => {
    const send = (body: object) => request(app).post(`/api/admin/people/members/${ID}/suggestions`).set('Authorization', ADMIN).send({ ...WHY, ...body });
    expect((await send({ field: 'meet', value: 'Millers' })).status).toBe(201);
    expect((await send({ field: 'meet', value: '  ' })).status).toBe(400);
    expect((await send({ field: 'company', value: 'X' })).status).toBe(400);
  });

  it('a malformed id is a sentence, not a server error', async () => {
    const res = await request(app).get('/api/admin/people/members/undefined').set('Authorization', ADMIN);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("We couldn't find that member.");
  });
});

describe('what the member sends', () => {
  it('only offered fields, each once, never blank', async () => {
    const send = (fields: object[]) => request(app).post('/api/me/prepared-profile/accept').set('Authorization', MEMBER).send({ id: ID, version: 1, fields });
    expect((await send([])).status).toBe(200);
    expect((await send([{ field: 'jobTitle', seen: null, value: ' Baker ' }])).status).toBe(200);
    expect(review.acceptMyPreparedProfile).toHaveBeenLastCalledWith('u-member', { id: ID, version: 1, fields: [{ field: 'jobTitle', seen: null, value: 'Baker' }] });
    expect((await send([{ field: 'jobTitle', seen: null, value: ' ' }])).status).toBe(400);
    expect((await send([{ field: 'email', seen: null, value: 'a@b.co' }])).status).toBe(400);
    expect((await send([{ field: 'meet', seen: null, value: 'a' }, { field: 'meet', seen: null, value: 'b' }])).status).toBe(400);
  });

  it('their own words for a suggestion are held to that field, and saved as they wrote them', async () => {
    const send = (value: string) => request(app).post(`/api/me/profile-changes/${ID}/accept`).set('Authorization', MEMBER).send({ seen: null, value });
    expect((await send('x'.repeat(121))).status).toBe(400);
    expect((await send('Bread')).status).toBe(200);
    expect(review.acceptSuggestion).toHaveBeenCalledWith('u-member', ID, null, 'Bread');
  });
});
