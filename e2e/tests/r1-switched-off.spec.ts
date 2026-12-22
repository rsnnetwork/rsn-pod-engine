// Release 1 live with both switches off (21 Dec 2026): nothing public or for staff shows, and signing in is as it was.
// Safe on production: one throwaway member and one throwaway admin, removed by id.
import crypto from 'crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { contextOptions, launchBrowser } from '../helpers/engine';
import { APP, SERVER, cleanup, gotoRetry, idsOf, teardown } from '../helpers/live-ui';

const SECRET = process.env.E2E_JWT_SECRET || process.env.JWT_SECRET || '';
const RUN = Date.now().toString(36);
let browser: Browser; let member: TestUser; let admin: TestUser;

test.beforeAll(async () => {
  const cfg = await (await fetch(`${SERVER}/api/public/config`)).json();
  test.skip(cfg.data.openSignup || cfg.data.staffProfiles, 'only for a server with both switches off');
  browser = await launchBrowser();
  member = await createTestUser(`r1off-${RUN}`);
  admin = await createTestUser(`r1offadmin-${RUN}`, 'admin');
  member.email = `delivered+r1off${RUN}@resend.dev`; // Resend's own test inbox: nobody receives it
  await pool.query('UPDATE users SET email = $2 WHERE id = $1', [member.id, member.email]);
});
test.afterAll(async () => teardown(
  async () => browser?.close(),
  () => pool.query('DELETE FROM magic_links WHERE email = $1', [member?.email ?? '']),
  () => cleanup(pool, { ids: idsOf(member, admin) }),
));
const page = async (): Promise<Page> => (await browser.newContext(contextOptions({ width: 390, height: 780 }))).newPage();

test('signed out: every new address asks to sign in, the request form is there, and the new routes do not exist', async () => {
  const p = await page();
  for (const path of ['/', '/how-it-works', '/events', '/about']) {
    await gotoRetry(p, `${APP}${path}`);
    await expect(p.getByRole('heading', { name: 'New here? Request access' })).toBeVisible({ timeout: 30_000 });
    await expect(p).toHaveURL(/\/login/);
  }
  await p.getByRole('button', { name: /Request to Join/ }).click();
  await expect(p).toHaveURL(/request-to-join/);
  await expect(p.getByLabel(/name/i).first()).toBeVisible();
  for (const path of ['public/events', 'reason-drafts/mine', 'admin/people', 'me/prepared-profile']) {
    expect((await fetch(`${SERVER}/api/${path}`, { headers: { authorization: `Bearer ${admin.accessToken}` } })).status, path).toBe(404);
  }
  const stranger = await fetch(`${SERVER}/api/auth/magic-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `nobody-${RUN}@rsn-e2e.invalid`, reasonText: 'x' }) });
  expect((await stranger.json()).error.code).toBe('REGISTRATION_BLOCKED');
});

test('a member signs in with the code from the email, and no new card shows', async () => {
  const p = await page();
  await gotoRetry(p, `${APP}/login`);
  await p.getByLabel('Email address').fill(member.email);
  await p.getByRole('button', { name: /Email me a link and a code/ }).click();
  await expect(p.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 30_000 });
  const link = (await pool.query<{ id: string; token_hash: string }>(`SELECT id, token_hash FROM magic_links WHERE email = $1 AND purpose = 'login' ORDER BY created_at DESC LIMIT 1`, [member.email])).rows[0];
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query('UPDATE magic_links SET code_hash = $2 WHERE id = $1', [link.id, crypto.createHmac('sha256', SECRET).update(`sign-in-code:${link.token_hash}:${code}`).digest('hex')]);
  await p.getByLabel('6-digit code from the email').fill(code);
  await expect(p.getByRole('heading', { name: 'People worth meeting' })).toBeVisible({ timeout: 30_000 });
  await expect(p.getByTestId('reason-draft')).toHaveCount(0);
  await expect(p.getByTestId('from-the-team')).toHaveCount(0);
});

test('an admin sees no People tab while it is off', async () => {
  const ctx = await browser.newContext(contextOptions({ width: 1280, height: 800 }));
  await ctx.addInitScript((t) => localStorage.setItem('rsn_tokens', JSON.stringify(t)), { access: admin.accessToken, refresh: admin.refreshToken });
  const p = await ctx.newPage();
  await gotoRetry(p, `${APP}/admin/users`);
  await expect(p.getByRole('link', { name: 'Join Requests' }).first()).toBeVisible({ timeout: 30_000 });
  await expect(p.locator('a[href="/admin/people"]')).toHaveCount(0);
});
