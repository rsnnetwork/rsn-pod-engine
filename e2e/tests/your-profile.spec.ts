// e2e/tests/your-profile.spec.ts
//
// "Your profile, the way others see it, with edit and a banner you can change" (21 Oct 2026). Stefan: "when I look
// at my profile, I should see my profile, how other people see it - and then edit, where applicable"; the 19 Oct
// feedback: "Users should be able to change their banner from their profile".
//
//   The banner        a member changes it on /profile with the pencil (the picture editor, 30 Oct review T3a: placed
//                     in the middle and cut on the server at its own size, never enlarged), sees it there, and another member sees the same banner on their Human Profile;
//                     removed (it asks first), both go back to the default gradient. A second tab of the member's
//                     own profile follows the change with no refresh.
//   Your profile      the hero is the card other members get (GET /people/me/card), what only you see is apart,
//                     and every link goes where the brief says: Edit profile, Edit answers, Add your company, and
//                     "connect LinkedIn" to the LinkedIn field of the form, which has a way back. The Google photo
//                     outcome is read on the form, at /profile/edit.
//   More              the Human Profile's header offers Block and Report this member (the old profile's dialogs);
//                     the move bar steps aside while the report dialog is open; a block asks first, then leaves.
//   Unblock           the profile is closed to the one who blocked: its notice says "You blocked this member." and
//                     offers Unblock, which asks first and brings the profile back. The member who was blocked sees
//                     only "This profile is not available.", with no word of a block.
//   Every size        360 to 1440: nothing scrolls sideways, the name is never cut mid-word, and the banner's
//                     controls, the edit links and More can be pressed.
//
// Throwaway members only, deleted by id at the end. Run one engine at a time (one spec per process):
//   locally          bash /c/dev/_m1-local/oct21/run-local-spec.sh <worktree> <ui-port> <api-port> tests/your-profile.spec.ts
//   on the preview   E2E_APP_URL=https://<preview> E2E_VERCEL_SHARE=<token> E2E_JWT_SECRET=<key> npx playwright test tests/your-profile.spec.ts
//   E2E_ENGINE=webkit for Safari's engine; E2E_HEADED=0 runs it headless.

import { test, expect, Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { createTestUser, TestUser, pool } from '../helpers/auth';
import { gotoRetry, cleanup, APP, SERVER } from '../helpers/live-ui';
import { primePreview } from '../helpers/preview-bypass';
import { launchBrowser, engineLabel } from '../helpers/engine';
import { expectReachable } from '../helpers/viewport-fit';
import { confirmInPage } from '../helpers/confirm-dialog';

const ENGINE = engineLabel();
// A preview's API can take up to a minute to wake.
const SLOW = 75_000;
const run = Date.now().toString(36);
const OWNER = {
  name: `Ada Bannerlove ${run}`, company: 'Northwind Labs', title: 'Founder', industry: 'Fintech', location: 'Berlin, DE',
  bio: 'Building calm money tools for small teams.', offer: `Intros to retail buyers ${run}`,
  // What only the member may see. It must never reach another member's page. want and intent are the texts the matcher
  // keeps; meetWords and findWords are the member's own words in their answers.
  want: `private-want-${run}`, intent: `private-intent-${run}`, tz: 'Europe/Berlin',
  meetWords: `private-meet-${run}`, findWords: `private-find-${run}`,
};
// "Only you see this" reads the answers by their short labels, as screen 7 does (final review, 21 Oct 2026).
// Q1's own words are a line of their own, before what was ticked (27 Nov 2026).
const OWNER_ANSWERS = [`“${OWNER.meetWords}”`, 'Investors', 'Raising funding', `“${OWNER.findWords}”`];
const VIEWER_NAME = `Vic Viewer ${run}`;
const REPORTED_NAME = `Rex Reported ${run}`;

let browser: Browser;
let owner: TestUser;
let viewer: TestUser;
let reported: TestUser;
const ids: string[] = [];

async function signedIn(u: TestUser, viewport = { width: 1280, height: 900 }): Promise<{ ctx: BrowserContext; page: Page; errors: string[] }> {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: u.accessToken, r: u.refreshToken });
  await primePreview(ctx);
  const page = await ctx.newPage();
  const errors: string[] = [];
  const cancelled = new Set<string>();
  cancelledFor.set(errors, cancelled);
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  // Remembered, not judged here: the error line can come before or after the failure it is about.
  page.on('requestfailed', (r) => { if (/cancel|abort/i.test(r.failure()?.errorText ?? '')) cancelled.add(withoutScheme(r.url())); });
  return { ctx, page, errors };
}

// The requests each page itself cancelled (by leaving the page, or by asking again), keyed by that page's error list.
const cancelledFor = new WeakMap<string[], Set<string>>();
const withoutScheme = (url: string) => url.replace(/^(?:https?:)?\/+/, '');

