// Open sign-up and the public pages (Stefan's brief, 20 Dec 2026, pages 2 and 3), on a server with OPEN_SIGNUP=true whose
// API hands back the emailed code (development only; so this spec is for the local stack, never production).
// The brief's release test: a brand new sign-up, an existing email, a pending applicant with an old link, a full event,
// each callback used twice. Each ends with one account, no duplicate booking and no staff approval.
//   E2E_WIDTH=360|1280   E2E_SHOTS_DIR=...
import { test, expect, type Browser, type BrowserContext, type Page, type Response } from '@playwright/test';
import { createPod } from '../helpers/api';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { launchBrowser } from '../helpers/engine';
import { APP, cleanup, gotoRetry, teardown } from '../helpers/live-ui';
import { api } from '../helpers/sweep';

test.describe.configure({ mode: 'default', timeout: 90_000 });
test.skip(!/^http:\/\/127\.0\.0\.1:/.test(APP), 'local stack only: it reads the emailed code from the development answer');

const WIDTH = Number(process.env.E2E_WIDTH || 360);
const RUN = `${WIDTH}x${Date.now().toString(36)}`;
const SHOTS = process.env.E2E_SHOTS_DIR;
const WORDS = `Someone who has hired their first salesperson in Poland, zq${RUN}`;

let browser: Browser;
let host: TestUser;
let member: TestUser;
let closed: TestUser;
let podId = '';
const emails: string[] = [];
const contexts: BrowserContext[] = [];
const mail = (name: string) => { const e = `e2etest-r1-${name}-${RUN}@rsn-e2e.invalid`.toLowerCase(); emails.push(e); return e; };

async function visitor(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 768 ? 740 : 900 }, hasTouch: WIDTH < 768, timezoneId: 'Asia/Karachi' });
  contexts.push(ctx);
  const page = await ctx.newPage();
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) expect(f.url(), 'the answer is never in an address').not.toContain('salesperson'); });
  return page;
}
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${WIDTH}-${name}.png`, animations: 'disabled' });
}
async function fits(page: Page, label: string): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label}: no sideways scroll`).toBeLessThanOrEqual(0);
  const small = await page.locator('button:visible, header a:visible, footer a:visible, main a:visible').evaluateAll((els) =>
    els.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40), h: el.getBoundingClientRect().height })).filter((e) => e.h > 0 && e.h < 43.5));
  expect(small, `${label}: every control is 44px tall`).toEqual([]);
}
/** Type on the front page, press Enter, and send the code to `email`. Answers the code and the link. */
async function askFor(page: Page, words: string, email: string): Promise<{ code: string; link: string }> {
  await gotoRetry(page, `${APP}/`);
  const box = page.getByRole('textbox', { name: 'Who would you like to meet?' });
  await box.fill(words);
  await box.press('Enter');
  await expect(page.getByTestId('access-reason')).toHaveText(words);
  return sendCode(page, email);
}
async function sendCode(page: Page, email: string): Promise<{ code: string; link: string }> {
  await page.getByLabel('Email address').fill(email);
  const answered = page.waitForResponse((r: Response) => r.url().endsWith('/auth/magic-link') && r.request().method() === 'POST');
  await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click();
  const res = await answered;
  expect(res.status(), await res.text()).toBe(200);
  const { devCode, devLink } = (await res.json()).data;
  return { code: devCode, link: devLink };
}
const typeCode = (page: Page, code: string) => page.getByLabel('6-digit code from the email').fill(code);
const accountsOf = async (email: string) =>
  (await pool.query<{ id: string; account_kind: string; meet_other: string | null; onboarding_status: string }>(
    'SELECT id, account_kind, meet_other, onboarding_status FROM users WHERE lower(email) = lower($1)', [email])).rows;

test.beforeAll(async () => {
  browser = await launchBrowser();
  host = await createTestUser(`r1-host-${RUN}`, 'admin');
  member = await createTestUser(`r1-member-${RUN}`);
  closed = await createTestUser(`r1-closed-${RUN}`);
  await pool.query(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [closed.id]);
  podId = (await createPod(host, `R1 pod ${RUN}`)).id;
});

