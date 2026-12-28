// Shradha's review of 28 Dec 2026: Register in one press on the monthly events. Local or live; throwaway people only,
// removed by exact id. Live, the one place taken is given back by the clean-up; the steps that need an event of a
// certain kind run on the scratch stack only, because a tell-everyone event would ring every member.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { APP, LOCAL, RUN, api, cleanupRun, launch, made, pool, seedPod, shot, throwaway, type TestUser } from '../helpers/sweep';
import { contextOptions } from '../helpers/engine';

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const WIDTHS = [360, 390, 768, 1024, 1280];
let browser: Browser;
let me: TestUser; let admin: TestUser;

async function open(u: TestUser, path: string, width: number): Promise<Page> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: 860 } });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a); localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    localStorage.setItem('rsn:home-screen', JSON.stringify({ done: true }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await page.goto(`${APP}${path}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  return page;
}
const fits = async (page: Page, what: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what}: no sideways scroll`).toBeLessThanOrEqual(0);
const inside = async (page: Page, l: ReturnType<Page['locator']>, what: string) => {
  const b = (await l.boundingBox())!;
  expect(b.height, `${what} is 44px tall`).toBeGreaterThanOrEqual(43.5);
  expect(b.x, what).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, `${what} is on the screen`).toBeLessThanOrEqual(page.viewportSize()!.width);
};
const card = (page: Page) => page.getByTestId('event-highlights');
const places = async (u: TestUser) => (await pool.query<{ session_id: string; status: string }>('SELECT session_id, status FROM session_participants WHERE user_id = $1', [u.id])).rows;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  browser = await launch();
  [me, admin] = await Promise.all([throwaway('me', { first: 'Mia' }), throwaway('admin', { first: 'Ada', role: 'admin' })]);
  if (!LOCAL) return;
  await pool.query(`UPDATE event_series SET tell_everyone = FALSE WHERE tell_everyone`); // the scratch database's older checks
  const podId = await seedPod(admin, `Review pod ${RUN}`, [], 'speed_networking', 'public');
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  for (const [i, part] of ['EUROPE', 'ATLANTIC', 'AMERICAS'].entries()) {
    const res = await api(admin, 'POST', '/sessions', { podId, title: `Review ${RUN} - ${part}`, scheduledAt: `${day}T${13 + i * 3}:00:00Z`, timezone: 'Europe/London', format: 'speed_networking', visibility: 'public' });
    expect(res.status, res.text).toBe(201);
    made.sessions.push(res.json.data.id);
    // A series holds one event a day, so each has its own; ended, so the worker makes no more dates.
    await pool.query(
      `WITH s AS (INSERT INTO event_series (host_user_id, pod_id, input, week, weekday, local_time, timezone, tell_everyone, last_day, ended_at)
                  VALUES ($1, $2, '{}', 1, 4, '13:00', 'Europe/London', TRUE, $3, NOW()) RETURNING id)
       UPDATE sessions SET series_id = (SELECT id FROM s), series_day = $3 WHERE id = $4`, [admin.id, podId, day, res.json.data.id]);
  }
});
test.afterAll(async () => {
  await cleanupRun();
  await browser?.close();
});

for (const width of WIDTHS) {
  test(`the monthly events card fits a ${width}px screen, on Events and For You`, async () => {
    await Promise.all(['/sessions', '/'].map(async (path) => {
      const page = await open(me, path, width);
      await expect(card(page)).toBeVisible({ timeout: 40_000 });
      const rows = card(page).getByTestId('event-highlight');
      expect(await rows.count()).toBeGreaterThan(0);
      for (const row of await rows.all()) {
        await inside(page, row.getByRole('button', { name: /^Register for/ }), `Register at ${width}`);
        await inside(page, row.getByRole('link', { name: /^View/ }), `View at ${width}`);
      }
      await fits(page, `${path} at ${width}`);
      await card(page).scrollIntoViewIfNeeded();
      await shot(page, `register-${path === '/' ? 'foryou' : 'events'}-${width}`);
      await page.context().close();
    }));
    expect(await places(me), 'looking registers nobody').toEqual([]);
  });
}

test('View opens the event and takes no place', async () => {
  const page = await open(me, '/sessions', 390);
  await card(page).getByRole('link', { name: /^View/ }).first().click();
  await expect(page).toHaveURL(/\/sessions\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'Register' }).first()).toBeVisible({ timeout: 30_000 });
  expect(await places(me)).toEqual([]);
  await page.context().close();
});

test('a lost connection says so and keeps Register', async () => {
  const page = await open(me, '/sessions', 390);
  await page.route('**/register', (r) => r.abort());
  const button = card(page).getByRole('button', { name: /^Register for/ }).first();
  await button.click();
  await expect(page.getByText('We could not register you just now. Please try again.')).toBeVisible();
  await expect(button).toHaveText('Register');
  expect(await places(me)).toEqual([]);
  await page.context().close();
});

test('two quick presses take one place, it reads Going at once, on the other open page too, and after a reload', async () => {
  const [page, other] = await Promise.all([open(me, '/sessions', 390), open(me, '/', 1280)]);
  await expect(card(other).getByRole('button', { name: /^Register for/ }).first()).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(1500); // both sockets are in their rooms
  let sent = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/register')) sent += 1; });
  const first = card(page).getByTestId('event-highlight').first();
  await first.getByRole('button', { name: /^Register for/ }).dblclick();
  await expect(first.getByText('Going')).toBeVisible({ timeout: 20_000 });
  await expect(card(other).getByTestId('event-highlight').first().getByText('Going'), 'live, no refresh').toBeVisible({ timeout: 20_000 });
  expect(sent).toBe(1);
  expect(await places(me)).toHaveLength(1);
  await expect(first.getByRole('link', { name: /^View/ })).toBeVisible();
  await shot(page, 'going-390'); await shot(other, 'going-foryou-1280');
  await page.reload();
  await expect(card(page).getByTestId('event-highlight').first().getByText('Going')).toBeVisible({ timeout: 40_000 });
  await Promise.all([page.context().close(), other.context().close()]);
});

test('an event the host approves opens its page instead of failing', async () => {
  test.skip(!LOCAL, 'needs an approval event among the highlights');
  await pool.query(`UPDATE sessions SET visibility = 'public_with_approval' WHERE id = $1`, [made.sessions[1]]);
  const page = await open(me, '/sessions', 390);
  await card(page).getByTestId('event-highlight').nth(1).getByRole('button', { name: /^Register for/ }).click();
  await expect(page).toHaveURL(new RegExp(`/sessions/${made.sessions[1]}$`), { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Request to join' }).first()).toBeVisible({ timeout: 20_000 });
  expect(await places(me)).toHaveLength(1);
  await page.context().close();
});

