// The Events count after a meeting (Shradha, 17 Dec 2026: "after the event was completed, the Events notification still
// alerted me with event (1)"). It goes at the planned end, or once both people have left the room, on both their open
// pages without a refresh; Join stays on the Events page for someone who comes back. The room itself needs a real LiveKit
// server and WebRTC: production or a preview, in Chromium. Throwaway members only, removed by exact id.
import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { gotoRetry, cleanup, APP } from '../helpers/live-ui';
import { launchBrowser, engineLabel } from '../helpers/engine';

const LOCAL = /^http:\/\/127\.0\.0\.1:/.test(process.env.E2E_APP_URL ?? '');
const SHOTS = process.env.E2E_SHOTS ?? 'test-results/events-count';
let browser: Browser;
let ana: TestUser, bo: TestUser;
let conv = '';

async function open(b: Browser, u: TestUser, path: string, width = 1280): Promise<Page> {
  const ctx = await b.newContext({ viewport: { width, height: 844 } });
  await ctx.addInitScript((t: { a: string; r: string }) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
    localStorage.setItem('rsn:home-screen', '{"done":true}');
  }, { a: u.accessToken, r: u.refreshToken });
  const page = await ctx.newPage();
  await gotoRetry(page, `${APP}${path}`);
  return page;
}
const events = (page: Page) => page.getByRole('navigation').getByRole('link', { name: /^Events/ }).filter({ visible: true });
const says = (page: Page, name: string, timeout = 40_000) => expect(events(page)).toHaveAccessibleName(name, { timeout });

/** A booked 30 minute meeting of the two, the one their conversation names, that ends `endsInSec` from now. */
async function meeting(endsInSec: number): Promise<string> {
  const [a, b] = [ana.id, bo.id].sort();
  await pool.query(`UPDATE meetings SET start_at = start_at - INTERVAL '10 days' WHERE conversation_id = $1`, [conv]);
  const { rows } = await pool.query<{ id: string }>(
    `WITH m AS (INSERT INTO meetings (conversation_id, user_a_id, user_b_id, start_at, duration_min, kind, confirmed_by)
       VALUES ($1, $2, $3, NOW() + make_interval(secs => $4) - INTERVAL '30 minutes', 30, 'video', $2) RETURNING id, start_at)
     UPDATE dm_conversations c SET current_meeting_id = m.id, meeting_start_at = m.start_at, meeting_duration_min = 30
       FROM m WHERE c.id = $1 RETURNING m.id`,
    [conv, a, b, endsInSec],
  );
  return rows[0].id;
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
test.beforeAll(async () => {
  browser = await launchBrowser();
  ana = await createTestUser('count-ana');
  bo = await createTestUser('count-bo');
  const [a, b] = [ana.id, bo.id].sort();
  await pool.query(`INSERT INTO user_pokes (sender_id, recipient_id, status, responded_at) VALUES ($1, $2, 'accepted', NOW())`, [a, b]);
  conv = (await pool.query<{ id: string }>(`INSERT INTO dm_conversations (user_a_id, user_b_id) VALUES ($1, $2) RETURNING id`, [a, b])).rows[0].id;
});
test.afterAll(async () => {
  await browser?.close();
  const ids = [ana?.id, bo?.id].filter(Boolean);
  await cleanup(pool, { ids });
  const left = await pool.query('SELECT (SELECT count(*) FROM users WHERE id = ANY($1::uuid[]))::int + (SELECT count(*) FROM meetings WHERE conversation_id = $2)::int AS n', [ids, conv]);
  console.log('[events-count] leftovers:', left.rows[0].n);
});

test('at the planned end it goes by itself, on a phone and a computer, and Join stays on the Events page', async () => {
  await meeting(75);
  const [phone, computer] = [await open(browser, ana, '/', 390), await open(browser, bo, '/sessions')];
  for (const page of [phone, computer]) await says(page, 'Events, 1 upcoming meeting, live now');
  await phone.screenshot({ path: `${SHOTS}/${engineLabel()}-count-before.png` });
  for (const page of [phone, computer]) await says(page, 'Events', 90_000);
  await phone.screenshot({ path: `${SHOTS}/${engineLabel()}-count-after.png` });
  const card = computer.locator('section[aria-labelledby="meetings-title"]');
  await expect(card.getByText('Ended', { exact: true })).toBeVisible({ timeout: 40_000 });
  await expect(card.getByText('Live now')).toHaveCount(0);
  await expect(card.getByRole('link', { name: /Join/ }).or(card.getByRole('button', { name: /Join/ })).first()).toBeVisible();
  await computer.screenshot({ path: `${SHOTS}/${engineLabel()}-events-after.png` });
  await phone.reload();
  await phone.waitForTimeout(3_000);
  await says(phone, 'Events');
  for (const page of [phone, computer]) await page.context().close();
});

test('both leave a real call early: it goes for both at once, and is back when one returns', async () => {
  test.skip((LOCAL && !process.env.E2E_REAL_ROOMS) || process.env.E2E_ENGINE === 'webkit', 'needs a real LiveKit server, its webhooks and WebRTC');
  await meeting(25 * 60);
  const [anaHome, boHome] = [await open(browser, ana, '/connections'), await open(browser, bo, '/connections', 390)];
  for (const page of [anaHome, boHome]) await says(page, 'Events, 1 upcoming meeting, live now');
  const media = await chromium.launch({
    headless: process.env.E2E_HEADED === '0', channel: process.env.E2E_CHANNEL,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-features=MediaFoundationD3D11VideoCapture'],
  });
  try {
    const room = `/meet/${conv}?scheduled=1&kind=video`;
    const [anaRoom, boRoom] = [await open(media, ana, room), await open(media, bo, room)];
    for (const page of [anaRoom, boRoom]) await expect(page.locator('.lk-participant-tile')).toHaveCount(2, { timeout: 60_000 });
    const leave = (page: Page) => page.getByRole('button', { name: 'Leave call and go back to chat' }).click();
    await leave(anaRoom);
    await anaHome.waitForTimeout(6_000);
    await says(anaHome, 'Events, 1 upcoming meeting, live now'); // Bo is still in it
    await leave(boRoom);
    for (const page of [anaHome, boHome]) await says(page, 'Events', 20_000);
    const back = await open(media, ana, room);
    await expect(back.locator('.lk-participant-tile').first()).toBeVisible({ timeout: 60_000 });
    for (const page of [anaHome, boHome]) await says(page, 'Events, 1 upcoming meeting, live now', 20_000);
    await leave(back);
    for (const page of [anaHome, boHome]) await says(page, 'Events', 20_000);
  } finally {
    await media.close().catch(() => undefined);
  }
});