test.afterAll(async () => {
  const made = emails.length ? (await pool.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = ANY($1)', [emails])).rows.map((r) => r.id) : [];
  await teardown(
    async () => { for (const c of contexts) await c.close(); await browser.close(); },
    () => pool.query('DELETE FROM join_requests WHERE email = ANY($1)', [emails]), // this run's own made-up applicants
    () => cleanup(pool, { ids: [host.id, member.id, closed.id, ...made], podId }),
  );
});

test('the public pages: one question, the sheet, and the words kept through close, switch and reload', async () => {
  const page = await visitor();
  await gotoRetry(page, `${APP}/`);
  await expect(page.getByRole('heading', { name: 'Who would you like to meet?' })).toBeVisible();
  await fits(page, 'home');
  await shot(page, 'home');

  const box = page.getByRole('textbox', { name: 'Who would you like to meet?' });
  await box.fill(WORDS);
  await box.press('Enter');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByTestId('access-reason')).toHaveText(WORDS);
  await fits(page, 'the sheet');
  await shot(page, 'sign-in-sheet');
  await sheet.getByRole('button', { name: 'New here? Sign up' }).click();
  await expect(sheet.getByRole('heading', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByTestId('access-reason')).toHaveText(WORDS);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(box).toHaveValue(WORDS);
  await page.reload();
  await expect(box).toHaveValue(WORDS);

  for (const [path, heading, name] of [['/how-it-works', 'It starts with a question.', 'how'], ['/about', 'Why these two people?', 'about'], ['/events', /Five conversations/, 'events']] as const) {
    if (path === '/how-it-works') {
      // The front page has only the logo at the top: the other pages are reached from its footer.
      await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Menu' })).toHaveCount(0);
      await page.getByRole('contentinfo').locator(`a[href="${path}"]`).click();
    } else {
      if (WIDTH < 768) await page.getByRole('button', { name: 'Menu' }).click();
      await page.getByRole('navigation', { name: 'Main' }).locator(`a[href="${path}"]`).click();
    }
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await fits(page, path);
    await shot(page, name);
  }
  await page.getByRole('link', { name: 'RSN home' }).click();
  await expect(box, 'the answer survives looking around').toHaveValue(WORDS);
});

test('a brand new person joins with a code: one account, no approval, and the question is not asked again', async () => {
  const email = mail('new');
  const page = await visitor();
  const { code, link } = await askFor(page, WORDS, email);
  await shot(page, 'check-email');
  await typeCode(page, code);
  await expect(page.getByTestId('said-first')).toContainText(WORDS, { timeout: 20_000 });
  await fits(page, 'onboarding');
  await shot(page, 'onboarding-kept');
  await page.getByRole('button', { name: 'Continue with email' }).click();
  await expect(page.getByRole('heading', { name: 'What are you hoping to find?' }), 'the first question is already answered').toBeVisible();

  const token = new URL(link).searchParams.get('token');
  expect(link).not.toContain('salesperson');
  for (let i = 0; i < 2; i += 1) await page.request.post(`${APP}/api/auth/verify`, { data: { token } });
  const accounts = await accountsOf(email);
  expect(accounts).toHaveLength(1);
  expect(accounts[0].account_kind).toBe('member');
  expect((await pool.query('SELECT 1 FROM join_requests WHERE email = $1', [email])).rowCount).toBe(0);

  // Through to the end: the words become who they want to meet.
  await page.getByText('I am looking for advice', { exact: false }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('I can share what I know', { exact: false }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('I am a founder', { exact: false }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText(WORDS).first(), 'shown back to change before finishing').toBeVisible();
  await page.getByLabel('Where are you based?', { exact: false }).fill('Copenhagen, Denmark');
  await shot(page, 'onboarding-profile');
  await page.getByTestId('onboarding-footer').getByRole('button').last().click();
  await expect.poll(async () => (await accountsOf(email))[0].onboarding_status, { timeout: 20_000 }).toBe('completed');
  expect((await accountsOf(email))[0].meet_other).toBe(WORDS);
});

test('the email opened on a second device brings the words with it', async () => {
  const email = mail('device');
  const { link } = await askFor(await visitor(), WORDS, email);
  const phone = await visitor();
  await gotoRetry(phone, link);
  await expect(phone.getByTestId('said-first')).toContainText(WORDS, { timeout: 20_000 });
  expect(await accountsOf(email)).toHaveLength(1);
});

test('an existing member keeps their profile and is offered the new search', async () => {
  const before = (await pool.query('SELECT display_name, job_title, meet_other, looking_to_meet FROM users WHERE id = $1', [member.id])).rows[0];
  const page = await visitor();
  await typeCode(page, (await askFor(page, WORDS, member.email)).code);
  const card = page.getByTestId('reason-draft');
  await expect(card).toContainText(WORDS, { timeout: 20_000 });
  await fits(page, 'For You');
  await card.scrollIntoViewIfNeeded();
  await shot(page, 'for-you-offer');
  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByLabel('Who you would like to meet').fill(`${WORDS}, in Warsaw`);
  await card.getByRole('button', { name: 'Look for them' }).click();
  await expect(card).toBeHidden();
  const searches = await pool.query<{ want_text: string }>('SELECT want_text FROM matching_agents WHERE user_id = $1', [member.id]);
  expect(searches.rows.map((r) => r.want_text)).toEqual([`${WORDS}, in Warsaw`]);
  expect((await pool.query('SELECT display_name, job_title, meet_other, looking_to_meet FROM users WHERE id = $1', [member.id])).rows[0]).toEqual(before);
});

test('someone staff prepared for joins by themselves: one account, their own review, and no staff note', async () => {
  const email = mail('prepared');
  const made = await api(host, 'POST', '/admin/people/prepared', {
    displayName: 'Jonas Prepared', email, jobTitle: 'Head of Energy', company: 'Nordic Retail', source: 'Met at the Copenhagen event', staffNote: 'PRIVATE staff note', confirmDuplicates: true,
  });
  expect(made.status, made.text).toBeLessThan(300);
  const page = await visitor();
  const bodies: string[] = [];
  page.on('response', (r) => { if (r.url().includes('/api/')) void r.text().then((t) => bodies.push(t)).catch(() => undefined); });
  await typeCode(page, (await askFor(page, WORDS, email)).code);
  await expect(page.getByTestId('said-first')).toContainText(WORDS, { timeout: 20_000 });
  expect(await accountsOf(email)).toHaveLength(1);
  await pool.query(`UPDATE users SET onboarding_status = 'completed', onboarding_completed = true, onboarding_version = 2, location = 'Copenhagen, Denmark' WHERE lower(email) = $1`, [email]);
  await gotoRetry(page, `${APP}/`);
  const review = page.getByTestId('prepared-review');
  await review.getByRole('button', { name: 'Review it' }).click({ timeout: 20_000 });
  await expect(review.getByTestId('prepared-field-jobTitle').getByRole('textbox')).toHaveValue('Head of Energy');
  await fits(page, 'the review of a prepared profile');
  await shot(page, 'prepared-review');
  expect(bodies.join('\n')).not.toContain('PRIVATE staff note');
  await pool.query(`DELETE FROM prepared_profiles WHERE email = $1`, [email]);
});

test('back from Google in the same tab, the words are handed over once (the return itself, without Google)', async () => {
  const google = await createTestUser(`r1-google-${RUN}`, 'member', 'not_started');
  emails.push(google.email.toLowerCase());
  const page = await visitor();
  await gotoRetry(page, `${APP}/`);
  await page.getByRole('textbox', { name: 'Who would you like to meet?' }).fill(WORDS);
  await gotoRetry(page, `${APP}/auth/verify?accessToken=${google.accessToken}&refreshToken=${google.refreshToken}`);
  await expect(page.getByTestId('said-first')).toContainText(WORDS, { timeout: 20_000 });
  expect(await page.evaluate(() => sessionStorage.getItem('rsn.first-answer'))).toBeNull();
  expect((await pool.query('SELECT 1 FROM reason_drafts WHERE user_id = $1', [google.id])).rowCount).toBe(1);
});

test('the pages hold at tablet and laptop widths', async () => {
  const page = await visitor();
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ['/', '/how-it-works', '/events', '/about']) {
      await gotoRetry(page, `${APP}${path}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await fits(page, `${path} at ${width}`);
    }
    await gotoRetry(page, `${APP}/`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${width}-home-wide.png` });
  }
});

test('someone waiting for approval joins at once through an old link', async () => {
  const email = mail('pending');
  await pool.query(`INSERT INTO join_requests (full_name, email, linkedin_url, reason, status) VALUES ('Pending Person', $1, 'https://www.linkedin.com/in/zz', 'PRIVATE application words', 'pending')`, [email]);
  const page = await visitor();
  await gotoRetry(page, `${APP}/request-to-join`);
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sign up' })).toBeVisible({ timeout: 20_000 });
  await typeCode(page, (await sendCode(page, email)).code);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  expect(await accountsOf(email)).toHaveLength(1);
  const u = await pool.query('SELECT why_i_want_to_meet FROM users WHERE lower(email) = $1', [email]);
  expect(u.rows[0].why_i_want_to_meet, 'what they wrote to staff stays with staff').toBeNull();
});

test('a closed account is still a person’s decision, and is told how to ask', async () => {
  const page = await visitor();
  await gotoRetry(page, `${APP}/?signup=1`);
  await page.getByLabel('Email address').fill(closed.email);
  await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('link', { name: 'Ask to join again' }).click();
  await expect(page.getByLabel('Email', { exact: false }).first()).toBeVisible();
  await expect(page).toHaveURL(/request-to-join\?reopen=1/);
});

test('events: a visitor sees the public ones only, books one once, and becomes a member with one press', async () => {
  const make = async (label: string, body: Record<string, unknown>) => {
    const title = `R1 ${label} ${RUN}`;
    const r = await api(host, 'POST', '/sessions', { podId, title, scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), timezone: 'Europe/Copenhagen', ...body });
    expect(r.status, r.text).toBe(201);
    return { id: r.json.data.id as string, title };
  };
  const open = await make('Open', { visibility: 'public' });
  const full = await make('Full', { visibility: 'public', config: { maxParticipants: 2 } });
  const secret = await make('Secret', { visibility: 'private' });
  await pool.query(`INSERT INTO session_participants (session_id, user_id, status) VALUES ($1, $2, 'registered'), ($1, $3, 'registered')`, [full.id, member.id, (await createTestUser(`r1-seat-${RUN}`)).id])
    .finally(async () => { emails.push(...(await pool.query<{ email: string }>(`SELECT lower(email) AS email FROM users WHERE display_name = $1`, [`E2E Test r1-seat-${RUN}`])).rows.map((r) => r.email)); });

  const listed = await (await fetch(`${APP}/api/public/events`)).text();
  expect(listed).toContain(open.title);
  expect(listed).not.toContain(secret.title);
  expect(listed, 'no person is named or counted').not.toMatch(/E2E Test|userId|"id"|registered|capacity/);

  const email = mail('guest');
  const page = await visitor();
  await gotoRetry(page, `${APP}/events`);
  const card = (title: string) => page.getByTestId('public-event').filter({ hasText: title });
  await expect(card(full.title).getByRole('link', { name: /Join the waiting list/ })).toBeVisible();
  await expect(card(open.title)).toContainText('your time');
  await card(open.title).scrollIntoViewIfNeeded();
  await fits(page, 'the events list');
  await shot(page, 'events-list');
  await card(open.title).getByRole('link', { name: /^Open event page/ }).click();

  await page.getByTestId('call-join').filter({ visible: true }).first().click();
  await page.getByLabel('Email address').fill(email);
  const answered = page.waitForResponse((r: Response) => /\/call-links\/[^/?]+\/email$/.test(r.url()));
  await page.getByRole('button', { name: 'Send me a code' }).click();
  await typeCode(page, (await (await answered).json()).data.devCode);
  await page.getByLabel(/name/i).first().fill('Guest Person');
  await page.getByRole('button', { name: /Join the event|Continue/ }).first().click();
  await expect.poll(async () => (await pool.query(`SELECT 1 FROM session_participants p JOIN users u ON u.id = p.user_id WHERE p.session_id = $1 AND lower(u.email) = $2`, [open.id, email])).rowCount, { timeout: 20_000 }).toBe(1);
  expect(page.url(), 'never sent into onboarding to book').not.toContain('/onboarding');
  expect((await accountsOf(email))[0].account_kind).toBe('event_guest');

  await gotoRetry(page, `${APP}/my-events`);
  await fits(page, 'the guest home');
  await shot(page, 'guest-home');
  await page.getByRole('button', { name: 'Become a member' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 20_000 });
  const accounts = await accountsOf(email);
  expect(accounts).toHaveLength(1);
  expect(accounts[0].account_kind).toBe('member');
  expect((await pool.query(`SELECT 1 FROM session_participants WHERE session_id = $1 AND user_id = $2`, [open.id, accounts[0].id])).rowCount, 'the booking is still theirs, once').toBe(1);
});
