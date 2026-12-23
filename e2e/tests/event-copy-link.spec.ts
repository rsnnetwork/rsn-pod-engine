// The event page's Copy link and Duplicate (Shradha, 23 Dec 2026: "i pressed copy and it copied the event, i assumed it
// was for the link"). Copy link puts the event's link on the clipboard and makes no event; Duplicate asks first. Someone
// signed out opens that link and can join, and a chat app reading it is told the event's name. A member who does not run
// the event sees neither button. Locally or on production; a private event of throwaway members, removed by exact id.
import { test, expect, type Browser } from '@playwright/test';
import {
  APP, LOCAL, RUN, RUN_WIDTH, SERVER, api, cleanupRun, launch, made, noSidewaysScroll, openAs, openSignedOut, pool,
  seedPod, shot, tall, throwaway, where, type TestUser,
} from '../helpers/sweep';

const TITLE = `Copy link check ${RUN}`;
let browser: Browser;
let host: TestUser;
let member: TestUser;
let podId = '';
let eventId = '';
const eventsInPod = async () => (await pool.query<{ id: string }>('SELECT id FROM sessions WHERE pod_id = $1', [podId])).rows.map((r) => r.id);

test.beforeAll(async () => {
  browser = await launch();
  [host, member] = await Promise.all([throwaway('host', { first: 'Organiser' }), throwaway('member', { first: 'Member' })]);
  podId = await seedPod(host, `Copy link pod ${RUN}`, [member]);
  const res = await api(host, 'POST', '/sessions', {
    podId, title: TITLE, scheduledAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), format: 'speed_networking', visibility: 'private',
  });
  expect(res.status, res.text).toBe(201);
  eventId = res.json.data.id;
  made.sessions.push(eventId);
});
test.afterAll(async () => {
  await cleanupRun();
  await browser?.close();
});

test(`Copy link copies the link, Duplicate asks first, and the link opens signed out (${where()})`, async () => {
  test.setTimeout(150_000);
  const { ctx, page, errors } = await openAs(browser, host, '');
  // The words handed to the clipboard, kept: reading it back needs a focused window.
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { (window as unknown as { copied: string }).copied = t; } } });
    localStorage.setItem('rsn:home-screen', '{"done":true}');
  });
  await page.goto(`${APP}/sessions/${eventId}`);

  const copy = page.getByTestId('event-copy-link');
  await expect(copy).toBeEnabled({ timeout: 40_000 });
  const duplicate = page.getByRole('button', { name: 'Duplicate', exact: true });
  for (const [b, name] of [[copy, 'Copy link'], [duplicate, 'Duplicate']] as const) {
    await tall(b, name);
    const box = (await b.boundingBox())!;
    expect(box.x, `${name} is on the screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${name} is on the screen`).toBeLessThanOrEqual(RUN_WIDTH);
  }
  await noSidewaysScroll(page, 'the event page');
  await shot(page, 'event-copy-link');

  await copy.click();
  await expect(copy).toHaveText('Copied');
  const link = await page.evaluate(() => (window as unknown as { copied: string }).copied);
  expect(link).toMatch(/^https?:\/\/[^/]+\/events\/[a-z0-9-]+$/);
  await expect(page.getByTestId('call-link-address')).toHaveText(link);
  expect(await eventsInPod(), 'copying the link makes no event').toEqual([eventId]);

  await duplicate.click();
  await expect(page.getByText('Duplicate this event?')).toBeVisible();
  await shot(page, 'event-duplicate-asks');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByText('Duplicate this event?')).toHaveCount(0);
  expect(await eventsInPod(), 'cancelling makes no event').toEqual([eventId]);

  await duplicate.click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page).not.toHaveURL(new RegExp(eventId), { timeout: 20_000 });
  const after = await eventsInPod();
  made.sessions.push(...after.filter((id) => id !== eventId));
  expect(after).toHaveLength(2);
  expect(errors).toEqual([]);

  const guest = await openSignedOut(browser);
  await guest.goto(link);
  await expect(guest.getByText(TITLE).filter({ visible: true }).first()).toBeVisible({ timeout: 40_000 });
  await expect(guest.getByRole('button', { name: 'Join with your email' }).filter({ visible: true }).first()).toBeVisible();
  await shot(guest, 'event-link-signed-out');

  // The card in a chat: from the API locally, through the shared address itself on production.
  const slug = link.split('/').pop();
  const card = await fetch(LOCAL ? `${SERVER}/api/call-links/${slug}/preview` : link, { headers: { 'User-Agent': 'WhatsApp/2.24.1 A' } });
  expect(card.status).toBe(200);
  expect(await card.text()).toContain(`<meta property="og:title" content="${TITLE}" />`);
});

test(`a member who does not run the event sees neither button (${where()})`, async () => {
  test.setTimeout(90_000);
  const { page } = await openAs(browser, member, `/sessions/${eventId}`);
  await expect(page.getByRole('heading', { name: TITLE })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByTestId('event-actions')).toBeVisible();
  await expect(page.getByTestId('event-copy-link')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Duplicate', exact: true })).toHaveCount(0);
});
