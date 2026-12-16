// Your city (Shradha, 11 Dec 2026): members in the same city, only those who chose to be listed. Runs on the local scratch
// stack (E2E_APP_URL on 127.0.0.1) and on production (no E2E_APP_URL). The towns are made up for each run, so no real
// member is ever on these lists or told about them. Throwaway members only, removed by exact id in afterAll.
import { test, expect, chromium, Browser, Page } from '@playwright/test';
import { createTestUser, TestUser, pool } from '../helpers/auth';
import { gotoRetry, cleanup, APP } from '../helpers/live-ui';
import { launchBrowser, contextOptions, engineLabel } from '../helpers/engine';
import { expectReachable } from '../helpers/viewport-fit';

const LOCAL = /^http:\/\/127\.0\.0\.1:/.test(process.env.E2E_APP_URL ?? '');
const HOME = LOCAL ? process.env.E2E_APP_URL! : APP;
const API = LOCAL ? process.env.E2E_API_URL! : 'https://api.rsn.network';
const SHOTS = process.env.E2E_SHOTS ?? 'test-results/your-city';
const WIDTHS = [360, 390, 768, 1024, 1280];
const RUN = Date.now().toString(36).replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]);
const TOWN = `Zq${RUN}ham`;
const OTHER = `Zq${RUN}ton`;

let browser: Browser | undefined;
let ana: TestUser, ben: TestUser, cleo: TestUser;
let anaPage: Page, benPage: Page;
const made: string[] = [];
const errors: string[] = [];

