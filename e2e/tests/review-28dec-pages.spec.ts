// Shradha's review of 28 Dec 2026, the pages: people found by city, who closed an account, what People and Users are for,
// and the front page with only the logo. Local or live; throwaway people only, removed by exact id.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { APP, RUN, cleanupRun, launch, openSignedOut, pool, shot, throwaway, type TestUser } from '../helpers/sweep';
import { contextOptions } from '../helpers/engine';

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const WIDTHS = [360, 390, 768, 1024, 1280];
const TOWN = `Zq${RUN}ton`;
let browser: Browser;
let me: TestUser; let admin: TestUser; let left: TestUser;

async function open(u: TestUser | null, path: string, width: number): Promise<Page> {
  if (!u) { const p = await openSignedOut(browser); await p.setViewportSize({ width, height: 800 }); await p.goto(`${APP}${path}`); return p; }
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: 860 } });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a); localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    localStorage.setItem('rsn:home-screen', JSON.stringify({ done: true }));
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await page.goto(`${APP}${path}`);
  return page;
}
const fits = async (page: Page, what: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what}: no sideways scroll`).toBeLessThanOrEqual(0);
const inside = async (page: Page, l: ReturnType<Page['locator']>, what: string) => {
  const b = (await l.boundingBox())!;
  expect(b.height, `${what} is 44px tall`).toBeGreaterThanOrEqual(43.5);
  expect(b.x, what).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, `${what} is on the screen`).toBeLessThanOrEqual(page.viewportSize()!.width);
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  browser = await launch();
  [me, , admin, left] = await Promise.all([
    throwaway('me', { first: 'Mia' }), throwaway('there', { first: 'Theo', set: { location: `${TOWN}, UK` } }),
    throwaway('admin', { first: 'Ada', role: 'admin' }), throwaway('left', { first: 'Lee' }),
  ]);
  await pool.query(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [left.id]);
  await pool.query(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id) VALUES ($1, 'user.closed_self', 'user', $1)`, [left.id]);
});
test.afterAll(async () => {
  if (left) await pool.query(`DELETE FROM audit_log WHERE entity_id = $1 AND actor_id = $1`, [left.id]);
  await cleanupRun();
  await browser?.close();
});

test('Everyone finds people by city, and an empty city list leads there', async () => {
  const page = await open(me, '/people/everyone', 360);
  await page.getByLabel('Search everyone').fill(`${TOWN} UK`.toLowerCase());
  await expect(page.locator('article')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId('person-place')).toHaveText(`${TOWN}, UK`);
  await fits(page, 'Everyone at 360');
  await shot(page, 'everyone-city-360');
  await page.goto(`${APP}/people/city`);
  await page.getByLabel('Your city and country').fill(`${TOWN}, UK`);
  await page.getByRole('button', { name: 'List me in my city' }).click();
  const onward = page.getByRole('link', { name: `Search profiles for ${TOWN}` });
  await expect(onward).toBeVisible({ timeout: 20_000 });
  await inside(page, onward, 'the way to Everyone');
  await shot(page, 'city-empty-360');
  await onward.click();
  await expect(page.getByLabel('Search everyone')).toHaveValue(TOWN);
  await expect(page.locator('article')).toHaveCount(1, { timeout: 20_000 });
  await page.context().close();
});

test('Users says who closed an account, and Users and People say what each is for', async () => {
  for (const width of [360, 1280]) {
    const page = await open(admin, '/admin/users', width);
    await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Accounts: roles, and removing or restoring someone.')).toBeVisible();
    await page.getByRole('button', { name: /^Removed/ }).or(page.getByRole('tab', { name: /^Removed/ })).first().click();
    await page.getByPlaceholder('Search by name or email...').fill(left.email);
    await expect(page.getByTestId(`admin-user-changed-${left.id}`)).toHaveText(/^Closed by the member on \d+ \w+ \d{4}$/, { timeout: 20_000 });
    await fits(page, `Users at ${width}`); await shot(page, `users-${width}`);
    await page.getByText('Accounts: roles,').getByRole('link', { name: 'People' }).click();
    await expect(page.getByText(/Profiles: correct a member’s details/)).toBeVisible({ timeout: 20_000 });
    await fits(page, `People at ${width}`); await shot(page, `people-${width}`);
    await page.context().close();
  }
});

test('the front page has only the logo at the top, and keeps the words into sign-in', async () => {
  for (const width of WIDTHS) {
    const page = await open(null, '/', width);
    const box = page.getByRole('textbox', { name: 'Who would you like to meet?' });
    await expect(box).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('header a, header button').filter({ visible: true })).toHaveCount(1);
    await inside(page, page.locator('footer').getByRole('button', { name: 'Sign in' }), `Sign in at ${width}`);
    await fits(page, `front page at ${width}`);
    await shot(page, `front-${width}`);
    await box.fill('A founder in Lisbon');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByTestId('access-reason')).toHaveText('A founder in Lisbon');
    await page.context().close();
  }
});

test('words typed on rsn.network arrive in the sign-in sheet, or as the offer on For You for someone signed in', async () => {
  const words = 'A C++ founder & investor in Zürich, 50% remote';
  const hash = `/#meet=${encodeURIComponent(words)}`;
  const out = await open(null, hash, 390);
  await expect(out.getByTestId('access-reason')).toHaveText(words, { timeout: 40_000 });
  expect(out.url(), 'the words are not in the address').toBe(`${APP}/`);
  await shot(out, 'handed-over-390');
  await out.keyboard.press('Escape');
  await expect(out.getByRole('textbox', { name: 'Who would you like to meet?' })).toHaveValue(words);
  await out.context().close();
  const page = await open(me, hash, 390);
  await expect(page.getByTestId('reason-draft')).toContainText(words, { timeout: 40_000 });
  expect(page.url()).toBe(`${APP}/`);
  await page.reload();
  await expect(page.getByTestId('reason-draft')).toHaveCount(1, { timeout: 40_000 });
  await page.context().close();
});
