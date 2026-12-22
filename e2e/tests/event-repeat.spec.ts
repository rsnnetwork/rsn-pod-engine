// Monthly events, the city card and the home screen note (Shradha, 22 Dec 2026). Throwaway people, removed by exact id.
// The bell to every member is only ever rung on the scratch stack: on the live site no event here asks for it.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { contextOptions, engineLabel, launchBrowser } from '../helpers/engine';
import { APP, SERVER, cleanup, gotoRetry, idsOf, teardown } from '../helpers/live-ui';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.E2E_SHOTS_DIR;
const RUN = Date.now().toString(36);
const TITLE = `Monthly check ${RUN}`;
let browser: Browser;
let admin: TestUser; let member: TestUser;
let podId = ''; let eventId = '';

// The first Thursday of the month after next month's start: always ahead, never within the week.
const start = (() => {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + (now.getUTCDate() < 20 ? 1 : 2), 1));
  while (d.getUTCDay() !== 4) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();

async function api(u: TestUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${SERVER}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.accessToken}` }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function open(u: TestUser, path: string, width: number): Promise<Page> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: 860 }, timezoneId: 'UTC' });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    localStorage.setItem('rsn:home-screen', JSON.stringify({ done: true }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await gotoRetry(page, `${APP}${path}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engineLabel()}-${name}.png` }); };
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const datesOf = async () => (await pool.query<{ id: string; day: string; at: Date; visibility: string; link: number }>(
  `SELECT id, series_day::text AS day, scheduled_at AS at, visibility, link_number AS link FROM sessions
    WHERE series_id = (SELECT series_id FROM sessions WHERE id = $1) ORDER BY scheduled_at`, [eventId])).rows;

test.beforeAll(async () => {
  browser = await launchBrowser();
  admin = await createTestUser(`repadmin-${RUN}`, 'admin');
  member = await createTestUser(`repmember-${RUN}`);
  const pod = await api(admin, 'POST', '/pods', { name: `Repeat pod ${RUN}`, podType: 'speed_networking', visibility: 'private' });
  expect(pod.status, JSON.stringify(pod.json)).toBe(201);
  podId = pod.json.data.id;
});
test.afterAll(async () => teardown(async () => browser?.close(), () => cleanup(pool, { ids: idsOf(admin, member), podId })));

for (const width of [360, 390, 768, 1024, 1280]) {
  test(`the repeat choice fits at ${width}px`, async () => {
    const page = await open(admin, `/sessions/new?podId=${podId}`, width);
    const field = page.getByTestId('event-repeat-field');
    await expect(field).toBeVisible({ timeout: 60_000 });
    await page.getByLabel('Date and time').fill(`${start}T13:00`);
    await field.getByText('Every month on the first Thursday').click();
    await expect(field.getByText('Choose Public or Public with approval above to use this.')).toBeVisible();
    await expect(field.getByRole('checkbox', { name: /Tell every member/ })).toBeDisabled();
    expect((await field.locator('label').first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
    await field.scrollIntoViewIfNeeded();
    await shot(page, `repeat-${width}`);
    await page.context().close();
  });
}

test('an admin schedules it once and the later first Thursdays are made', async () => {
  const page = await open(admin, `/sessions/new?podId=${podId}`, 1280);
  const field = page.getByTestId('event-repeat-field');
  await expect(field).toBeVisible({ timeout: 60_000 });
  await page.getByLabel('Title').fill(TITLE);
  await page.getByLabel('Date and time').fill(`${start}T13:00`);
  await field.getByText('Every month on the first Thursday').click();
  await page.getByRole('button', { name: 'Schedule Event' }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/, { timeout: 60_000 });
  eventId = /sessions\/([0-9a-f-]{36})/.exec(page.url())![1];
  await expect.poll(async () => (await datesOf()).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
  const dates = await datesOf();
  expect(dates[0].day).toBe(start);
  for (const d of dates) {
    expect(new Date(`${d.day}T00:00:00Z`).getUTCDay()).toBe(4);
    expect(Number(d.day.slice(8))).toBeLessThanOrEqual(7);
    expect(d.visibility).toBe('private');
  }
  expect(new Set(dates.map((d) => d.link)).size).toBe(dates.length);
  await gotoRetry(page, `${APP}/sessions/${eventId}`);
  await expect(page.getByTestId('event-repeat-card')).toContainText('Every month on the first Thursday.', { timeout: 40_000 });
  await page.getByTestId('event-repeat-card').scrollIntoViewIfNeeded();
  await shot(page, 'repeat-card');
  await page.context().close();
});

test('a member cannot make, read or stop one, and the refusals are sentences', async () => {
  const body = { podId, title: TITLE, scheduledAt: `${start}T15:00:00Z`, timezone: 'UTC', format: 'speed_networking', visibility: 'private', repeat: { every: 'month', tellEveryone: false } };
  expect((await api(member, 'POST', '/sessions', body)).status).toBe(403);
  expect((await api(member, 'GET', `/sessions/${eventId}/repeat`)).status).toBe(403);
  expect((await api(member, 'DELETE', `/sessions/${eventId}/repeat`)).status).toBe(403);
  const closed = await api(admin, 'POST', '/sessions', { ...body, repeat: { every: 'month', tellEveryone: true } });
  expect(closed.status).toBe(400);
  expect(closed.json.error.message).toContain('Public');
  expect((await api(admin, 'POST', '/sessions', { ...body, publication: 'draft' })).status).toBe(400);
  expect((await pool.query('SELECT 1 FROM event_series WHERE host_user_id = $1', [admin.id])).rows).toHaveLength(1);
});

test('stopping it is asked first, shows on a second open page without a refresh, and keeps the dates', async () => {
  const before = (await datesOf()).length;
  const one = await open(admin, `/sessions/${eventId}`, 390);
  const two = await open(admin, `/sessions/${eventId}`, 1280);
  await expect(two.getByTestId('event-repeat-card')).toContainText('Every month', { timeout: 60_000 });
  await one.getByTestId('event-repeat-card').getByRole('button', { name: 'Stop repeating' }).click();
  await one.getByRole('dialog').getByRole('button', { name: 'Stop repeating' }).click();
  await expect(one.getByTestId('event-repeat-card')).toContainText('Repeating is stopped');
  await expect(two.getByTestId('event-repeat-card')).toContainText('Repeating is stopped', { timeout: 15_000 });
  expect((await datesOf()).length).toBe(before);
  await one.context().close(); await two.context().close();
});

test('opening an event registers nobody, a pod member included; pressing Register does', async () => {
  await pool.query(`INSERT INTO pod_members (pod_id, user_id, role, status) VALUES ($1, $2, 'member', 'active') ON CONFLICT DO NOTHING`, [podId, member.id]);
  const held = async () => (await pool.query('SELECT 1 FROM session_participants WHERE session_id = $1 AND user_id = $2', [eventId, member.id])).rows.length;
  const page = await open(member, `/sessions/${eventId}`, 390);
  const button = page.getByTestId('event-actions').getByRole('button', { name: 'Register', exact: true });
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await page.waitForTimeout(3000);
  await page.reload();
  await expect(button).toBeEnabled({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  expect(await held()).toBe(0);
  await button.click();
  await expect(page.getByTestId('event-registered')).toBeVisible({ timeout: 20_000 });
  expect(await held()).toBe(1);
  await page.context().close();
});

for (const width of [360, 390, 768, 1024, 1280]) {
  test(`Events lists by month, the nearest first, at ${width}px`, async () => {
    const page = await open(member, '/sessions', width);
    const months = page.getByTestId('event-month');
    await expect(months.filter({ hasText: TITLE }).first()).toBeVisible({ timeout: 60_000 });
    const names = (await months.locator('h3').allTextContents()).filter((n) => n !== 'No date yet').map((n) => Date.parse(`1 ${n}`));
    expect(names.length).toBeGreaterThanOrEqual(2);
    expect(names).toEqual([...names].sort((a, b) => a - b));
    expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
    await shot(page, `months-${width}`);
    for (const path of ['/sessions', '/']) {
      if (path === '/') await gotoRetry(page, `${APP}/`);
      const card = page.getByTestId('event-highlights');
      if (!(await pool.query(`SELECT 1 FROM event_series WHERE tell_everyone`)).rows.length) continue;
      await expect(card).toBeVisible({ timeout: 40_000 });
      for (const row of await card.getByTestId('event-highlight').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
      await shot(page, `highlight-${path === '/' ? 'foryou' : 'events'}-${width}`);
    }
    await page.context().close();
  });
}

test('For You offers the city list until it is closed', async () => {
  for (const width of [360, 1280]) {
    const page = await open(member, '/', width);
    const card = page.getByTestId('city-invite');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await card.scrollIntoViewIfNeeded();
    expect(await noSideScroll(page)).toBeLessThanOrEqual(0);
    await shot(page, `city-${width}`);
    if (width === 1280) {
      await card.getByRole('button', { name: 'Close the city suggestion' }).click();
      await expect(card).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'People worth meeting' })).toBeVisible({ timeout: 40_000 });
      await page.waitForTimeout(1500);
      await expect(card).toHaveCount(0);
    } else {
      await card.getByRole('link', { name: 'Add my city' }).click();
      await expect(page.getByRole('heading', { name: 'Your city', exact: true })).toBeVisible();
    }
    await page.context().close();
  }
});

test('a computer is told to add it on the phone', async () => {
  const page = await open(member, '/settings', 1280);
  await expect(page.getByTestId('home-screen-elsewhere')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('home-screen-elsewhere').scrollIntoViewIfNeeded();
  await shot(page, 'phone-note');
  await page.context().close();
});
