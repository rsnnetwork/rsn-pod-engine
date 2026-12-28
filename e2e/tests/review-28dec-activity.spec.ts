// The Platform stats on Analytics (Shradha's review of 28 Dec 2026, part 2, last set). Local or live; throwaway people only.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { APP, cleanupRun, launch, pool, throwaway, type TestUser } from '../helpers/sweep';
import { contextOptions } from '../helpers/engine';
import { shareAssets } from '../helpers/share-assets';

test.describe.configure({ mode: 'serial', timeout: 300_000 });
let browser: Browser; let admin: TestUser; let member: TestUser;

async function open(u: TestUser, path: string, width: number): Promise<Page> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: 860 } });
  await shareAssets(ctx);
  await ctx.addInitScript((t: { a: string; r: string }) => {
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
  // Mia was last here 40 days ago.
  await pool.query(`UPDATE users SET last_active_at = NOW() - INTERVAL '40 days' WHERE id = $1`, [member.id]);
});
test.afterAll(async () => {
  await cleanupRun();
  await browser?.close();
});

test('the last set fits every screen, with nothing sideways and names that open the person', async () => {
  await Promise.all([360, 390, 768, 1024, 1280].map(async (width) => {
    const page = await open(admin, '/admin/analytics', width);
    const panel = page.getByTestId('platform-stats');
    const file = `${process.env.E2E_SHOTS_DIR ?? '.'}/activity-${process.env.E2E_ENGINE ?? 'chromium'}-${width}`;
    await expect(panel.getByRole('heading', { name: 'New users', exact: true })).toBeVisible({ timeout: 45_000 });
    for (const [i, name] of ['Event attendees', 'Messages', 'Pods, circles and invites', 'Unsubscribed from emails', /^Members who left or were removed: \d+$/, /^Not active for 30 days: \d+$/, /^Pods quiet for 14 days: \d+$/].entries()) {
      const heading = panel.getByRole('heading', { name, exact: true });
      await expect(heading).toBeVisible();
      await heading.evaluate((h) => h.scrollIntoView({ block: 'start' }));
      if (i === 0 || i >= 4) await page.screenshot({ path: `${file}-${i}.png`, timeout: 60_000 });
    }
    expect(await page.evaluate(() => {
      const box = document.querySelector('[data-testid="platform-stats"]')!;
      return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, box.scrollWidth - box.clientWidth);
    }), `no sideways scroll at ${width}`).toBeLessThanOrEqual(0);
    await page.context().close();
  }));
});

test('someone not here for 30 days is listed, and the name opens their page', async () => {
  const page = await open(admin, '/admin/analytics', 390);
  const list = page.getByTestId('stats-inactive');
  await expect(list).toBeVisible({ timeout: 45_000 });
  const more = list.locator('summary');
  if (await more.count()) await more.click();
  const mia = list.locator(`a[href="/admin/users/${member.id}"]`);
  await expect(mia).toBeVisible();
  expect((await mia.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await mia.click();
  await expect(page).toHaveURL(`${APP}/admin/users/${member.id}`);
  await page.context().close();
});
