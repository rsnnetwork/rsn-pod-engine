// The staff People workspace, through the real site and database (release 1, 21 Dec 2026).
//
//   A. The rules, over the API: only admins reach it; no member route finds a prepared profile; what a member is sent
//      carries no staff note, owner or next action; a newer member edit is never written over; two competing records are
//      offered to nobody; an unverified email is offered nothing; the history cannot be rewritten.
//   B. The screens at 360 and 1280: staff prepare a profile (a duplicate is shown first), the person reviews and claims
//      it, staff correct a fact and suggest a want, the member undoes one and rewrites the other, live on both sides.
//
// Needs STAFF_PROFILES=true on the server. E2E_SHOTS_DIR keeps screenshots. Everything made here is deleted by exact id.

import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import path from 'path';
import { createTestUser, pool, type TestUser } from '../helpers/auth';
import { APP, SERVER, cleanup, gotoRetry, teardown } from '../helpers/live-ui';
import { contextOptions, launchBrowser } from '../helpers/engine';

const RUN = Date.now().toString(36);
const NAME = `Quillan Vossberg${RUN}`;
const NOTE = `private-note-${RUN}`;
const NEXT = `next-action-${RUN}`;
const SHOTS = process.env.E2E_SHOTS_DIR;

let browser: Browser;
let staff: TestUser;
let member: TestUser;
let other: TestUser;
const preparedIds: string[] = [];

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- answers are read field by field and asserted
async function call(who: TestUser | null, method: string, url: string, body?: unknown): Promise<{ status: number; body: Json; text: string }> {
  const res = await fetch(`${SERVER}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${who.accessToken}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Json = {};
  try { parsed = JSON.parse(text) as Json; } catch { /* not JSON: the text is what is checked */ }
  return { status: res.status, body: parsed, text };
}
const prepare = async (over: Json = {}) => {
  const r = await call(staff, 'POST', '/admin/people/prepared', { displayName: NAME, source: 'A call in Copenhagen', confirmDuplicates: true, ...over });
  expect(r.status, r.text).toBe(201);
  preparedIds.push(r.body.data.id);
  return r.body.data as Json;
};

async function open(user: TestUser, width: number): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...contextOptions(), viewport: { width, height: width < 700 ? 780 : 860 } });
  await ctx.addInitScript((t) => {
    localStorage.setItem('rsn_access', t.a);
    localStorage.setItem('rsn_refresh', t.r);
    localStorage.setItem('rsn_tokens', JSON.stringify({ access: t.a, refresh: t.r }));
  }, { a: user.accessToken, r: user.refreshToken });
  return { ctx, page: await ctx.newPage() };
}

/** No sideways scroll, and every button, link and field of the workspace is at least 44px tall. */
async function fits(page: Page, label: string): Promise<void> {
  const r = await page.evaluate(() => {
    const root = document.querySelector('main') ?? document.body;
    const small = [...root.querySelectorAll('button, a, input:not([type=checkbox]), select, textarea')].filter((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && b.height < 43.5 && !el.closest('[data-skip-size]');
    }).map((el) => `${el.tagName} "${(el.textContent || el.getAttribute('aria-label') || el.getAttribute('name') || '').trim().slice(0, 40)}" ${Math.round(el.getBoundingClientRect().height)}px`);
    return { over: document.documentElement.scrollWidth - window.innerWidth, small };
  });
  expect(r.over, `${label}: sideways scroll`).toBeLessThanOrEqual(0);
  expect(r.small, `${label}: targets under 44px`).toEqual([]);
}
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
}

test.beforeAll(async () => {
  browser = await launchBrowser();
  staff = await createTestUser(`staffer-${RUN}`, 'admin');
  member = await createTestUser(`joiner-${RUN}`);
  other = await createTestUser(`bystander-${RUN}`);
  // The answers of someone who finished onboarding, and a member who has seen the tour, so nothing covers the page.
  await pool.query(
    `UPDATE users SET tour_seen_at = NOW(), looking_to_meet = '{meet_investors}', hoping_to_find = '{find_funding}', can_offer = '{offer_knowledge}',
            self_kinds = '{self_founder_owner}' WHERE id = ANY($1::uuid[])`, [[staff.id, member.id, other.id]]);
});
test.afterAll(async () => {
  await teardown(
    () => pool.query('DELETE FROM prepared_profiles WHERE id = ANY($1::uuid[])', [preparedIds]),
    () => cleanup(pool, { ids: [staff.id, member.id, other.id] }),
    () => browser.close(),
  );
});
test.afterEach(async () => {
  // Each test prepares its own; what it leaves open must not wait for the next one's member.
  await pool.query('DELETE FROM prepared_profiles WHERE id = ANY($1::uuid[])', [preparedIds]);
});

test('A1. only admins reach the workspace, and no member route finds a prepared profile', async () => {
  const p = await prepare({ company: `Zorblatt${RUN}`, email: `nobody-${RUN}@example.com`, staffNote: NOTE, nextAction: NEXT });
  for (const url of ['/admin/people', '/admin/people/staff', `/admin/people/prepared/${p.id}`, `/admin/people/members/${member.id}`]) {
    expect((await call(member, 'GET', url)).status, url).toBe(403);
    expect((await call(null, 'GET', url)).status, url).toBe(401);
  }
  expect((await call(member, 'PUT', `/admin/people/members/${other.id}/facts`, {})).status).toBe(403);
  const q = encodeURIComponent(`Vossberg${RUN}`);
  // Every way a member looks people up, by the name, the company and the id.
  for (const url of [
    `/users/find?q=${q}`, `/users/find?q=Zorblatt${RUN}`, `/users/connected?search=${q}`, `/people/everyone?q=${q}`, '/people/everyone', '/matches/platform',
    '/matches/platform?browse=1', '/people/connections', '/people/connections/recent', '/people/city/members',
  ]) {
    const r = await call(member, 'GET', url);
    expect(r.status, url).toBe(200);
    for (const secret of [p.id, 'Quillan', `Zorblatt${RUN}`, `nobody-${RUN}`]) expect(r.text, url).not.toContain(secret);
  }
  for (const url of [`/users/${p.id}`, `/people/${p.id}/brief`, `/people/${p.id}/communities`]) {
    const r = await call(member, 'GET', url);
    expect(r.status, url).toBe(404);
    expect(r.text, url).not.toContain('Quillan');
  }
  // The staff list has it; the staff member count of users does not move because of it.
  const list = await call(staff, 'GET', `/admin/people?search=${q}`);
  expect(list.body.data.people.map((x: Json) => x.id)).toEqual([p.id]);
  expect((await call(staff, 'GET', `/users?search=${q}`)).body.data).toEqual([]);
});

test('A2. the person is offered it only with a verified email, only when it is the one, and never the staff part', async () => {
  const p = await prepare({ email: member.email.toUpperCase(), jobTitle: 'Baker', meet: 'A miller', staffNote: NOTE, nextAction: NEXT, ownerId: staff.id });
  const mine = await call(member, 'GET', '/me/prepared-profile');
  expect(mine.body.data.id).toBe(p.id);
  expect(Object.keys(mine.body.data).sort()).toEqual(['fields', 'id', 'source', 'version']);
  expect(mine.text).not.toContain(NOTE);
  expect(mine.text).not.toContain(NEXT);
  expect(mine.text).not.toContain(staff.id);
  const role = mine.body.data.fields.find((f: Json) => f.field === 'jobTitle');
  expect(role).toEqual({ field: 'jobTitle', suggested: 'Baker', current: 'Test Account' });

  expect((await call(other, 'GET', '/me/prepared-profile')).body.data).toBeNull();
  expect((await call(other, 'POST', '/me/prepared-profile/discard', { id: p.id })).status).toBe(404);
  await pool.query('UPDATE users SET email_verified = FALSE WHERE id = $1', [member.id]);
  expect((await call(member, 'GET', '/me/prepared-profile')).body.data).toBeNull();
  await pool.query('UPDATE users SET email_verified = TRUE WHERE id = $1', [member.id]);

  // A second record for the same person: neither is offered, and staff see both marked.
  const twin = await prepare({ displayName: `Twin ${RUN}`, email: member.email });
  expect((await call(member, 'GET', '/me/prepared-profile')).body.data).toBeNull();
  const dup = await call(staff, 'GET', '/admin/people?view=duplicates');
  expect(dup.body.data.people.map((x: Json) => x.id)).toEqual(expect.arrayContaining([p.id, twin.id]));
  expect((await call(staff, 'POST', `/admin/people/prepared/${twin.id}/archive`, {})).status).toBe(200);
  expect((await call(member, 'GET', '/me/prepared-profile')).body.data.id).toBe(p.id);

  // Two presses at once claim it once, and only the field they chose changed.
  const body = { id: p.id, version: mine.body.data.version, fields: [{ field: 'jobTitle', seen: 'Test Account', value: 'Head baker' }] };
  const both = await Promise.all([call(member, 'POST', '/me/prepared-profile/accept', body), call(member, 'POST', '/me/prepared-profile/accept', body)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 404]);
  const row = (await pool.query('SELECT job_title, display_name, meet_other FROM users WHERE id = $1', [member.id])).rows[0];
  expect(row).toEqual({ job_title: 'Head baker', display_name: member.displayName, meet_other: null });
});

test('A3. a newer member edit is never written over, and the login email cannot be changed', async () => {
  const url = `/admin/people/members/${other.id}/facts`;
  const why = { source: 'LinkedIn', reason: 'Spelling' };
  expect((await call(other, 'PUT', '/users/me', { company: 'Their newer company' })).status).toBe(200);
  const stale = await call(staff, 'PUT', url, { ...why, changes: [{ field: 'company', seen: 'TestCo', value: 'Staff company' }, { field: 'jobTitle', seen: 'Test Account', value: 'Miller' }] });
  expect(stale.status).toBe(409);
  expect(stale.body.error.details.conflicts).toEqual([{ field: 'company', current: 'Their newer company', yours: 'Staff company' }]);
  // Refused whole: the other field was not written either.
  expect((await pool.query('SELECT company, job_title FROM users WHERE id = $1', [other.id])).rows[0]).toEqual({ company: 'Their newer company', job_title: 'Test Account' });
  expect((await call(staff, 'PUT', url, { ...why, changes: [{ field: 'email', seen: other.email, value: 'x@example.com' }] })).status).toBe(400);
  expect((await call(staff, 'PUT', url, { ...why, changes: [{ field: 'meet', seen: null, value: 'Anyone' }] })).status).toBe(400);
  expect((await call(staff, 'PUT', url, { reason: 'x', changes: [{ field: 'company', seen: 'Their newer company', value: 'Y' }] })).status).toBe(400);

  // A wrong undo is refused too: the member changed the field after the correction.
  expect((await call(staff, 'PUT', url, { ...why, changes: [{ field: 'company', seen: 'Their newer company', value: 'Corrected Ltd' }] })).status).toBe(200);
  const change = (await call(other, 'GET', '/me/profile-changes')).body.data[0];
  expect(change).toMatchObject({ kind: 'correction', field: 'company', previousValue: 'Their newer company', newValue: 'Corrected Ltd' });
  await call(other, 'PUT', '/users/me', { company: 'Mine again' });
  expect((await call(other, 'GET', '/me/profile-changes')).body.data).toEqual([]);
  expect((await call(other, 'POST', `/me/profile-changes/${change.id}/undo`)).status).toBe(409);
  expect((await pool.query('SELECT company FROM users WHERE id = $1', [other.id])).rows[0].company).toBe('Mine again');
  // Nobody else can answer it, and the bell rang in the app.
  expect((await call(member, 'POST', `/me/profile-changes/${change.id}/keep`)).status).toBe(404);
  expect((await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'profile_update'`, [other.id])).rows[0].n).toBe(1);
});

