// e2e/tests/meeting-background.spec.ts
//
// Background change/blur and emoji reactions in the 1:1 meeting room (20 Dec 2026, Shradha). Two throwaway members in
// their own browsers with a fake camera. What counts is the picture the OTHER person receives, so the background is read
// from the pixels of the partner's video, not from the panel. Room steps need a real LiveKit room (Chromium; production,
// or a local API with LiveKit's keys): elsewhere they are skipped with the reason, and the controls are still checked.

import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  APP, DEVICE, ROOMS, ROOM_SKIP, api, cleanupRun, connect, expectNotReloaded, gotoRetry, launch, markNotReloaded,
  noSidewaysScroll, pool, openAs, shot, tall, throwaway, where, type TestUser,
} from '../helpers/sweep';

const JOIN = 60_000;
/** The first background builds its model from cold; a software-rendered test browser takes a while over it. */
const FIRST_BACKGROUND = 60_000;

let browser: Browser;
let pia: TestUser, ole: TestUser;
let conv = '';

test.beforeAll(async () => {
  browser = await launch();
  pia = await throwaway('Pia');
  ole = await throwaway('Ole');
  conv = await connect(pia, ole);
  // The room opens only for a meeting that is on: book one, then move it to now (script-b-meeting's way).
  const slot = new Date(Math.ceil((Date.now() + 3 * 86_400_000) / 1_800_000) * 1_800_000).toISOString().replace('.000Z', 'Z');
  for (const u of [pia, ole]) {
    const saved = await api(u, 'PUT', `/dm/conversations/${conv}/scheduling/availability`, { windows: [slot] });
    expect(saved.status, saved.text).toBe(200);
  }
  if (!(await pool.query('SELECT 1 FROM meetings WHERE conversation_id = $1', [conv])).rowCount) {
    const booked = await api(pia, 'POST', `/dm/conversations/${conv}/scheduling/confirm`, { window: slot, durationMin: 45, type: 'video' });
    expect(booked.status, booked.text).toBe(200);
  }
  const moved = await pool.query(
    `WITH moved AS (UPDATE meetings SET start_at = NOW() - INTERVAL '1 minute' WHERE conversation_id = $1 RETURNING start_at)
     UPDATE dm_conversations SET meeting_start_at = (SELECT start_at FROM moved) WHERE id = $1`, [conv]);
  expect(moved.rowCount, 'the meeting is on now').toBe(1);
  console.log(`[meeting-background] ${where()} app=${APP} rooms=${ROOMS}`);
});

test.afterAll(async () => {
  await cleanupRun();
  await browser?.close().catch(() => undefined);
});

/** Remember every camera track the page ever opens, so a light left on after the call can be seen. */
async function recordCameras(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    const w = window as unknown as { __cams: MediaStreamTrack[] };
    w.__cams = [];
    const open = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    if (!open) return;
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await open(c);
      w.__cams.push(...s.getVideoTracks());
      return s;
    };
  });
}
const camerasLive = (p: Page) => p.evaluate(() => (window as unknown as { __cams: MediaStreamTrack[] }).__cams.filter((t) => t.readyState === 'live').length);
const camerasOpened = (p: Page) => p.evaluate(() => (window as unknown as { __cams: MediaStreamTrack[] }).__cams.length);

async function enter(u: TestUser, kind: 'video' | 'audio' = 'video', width?: number): Promise<Page> {
  const { page, ctx } = await openAs(browser, u, '', { width });
  await recordCameras(ctx);
  await gotoRetry(page, `${APP}/meet/${conv}?kind=${kind}`);
  await expect(page.getByTestId('call-react')).toBeVisible({ timeout: JOIN });
  return page;
}

const partnerVideo = (p: Page) => p.locator('.lk-participant-tile video[data-lk-local-participant="false"][data-lk-source="camera"]');
const ownVideo = (p: Page) => p.locator('.lk-participant-tile video[data-lk-local-participant="true"][data-lk-source="camera"]');

/** The partner's picture as this person receives it: its mean colour and how sharp it is. Null while nothing plays. */
async function picture(p: Page): Promise<{ r: number; g: number; b: number; sharp: number } | null> {
  const v = partnerVideo(p).first();
  if (!(await v.count())) return null;
  return v.evaluate((el) => {
    const video = el as HTMLVideoElement;
    if (!video.videoWidth || video.readyState < 2) return null;
    const c = document.createElement('canvas');
    c.width = 160; c.height = 90;
    const x = c.getContext('2d')!;
    x.drawImage(video, 0, 0, 160, 90);
    const d = x.getImageData(0, 0, 160, 90).data;
    let r = 0, g = 0, b = 0, edge = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]; g += d[i + 1]; b += d[i + 2];
      if ((i / 4) % 160 < 159) edge += Math.abs(d[i + 1] - d[i + 5]);
    }
    const n = d.length / 4;
    return { r: r / n, g: g / n, b: b / n, sharp: edge / n };
  });
}
type Picture = NonNullable<Awaited<ReturnType<typeof picture>>>;
const apart = (a: Picture, b: Picture) => Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b);
async function settledPicture(p: Page): Promise<Picture> {
  await expect.poll(() => picture(p), { timeout: JOIN, message: 'the partner\'s picture plays' }).not.toBeNull();
  await p.waitForTimeout(2_000);
  return (await picture(p))!;
}

