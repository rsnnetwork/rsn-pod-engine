// e2e/tests/profile-line.spec.ts
// Shradha, 29 Dec 2026: a member "couldn't edit their profile's tagline". The line under the name is on Edit profile:
// it opens with what shows now, a save changes it for every reader without touching their sign-up answers, an emptied
// one goes back to the answer. The saved links are in their boxes when the form is opened again.
// Throwaway members only, deleted by id at the end. One engine at a time, through the quiet-browsers wrapper.
import { test, expect, Browser, BrowserContext, Page } from '@playwright/test';
import { createTestUser, TestUser, pool } from '../helpers/auth';
import { gotoRetry, cleanup, APP, SERVER } from '../helpers/live-ui';
import { launchBrowser, engineLabel } from '../helpers/engine';
import { expectReachable } from '../helpers/viewport-fit';
import { shareAssets } from '../helpers/share-assets';

const ENGINE = engineLabel();
const SLOW = 75_000;
const run = Date.now().toString(36);
const NAME = `Lea Liner ${run}`;
const ANSWER = 'I dont find labels helpful. I am and do many things. However my business is helping people solve expensive problems';
const MINE = `Helping people solve expensive problems ${run}`;
const SITE = 'https://lea-liner.example/about';

let browser: Browser;
let owner: TestUser;
let viewer: TestUser;
const ids: string[] = [];

async function signedIn(u: TestUser, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport });
  await shareAssets(ctx);
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: u.accessToken, r: u.refreshToken });
  return { ctx, page: await ctx.newPage() };
}
const row = async () => (await pool.query(
  'SELECT profile_line, professional_role, self_kinds, self_other, job_title, website_url FROM users WHERE id = $1', [owner.id])).rows[0];
const box = (page: Page) => page.getByLabel('Line under your name', { exact: true });
const shot = (page: Page, name: string) => (process.env.E2E_SHOTS_DIR
  ? page.screenshot({ path: `${process.env.E2E_SHOTS_DIR}/profile-line-${name}-${ENGINE.replace(/\W+/g, '-')}.png` }) : undefined);
const save = async (page: Page) => {
  await page.getByRole('button', { name: /save/i }).first().click();
};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  browser = await launchBrowser();
  owner = await createTestUser(`line-owner-${run}`);
  viewer = await createTestUser(`line-viewer-${run}`);
  ids.push(owner.id, viewer.id);
  await pool.query(
    `UPDATE users SET display_name = $2, first_name = 'Lea', job_title = 'Problem Solver', location = 'London, United Kingdom',
            professional_role = ARRAY[$3]::text[], self_kinds = ARRAY['self_other']::text[], self_other = $3,
            website_url = $4, onboarding_version = 2, onboarding_completed = true, onboarding_status = 'completed'
      WHERE id = $1`, [owner.id, NAME, ANSWER, SITE]);
  await pool.query(`UPDATE users SET display_name = $2, first_name = 'Vic', onboarding_version = 2 WHERE id = $1`, [viewer.id, `Vic ${run}`]);
});
test.afterAll(async () => {
  await browser?.close();
  await cleanup(pool, { ids });
});

