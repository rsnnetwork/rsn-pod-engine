// Register and Open event page on the public Events page (Shradha, 23 Dec 2026: "i may not need to open the page, just
// register and move on"). Register goes straight to the email, or for someone signed in takes the place in one press.
// Opening the page, reloading it or coming back to it never registers anyone. The local stack only: it reads the code
// the API answers with there. Throwaway people, removed by exact id.
import { test, expect, type Browser, type Page, type Response } from '@playwright/test';
import {
  APP, LOCAL, RUN, RUN_WIDTH, api, cleanupRun, launch, made, noSidewaysScroll, openAs, openSignedOut, pool, seedPod, shot,
  tall, throwaway, where, type TestUser,
} from '../helpers/sweep';

test.skip(!LOCAL, 'reads the emailed code from the local API');
const TITLE = `Register check ${RUN}`;
let browser: Browser;
let host: TestUser;
let member: TestUser;
let eventId = '';
const placesOf = async (email: string) => (await pool.query(
  `SELECT 1 FROM session_participants p JOIN users u ON u.id = p.user_id WHERE p.session_id = $1 AND lower(u.email) = lower($2)`, [eventId, email])).rowCount;
const card = (page: Page) => page.getByTestId('public-event').filter({ hasText: TITLE });
const joinButton = (page: Page) => page.getByTestId('call-join').filter({ visible: true }).first();

test.beforeAll(async () => {
  browser = await launch();
  [host, member] = await Promise.all([throwaway('host', { first: 'Organiser' }), throwaway('member', { first: 'Member' })]);
  const podId = await seedPod(host, `Register pod ${RUN}`, [], 'speed_networking', 'public');
  const res = await api(host, 'POST', '/sessions', {
    podId, title: TITLE, scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), format: 'speed_networking', visibility: 'public',
  });
  expect(res.status, res.text).toBe(201);
  eventId = res.json.data.id;
  made.sessions.push(eventId);
});
test.afterAll(async () => {
  await cleanupRun();
  await browser?.close();
});

test(`signed out: Register asks for the email at once and ends registered (${where()})`, async () => {
  test.setTimeout(120_000);
  const email = `reg-${RUN}@rsn-e2e.invalid`;
  const page = await openSignedOut(browser);
  await page.goto(`${APP}/events`);
  const register = card(page).getByRole('link', { name: /^Register/ });
  const openPage = card(page).getByRole('link', { name: /^Open event page/ });
  await expect(register).toBeVisible({ timeout: 40_000 });
  for (const [b, name] of [[register, 'Register'], [openPage, 'Open event page']] as const) {
    await tall(b, name);
    const box = (await b.boundingBox())!;
    expect(box.x + box.width, `${name} is on the screen`).toBeLessThanOrEqual(RUN_WIDTH);
  }
  await noSidewaysScroll(page, 'the events list');
  await card(page).scrollIntoViewIfNeeded();
  await shot(page, 'events-two-buttons');

  await openPage.click();
  await expect(joinButton(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('Email address')).toHaveCount(0);
  await page.goBack();

  await register.click();
  await expect(page.getByLabel('Email address')).toBeVisible({ timeout: 20_000 });
  expect(new URL(page.url()).search, 'the address to share is the plain link').toBe('');
  await shot(page, 'register-email');
  await page.reload();
  await expect(joinButton(page), 'a reload opens the page and no more').toBeVisible({ timeout: 20_000 });

  await page.goto(`${APP}/events`);
  await register.click();
  await page.getByLabel('Email address').fill(email);
  const answered = page.waitForResponse((r: Response) => /\/call-links\/[^/?]+\/email$/.test(r.url()));
  await page.getByRole('button', { name: 'Send me a code' }).click();
  const { devCode } = (await (await answered).json()).data;
  await page.getByTestId('call-code-step').locator('input').first().click();
  await page.keyboard.type(devCode, { delay: 40 });
  await page.getByLabel('Your name').fill('Guest Person', { timeout: 20_000 });
  const guest = await pool.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1)', [email]);
  made.users.push(...guest.rows.map((r) => r.id));
  await page.getByTestId('call-details-step').locator('button[type=submit]').click();
  await expect(page.getByTestId('call-waiting')).toBeVisible({ timeout: 20_000 });
  expect(await placesOf(email)).toBe(1);
  await shot(page, 'registered-guest');
});

test(`signed in: one press registers; opening the page does not (${where()})`, async () => {
  test.setTimeout(120_000);
  const { page, errors } = await openAs(browser, member, '');
  await page.goto(`${APP}/events`);
  await card(page).getByRole('link', { name: /^Open event page/ }).click({ timeout: 40_000 });
  await expect(joinButton(page)).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(joinButton(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500); // Long enough for a registration nobody asked for to land.
  expect(await placesOf(member.email), 'opening the page takes no place').toBe(0);

  await page.goto(`${APP}/events`);
  await card(page).getByRole('link', { name: /^Register/ }).click();
  await expect(page.getByTestId('call-waiting')).toBeVisible({ timeout: 20_000 });
  expect(await placesOf(member.email)).toBe(1);
  await shot(page, 'registered-member');
  expect(errors).toEqual([]);
});