async function choose(p: Page, label: string): Promise<void> {
  await p.getByTestId('call-background').click();
  const panel = p.getByRole('dialog', { name: 'Choose background' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: new RegExp(`^${label}`) }).click(); // a picture's tile reads its name twice (image and caption)
  await expect(panel).toBeHidden();
}

test('the top bar and the controls fit at every width, and the picker opens inside the window', async () => {
  test.setTimeout(240_000);
  const page = await enter(pia);
  for (const w of DEVICE ? [0] : [360, 390, 414, 768, 1024, 1280]) {
    if (w) await page.setViewportSize({ width: w, height: w < 768 ? 740 : 860 });
    const vp = page.viewportSize()!;
    const controls = [page.getByRole('button', { name: 'Leave call and go back to chat' }), page.getByTestId('call-react'),
      page.getByTestId('call-chat-toggle'), page.getByTestId('call-camera'), page.getByTestId('call-hang-up'), page.getByRole('button', { name: 'Microphone', exact: true }),
      page.getByRole('button', { name: 'Choose a microphone' }), page.getByRole('button', { name: 'Choose a camera' })];
    if (ROOMS) {
      await expect(page.getByTestId('call-background')).toBeVisible({ timeout: JOIN });
      controls.push(page.getByTestId('call-background'));
    }
    for (const c of controls) {
      const name = `${await c.getAttribute('aria-label')} at ${vp.width}`;
      const box = (await c.boundingBox())!;
      expect(box, name).not.toBeNull();
      expect(box.x, `${name} starts inside`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${name} ends inside`).toBeLessThanOrEqual(vp.width);
      expect(box.y + box.height, `${name} is above the foot`).toBeLessThanOrEqual(vp.height);
      await tall(c, name);
    }
    if (ROOMS) {
      await expect(page.getByTestId('call-react')).toBeEnabled({ timeout: JOIN });
      await page.getByTestId('call-react').click();
      const box = (await page.getByTestId('call-react-picker').boundingBox())!;
      expect(box.x, `the picker starts inside at ${vp.width}`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `the picker ends inside at ${vp.width}`).toBeLessThanOrEqual(vp.width);
      await shot(page, `controls-${vp.width}`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('call-react-picker')).toBeHidden();
    } else await shot(page, `controls-${vp.width}`);
    await noSidewaysScroll(page, `the room at ${vp.width}`);
  }
  await page.context().close();
});

test('blur, a picture and None all reach the other person; the choice is remembered; the camera is let go on leaving', async () => {
  test.skip(!ROOMS, ROOM_SKIP);
  test.setTimeout(420_000);
  const a = await enter(pia);
  const b = await enter(ole);
  const raw = await settledPicture(b);
  // No background: the camera's full quality, as before meetings had backgrounds.
  expect(await ownVideo(a).first().evaluate((v) => (v as HTMLVideoElement).videoWidth), 'full quality with no background').toBeGreaterThanOrEqual(1280);
  expect(await camerasOpened(a), 'one camera, opened once').toBe(1);
  await markNotReloaded(a);
  await markNotReloaded(b);

  await choose(a, 'Blur');
  await expect.poll(async () => (await picture(b))?.sharp ?? 99, { timeout: FIRST_BACKGROUND, message: 'Ole receives Pia blurred' }).toBeLessThan(raw.sharp * 0.7);
  await shot(a, 'blur-own'); await shot(b, 'blur-received');

  await choose(a, 'Nature');
  await expect.poll(async () => { const now = await picture(b); return now ? apart(now, raw) : 0; }, { timeout: FIRST_BACKGROUND, message: 'Ole receives the picture behind Pia' }).toBeGreaterThan(100);
  // The reference is the settled picture, never a frame from the moment it changed.
  const nature = await settledPicture(b);
  expect(apart(nature, raw), 'the picture is nothing like the room').toBeGreaterThan(100);
  await shot(b, 'nature-received');

  // The camera off and on again keeps the background.
  await a.getByTestId('call-camera').click();
  await expect(a.getByTestId('call-camera')).toHaveAttribute('aria-pressed', 'false');
  await expect(a.getByTestId('call-background')).toBeHidden();
  await expect.poll(() => camerasLive(a), { message: 'the camera light goes off with the button' }).toBe(0);
  await a.getByTestId('call-camera').click();
  await expect(a.getByTestId('call-camera')).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect.poll(async () => { const now = await picture(b); return now ? apart(now, nature) : 999; }, { timeout: FIRST_BACKGROUND, message: 'still the picture after off and on' }).toBeLessThan(30);

  // Leaving lets the camera go; coming back brings the choice with it.
  await a.getByTestId('call-hang-up').click();
  await expect(a).toHaveURL(new RegExp(`/messages/${conv}`), { timeout: 20_000 });
  await expect.poll(() => camerasLive(a), { message: 'no camera left on after leaving' }).toBe(0);
  await expectNotReloaded(a, 'Pia\'s page');
  await gotoRetry(a, `${APP}/meet/${conv}?kind=video`);
  // Every picture Ole receives from the first one on: the room behind Pia is never among them.
  const received: Picture[] = [];
  await expect.poll(async () => {
    const now = await picture(b);
    if (now) received.push(now);
    return now ? apart(now, nature) : 999;
  }, { timeout: FIRST_BACKGROUND, intervals: [100], message: 'remembered in the next meeting' }).toBeLessThan(30);
  expect(Math.min(...received.map((r) => apart(r, raw))), 'never seen without the chosen background').toBeGreaterThan(40);

  await choose(a, 'None');
  await expect.poll(async () => { const now = await picture(b); return now ? apart(now, raw) : 999; }, { timeout: FIRST_BACKGROUND, message: 'None gives the room back' }).toBeLessThan(30);
  await expectNotReloaded(b, 'Ole\'s page');
  for (const p of [a, b]) await p.context().close();
});

test('a reaction shows on the sender\'s tile for both, at once, and goes by itself', async () => {
  test.skip(!ROOMS, ROOM_SKIP);
  test.setTimeout(180_000);
  const a = await enter(pia);
  const b = await enter(ole);
  for (const p of [a, b]) await expect(partnerVideo(p)).toHaveCount(1, { timeout: JOIN });
  for (const [from, to, label, emoji] of [[a, b, 'Heart', '❤️'], [b, a, 'Party', '🎉']] as const) {
    await from.getByTestId('call-react').click();
    await from.getByTestId('call-react-picker').getByRole('button', { name: label, exact: true }).click();
    await expect(from.getByTestId('call-react-picker')).toBeHidden();
    for (const [p, mine] of [[from, true], [to, false]] as const) {
      const tile = p.locator('div.relative', { has: p.locator(`> .lk-participant-tile video[data-lk-local-participant="${mine}"]`) });
      await expect(tile.getByTestId('call-reaction'), `${label} on the sender's own tile`).toHaveText(emoji, { timeout: 4_000 });
    }
    await shot(to, `reaction-${label}`);
    for (const p of [from, to]) await expect(p.getByTestId('call-reaction')).toHaveCount(0, { timeout: 8_000 });
  }
  for (const p of [a, b]) await p.context().close();
});

test('an audio call opens no camera until it is asked for, and the remembered background comes with it', async () => {
  test.skip(!ROOMS, ROOM_SKIP);
  test.setTimeout(240_000);
  const a = await enter(pia, 'audio');
  const b = await enter(ole, 'audio');
  await expect(a.getByTestId('call-camera')).toBeEnabled({ timeout: JOIN });
  expect(await camerasOpened(a), 'no camera in an audio call').toBe(0);
  await expect(a.getByTestId('call-background')).toBeHidden();
  await a.getByTestId('call-camera').click();
  await settledPicture(b);
  expect(await camerasOpened(a), 'one camera, never a second beside it').toBe(1);
  const raw = (await picture(b))!;
  await choose(a, 'Blur');
  await expect.poll(async () => (await picture(b))?.sharp ?? 99, { timeout: FIRST_BACKGROUND }).toBeLessThan(raw.sharp * 0.7);
  for (const p of [a, b]) await p.context().close();
});

test('leaving while the camera is still opening leaves no camera on', async () => {
  test.skip(!ROOMS, ROOM_SKIP);
  test.setTimeout(120_000);
  const { page, ctx } = await openAs(browser, pia, '');
  await recordCameras(ctx);
  // A slow camera: it opens three seconds after it is asked for, when the person has gone.
  await ctx.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (c?.video) await new Promise((r) => setTimeout(r, 3_000));
      return open(c);
    };
  });
  await gotoRetry(page, `${APP}/meet/${conv}?kind=video`);
  await expect(page.getByTestId('call-react')).toBeEnabled({ timeout: JOIN });
  await page.getByTestId('call-hang-up').click();
  await expect(page).toHaveURL(new RegExp(`/messages/${conv}`), { timeout: 20_000 });
  await page.waitForTimeout(5_000);
  expect(await camerasLive(page), 'the camera that opened late was let go').toBe(0);
  expect((await api(pia, 'GET', `/dm/conversations/${conv}/scheduling`)).status).toBe(200);
  await ctx.close();
});