test('A4. a suggestion changes nothing until it is accepted, then their matching words follow; the history cannot be rewritten', async () => {
  const url = `/admin/people/members/${other.id}/suggestions`;
  const why = { source: 'A call', reason: 'They said so' };
  const first = await call(staff, 'POST', url, { ...why, field: 'meet', value: 'Investors in food' });
  expect(first.status).toBe(201);
  const meetNow = async () => (await pool.query('SELECT meet_other, who_i_want_to_meet FROM users WHERE id = $1', [other.id])).rows[0];
  expect((await meetNow()).meet_other).toBeNull();
  // A second one takes its place; the member sees one.
  await call(staff, 'POST', url, { ...why, field: 'meet', value: 'Investors in farming' });
  const waiting = (await call(other, 'GET', '/me/profile-changes')).body.data.filter((c: Json) => c.kind === 'suggestion');
  expect(waiting.map((c: Json) => c.newValue)).toEqual(['Investors in farming']);
  expect((await call(other, 'POST', `/me/profile-changes/${waiting[0].id}/accept`, { seen: null, value: 'Farming investors in Denmark' })).status).toBe(200);
  const after = await meetNow();
  expect(after.meet_other).toBe('Farming investors in Denmark');
  expect(after.who_i_want_to_meet).toContain('Farming investors in Denmark');
  const answers = (await pool.query('SELECT looking_to_meet, hoping_to_find, can_offer FROM users WHERE id = $1', [other.id])).rows[0];
  expect(answers).toEqual({ looking_to_meet: ['meet_investors'], hoping_to_find: ['find_funding'], can_offer: ['offer_knowledge'] });

  const detail = (await call(staff, 'GET', `/admin/people/members/${other.id}`)).body.data;
  expect(detail.history.map((h: Json) => h.action).slice(0, 3)).toEqual(['suggestion.accepted', 'suggestion.made', 'suggestion.made']);
  await expect(pool.query(`UPDATE person_history SET new_value = 'x' WHERE user_id = $1`, [other.id])).rejects.toThrow(/append only/);

  // The follow-up is staff's own: a save on an old copy is refused, and no member route carries it.
  const care = { ownerId: staff.id, nextAction: NEXT, reviewOn: '2026-12-01', staffNote: NOTE };
  expect((await call(staff, 'PUT', `/admin/people/members/${other.id}/follow-up`, { ...care, version: 0 })).status).toBe(200);
  expect((await call(staff, 'PUT', `/admin/people/members/${other.id}/follow-up`, { ...care, nextAction: 'Older', version: 0 })).status).toBe(409);
  for (const view of ['mine', 'review']) expect((await call(staff, 'GET', `/admin/people?view=${view}`)).body.data.people.map((x: Json) => x.id)).toContain(other.id);
  for (const who of [other, member]) {
    for (const u of [`/users/${other.id}`, '/users/me', '/auth/session', '/me/profile-changes', `/people/${other.id}`, '/people/me/card', '/onboarding/v2/state', '/notifications']) {
      const r = await call(who, 'GET', u);
      expect(r.text, u).not.toContain(NOTE);
      expect(r.text, u).not.toContain(NEXT);
    }
  }
});

