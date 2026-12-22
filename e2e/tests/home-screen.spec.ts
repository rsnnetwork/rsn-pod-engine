// REASON on the home screen (17 Dec 2026): the pop-up on phones. Runs on the local scratch stack (E2E_APP_URL on
// 127.0.0.1) and on production (no E2E_APP_URL). iPhone and iPad run on either engine (the steps are the same page);
// Android's own offer cannot be made by a test browser, so a stand-in event is dispatched and, on production, Chromium
// is asked whether it would really offer to install REASON. Throwaway members only, removed by exact id.
import { test, expect, devices, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { gotoRetry, cleanup, APP } from '../helpers/live-ui';
import { launchBrowser, engineLabel } from '../helpers/engine';

const LOCAL = /^http:\/\/127\.0\.0\.1:/.test(process.env.E2E_APP_URL ?? '');
const HOME = LOCAL ? process.env.E2E_APP_URL! : APP;
const SHOTS = process.env.E2E_SHOTS ?? 'test-results/home-screen';
const CHROMIUM = process.env.E2E_ENGINE !== 'webkit';
const TITLE = 'Keep REASON on your phone';

let browser: Browser;
let ana: TestUser, newcomer: TestUser;
const errors: string[] = [];
const phone = (name: string, width?: number, height?: number): BrowserContextOptions => {
  const { defaultBrowserType: _engine, ...d } = devices[name];
  return width ? { ...d, viewport: { width, height: height ?? 740 } } : d;
};
async function open(u: TestUser, options: BrowserContextOptions, path = '/', standalone = false): Promise<Page> {
  const ctx = await browser.newContext(options);
  await ctx.addInitScript((t: { a: string; r: string; standalone: boolean }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    if (t.standalone) Object.defineProperty(navigator, 'standalone', { value: true });
  }, { a: u.accessToken, r: u.refreshToken, standalone });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await gotoRetry(page, `${HOME}${path}`);
  return page;
}
const sheet = (page: Page) => page.getByRole('dialog', { name: TITLE });
const forYou = (page: Page) => expect(page.getByRole('heading', { name: 'People worth meeting' })).toBeVisible({ timeout: 40_000 });
async function staysShut(page: Page) {
  await forYou(page);
  await page.waitForTimeout(3_000);
  await expect(sheet(page)).toHaveCount(0);
}
/** Whole sheet inside the window, no sideways scroll, every button at least 44px. */
async function fits(page: Page, name: string) {
  const size = page.viewportSize()!;
  const box = (await sheet(page).boundingBox())!;
  expect(box.y, `${name}: top`).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height, `${name}: foot`).toBeLessThanOrEqual(size.height + 1);
  expect(box.x + box.width, `${name}: side`).toBeLessThanOrEqual(size.width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  for (const b of await sheet(page).getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await page.screenshot({ path: `${SHOTS}/${engineLabel().replace(/\W+/g, '-')}-${name}.png` });
}
const offerInstall = (page: Page, outcome: 'accepted' | 'dismissed') => page.evaluate((o) => {
  const e = new Event('beforeinstallprompt', { cancelable: true });
  Object.assign(e, { prompt: async () => { (window as unknown as { asked: number }).asked = 1; }, userChoice: Promise.resolve({ outcome: o }) });
  window.dispatchEvent(e);
}, outcome);

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);
test.beforeAll(async () => {
  browser = await launchBrowser();
  ana = await createTestUser('home-ana');
  newcomer = await createTestUser('home-new');
  await pool.query('UPDATE users SET tour_due_at = NOW(), tour_seen_at = NULL WHERE id = $1', [newcomer.id]);
});
test.afterAll(async () => {
  await browser?.close();
  const ids = [ana?.id, newcomer?.id].filter(Boolean);
  await cleanup(pool, { ids });
  const left = await pool.query('SELECT count(*)::int AS n FROM users WHERE id = ANY($1::uuid[])', [ids]);
  console.log('[home-screen] leftovers:', left.rows[0].n);
});

test('iPhone: the three steps; Not now is asked once more two weeks later, then never', async () => {
  const page = await open(ana, phone('iPhone 14'));
  await expect(sheet(page)).toBeVisible({ timeout: 40_000 });
  await expect(sheet(page).getByRole('listitem')).toHaveCount(3);
  await expect(sheet(page)).toContainText('Add to Home Screen');
  await expect(sheet(page)).toContainText('sign in again with the code we email you');
  await fits(page, 'iphone-390');
  await sheet(page).getByRole('button', { name: 'Not now' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await page.reload();
  await staysShut(page);
  const later = () => page.evaluate(() => {
    const a = JSON.parse(localStorage.getItem('rsn:home-screen')!);
    localStorage.setItem('rsn:home-screen', JSON.stringify({ ...a, at: a.at - 15 * 86_400_000 }));
  });
  await later();
  await page.reload();
  await expect(sheet(page)).toBeVisible({ timeout: 40_000 });
  await sheet(page).getByRole('button', { name: 'Close' }).click();
  await later();
  await page.reload();
  await staysShut(page);
  await page.context().close();
});

test('iPhone: I\'ve added it is never asked again, and the bell, the notifications page and Settings keep the steps', async () => {
  const page = await open(ana, phone('iPhone 14'));
  await expect(sheet(page)).toContainText('You can find this again in your notifications.', { timeout: 40_000 });
  await sheet(page).getByRole('button', { name: "I've added it" }).click();
  await page.reload();
  await staysShut(page);
  const notice = page.getByTestId('home-screen-notice');
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(notice).toBeVisible();
  for (const b of await notice.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${engineLabel().replace(/\W+/g, '-')}-bell.png` });
  await notice.getByRole('button', { name: /Add REASON/ }).click();
  await expect(sheet(page).getByRole('listitem')).toHaveCount(3);
  await fits(page, 'from-bell');
  await expect(notice).toHaveCount(0); // the bell's panel closed, so nothing lies over the sheet
  await sheet(page).getByRole('button', { name: 'Not now' }).click();
  await gotoRetry(page, `${HOME}/notifications`);
  await notice.getByRole('button', { name: /Add REASON/ }).click({ timeout: 40_000 });
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: "I've added it" }).click();
  await notice.getByRole('button', { name: 'Remove the home screen steps' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('notifications-empty')).toBeVisible({ timeout: 40_000 });
  await expect(notice).toHaveCount(0);
  await gotoRetry(page, `${HOME}/settings`);
  const button = page.getByRole('button', { name: 'Add to home screen' });
  await button.scrollIntoViewIfNeeded();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await page.screenshot({ path: `${SHOTS}/${engineLabel().replace(/\W+/g, '-')}-settings.png` });
  await button.click();
  await expect(sheet(page).getByRole('listitem')).toHaveCount(3);
  await page.context().close();
});

test('it fits a small phone, a large one, a phone on its side and an iPad', async () => {
  for (const [name, options] of [
    ['phone-360', phone('iPhone SE', 360, 640)], ['phone-414', phone('iPhone 14 Plus', 414, 896)],
    ['phone-side', phone('iPhone 14 landscape')], ['ipad-768', phone('iPad Mini')],
  ] as const) {
    const page = await open(ana, options);
    await expect(sheet(page), name).toBeVisible({ timeout: 40_000 });
    await fits(page, name);
    await page.context().close();
  }
});

test('Android: shut until the browser offers, then one tap adds it and it is never asked again', async () => {
  const page = await open(ana, phone('Pixel 7'));
  await staysShut(page);
  await offerInstall(page, 'accepted');
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole('listitem')).toHaveCount(0);
  await fits(page, 'android-412');
  await sheet(page).getByRole('button', { name: 'Add to home screen' }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
  await page.reload();
  await forYou(page);
  await offerInstall(page, 'accepted');
  await page.waitForTimeout(1_000);
  await expect(sheet(page)).toHaveCount(0);
  await page.context().close();
});

test('never on a computer, from the home screen itself, on another page, or on the visit with the tour', async () => {
  const computer = await open(ana, { viewport: { width: 1280, height: 800 } });
  await staysShut(computer);
  await offerInstall(computer, 'accepted');
  await computer.waitForTimeout(800);
  await expect(sheet(computer)).toHaveCount(0);
  await gotoRetry(computer, `${HOME}/settings`);
  await expect(computer.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 40_000 });
  await expect(computer.getByTestId('home-screen-elsewhere')).toBeVisible(); // it says to do it on the phone (22 Dec)
  await expect(computer.getByRole('button', { name: 'Add to home screen' })).toHaveCount(0);
  await computer.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(computer.getByTestId('bell-see-all')).toBeVisible();
  await expect(computer.getByTestId('home-screen-notice')).toHaveCount(0);
  await computer.context().close();

  const installed = await open(ana, phone('iPhone 14'), '/', true);
  await staysShut(installed);
  await installed.context().close();

  const elsewhere = await open(ana, phone('iPhone 14'), '/messages');
  await elsewhere.waitForTimeout(4_000);
  await expect(sheet(elsewhere)).toHaveCount(0);
  await elsewhere.context().close();

  const touring = await open(newcomer, phone('iPhone 14'));
  const skip = touring.getByRole('button', { name: /skip/i }).first();
  await expect(skip).toBeVisible({ timeout: 40_000 });
  await expect(sheet(touring)).toHaveCount(0);
  await skip.click();
  await staysShut(touring);
  await touring.reload();
  await expect(sheet(touring)).toBeVisible({ timeout: 40_000 });
  await touring.context().close();
});

test('production: Chromium itself finds nothing that stops REASON being installed', async () => {
  test.skip(LOCAL || !CHROMIUM, 'needs https and Chromium');
  const page = await open(ana, phone('Pixel 7'));
  await forYou(page);
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // A test browser's contexts are private windows, the one thing it may object to.
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]);
  await page.context().close();
});

test('no page broke on the way', () => { expect(errors).toEqual([]); });
