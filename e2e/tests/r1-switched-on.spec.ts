// Open sign-up live (Stefan's yes, 21 Dec 2026): the public pages show, a stranger joins with no approval, and the staff
// page is for admins. Safe on production: one new account and two throwaway ones, removed by id. The code itself only
// travels by email, so the test writes a known one over it.
import crypto from 'crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { contextOptions, engineLabel, launchBrowser } from '../helpers/engine';
import { APP, SERVER, cleanup, gotoRetry, idsOf, teardown } from '../helpers/live-ui';

const SECRET = process.env.E2E_JWT_SECRET || process.env.JWT_SECRET || '';
const RUN = Date.now().toString(36);
const EMAIL = `delivered+r1on${RUN}@resend.dev`; // Resend's own test inbox: nobody receives it
const WORDS = `Someone who has opened a second bakery, zq${RUN}`;
const SHOTS = process.env.E2E_SHOTS_DIR;
let browser: Browser; let member: TestUser; let admin: TestUser;

test.beforeAll(async () => {
  const cfg = await (await fetch(`${SERVER}/api/public/config`)).json();
  expect(cfg.data).toMatchObject({ openSignup: true, staffProfiles: true });
  browser = await launchBrowser();
  member = await createTestUser(`r1on-${RUN}`);
  admin = await createTestUser(`r1onadmin-${RUN}`, 'admin');
});
test.afterAll(async () => {
  const made = (await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [EMAIL])).rows.map((r) => r.id);
  await teardown(
    async () => browser?.close(),
    () => pool.query('DELETE FROM magic_links WHERE email = $1', [EMAIL]),
    () => cleanup(pool, { ids: [...idsOf(member, admin), ...made] }),
  );
});
const visitor = async (width: number, user?: TestUser): Promise<Page> => {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: width < 700 ? 780 : 860 } });
  if (user) {
    await ctx.addInitScript((t: { a: string; r: string }) => {
      localStorage.setItem('rsn_access', t.a);
      localStorage.setItem('rsn_refresh', t.r);
      localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    }, { a: user.accessToken, r: user.refreshToken });
  }
  return ctx.newPage();
};
const shot = async (p: Page, name: string) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${engineLabel()}-on-${name}.png` }); };

for (const width of [360, 390, 768, 1024, 1280]) {
  test(`the public pages open signed out and fit at ${width}px`, async () => {
    const p = await visitor(width);
    for (const path of ['/', '/how-it-works', '/events', '/about']) {
      await gotoRetry(p, `${APP}${path}`);
      await expect(p.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 30_000 });
      expect(new URL(p.url()).pathname, 'nobody is sent to sign in').toBe(path);
      expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${path}: no sideways scroll`).toBeLessThanOrEqual(0);
      if (width === 390) await shot(p, path === '/' ? 'home' : path.slice(1));
    }
    await p.context().close();
  });
}

test('no private event is on the public list', async () => {
  const { data } = await (await fetch(`${SERVER}/api/public/events`)).json();
  for (const e of data.events as Array<{ path: string; title: string }>) {
    const [, name, n] = /\/events\/(.+)-(\d+)$/.exec(e.path)!;
    const row = (await pool.query<{ ok: boolean }>(
      `SELECT (COALESCE(s.visibility, p.visibility) IN ('public', 'public_with_approval')) AS ok
         FROM sessions s LEFT JOIN pods p ON p.id = s.pod_id WHERE s.link_name = $1 AND s.link_number = $2`, [name, Number(n)])).rows[0];
    expect(row?.ok, e.title).toBe(true);
  }
  console.log(`  public events listed: ${data.events.length}`);
});

test('a stranger says who they want to meet, gets a code and is in, with no approval', async () => {
  const p = await visitor(390);
  await gotoRetry(p, `${APP}/`);
  const box = p.getByRole('textbox', { name: 'Who would you like to meet?' });
  await box.fill(WORDS);
  await box.press('Enter');
  await expect(p.getByTestId('access-reason')).toHaveText(WORDS);
  await p.getByLabel('Email address').fill(EMAIL);
  const answered = p.waitForResponse((r) => r.url().endsWith('/auth/magic-link') && r.request().method() === 'POST');
  await p.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click();
  const res = await answered;
  expect(res.status(), await res.text()).toBe(200);
  expect((await res.json()).data?.devCode, 'production never answers with the code').toBeUndefined();
  const link = (await pool.query<{ id: string; token_hash: string }>('SELECT id, token_hash FROM magic_links WHERE email = $1 ORDER BY created_at DESC LIMIT 1', [EMAIL])).rows[0];
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query('UPDATE magic_links SET code_hash = $2 WHERE id = $1', [link.id, crypto.createHmac('sha256', SECRET).update(`sign-in-code:${link.token_hash}:${code}`).digest('hex')]);
  await p.getByLabel('6-digit code from the email').fill(code);
  await expect(p.getByTestId('said-first')).toContainText(WORDS, { timeout: 30_000 });
  await shot(p, 'joined');
  const made = (await pool.query('SELECT account_kind, status FROM users WHERE email = $1', [EMAIL])).rows;
  expect(made).toEqual([{ account_kind: 'member', status: 'active' }]);
  expect((await pool.query('SELECT 1 FROM join_requests WHERE email = $1', [EMAIL])).rowCount).toBe(0);
  await p.context().close();
});

test('the staff page is for admins only', async () => {
  const status = async (u: TestUser) => (await fetch(`${SERVER}/api/admin/people`, { headers: { authorization: `Bearer ${u.accessToken}` } })).status;
  expect(await status(member)).toBe(403);
  expect(await status(admin)).toBe(200);
  const p = await visitor(1280, admin);
  await gotoRetry(p, `${APP}/admin/people`);
  await expect(p.getByRole('button', { name: /Everyone/ }).or(p.getByRole('tab', { name: /Everyone/ })).first()).toBeVisible({ timeout: 30_000 });
  await p.context().close();
});