for (const width of [360, 1280]) {
  test(`B. prepare, claim, correct and suggest through the site at ${width}px`, async () => {
    test.setTimeout(150_000);
    await pool.query(`UPDATE users SET display_name = $2, company = NULL, job_title = 'Test Account', meet_other = NULL WHERE id = $1`, [member.id, member.displayName]);
    await pool.query('DELETE FROM member_profile_changes WHERE user_id = $1', [member.id]);
    const s = await open(staff, width);
    const m = await open(member, width);
    const tag = `${width}`;
    try {
      // ── Staff prepare a profile ──
      const p = s.page;
      await gotoRetry(p, `${APP}/admin/people`);
      await expect(p.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
      await expect(p.getByRole('navigation', { name: 'Admin' }).getByRole('link', { name: 'People' })).toBeVisible();
      await expect(p.getByTestId('staff-person').first()).toBeVisible();
      await fits(p, 'list');
      await shot(p, `${tag}-1-list`);
      await p.getByRole('link', { name: 'Create profile' }).click();
      await p.getByRole('button', { name: 'Create profile' }).click();
      await expect(p.getByText('A name is needed.')).toBeVisible();
      await expect(p.getByText('Say where this came from.')).toBeVisible();
      await p.getByLabel('Name', { exact: true }).fill(NAME);
      await p.getByLabel('Email', { exact: true }).fill(member.email);
      await p.getByLabel('LinkedIn', { exact: true }).fill('not a link at all');
      await p.getByLabel('Company', { exact: true }).fill(`Nordic Grain ${RUN}`);
      await p.getByLabel('Role', { exact: true }).fill('Founder');
      await p.getByLabel('Where this came from').fill('We spoke at the Copenhagen event');
      await p.getByLabel('Who they want to meet, and why').fill('Someone who has hired a first salesperson in Poland');
      await p.getByLabel('Staff note').fill(NOTE);
      await p.getByLabel('Next action').fill(NEXT);
      await p.getByRole('button', { name: 'Create profile' }).click();
      await expect(p.locator('[aria-invalid="true"]')).toHaveCount(1);
      await p.getByLabel('LinkedIn', { exact: true }).fill(`linkedin.com/in/quillan-${RUN}-${width}`);
      await p.getByRole('button', { name: 'Create profile' }).click();
      // The member with that email is shown first; nothing is saved until staff say so.
      const dup = p.getByTestId('possible-duplicates');
      await expect(dup).toContainText('Same email');
      expect((await pool.query('SELECT count(*)::int AS n FROM prepared_profiles WHERE display_name = $1', [NAME])).rows[0].n).toBe(0);
      await dup.scrollIntoViewIfNeeded();
      await fits(p, 'duplicate');
      await shot(p, `${tag}-2-duplicate`);
      // The person has their profile open already: the offer arrives without a refresh.
      await gotoRetry(m.page, `${APP}/profile`);
      await expect(m.page.getByRole('link', { name: 'Edit profile' })).toBeVisible();
      await expect(m.page.getByTestId('prepared-review')).toHaveCount(0);
      await dup.getByRole('button', { name: 'Save anyway' }).click();
      await expect(p).toHaveURL(/\/admin\/people\/prepared\/[0-9a-f-]{36}$/);
      preparedIds.push(p.url().split('/').pop()!);
      await expect(p.getByTestId('person-history')).toContainText('Prepared this profile');
      await fits(p, 'prepared');
      await shot(p, `${tag}-3-prepared`);

      // ── The person reviews it ──
      const review = m.page.getByTestId('prepared-review');
      await expect(review).toContainText('We spoke at the Copenhagen event');
      await expect(review).not.toContainText(NOTE);
      await shot(m.page, `${tag}-4-offer`);
      await review.getByRole('button', { name: 'Review it' }).click();
      const role = m.page.getByTestId('prepared-field-jobTitle');
      await expect(role).toContainText('You have now: Test Account');
      await expect(role.getByRole('checkbox')).not.toBeChecked();
      await expect(m.page.getByTestId('prepared-field-company').getByRole('checkbox')).toBeChecked();
      await m.page.getByRole('textbox', { name: 'Who you want to meet, and why' }).fill('A founder who hired their first salesperson in Poland');
      await fits(m.page, 'review');
      await shot(m.page, `${tag}-5-review`);
      await review.getByRole('button', { name: 'Save to my profile' }).click();
      await expect(review).toHaveCount(0);
      await expect(m.page.getByText('A founder who hired their first salesperson in Poland').first()).toBeVisible();
      const row = (await pool.query('SELECT display_name, company, job_title, meet_other FROM users WHERE id = $1', [member.id])).rows[0];
      expect(row).toEqual({ display_name: member.displayName, company: `Nordic Grain ${RUN}`, job_title: 'Test Account', meet_other: 'A founder who hired their first salesperson in Poland' });

      // ── Staff see it claimed at once, and correct a fact ──
      await expect(p.getByText('Claimed', { exact: true })).toBeVisible();
      await p.getByRole('button', { name: 'Open the member' }).click();
      const facts = p.getByTestId('facts-form');
      await expect(facts.getByLabel('Company')).toHaveValue(`Nordic Grain ${RUN}`);
      await facts.getByLabel('Company').fill(`Nordic Grain ApS ${RUN}`);
      await expect(p.getByTestId('facts-preview')).toContainText(`Nordic Grain ${RUN}`);
      await facts.getByLabel('Where this came from').fill('Company register');
      await facts.getByLabel('Why you are changing it').fill('Full legal name');
      await p.getByTestId('facts-preview').scrollIntoViewIfNeeded();
      await fits(p, 'facts');
      await shot(p, `${tag}-6-correct`);
      // The member edits the same field first: the save is refused and both are shown.
      expect((await call(member, 'PUT', '/users/me', { company: 'Grain Collective' })).status).toBe(200);
      await facts.getByRole('button', { name: 'Save and tell them' }).click();
      const conflict = p.getByTestId('facts-conflict');
      await expect(conflict).toContainText('Now: Grain Collective');
      await conflict.scrollIntoViewIfNeeded();
      await shot(p, `${tag}-7-conflict`);
      await conflict.getByRole('button', { name: 'Use mine' }).click();
      await facts.getByRole('button', { name: 'Save and tell them' }).click();
      await expect(p.getByTestId('facts-preview')).toHaveCount(0);

      // ── The member undoes it, then answers a suggestion in their own words ──
      const correction = m.page.getByTestId('profile-correction');
      await expect(correction).toContainText('It was: Grain Collective');
      await fits(m.page, 'correction');
      await shot(m.page, `${tag}-8-correction`);
      await correction.getByRole('button', { name: 'Undo' }).click();
      await expect(correction).toHaveCount(0);
      await expect(facts.getByLabel('Company')).toHaveValue('Grain Collective');

      const wants = p.getByTestId('suggestions');
      await wants.getByLabel('Suggest a change to').selectOption('conditions');
      await wants.getByLabel('Your suggestion').fill('Open to suppliers');
      await wants.getByLabel('Where this came from').fill('Our call');
      await wants.getByLabel('Why you suggest it').fill('They sounded open to it');
      await wants.getByRole('button', { name: 'Send the suggestion' }).click();
      await expect(p.getByTestId('open-suggestion')).toContainText('Open to suppliers');
      await p.getByTestId('open-suggestion').scrollIntoViewIfNeeded();
      await fits(p, 'suggestions');
      await shot(p, `${tag}-9-suggest`);
      await gotoRetry(m.page, `${APP}/`);
      const suggestion = m.page.getByTestId('profile-suggestion');
      await expect(suggestion).toContainText('nothing has changed');
      await suggestion.scrollIntoViewIfNeeded();
      await shot(m.page, `${tag}-10-suggestion-for-you`);
      if (width === 360) {
        await suggestion.getByRole('button', { name: 'No thanks' }).click();
        await expect(suggestion).toHaveCount(0);
        expect((await pool.query('SELECT meeting_conditions FROM users WHERE id = $1', [member.id])).rows[0].meeting_conditions).toBeNull();
        await expect(wants).toContainText('Declined:');
      } else {
        await suggestion.getByRole('textbox').fill('Peers only, no suppliers');
        await suggestion.getByRole('button', { name: 'Use this' }).click();
        await expect(suggestion).toHaveCount(0);
        await expect(wants).toContainText('Peers only, no suppliers');
      }
      await p.getByTestId('follow-up').getByLabel('Next action').fill(`Ask about a peer call ${tag}`);
      await p.getByRole('button', { name: 'Save follow-up' }).click();
      await expect(p.getByTestId('person-history')).toContainText('Changed next action');
      await p.getByTestId('person-history').scrollIntoViewIfNeeded();
      await shot(p, `${tag}-11-history`);
    } finally {
      await s.ctx.close();
      await m.ctx.close();
    }
  });
}

test('C. every page fits phones, tablets and laptops, says when it is empty or missing, and refuses a member', async () => {
  test.setTimeout(150_000);
  const long = `Aleksandra-Konstantynopolitańczykowianeczka ${RUN}`;
  const p = await prepare({ displayName: long, email: member.email, company: 'C'.repeat(120), nextAction: 'n'.repeat(200), meet: 'w'.repeat(400), staffNote: NOTE });
  await pool.query(`UPDATE users SET company = 'Mine' WHERE id = $1`, [member.id]);
  for (const width of [360, 390, 768, 1024, 1280]) {
    const s = await open(staff, width);
    const m = await open(member, width);
    try {
      for (const [name, url, ready] of [
        ['list', '/admin/people?view=prepared', () => s.page.getByTestId('staff-person').first()],
        ['new', '/admin/people/new', () => s.page.getByLabel('Staff note')],
        ['prepared', `/admin/people/prepared/${p.id}`, () => s.page.getByTestId('person-history')],
        ['member', `/admin/people/members/${member.id}`, () => s.page.getByTestId('person-history')],
      ] as const) {
        await gotoRetry(s.page, `${APP}${url}`);
        await expect(ready()).toBeVisible();
        await fits(s.page, `${name} at ${width}`);
      }
      await gotoRetry(m.page, `${APP}/`);
      await m.page.getByTestId('prepared-review').getByRole('button', { name: 'Review it' }).click();
      await fits(m.page, `review at ${width}`);
      if (width === 768) await shot(s.page, '768-member');
      if (width === 768) await shot(m.page, '768-review');
    } finally {
      await s.ctx.close();
      await m.ctx.close();
    }
  }
  const s = await open(staff, 390);
  const m = await open(member, 390);
  try {
    await gotoRetry(s.page, `${APP}/admin/people`);
    await s.page.getByLabel('Search by name, email, company or role').fill(`zz%_no-such-${RUN}`);
    await expect(s.page.getByTestId('staff-people-empty')).toContainText('Nobody here matches');
    await gotoRetry(s.page, `${APP}/admin/people/prepared/00000000-0000-4000-8000-000000000000`);
    await expect(s.page.getByText("couldn't find that prepared profile")).toBeVisible();
    await gotoRetry(m.page, `${APP}/admin/people`);
    await expect(m.page.getByText('Admin only')).toBeVisible();
    // Discarding changes nothing on the member's own profile, and staff are told whose choice it was.
    await gotoRetry(m.page, `${APP}/profile`);
    await m.page.getByTestId('prepared-review').getByRole('button', { name: 'Discard' }).click();
    await m.page.getByTestId('confirm-dialog-confirm').click();
    await expect(m.page.getByTestId('prepared-review')).toHaveCount(0);
    expect((await pool.query('SELECT company FROM users WHERE id = $1', [member.id])).rows[0].company).toBe('Mine');
    expect((await call(staff, 'GET', `/admin/people/prepared/${p.id}`)).body.data.profile.status).toBe('discarded');
  } finally {
    await s.ctx.close();
    await m.ctx.close();
  }
});