/**
 * WebKit (on Windows, as a page error) says "<address> due to access control checks." for a request it dropped, for
 * one the page cancelled and for one still on its way when the test opened another page, as reason-m1.spec.ts notes;
 * for the last it reports no failed request at all. A request to the app's own address (its /api goes through the same
 * host) is never subject to an access control check, so there the line can only be that. Anywhere else (the API's own
 * host, a picture) it is a real failure unless the request was seen cancelled.
 */
const APP_HOST = withoutScheme(APP).replace(/\/.*$/, '');
function isCancelledNoise(line: string, cancelled: ReadonlySet<string>): boolean {
  const address = line.match(/(\S+) due to access control checks\.?$/)?.[1];
  if (!address) return false;
  const bare = withoutScheme(address);
  return bare.startsWith(`${APP_HOST}/`) || cancelled.has(bare);
}

/** Console errors a test did not make on purpose (a 404 is the answer for a blocked profile or a missing banner). */
const unexpected = (errors: string[]) =>
  errors.filter((e) => !/404|Not Found|Failed to load resource|Download the React DevTools|WebSocket|socket/i.test(e)
    && !isCancelledNoise(e, cancelledFor.get(errors) ?? new Set()));

/** A JPEG made in the page: red top, green middle 3:1 band, blue bottom, so the banner's crop can be read back. */
async function stripedPicture(page: Page, width: number, height: number): Promise<Buffer> {
  const base64 = await page.evaluate(async ({ w, h }) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d')!;
    const band = w / 3;
    x.fillStyle = '#d1242f'; x.fillRect(0, 0, w, h);
    x.fillStyle = '#1a7f37'; x.fillRect(0, (h - band) / 2, w, band);
    x.fillStyle = '#0969da'; x.fillRect(0, (h + band) / 2, w, h);
    const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = '';
    for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }, { w: width, h: height });
  return Buffer.from(base64, 'base64');
}

const bannerOf = (page: Page) => page.getByTestId('profile-banner');
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
/** With no banner there is no strip, only "Add banner" (10 Nov 2026); with one, its pencil. Either opens the editor; saved, it closes. */
async function chooseBanner(page: Page, picture: Buffer) {
  const add = page.getByRole('button', { name: 'Add banner' });
  if (await add.count()) await add.click();
  else await bannerOf(page).getByRole('button', { name: 'Change banner' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit your banner' });
  await editor.locator('input[type="file"]').setInputFiles({ name: 'banner.jpg', mimeType: 'image/jpeg', buffer: picture });
  await expect(editor.getByRole('slider', { name: 'Zoom' })).toBeVisible({ timeout: 30_000 });
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
}
const loadedWidth = (img: Locator) => img.evaluate((i: HTMLImageElement) => (i.complete ? i.naturalWidth : 0));

/** The words of a heading that the browser broke across two lines: a name cut mid-word. */
function brokenWords(heading: Locator): Promise<string[]> {
  return heading.evaluate((h) => {
    const node = h.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return ['(the heading is not plain text)'];
    const out: string[] = [];
    let at = 0;
    for (const word of (node.textContent ?? '').split(' ')) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      if (new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top))).size > 1) out.push(word);
      at += word.length + 1;
    }
    return out;
  });
}

/**
 * Measured once the layout has settled: just after a page opens, WebKit on Windows can briefly lay it out at another
 * width (the sidebar's logo measured 488px across a 360px window, and 0px over a moment later). An overflow that stays
 * still fails.
 */
async function noSidewaysScroll(page: Page, label: string) {
  const measure = () => page.evaluate(() => {
    const main = document.querySelector('main');
    return { doc: document.documentElement.scrollWidth - window.innerWidth, main: main ? main.scrollWidth - main.clientWidth : 0 };
  });
  await expect.poll(async () => (await measure()).doc, { message: `${label}: the page is wider than the window`, timeout: 5_000 }).toBeLessThanOrEqual(0);
  await expect.poll(async () => (await measure()).main, { message: `${label}: the page area scrolls sideways`, timeout: 5_000 }).toBeLessThanOrEqual(1);
}

