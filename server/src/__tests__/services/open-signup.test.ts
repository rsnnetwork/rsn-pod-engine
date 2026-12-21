// Open sign-up (Stefan's brief, 20 Dec 2026): off, nothing changes; on, anyone may register. The words typed on the front
// page are kept beside the link, never in it. The browser journeys are in e2e/tests/r1-open-access.spec.ts.
const mockQuery = jest.fn();
jest.mock('../../db', () => ({ query: (...a: unknown[]) => mockQuery(...a), transaction: jest.fn(), __esModule: true }));
jest.mock('../../config', () => ({
  default: {
    jwtSecret: 's', jwtAccessExpiry: '15m', jwtRefreshExpiry: '7d', magicLinkSecret: 'm', magicLinkExpiryMinutes: 60,
    clientUrl: 'http://localhost:5173', apiBaseUrl: 'http://localhost:3001', isDev: true, openSignup: false,
  },
  __esModule: true,
}));
jest.mock('../../config/logger', () => ({ default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }, __esModule: true }));

import express from 'express';
import request from 'supertest';
import config from '../../config';
import * as identity from '../../services/identity/identity.service';
import { becomeMember } from '../../services/identity/membership.service';
import { reasonDraftText } from '../../services/reason-draft/reason-draft.schema';
import { placesOf } from '../../services/session/public-events.service';
import publicEventRoutes from '../../routes/public-events';
import reasonDraftRoutes from '../../routes/reason-drafts';
import { isGuestAllowed } from '../../middleware/guest-scope';
import { errorHandler } from '../../middleware/errorHandler';

const settings = config as unknown as { openSignup: boolean };
const sqlOf = () => mockQuery.mock.calls.map((c) => String(c[0]));
beforeEach(() => { mockQuery.mockReset(); mockQuery.mockResolvedValue({ rows: [], rowCount: 0 }); settings.openSignup = false; });

describe('who may register', () => {
  it('off: a stranger still needs an approval or an invite', async () => {
    await expect(identity.sendMagicLink('new@x.dev')).rejects.toMatchObject({ statusCode: 403, code: 'REGISTRATION_BLOCKED' });
  });

  it('off: words sent with the email are not stored', async () => {
    await identity.sendMagicLink('im@mister-raw.com', undefined, undefined, undefined, 'a founder').catch(() => undefined);
    expect(sqlOf().some((s) => s.includes('reason_drafts'))).toBe(false);
  });

  it('on: a stranger gets a link, and the words are kept beside it and never in it', async () => {
    settings.openSignup = true;
    const sent = await identity.sendMagicLink('new@x.dev', undefined, undefined, undefined, 'A founder in Warsaw');
    expect(sent.devLink).toMatch(/\/auth\/verify\?token=[0-9a-f]{64}$/);
    const kept = mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO reason_drafts'))!;
    const link = mockQuery.mock.calls.find((c) => String(c[0]).includes('INSERT INTO magic_links'))!;
    expect((kept[1] as unknown[]).slice(0, 2)).toEqual([(link[1] as unknown[])[1], 'A founder in Warsaw']);
  });

  it('on: a closed or suspended account is still refused', async () => {
    settings.openSignup = true;
    for (const [status, code] of [['deactivated', 'ACCOUNT_CLOSED'], ['suspended', 'USER_SUSPENDED'], ['banned', 'USER_SUSPENDED']]) {
      mockQuery.mockResolvedValueOnce({ rows: [{ id: 'u', status }], rowCount: 1 });
      await expect(identity.sendMagicLink('old@x.dev')).rejects.toMatchObject({ statusCode: 403, code });
    }
  });

  it('losing the words never stops the email', async () => {
    settings.openSignup = true;
    mockQuery.mockImplementation((sql: string) => (sql.includes('reason_drafts') ? Promise.reject(new Error('down')) : Promise.resolve({ rows: [], rowCount: 0 })));
    await expect(identity.sendMagicLink('new@x.dev', undefined, undefined, undefined, 'x')).resolves.toMatchObject({ sent: true });
  });
});

describe('an event guest becomes a member', () => {
  it('only while open sign-up is on, and only an active guest', async () => {
    expect(await becomeMember('u', 'guest_home')).toBe(false);
    expect(mockQuery).not.toHaveBeenCalled();
    settings.openSignup = true;
    expect(await becomeMember('u', 'guest_home')).toBe(false);
    expect(sqlOf()[0]).toMatch(/account_kind = 'event_guest' AND status = 'active'/);
  });

  it('may give their answer, and may not read, keep or discard one before they are a member', () => {
    expect(isGuestAllowed('POST', '/api/reason-drafts')).toBe(true);
    expect(isGuestAllowed('GET', '/api/reason-drafts/mine')).toBe(false);
    expect(isGuestAllowed('POST', '/api/reason-drafts/11111111-1111-1111-1111-111111111111/keep')).toBe(false);
  });
});

describe('the public routes', () => {
  const app = express().use(express.json()).use('/e', publicEventRoutes).use('/d', reasonDraftRoutes).use(errorHandler);
  it('do not exist while it is off', async () => {
    expect((await request(app).get('/e')).status).toBe(404);
    expect((await request(app).get('/d/mine')).status).toBe(404);
    expect(mockQuery).not.toHaveBeenCalled();
  });
  it('on: events answer signed out, a waiting answer needs a sign-in', async () => {
    settings.openSignup = true;
    expect((await request(app).get('/e')).body).toEqual({ success: true, data: { events: [] } });
    expect((await request(app).get('/d/mine')).status).toBe(401);
    const sql = sqlOf().find((s) => s.includes('FROM sessions'))!;
    expect(sql).toMatch(/publication = 'published'/);
    expect(sql).toMatch(/admission_mode IS DISTINCT FROM 'restricted'/);
  });
});

describe('small rules', () => {
  it('places are said in words, with the waiting line counted', () => {
    expect([placesOf(null, 900, 0), placesOf(20, 2, 0), placesOf(20, 15, 0), placesOf(20, 18, 2), placesOf(20, 25, 0)])
      .toEqual(['open', 'open', 'few', 'full', 'full']);
  });
  it('an answer is tidied, never empty, and at most 500 characters however they are written', () => {
    expect(reasonDraftText.parse('  a\n founder ')).toBe('a founder');
    expect(reasonDraftText.safeParse(' \n ').success).toBe(false);
    expect(reasonDraftText.safeParse('🐑'.repeat(500)).success).toBe(true);
    expect(reasonDraftText.safeParse('🐑'.repeat(501)).success).toBe(false);
  });
});