async function api(u: TestUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}/api${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.accessToken}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function open(u: TestUser, width: number, path = '/people/city'): Promise<Page> {
  const ctx = await browser!.newContext({ ...contextOptions(), viewport: { width, height: 860 } });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${u.displayName} ${width}px: ${e.message}`));
  await gotoRetry(page, `${HOME}${path}`);
  return page;
}
const field = (page: Page) => page.getByLabel('Your city and country');
const card = (page: Page, u: TestUser) => page.locator(`article[data-person-id="${u.id}"]`);
const cards = (page: Page) => page.locator('article[data-person-id]');
/** No sideways scroll, and every control of the page is 44px tall, at each width. */
async function fits(page: Page, name: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name} ${width}px scrolls sideways`).toBe(true);
    const small = await page.locator('main').evaluate((main) => [...main.querySelectorAll('button, input, nav a, section a, article a[aria-label]')]
      // A name in a heading is text with a link; the same card has View profile beside it.
      .filter((el) => !el.closest('h3'))
      .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 43.5; })
      .map((el) => (el as HTMLElement).innerText || el.id));
    expect(small, `${name} ${width}px: shorter than 44px`).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${engineLabel()}-${name}-${width}.png` });
  }
}

test.describe.configure({ mode: 'serial' });
test.describe(`your city, ${LOCAL ? 'local' : 'production'} (${engineLabel()})`, () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    for (const [label, name] of [['ana', 'Ana Near'], ['ben', 'Ben Near'], ['cleo', 'Cleo Near']] as const) {
      const u = await createTestUser(`city-${label}`);
      made.push(u.id);
      await pool.query(`UPDATE users SET display_name = $1, first_name = $1, location = $2 WHERE id = $3`, [name, `${TOWN}, UK`, u.id]);
      if (label === 'ana') ana = u; else if (label === 'ben') ben = u; else cleo = u;
    }
    console.log(`[city] throwaway member ids (if killed, remove exactly these): ${made.join(',')}`);
    browser = process.env.E2E_CHANNEL && process.env.E2E_ENGINE !== 'webkit'
      ? await chromium.launch({ channel: process.env.E2E_CHANNEL, headless: process.env.E2E_HEADED === '0' })
      : await launchBrowser();
  });
  test.afterAll(async () => {
    await browser?.close().catch(() => undefined);
    if (made.length) await cleanup(pool, { ids: made });
    const left = await pool.query(
      `SELECT (SELECT count(*)::int FROM users WHERE id = ANY($1)) users,
              (SELECT count(*)::int FROM member_cities WHERE user_id = ANY($1)) cities,
              (SELECT count(*)::int FROM user_pokes WHERE sender_id = ANY($1) OR recipient_id = ANY($1)) requests`, [made]);
    console.log('[city] leftovers:', JSON.stringify(left.rows[0]));
    expect(left.rows[0]).toEqual({ users: 0, cities: 0, requests: 0 });
  });

  test('off: the tab opens it, the page says who sees whom, and what cannot be a city is said at the field', async () => {
    test.setTimeout(240_000);
    anaPage = await open(ana, 390, '/people/everyone');
    const tab = anaPage.getByRole('navigation', { name: 'People' }).getByRole('link', { name: 'Your city' });
    await tab.click({ timeout: 90_000 });
    await expect(anaPage.getByRole('heading', { name: 'See who is in your city' })).toBeVisible({ timeout: 60_000 });
    // The profile's town starts the field; it lists nobody by itself.
    await expect(field(anaPage)).toHaveValue(`${TOWN}, United Kingdom`);
    await expect(cards(anaPage)).toHaveCount(0);
    await fits(anaPage, 'off');
    await anaPage.setViewportSize({ width: 390, height: 860 });

    await field(anaPage).fill('');
    await anaPage.getByRole('button', { name: 'List me in my city' }).click();
    await expect(anaPage.getByRole('alert').filter({ hasText: 'Write your city and country' })).toBeVisible();
    await field(anaPage).fill('United Kingdom');
    await anaPage.getByRole('button', { name: 'List me in my city' }).click();
    await expect(anaPage.getByRole('alert').filter({ hasText: 'Write your city too' })).toBeVisible();
    await expect(field(anaPage)).toHaveValue('United Kingdom');
    await expect(field(anaPage)).toBeFocused();
    expect((await pool.query(`SELECT 1 FROM member_cities WHERE user_id = $1`, [ana.id])).rowCount).toBe(0);
    await anaPage.screenshot({ path: `${SHOTS}/${engineLabel()}-refused-390.png` });
  });

  test('on: Ana lists herself with a double press; alone, she is told so', async () => {
    test.setTimeout(240_000);
    await field(anaPage).fill(`${TOWN}, uk`);
    const button = anaPage.getByRole('button', { name: 'List me in my city' });
    await button.scrollIntoViewIfNeeded();
    await anaPage.waitForTimeout(400);
    await expectReachable(anaPage, button, 'List me');
    let saves = 0;
    anaPage.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/people/city')) saves += 1; });
    await button.dblclick();
    await expect(anaPage.getByTestId('city-on')).toContainText(`${TOWN}, United Kingdom`, { timeout: 30_000 });
    await expect(anaPage.getByTestId('city-empty')).toContainText(`only one listed in ${TOWN}`);
    expect(saves, 'a double press saves once').toBe(1);
    await expect(anaPage.getByText(`You are listed in ${TOWN}.`, { exact: true })).toHaveCount(1);
    expect((await pool.query(`SELECT city_key FROM member_cities WHERE user_id = $1`, [ana.id])).rows).toEqual([{ city_key: `united-kingdom.${TOWN.toLowerCase()}` }]);
    await fits(anaPage, 'alone');
    await anaPage.setViewportSize({ width: 390, height: 860 });
  });

  test('a member who did not choose sees nobody and is seen by nobody, though their profile says the same town', async () => {
    const list = await api(cleo, 'GET', '/people/city/members');
    expect(list).toMatchObject({ status: 200, json: { data: { people: [], nextCursor: null } } });
    await expect(card(anaPage, cleo)).toHaveCount(0);
    // Naming a city does not open its list: there is no such request.
    const asked = await api(cleo, 'GET', `/people/city/members?city=${encodeURIComponent(`${TOWN}, UK`)}`);
    expect(asked.json?.data?.people ?? []).toEqual([]);
  });

  test('Ben joins: Ana sees him without a reload, and he sees her', async () => {
    test.setTimeout(240_000);
    benPage = await open(ben, 1280);
    await expect(field(benPage)).toHaveValue(`${TOWN}, United Kingdom`, { timeout: 90_000 });
    await benPage.getByRole('button', { name: 'List me in my city' }).click();
    await expect(card(benPage, ana)).toBeVisible({ timeout: 30_000 });
    await expect(card(anaPage, ben)).toBeVisible({ timeout: 20_000 });
    await expect(cards(anaPage)).toHaveCount(1);
    await fits(anaPage, 'list');
    await anaPage.setViewportSize({ width: 390, height: 860 });
  });

  test('Ana asks to meet: it starts as an in person coffee, and both cards follow', async () => {
    test.setTimeout(240_000);
    await card(anaPage, ben).getByRole('button', { name: 'I want to meet' }).click();
    const sheet = anaPage.getByRole('dialog');
    await expect(sheet.getByLabel('Preferred format')).toHaveValue('coffee', { timeout: 20_000 });
    await expect(sheet.getByRole('textbox')).toHaveValue(`Hi Ben, I am in ${TOWN} too. Would you be up for a coffee to compare notes?`);
    await anaPage.screenshot({ path: `${SHOTS}/${engineLabel()}-meet-390.png` });
    await sheet.getByRole('button', { name: /send/i }).click();
    await expect(card(anaPage, ben).getByRole('button', { name: 'Request sent' })).toBeVisible({ timeout: 30_000 });
    await expect(card(benPage, ana).getByRole('button', { name: 'Respond' })).toBeVisible({ timeout: 20_000 });
    expect((await pool.query(`SELECT preferred_format FROM user_pokes WHERE sender_id = $1 AND recipient_id = $2`, [ana.id, ben.id])).rows).toEqual([{ preferred_format: 'coffee' }]);
  });

  test('Ben moves away and back: he leaves and returns to Ana\'s list without a reload', async () => {
    test.setTimeout(240_000);
    await benPage.getByRole('button', { name: 'Change city' }).click();
    await benPage.getByRole('button', { name: 'Cancel' }).click();
    await expect(benPage.getByTestId('city-on')).toContainText(TOWN);
    await benPage.getByRole('button', { name: 'Change city' }).click();
    await field(benPage).fill(`${OTHER}, United Kingdom`);
    await benPage.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(benPage.getByTestId('city-empty')).toContainText(OTHER, { timeout: 30_000 });
    await expect(card(anaPage, ben)).toHaveCount(0, { timeout: 20_000 });
    await expect(anaPage.getByTestId('city-empty')).toBeVisible();
    expect((await api(ben, 'PUT', '/people/city', { city: `${TOWN}, UK` })).status).toBe(200);
    await expect(card(anaPage, ben)).toBeVisible({ timeout: 20_000 });
    // His own open page followed the change made elsewhere.
    await expect(card(benPage, ana)).toBeVisible({ timeout: 20_000 });
  });

  test('hidden from search wins: Ben is off the list at once, and is told why he sees nobody', async () => {
    test.setTimeout(240_000);
    expect((await api(ben, 'PUT', '/users/me', { profileVisible: false })).status).toBe(200);
    await expect(card(anaPage, ben)).toHaveCount(0, { timeout: 20_000 });
    await expect(benPage.getByTestId('city-hidden')).toBeVisible({ timeout: 20_000 });
    await expect(cards(benPage)).toHaveCount(0);
    await fits(benPage, 'hidden');
    expect((await api(ben, 'PUT', '/users/me', { profileVisible: true })).status).toBe(200);
    await expect(card(anaPage, ben)).toBeVisible({ timeout: 20_000 });
    await expect(benPage.getByTestId('city-hidden')).toHaveCount(0, { timeout: 20_000 });
  });

  test('Ana leaves with one press: gone for Ben at once, and nothing about her city is kept', async () => {
    test.setTimeout(240_000);
    await expect(card(benPage, ana)).toBeVisible({ timeout: 20_000 });
    const leave = anaPage.getByRole('button', { name: 'Leave the list' });
    await leave.scrollIntoViewIfNeeded();
    await anaPage.waitForTimeout(400);
    await expectReachable(anaPage, leave, 'Leave the list');
    await leave.dblclick();
    await expect(anaPage.getByTestId('city-off')).toBeVisible({ timeout: 30_000 });
    await expect(cards(anaPage)).toHaveCount(0);
    await expect(card(benPage, ana)).toHaveCount(0, { timeout: 20_000 });
    expect((await pool.query(`SELECT 1 FROM member_cities WHERE user_id = $1`, [ana.id])).rowCount).toBe(0);
    expect((await api(ana, 'GET', '/people/city/members')).json.data.people).toEqual([]);
  });

  test('a failed load says so and Try again works; no page broke on the way', async () => {
    test.setTimeout(240_000);
    const page = await open(cleo, 390, '/people/everyone');
    await page.getByRole('heading', { name: 'Everyone', level: 1 }).waitFor({ timeout: 90_000 });
    await page.route('**/api/people/city', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"success":false}' }));
    await page.getByRole('navigation', { name: 'People' }).getByRole('link', { name: 'Your city' }).click();
    await expect(page.getByText('We could not load your city just now.')).toBeVisible({ timeout: 60_000 });
    await page.unroute('**/api/people/city');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('city-off')).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
  });
});