test.beforeAll(async () => {
  browser = await launchBrowser();
  owner = await createTestUser(`yourprofile-owner-${run}`);
  viewer = await createTestUser(`yourprofile-viewer-${run}`);
  reported = await createTestUser(`yourprofile-reported-${run}`);
  ids.push(owner.id, viewer.id, reported.id);
  await pool.query(
    `UPDATE users SET display_name = $2, first_name = 'Ada', company = $3, job_title = $4, industry = $5, location = $6, bio = $7,
            what_i_can_help_with = $8, who_i_want_to_meet = $9, my_intent = $10, timezone = $11, linkedin_url = NULL,
            professional_role = ARRAY['Founder']::text[],
            onboarding_version = 2, looking_to_meet = ARRAY['meet_investors', 'meet_other']::text[], meet_other = $12,
            hoping_to_find = ARRAY['find_funding']::text[], find_specific = $13,
            can_offer = ARRAY['offer_advice_mentoring']::text[], self_kinds = ARRAY['self_founder_owner']::text[]
      WHERE id = $1`,
    [owner.id, OWNER.name, OWNER.company, OWNER.title, OWNER.industry, OWNER.location, OWNER.bio, OWNER.offer, OWNER.want, OWNER.intent, OWNER.tz,
      OWNER.meetWords, OWNER.findWords],
  );
  await pool.query(`UPDATE users SET display_name = $2, first_name = 'Vic' WHERE id = $1`, [viewer.id, VIEWER_NAME]);
  await pool.query(`UPDATE users SET display_name = $2, first_name = 'Rex' WHERE id = $1`, [reported.id, REPORTED_NAME]);
});

test.afterAll(async () => {
  await browser?.close();
  // Blocks and reports cascade with the members, so deleting the two members by id leaves nothing behind.
  await cleanup(pool, { ids });
});