test(`a member changes the line under their name, and an open profile page of theirs follows (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  const me = await signedIn(owner, { width: 390, height: 844 });
  const other = await me.ctx.newPage();
  await gotoRetry(other, `${APP}/profile`);
  await expect(other.getByText(ANSWER).first()).toBeVisible({ timeout: SLOW });

  await gotoRetry(me.page, `${APP}/profile/edit`);
  await expect(box(me.page)).toHaveValue(ANSWER, { timeout: SLOW });
  // The links saved before are in their boxes.
  await expect(me.page.getByLabel('Website', { exact: true })).toHaveValue(SITE);

  // Another field saved: the line still follows the answer.
  await me.page.getByLabel('Company', { exact: true }).fill('Liner Ltd');
  await save(me.page);
  await expect(me.page.getByText('Profile updated!').first()).toBeVisible({ timeout: 30_000 });
  expect(await row()).toMatchObject({ profile_line: null, website_url: SITE });

  // Too long: said under the box, nothing saved.
  await box(me.page).fill('a'.repeat(161));
  await save(me.page);
  await expect(me.page.getByText('Keep it to 160 characters or fewer. It is 161 now.')).toBeVisible();
  expect((await row()).profile_line).toBeNull();

  await box(me.page).fill(`  ${MINE}\n`);
  await shot(me.page, 'form-390');
  await save(me.page);
  await expect.poll(async () => (await row()).profile_line, { timeout: 30_000 }).toBe(MINE);
  // Their answers, which matching reads, are as they were.
  expect(await row()).toMatchObject({ professional_role: [ANSWER], self_kinds: ['self_other'], self_other: ANSWER, job_title: 'Problem Solver' });
  // The other open page follows without a refresh, and the old words are nowhere on it.
  await expect(other.getByText(MINE).first()).toBeVisible({ timeout: 30_000 });
  await expect(other.getByText(ANSWER)).toHaveCount(0);
  await me.ctx.close();
});

const SIZES = [{ width: 360, height: 780 }, { width: 414, height: 896 }, { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1280, height: 900 }];
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test(`another member reads the new line, and the form fits, at every width (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  await Promise.all(SIZES.map(async (size) => {
    const them = await signedIn(viewer, size);
    await gotoRetry(them.page, `${APP}/people/${owner.id}`);
    await expect(them.page.getByText(MINE).first()).toBeVisible({ timeout: SLOW });
    await expect(them.page.getByText(ANSWER)).toHaveCount(0);
    expect(await wide(them.page), `profile at ${size.width}`).toBeLessThanOrEqual(0);
    await shot(them.page, `person-${size.width}`);
    await them.ctx.close();

    const me = await signedIn(owner, size);
    await gotoRetry(me.page, `${APP}/profile/edit`);
    await expect(box(me.page)).toHaveValue(MINE, { timeout: SLOW });
    await box(me.page).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const b = await expectReachable(me.page, box(me.page), `the line box at ${size.width}`);
    expect(b.height).toBeGreaterThanOrEqual(44);
    expect(await wide(me.page), `form at ${size.width}`).toBeLessThanOrEqual(0);
    await shot(me.page, `form-${size.width}`);
    await me.ctx.close();
  }));
});

test(`Everyone shows and finds the line; emptied, the profile goes back to the answer (${ENGINE})`, async () => {
  test.setTimeout(180_000);
  const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.accessToken}` });
  const them = await signedIn(viewer, { width: 1280, height: 900 });
  await them.page.goto('about:blank');
  const found = await them.ctx.request.get(`${SERVER}/api/people/everyone?q=${encodeURIComponent(MINE)}`, { headers: auth(viewer) });
  expect(found.status()).toBe(200);
  expect((await found.json()).data.people.map((p: { id: string; profileLine: string }) => [p.id, p.profileLine])).toEqual([[owner.id, MINE]]);

  const put = (data: unknown) => them.ctx.request.put(`${SERVER}/api/users/me`, { headers: auth(owner), data });
  expect((await put({ profileLine: 'a'.repeat(161) })).status()).toBe(400);
  expect((await put({ profileLine: 5 })).status()).toBe(400);
  expect((await put({ profileLine: 'a\u0000b' })).status()).toBe(400);
  expect((await row()).profile_line).toBe(MINE);
  await them.ctx.close();

  const me = await signedIn(owner, { width: 1280, height: 900 });
  await gotoRetry(me.page, `${APP}/profile/edit`);
  await expect(box(me.page)).toHaveValue(MINE, { timeout: SLOW });
  await box(me.page).fill('');
  await save(me.page);
  await expect.poll(async () => (await row()).profile_line, { timeout: 30_000 }).toBeNull();
  await expect(box(me.page)).toHaveValue(ANSWER, { timeout: 30_000 });
  await me.ctx.close();
});
