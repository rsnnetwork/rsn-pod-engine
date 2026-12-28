// The Platform stats on Analytics (Shradha's review of 28 Dec 2026, part 2). Local or live; throwaway people only.
import { randomUUID } from 'crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { APP, api, cleanupRun, launch, pool, shot, throwaway, type TestUser } from '../helpers/sweep';
import { contextOptions } from '../helpers/engine';
import { shareAssets } from '../helpers/share-assets';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
let browser: Browser; let admin: TestUser; let member: TestUser;
const mark = randomUUID();

async function open(u: TestUser | null, path: string, width: number): Promise<Page> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: 860 } });
  await shareAssets(ctx);
  if (u) await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a); localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    localStorage.setItem('rsn:home-screen', JSON.stringify({ done: true }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await page.goto(`${APP}${path}`, { waitUntil: 'domcontentloaded', timeout: 200_000 });
  return page;
}
test.beforeAll(async () => {
  test.setTimeout(120_000);
  browser = await launch();
  [admin, member] = await Promise.all([throwaway('admin', { first: 'Ada', role: 'admin' }), throwaway('member', { first: 'Mia' })]);
  await pool.query(`INSERT INTO email_sends (id, kind) VALUES ($1, 'event')`, [mark]);
});
test.afterAll(async () => {
  await pool.query('DELETE FROM email_sends WHERE id = $1', [mark]);
  await cleanupRun();
  await browser?.close();
});

test('the stats fit every screen, and each period loads', async () => {
  await Promise.all([360, 390, 768, 1024, 1280].map(async (width) => {
    const page = await open(admin, '/admin/analytics', width);
    const panel = page.getByTestId('platform-stats');
    await expect(panel.getByRole('heading', { name: 'New users', exact: true })).toBeVisible({ timeout: 45_000 });
    for (const name of ['Last 7 days', 'All time', 'Last 30 days']) {
      const b = panel.getByRole('button', { name });
      expect((await b.boundingBox())!.height, `${name} at ${width}`).toBeGreaterThanOrEqual(43.5);
      await b.click();
      await expect(b).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.locator('[aria-busy="false"]')).toBeVisible({ timeout: 30_000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${width}: no sideways scroll`).toBeLessThanOrEqual(0);
    }
    for (const name of ['1:1 meetings', 'Sign up steps', 'Where new users came from', 'Emails']) await expect(panel.getByRole('heading', { name })).toBeVisible();
    const file = `${process.env.E2E_SHOTS_DIR ?? '.'}/stats-${process.env.E2E_ENGINE ?? 'chromium'}-${width}`;
    for (const [name, part] of [['Emails', '-c'], ['Where new users came from', '-b'], ['New users', '']] as const) {
      await panel.getByRole('heading', { name, exact: true }).evaluate((h) => h.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: `${file}${part}.png`, timeout: 60_000 });
    }
    await page.context().close();
  }));
});

test('an opened email link is counted once, leaves the address, and the open stats page shows it by itself', async () => {
  const stats = await open(admin, '/admin/analytics', 1280);
  const row = stats.getByTestId('stats-emails').locator('li', { hasText: 'Events' });
  await expect(row).toBeVisible({ timeout: 45_000 });
  const clicked = async () => parseInt((await row.locator('dd').nth(1).innerText()), 10);
  const before = await clicked();
  await stats.waitForTimeout(1500); // its socket is in its room
  const page = await open(null, `/events?em=${mark}&from=x#top`, 390);
  await expect(page).toHaveURL(`${APP}/events?from=x#top`, { timeout: 30_000 });
  await expect.poll(clicked, { timeout: 30_000 }).toBe(before + 1);
  const again = await open(null, `/events?em=${mark}`, 390);
  await expect(again).toHaveURL(`${APP}/events`, { timeout: 30_000 });
  const first = (await pool.query('SELECT clicked_at FROM email_sends WHERE id = $1', [mark])).rows[0].clicked_at;
  await again.waitForTimeout(2500);
  expect((await pool.query('SELECT clicked_at FROM email_sends WHERE id = $1', [mark])).rows[0].clicked_at).toEqual(first);
  await shot(stats, 'stats-live');
  await Promise.all([stats, page, again].map((p) => p.context().close()));
});

test('a link that says where it is from is remembered through to the account, once', async () => {
  const page = await open(null, '/events?src=whatsapp', 390);
  await expect(page).toHaveURL(`${APP}/events`, { timeout: 30_000 });
  expect(await page.evaluate(() => localStorage.getItem('rsn.came-from'))).toBe('whatsapp');
  await page.evaluate((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a); localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: member.accessToken, r: member.refreshToken });
  await page.goto(`${APP}/`, { waitUntil: 'domcontentloaded', timeout: 200_000 });
  const source = async () => (await pool.query('SELECT signup_source FROM users WHERE id = $1', [member.id])).rows[0].signup_source;
  await expect.poll(source, { timeout: 40_000 }).toBe('whatsapp');
  expect((await api(member, 'POST', '/users/me/came-from', { source: 'luma' })).status).toBe(200);
  expect(await source()).toBe('whatsapp');
  await page.context().close();
});

test('only an admin can read the stats, and a wrong period or mark is refused', async () => {
  expect((await api(member, 'GET', '/admin/analytics/platform')).status).toBe(403);
  expect((await api(admin, 'GET', '/admin/analytics/platform?period=9')).status).toBe(400);
  expect((await api(member, 'POST', '/email-clicks', { id: 'x' })).status).toBe(400);
});