test(`the banner: changed on your profile, seen there and on your Human Profile by another member, then removed (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  const me = await signedIn(owner, { width: 1280, height: 900 });
  await gotoRetry(me.page, `${APP}/profile`);
  await expect(me.page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: SLOW });
  // No banner yet: no empty strip, only the slim way to add one.
  await expect(bannerOf(me.page)).toHaveCount(0);
  await expect(me.page.getByRole('button', { name: 'Add banner' })).toBeVisible();

  // The pencil: a tall picture, placed as it opens (its middle), is cut to its middle 3:1 band at its own 1200x400.
  await chooseBanner(me.page, await stripedPicture(me.page, 1200, 1600));
  await expect(me.page.getByText('Your banner is updated.')).toBeVisible({ timeout: 30_000 });
  const mine = bannerOf(me.page).locator('img');
  await expect.poll(() => loadedWidth(mine), { timeout: 20_000 }).toBe(1200);
  expect(await mine.evaluate((i: HTMLImageElement) => i.naturalHeight)).toBe(400);
  const src = await mine.getAttribute('src');
  expect(src).toMatch(new RegExp(`/api/users/${owner.id}/banner\\?v=\\d{13}$`));
  // Read the stored picture back (fetched, so the canvas can be read) and check it is all the green middle band.
  const corners = await me.page.evaluate(async (url) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    const c = document.createElement('canvas');
    c.width = bitmap.width; c.height = bitmap.height;
    const x = c.getContext('2d')!;
    x.drawImage(bitmap, 0, 0);
    return [[30, 30], [600, 200], [1170, 370]].map(([px, py]) => Array.from(x.getImageData(px, py, 1, 1).data.slice(0, 3)));
  }, src!);
  for (const [r, g, b] of corners) expect({ r, g, b, middleBand: g > 100 && r < 70 && b < 90 }).toMatchObject({ middleBand: true });

  // Another member sees the same banner across the top of the Human Profile, above the hero, and nothing private.
  const them = await signedIn(viewer, { width: 390, height: 844 });
  await gotoRetry(them.page, `${APP}/people/${owner.id}`);
  const name = them.page.getByRole('heading', { level: 1, name: OWNER.name });
  await expect(name).toBeVisible({ timeout: SLOW });
  const theirs = bannerOf(them.page).locator('img');
  await expect(theirs).toHaveAttribute('src', src!);
  await expect.poll(() => loadedWidth(theirs), { timeout: 20_000 }).toBe(1200);
  const banner = (await bannerOf(them.page).boundingBox())!;
  expect(banner.y + banner.height).toBeLessThanOrEqual((await name.boundingBox())!.y);
  expect(await them.page.content()).not.toContain(`private-`);

  // Removed, after a confirmation: the default gradient on both pages.
  await bannerOf(me.page).getByRole('button', { name: 'Remove' }).click();
  const sheet = me.page.getByRole('dialog', { name: 'Remove your banner?' });
  await expect(sheet.getByText('Your profile goes back to the default banner.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Remove' }).click();
  await expect(me.page.getByText('Your banner is removed.')).toBeVisible({ timeout: 30_000 });
  await expect(bannerOf(me.page).locator('img')).toHaveCount(0);
  await them.page.reload();
  await expect(name).toBeVisible({ timeout: SLOW });
  await expect(bannerOf(them.page).locator('img')).toHaveCount(0);
  expect(unexpected(me.errors)).toEqual([]);
  expect(unexpected(them.errors)).toEqual([]);
  await me.ctx.close();
  await them.ctx.close();
});

test(`a second tab of your profile follows a new banner with no refresh (${ENGINE})`, async () => {
  test.setTimeout(180_000);
  const one = await signedIn(owner);
  const two = await one.ctx.newPage();
  await gotoRetry(one.page, `${APP}/profile`);
  await gotoRetry(two, `${APP}/profile`);
  for (const p of [one.page, two]) await expect(p.getByRole('heading', { name: 'Only you see this' })).toBeVisible({ timeout: SLOW });
  // Let the second tab's live connection come up first.
  await two.waitForTimeout(3000);
  await chooseBanner(one.page, await stripedPicture(one.page, 1500, 500));
  await expect(one.page.getByText('Your banner is updated.')).toBeVisible({ timeout: 30_000 });
  await expect(bannerOf(two).locator('img')).toHaveCount(1, { timeout: 20_000 });
  await expect(bannerOf(two).getByRole('button', { name: 'Remove' })).toBeVisible();
  await one.ctx.close();
  await pool.query(`UPDATE users SET banner_blob = NULL, banner_mime = NULL, banner_updated_at = NULL,
    banner_source_blob = NULL, banner_source_mime = NULL, banner_crop = NULL WHERE id = $1`, [owner.id]);
});

test(`your profile is the way others see it, with what only you see apart, and every link goes where it should (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await signedIn(owner, { width: 1440, height: 900 });
  await gotoRetry(page, `${APP}/profile`);
  await expect(page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: SLOW });
  await expect(page.getByText('Your profile, as others see it')).toBeVisible();
  await expect(page.getByText(`${OWNER.title} · ${OWNER.company}`)).toBeVisible();
  for (const tag of [OWNER.industry, OWNER.location, 'Founder']) await expect(page.getByText(tag, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(OWNER.bio)).toBeVisible();
  await expect(page.getByText(OWNER.offer)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Only you see this' })).toBeVisible();
  // Their own answers, by the short labels screen 7 shows, with their words in quotes: never the matcher's wording
  // for them (final review, 21 Oct 2026).
  const onlyYou = page.locator('section', { has: page.getByRole('heading', { name: 'Only you see this' }) });
  for (const line of [...OWNER_ANSWERS, OWNER.tz]) await expect(onlyYou.getByText(line, { exact: true })).toBeVisible();
  for (const text of [OWNER.want, OWNER.intent]) await expect(page.getByText(text)).toHaveCount(0);

  // Edit answers opens every answer, on screen 7, and Cancel comes back here.
  const editAnswers = page.getByRole('link', { name: 'Edit answers' });
  await expect(editAnswers).toHaveAttribute('href', '/onboarding?edit=profile');
  await editAnswers.click();
  await expect(page.getByRole('heading', { name: "Here's how others will see you" })).toBeVisible({ timeout: SLOW });
  await expect(page.getByRole('button', { name: 'Edit: Who would you like to meet, and why?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole('heading', { name: 'Only you see this' })).toBeVisible({ timeout: SLOW });

  await expect(page.getByRole('link', { name: 'Add your company' })).toHaveAttribute('href', '/entities?create=1');
  await page.getByRole('link', { name: 'Edit profile' }).click();
  await expect(page).toHaveURL(/\/profile\/edit$/);
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible({ timeout: SLOW });
  // Profile is still the current entry on the form under it.
  await expect(page.getByRole('complementary').getByRole('link', { name: 'Profile', exact: true })).toHaveAttribute('aria-current', 'page');
  // What they can help with, who they want to meet and their intent come from their answers: shown, not edited, with
  // the way to the answers.
  const fromAnswers = page.getByRole('region', { name: 'From your answers' });
  // Their own answers, as Your profile shows them, never the matcher's wording kept in those fields (fix round 1, M-2).
  for (const line of ['Advice and mentoring', ...OWNER_ANSWERS]) await expect(fromAnswers.getByText(line, { exact: true })).toBeVisible({ timeout: SLOW });
  for (const text of [OWNER.offer, OWNER.want, OWNER.intent]) await expect(fromAnswers.getByText(text)).toHaveCount(0);
  await expect(fromAnswers.getByRole('textbox')).toHaveCount(0);
  await expect(fromAnswers.getByRole('link', { name: 'Edit answers' })).toHaveAttribute('href', '/onboarding?edit=profile');
  // Settled and rounded: WebKit can report a 44px box as 43.99997px while the card's entrance animation runs.
  await expect.poll(async () => Math.round((await fromAnswers.getByRole('link', { name: 'Edit answers' }).boundingBox())!.height)).toBeGreaterThanOrEqual(44);
  await page.getByRole('link', { name: 'Back to your profile' }).click();
  await expect(page).toHaveURL(/\/profile$/);

  // "connect LinkedIn" opens the form at the LinkedIn field, with the cursor in it; once there is one, the card goes.
  await page.getByRole('link', { name: 'Add LinkedIn' }).click();
  await expect(page).toHaveURL(/\/profile\/edit#linkedin$/);
  const linkedin = page.locator('#linkedin');
  await expect(linkedin).toBeFocused({ timeout: 15_000 });
  await expectReachable(page, linkedin, 'the LinkedIn field');
  // Settled before typing, as a person would be: the form fills itself again whenever the session is read.
  await page.waitForLoadState('networkidle');
  // Something that is not a profile link is said under the field, the cursor goes back to it, and nothing is sent.
  let saves = 0;
  page.on('request', (r) => { if (r.method() === 'PUT' && /\/api\/users\/me$/.test(new URL(r.url()).pathname)) saves += 1; });
  const help = page.getByRole('alert').filter({ hasText: 'Enter your LinkedIn profile link, for example linkedin.com/in/your-name' });
  await linkedin.fill('facebook.com/ada');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(help).toBeVisible();
  await expect(linkedin).toHaveAttribute('aria-invalid', 'true');
  await expect(linkedin).toBeFocused();
  expect(saves).toBe(0);
  // Half an address, with the phone app's share query on it, is saved as the one clean address (it used to become
  // https://linkedin.com/in/linkedin.com/in/..., query and all).
  await linkedin.fill(`linkedin.com/in/ada-bannerlove-${run}?utm_source=share&utm_medium=ios_app`);
  await expect(help).toHaveCount(0);
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Profile updated!')).toBeVisible({ timeout: 30_000 });
  const clean = `https://www.linkedin.com/in/ada-bannerlove-${run}`;
  expect((await pool.query<{ linkedin_url: string }>('SELECT linkedin_url FROM users WHERE id = $1', [owner.id])).rows[0].linkedin_url).toBe(clean);
  await page.getByRole('link', { name: 'Back to your profile' }).click();
  await expect(page.getByRole('heading', { name: 'Only you see this' })).toBeVisible({ timeout: SLOW });
  await expect(page.getByText('Optimize your profile: connect LinkedIn')).toHaveCount(0);

  // The hero links to it, under the role line, in a new tab: on Your profile and on the Human Profile another member sees.
  for (const [who, p] of [['your profile', page], ['their Human Profile', (await signedIn(viewer, { width: 390, height: 844 })).page]] as const) {
    if (who !== 'your profile') {
      await gotoRetry(p, `${APP}/people/${owner.id}`);
      await expect(p.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: SLOW });
    }
    const link = p.getByRole('link', { name: /^LinkedIn/ });
    await expect(link, `${who}: the LinkedIn link`).toHaveAttribute('href', clean);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // 10 Nov 2026: LinkedIn is one icon button in the links row beside Website, Instagram, X and Facebook, with no arrow.
    await expect(link).toHaveText('LinkedIn (opens in a new tab)');
    await link.scrollIntoViewIfNeeded();
    await expect.poll(async () => Math.round((await link.boundingBox())!.height), { message: `${who}: the link is a 44px target` }).toBeGreaterThanOrEqual(44);
    await expectReachable(p, link, `${who}: the LinkedIn link`);
    const role = (await p.getByText(`${OWNER.title} · ${OWNER.company}`).boundingBox())!;
    expect((await link.boundingBox())!.y, `${who}: the link is under the role line`).toBeGreaterThanOrEqual(role.y + role.height - 1);
    if (who !== 'your profile') await p.context().close();
  }

  // The Google photo comes back to the form, and its outcome is said there.
  await gotoRetry(page, `${APP}/profile/edit?photo=none`);
  await expect(page.getByText('That Google account has no photo.')).toBeVisible({ timeout: SLOW });
  await expect(page).not.toHaveURL(/photo=/);
  // Your own id as a Human Profile is still your own profile.
  await gotoRetry(page, `${APP}/people/${owner.id}`);
  await expect(page).toHaveURL(/\/profile$/, { timeout: SLOW });
  expect(unexpected(errors)).toEqual([]);
  await ctx.close();
  await pool.query('UPDATE users SET linkedin_url = NULL WHERE id = $1', [owner.id]);
});

// Fix round 1 (I-1, M-3): a stored share link from LinkedIn's phone app filled the form's box with something that is
// not a name, and every save was refused until the member edited a field they never touched. And any stored text hid
// "connect LinkedIn", while the hero links only an https address on LinkedIn.
test(`a stored LinkedIn share link never blocks a save and is left as it was; an address the hero cannot link asks to connect LinkedIn (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  const share = `https://www.linkedin.com/in/ada-share-${run}?utm_source=share&utm_medium=ios_app`;
  await pool.query('UPDATE users SET linkedin_url = $2 WHERE id = $1', [owner.id, share]);
  const { ctx, page, errors } = await signedIn(owner, { width: 390, height: 844 });
  await gotoRetry(page, `${APP}/profile/edit`);
  // The box shows the name.
  await expect(page.locator('#linkedin')).toHaveValue(`ada-share-${run}`, { timeout: SLOW });
  // Settled before typing, as a person would be: the form is filled again each time the session answers, and in
  // development React checks the session twice as the app starts.
  await page.waitForLoadState('networkidle');
  let sent: Record<string, unknown> | null = null;
  page.on('request', (r) => { if (r.method() === 'PUT' && /\/api\/users\/me$/.test(new URL(r.url()).pathname)) sent = r.postDataJSON(); });
  // Another field changed and saved: it saves, nothing is said about LinkedIn, and LinkedIn is not even sent.
  const title = page.getByPlaceholder('Product Manager');
  await title.fill(`Founder ${run}`);
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect(page.getByText('Profile updated!')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Enter your LinkedIn profile link, for example linkedin.com/in/your-name')).toHaveCount(0);
  expect(sent, 'the save was sent').not.toBeNull();
  expect(sent!).toMatchObject({ jobTitle: `Founder ${run}` });
  expect(sent!).not.toHaveProperty('linkedinUrl');
  expect((await pool.query('SELECT linkedin_url, job_title FROM users WHERE id = $1', [owner.id])).rows[0])
    .toEqual({ linkedin_url: share, job_title: `Founder ${run}` });
  // The share link is a LinkedIn profile: the hero links it, in the one https form (Shirley pilot S6: shown predictably),
  // and there is no card asking for LinkedIn.
  await gotoRetry(page, `${APP}/profile`);
  await expect(page.getByRole('heading', { name: 'Only you see this' })).toBeVisible({ timeout: SLOW });
  await expect(page.getByRole('link', { name: /^LinkedIn/ })).toHaveAttribute('href', `https://www.linkedin.com/in/ada-share-${run}`);
  await expect(page.getByText('Optimize your profile: connect LinkedIn')).toHaveCount(0);

  // An address that is no LinkedIn profile: the hero links nothing, so the card says it needs fixing, and the form shows
  // the address as it is stored, for the member to put right. (An http LinkedIn address is linked in https since S6.)
  const old = `www.linkedin-old.example/in/ada-old-${run}`;
  await pool.query('UPDATE users SET linkedin_url = $2 WHERE id = $1', [owner.id, old]);
  await gotoRetry(page, `${APP}/profile`);
  await expect(page.getByText('Your LinkedIn link needs fixing')).toBeVisible({ timeout: SLOW });
  await expect(page.getByRole('link', { name: /^LinkedIn/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Fix LinkedIn' }).click();
  await expect(page).toHaveURL(/\/profile\/edit#linkedin$/);
  await expect(page.locator('#linkedin')).toHaveValue(old, { timeout: SLOW });
  await expect(page.locator('#linkedin')).toBeFocused({ timeout: 15_000 });
  expect(unexpected(errors)).toEqual([]);
  await ctx.close();
  await pool.query('UPDATE users SET linkedin_url = NULL, job_title = $2 WHERE id = $1', [owner.id, OWNER.title]);
});

test(`More on the Human Profile: Report member, and Block member, which asks first and leaves; the notice then offers Unblock, which brings the profile back (${ENGINE})`, async () => {
  test.setTimeout(240_000);
  const { ctx, page, errors } = await signedIn(viewer, { width: 390, height: 844 });
  await gotoRetry(page, `${APP}/people/${owner.id}`);
  await expect(page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: SLOW });
  const more = page.getByRole('button', { name: 'More' });
  await expectReachable(page, more, 'More');

  await more.click();
  await expectReachable(page, page.getByRole('button', { name: 'Block member', exact: true }), 'Block');
  await page.getByRole('button', { name: 'Report member' }).click();
  await expect(page.getByRole('heading', { name: `Report ${OWNER.name}` })).toBeVisible();
  // The move bar steps aside, so it cannot cover the dialog's buttons on a phone.
  await expect(page.getByRole('region', { name: 'Your move' })).toHaveCount(0);
  await page.waitForTimeout(700); // the dialog fades in
  await expectReachable(page, page.getByRole('button', { name: 'Send report' }), 'Send report');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('region', { name: 'Your move' })).toBeVisible();

  // Block asks first, with the old profile's words. Dismissed, nothing happens.
  // The question is drawn in the page (T2, 1 Nov 2026), so it is answered here with its own buttons: arming
  // acceptConfirmDialogs would confirm the first question too, and the block would happen before the spec dismisses it.
  await more.click();
  await page.getByRole('button', { name: 'Block member', exact: true }).click();
  await expect(page.getByRole('dialog', { name: `Block ${OWNER.name}?` })).toBeVisible();
  // 11 Nov 2026 (Shirley Palmer's item 16): every consequence, before it is done.
  await expect(page.getByTestId('confirm-dialog-body')).toHaveText(`${OWNER.name} won't be able to message or call you, you won't be matched together, and you won't see each other's posts or comments. They aren't told. Any conversation you have stays, read-only. You can unblock them from their profile.`);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('confirm-dialog-body')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible();
  expect((await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [viewer.id, owner.id])).rowCount).toBe(0);
  // Accepted: blocked, said, and the page leaves the profile (opened directly, so back is For You).
  await more.click();
  await page.getByRole('button', { name: 'Block member', exact: true }).click();
  await confirmInPage(page);
  await expect(page.getByText(`${OWNER.name} is blocked. They can no longer message you, and you won't be matched together.`)).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  expect((await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [viewer.id, owner.id])).rowCount).toBe(1);

  // The profile is closed to the one who blocked, and its notice says so and offers Unblock (fix round 1: once every
  // people link opens this page, it is the only way to undo a block).
  await gotoRetry(page, `${APP}/people/${owner.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'You blocked this member.' })).toBeVisible({ timeout: SLOW });
  await expect(page.getByText('This profile is not available.')).toHaveCount(0);
  const unblock = page.getByRole('button', { name: 'Unblock' });
  await expectReachable(page, unblock, 'Unblock');
  expect((await unblock.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Unblock asks first. Dismissed, nothing changes.
  await unblock.click();
  await expect(page.getByRole('dialog', { name: 'Unblock this member?' })).toBeVisible();
  await expect(page.getByTestId('confirm-dialog-body')).toHaveText('They will be able to message you again, and you may be matched together in future events.');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('confirm-dialog-body')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'You blocked this member.' })).toBeVisible();
  expect((await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [viewer.id, owner.id])).rowCount).toBe(1);
  // Accepted: unblocked, said, and the profile is back on the same page, with no refresh.
  await unblock.click();
  await confirmInPage(page);
  await expect(page.getByText('Unblocked.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'More' })).toBeVisible();
  expect((await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [viewer.id, owner.id])).rowCount).toBe(0);
  expect(unexpected(errors)).toEqual([]);
  await ctx.close();
});

test(`Report member with "Also block" ticked: the report is sent, they are blocked, and Done leaves the profile (${ENGINE})`, async () => {
  test.setTimeout(180_000);
  const { ctx, page, errors } = await signedIn(viewer, { width: 390, height: 844 });
  await gotoRetry(page, `${APP}/people/${reported.id}`);
  await expect(page.getByRole('heading', { level: 1, name: REPORTED_NAME })).toBeVisible({ timeout: SLOW });
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Report member' }).click();
  await expect(page.getByRole('heading', { name: `Report ${REPORTED_NAME}` })).toBeVisible();
  // No reason is chosen for the person (11 Nov 2026): Send report waits for one.
  await expect(page.getByRole('button', { name: 'Send report' })).toBeDisabled();
  // Scoped and exact: a bare getByLabel('Reason') also matches the shell's "REASON home" links and marks.
  await page.getByTestId('report-form').getByLabel('Reason', { exact: true }).selectOption('spam');
  await page.getByLabel('Details (optional)').fill(`spec ${run}`);
  await page.getByText(`Also block ${REPORTED_NAME}`).click();
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByText(`You also blocked ${REPORTED_NAME}: they can no longer message or call you.`, { exact: false })).toBeVisible({ timeout: 30_000 });
  expect((await pool.query('SELECT 1 FROM user_reports WHERE reporter_id = $1 AND reported_id = $2', [viewer.id, reported.id])).rowCount).toBe(1);
  expect((await pool.query('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [viewer.id, reported.id])).rowCount).toBe(1);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await gotoRetry(page, `${APP}/people/${reported.id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'You blocked this member.' })).toBeVisible({ timeout: SLOW });
  await expect(page.getByRole('button', { name: 'Unblock' })).toBeVisible();
  expect(unexpected(errors)).toEqual([]);
  await ctx.close();

  // The member who was blocked is told nothing: the plain notice, with no Unblock and no word of a block.
  const them = await signedIn(reported, { width: 390, height: 844 });
  await gotoRetry(them.page, `${APP}/people/${viewer.id}`);
  await expect(them.page.getByText('This profile is not available.')).toBeVisible({ timeout: SLOW });
  await expect(them.page.getByRole('button', { name: 'Unblock' })).toHaveCount(0);
  await expect(them.page.getByText(/blocked/i)).toHaveCount(0);
  expect(unexpected(them.errors)).toEqual([]);
  await them.ctx.close();
});

test(`every size: nothing scrolls sideways, no name is cut mid-word, and every control can be pressed (${ENGINE})`, async () => {
  test.setTimeout(600_000);
  const sizes = [
    { width: 360, height: 780 }, { width: 390, height: 844 }, { width: 414, height: 896 }, { width: 768, height: 1024 },
    { width: 1024, height: 768 }, { width: 1280, height: 800 }, { width: 1440, height: 900 },
  ];
  for (const size of sizes) {
    const at = `${size.width}px`;
    const own = await signedIn(owner, size);
    await gotoRetry(own.page, `${APP}/profile`);
    await expect(own.page.getByRole('heading', { name: 'Only you see this' })).toBeVisible({ timeout: SLOW });
    // The answers are in (they replace the section's placeholders and move what is under it) before anything is measured.
    await expect(own.page.locator('section', { has: own.page.getByRole('heading', { name: 'Only you see this' }) }).getByText(OWNER.tz, { exact: true }))
      .toBeVisible({ timeout: SLOW });
    await noSidewaysScroll(own.page, `your profile at ${at}`);
    expect(await brokenWords(own.page.getByRole('heading', { level: 1 })), `your name at ${at}`).toEqual([]);
    // Scrolled to first, as the links below are: the photo's pencil sits at the bottom right of a tile at least 430px
    // tall under the banner, so on a short window (1024x768) it is under the fold at the page's top (fix round 2).
    // With no banner there is no strip, only "Add banner" (10 Nov 2026), and the photo's pencil.
    await expect(bannerOf(own.page)).toHaveCount(0);
    for (const pencil of ['Add banner', 'Edit photo']) {
      const button = own.page.getByRole('button', { name: pencil });
      await button.scrollIntoViewIfNeeded();
      expect((await button.boundingBox())!.height, `${pencil} at ${at}`).toBeGreaterThanOrEqual(44);
      await expectReachable(own.page, button, `${pencil} at ${at}`);
    }
    // With a banner (a 1x1 picture stored straight in the row), its Remove and pencil sit at its top, clear of the centred photo.
    await pool.query(`UPDATE users SET banner_blob = decode($2, 'base64'), banner_mime = 'image/png', banner_updated_at = NOW() WHERE id = $1`, [owner.id, TINY_PNG]);
    // The card read after the reload is checked first (prod smoke 12 Nov: the strip was missing and nothing said why),
    // so a failure says whether the server sent no banner, refused the read, or the page did not draw it.
    const cardRead = own.page.waitForResponse((r) => new URL(r.url()).pathname === '/api/people/me/card' && r.request().method() === 'GET', { timeout: SLOW });
    await own.page.reload();
    const card = await cardRead;
    expect(card.status(), `your card is read again after the reload at ${at}`).toBe(200);
    // The page's own copy of the body can be gone by the time it is asked for (Chrome drops it once the page reads
    // again), so the same card is read once more here, outside the page, with the member's own token.
    const direct = await own.ctx.request.get(`${SERVER}/api/people/me/card`, { headers: { Authorization: `Bearer ${owner.accessToken}` } });
    expect(direct.status(), `the card read outside the page at ${at}`).toBe(200);
    expect((await direct.json())?.data?.bannerUrl, `the card carries the banner written to the row at ${at}`).toEqual(expect.stringContaining(`/api/users/${owner.id}/banner?v=`));
    await expect(bannerOf(own.page), `the banner strip is drawn at ${at}`).toBeVisible({ timeout: SLOW });
    for (const name of ['Change banner', 'Remove', 'Edit photo']) {
      const button = own.page.getByRole('button', { name, exact: true });
      await button.scrollIntoViewIfNeeded();
      expect((await button.boundingBox())!.height, `${name} at ${at}`).toBeGreaterThanOrEqual(44);
      await expectReachable(own.page, button, `${name} with a banner at ${at}`);
    }
    await noSidewaysScroll(own.page, `your profile with a banner at ${at}`);
    await pool.query(`UPDATE users SET banner_blob = NULL, banner_mime = NULL, banner_updated_at = NULL WHERE id = $1`, [owner.id]);
    for (const label of ['Edit profile', 'Edit answers', 'Add your company', 'Add LinkedIn']) {
      const link = own.page.getByRole('link', { name: label });
      await link.scrollIntoViewIfNeeded();
      expect((await link.boundingBox())!.height, `${label} at ${at}`).toBeGreaterThanOrEqual(44);
      await expectReachable(own.page, link, `${label} at ${at}`);
    }
    expect(unexpected(own.errors), `your profile at ${at}`).toEqual([]);
    await own.ctx.close();

    const other = await signedIn(viewer, size);
    await gotoRetry(other.page, `${APP}/people/${owner.id}`);
    await expect(other.page.getByRole('heading', { level: 1, name: OWNER.name })).toBeVisible({ timeout: SLOW });
    await noSidewaysScroll(other.page, `the Human Profile at ${at}`);
    expect(await brokenWords(other.page.getByRole('heading', { level: 1 })), `their name at ${at}`).toEqual([]);
    const more = other.page.getByRole('button', { name: 'More' });
    await expectReachable(other.page, more, `More at ${at}`);
    await more.click();
    for (const label of ['Block member', 'Report member']) {
      await expectReachable(other.page, other.page.getByRole('button', { name: label, exact: true }), `${label} at ${at}`);
    }
    await noSidewaysScroll(other.page, `More open at ${at}`);
    expect(unexpected(other.errors), `the Human Profile at ${at}`).toEqual([]);
    await other.ctx.close();
  }
});
