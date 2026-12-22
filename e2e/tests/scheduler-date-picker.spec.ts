// Meetings months ahead (Shradha, 22 Dec 2026): Pick a date reaches any day up to about six months on, the other person
// sees the day and books it, and it cannot be booked twice. Throwaway members only, removed by exact id; local or live.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { contextOptions, engineLabel, launchBrowser } from '../helpers/engine';
import { APP, SERVER, cleanup, gotoRetry, idsOf, teardown } from '../helpers/live-ui';

test.describe.configure({ mode: 'serial' });
const SHOTS = process.env.E2E_SHOTS_DIR;
const RUN = Date.now().toString(36);
const DAY = 86_400_000;
const far = new Date(Date.now() + 100 * DAY).toISOString().slice(0, 10);
const tooFar = new Date(Date.now() + 230 * DAY).toISOString().slice(0, 10);
const SLOT = `${far}T10:00:00Z`;
let browser: Browser;
let ana: TestUser; let ben: TestUser; let cleo: TestUser;
let anaBen = ''; let anaCleo = '';

async function api(u: TestUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${SERVER}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.accessToken}` }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function connect(x: TestUser, y: TestUser): Promise<string> {
  const sent = await api(x, 'POST', '/pokes', { recipientId: y.id, message: 'Coffee?' });
  expect(sent.status, JSON.stringify(sent.json)).toBe(201);
  expect((await api(y, 'POST', `/pokes/${sent.json.data.id}/accept`)).status).toBe(200);
  const r = await pool.query<{ id: string }>(
    `SELECT id FROM dm_conversations WHERE (user_a_id=$1 AND user_b_id=$2) OR (user_a_id=$2 AND user_b_id=$1)`, [x.id, y.id]);
  return r.rows[0].id;
}
async function openScheduler(u: TestUser, conversation: string, width: number): Promise<Page> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: width < 700 ? 780 : 860 }, timezoneId: 'UTC' });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await gotoRetry(page, `${APP}/messages/${conversation}?schedule=1`);
  await expect(page.getByTestId('meeting-scheduler')).toBeVisible({ timeout: 60_000 });
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${engineLabel()}-${name}.png` }); };
const dayTab = (page: Page, day: string) => page.locator(`[role="tab"][data-day="${day}"]`);

test.beforeAll(async () => {
  browser = await launchBrowser();
  ana = await createTestUser(`dateana-${RUN}`);
  ben = await createTestUser(`dateben-${RUN}`);
  cleo = await createTestUser(`datecleo-${RUN}`);
  anaBen = await connect(ana, ben);
  anaCleo = await connect(ana, cleo);
});
test.afterAll(async () => teardown(async () => browser?.close(), () => cleanup(pool, { ids: idsOf(ana, ben, cleo) })));

for (const width of [360, 390, 768, 1024, 1280]) {
  test(`the date field fits and is big enough to press at ${width}px`, async () => {
    const page = await openScheduler(ana, anaBen, width);
    const field = page.getByLabel('Pick a date');
    await field.scrollIntoViewIfNeeded();
    const box = (await field.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await field.fill(far);
    await expect(dayTab(page, far)).toHaveAttribute('aria-selected', 'true');
    const tab = (await dayTab(page, far).boundingBox())!;
    expect(tab.x).toBeGreaterThanOrEqual(0);
    expect(tab.x + tab.width).toBeLessThanOrEqual(width);
    await shot(page, `date-${width}`);
    await page.context().close();
  });
}

test('a date out of reach says what can be picked, and the day on screen stays', async () => {
  const page = await openScheduler(ana, anaBen, 1280);
  const field = page.getByLabel('Pick a date');
  const before = await page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-day');
  await field.fill(tooFar);
  await field.blur();
  await expect(page.getByRole('alert').filter({ hasText: /^Pick a date from .+ to .+\.$/ })).toBeVisible();
  await expect(dayTab(page, before!)).toHaveAttribute('aria-selected', 'true');
  expect((await api(ana, 'PUT', `/dm/conversations/${anaBen}/scheduling/availability`, { windows: [`${tooFar}T10:00:00Z`] })).status).toBe(400);
  await page.context().close();
});

test('Ana offers a time months ahead, Ben sees that day at once and books it', async () => {
  const benPage = await openScheduler(ben, anaBen, 1280);
  await expect(dayTab(benPage, far)).toHaveCount(0);
  const page = await openScheduler(ana, anaBen, 390);
  await page.getByLabel('Pick a date').fill(far);
  await page.getByTestId('slot-grid').getByRole('button', { name: /^10:00/ }).click();
  // The far day stays on the strip while another day is open, before anything is sent.
  await page.getByRole('tab').first().click();
  await expect(dayTab(page, far)).toBeVisible();
  await page.getByRole('button', { name: 'Save and send availability' }).click();
  await expect.poll(async () => (await api(ben, 'GET', `/dm/conversations/${anaBen}/scheduling`)).json.data.theirs).toContain(SLOT);

  // No refresh: Ben's open panel gains the day.
  await expect(dayTab(benPage, far)).toBeVisible({ timeout: 20_000 });
  await dayTab(benPage, far).click();
  await shot(benPage, 'ben-sees-far-day');
  await benPage.getByTestId('slot-grid').getByRole('button', { name: /^10:00/ }).click();
  await benPage.getByRole('button', { name: 'Save and send availability' }).click();
  await expect.poll(async () => (await api(ana, 'GET', `/dm/conversations/${anaBen}/scheduling`)).json.data.confirmed?.window ?? null, { timeout: 20_000 }).toBe(SLOT);
  await gotoRetry(benPage, `${APP}/messages/${anaBen}?schedule=1`);
  await expect(dayTab(benPage, far)).toBeVisible({ timeout: 30_000 });
  await shot(benPage, 'ben-booked');
  await Promise.all([page.context().close(), benPage.context().close()]);
});

test('that time is taken for Ana in her other conversation, months ahead or not', async () => {
  for (const u of [cleo, ana]) await api(u, 'PUT', `/dm/conversations/${anaCleo}/scheduling/availability`, { windows: [SLOT] });
  const view = (await api(ana, 'GET', `/dm/conversations/${anaCleo}/scheduling`)).json.data;
  expect(view.confirmed).toBeNull();
  expect(view.busy).toContain(SLOT);
  expect((await api(cleo, 'POST', `/dm/conversations/${anaCleo}/scheduling/confirm`, { window: SLOT, durationMin: 30, type: 'video' })).status).toBe(409);
});
