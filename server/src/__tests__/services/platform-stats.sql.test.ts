// The stats' reads against a real Postgres, in one transaction rolled back at the end. Counted as a difference from what
// the scratch database already holds. Opt-in: REVIEW_SQL_TEST_DB=postgresql://…@127.0.0.1:54332/rsn_r1_open
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const url = process.env.REVIEW_SQL_TEST_DB;
const suite = url ? describe : describe.skip;
let mockClient: Client | null = null;
jest.mock('../../db', () => ({ __esModule: true, query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params), transaction: jest.fn() }));
jest.mock('../../realtime/fanout', () => ({ fanoutAdminEntities: jest.fn().mockResolvedValue(undefined) }));

import type { PlatformStats } from '@rsn/shared';
import { readPlatformStats } from '../../services/stats/platform-stats.service';
import { recordEmailClick, recordEmailSent, recordSignIn, recordSignupSource, recordUnsubscribe } from '../../services/stats/stats-records';

suite('platform stats on a real Postgres (rolled back)', () => {
  const [host, ann, bob, cat, old, guest, pod, conv, past, soon, far, dropped] = Array.from({ length: 12 }, () => randomUUID());
  const sql = (text: string, params: unknown[] = []) => mockClient!.query(text, params);
  let before: Record<'7' | '30' | 'all', PlatformStats>;
  const all = async () => ({ '7': await readPlatformStats('7'), '30': await readPlatformStats('30'), all: await readPlatformStats('all') });

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:5433[0-9]\//.test(url!)) throw new Error('Refusing: the local scratch database only');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    before = await all();
    const user = (id: string, days: number, kind = 'member') => sql(
      `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, account_kind, created_at)
       VALUES ($1, $2, 'T', 'T', 'T', 'member', 'active', $3, NOW() - make_interval(days => $4))`, [id, `${id}@rsn-e2e.invalid`, kind, days]);
    await user(host, 400); await user(ann, 1); await user(bob, 10); await user(cat, 40); await user(old, 400); await user(guest, 1, 'event_guest');
    await sql(`INSERT INTO pods (id, name, pod_type, created_by) VALUES ($1, 'Stats pod', 'speed_networking', $2)`, [pod, host]);
    const event = (id: string, days: number, status: string) => sql(
      `INSERT INTO sessions (id, pod_id, title, host_user_id, status, scheduled_at) VALUES ($1, $2, 'Stats event', $3, $4::session_status, NOW() + make_interval(days => $5))`, [id, pod, host, status, days]);
    await event(past, -2, 'completed'); await event(soon, 9, 'scheduled'); await event(far, 60, 'scheduled'); await event(dropped, -1, 'cancelled');
    const place = (s: string, u: string, status: string, joined: boolean, days = 3) => sql(
      `INSERT INTO session_participants (session_id, user_id, status, joined_at, created_at)
       VALUES ($1, $2, $3::participant_status, CASE WHEN $4 THEN NOW() - INTERVAL '2 days' END, NOW() - make_interval(days => $5))`, [s, u, status, joined, days]);
    await place(past, host, 'left', true); await place(past, ann, 'left', true); await place(past, bob, 'registered', false); await place(past, cat, 'left', false, 20);
    await place(soon, bob, 'registered', false);
    await sql(`INSERT INTO pod_members (pod_id, user_id, role, status, joined_at) VALUES ($1, $2, 'member', 'active', NOW() - INTERVAL '5 days')`, [pod, bob]);
    const [a, b] = [ann, old].sort();
    await sql(`INSERT INTO dm_conversations (id, user_a_id, user_b_id) VALUES ($1, $2, $3)`, [conv, a, b]);
    const dm = (kind: string, from: string) => sql(`INSERT INTO direct_messages (conversation_id, from_user_id, content, kind) VALUES ($1, $2, 'hi', $3)`, [conv, from, kind]);
    await dm('user', ann); await dm('user', ann); await dm('system', old);
    const meeting = (joinedB: boolean) => sql(
      `INSERT INTO meetings (conversation_id, user_a_id, user_b_id, start_at, duration_min, kind, status, confirmed_by, joined_a_at, joined_b_at)
       VALUES ($1, $2, $3, NOW() - make_interval(days => $4::int), 30, 'video', 'scheduled', $2, NOW() - INTERVAL '1 day', CASE WHEN $5 THEN NOW() - INTERVAL '1 day' END)`, [conv, a, b, joinedB ? 1 : 3, joinedB]);
    await meeting(false);
    await recordSignIn(ann); await recordSignIn(ann); await recordSignIn(bob);
    await sql(`INSERT INTO sign_ins (user_id, created_at) VALUES ($1, NOW() - INTERVAL '15 days')`, [ann]);
    const [m1, m2] = [randomUUID(), randomUUID()];
    await recordEmailSent(m1, 'event'); await recordEmailSent(m2, 'event');
    await recordEmailClick(m1); await recordEmailClick(m1); await recordEmailClick(randomUUID());
    (globalThis as { addMeeting?: () => Promise<unknown> }).addMeeting = () => meeting(true);
  });
  afterAll(async () => { await sql('ROLLBACK').catch(() => undefined); await mockClient?.end(); });

  it('new users by when they joined, without event guests, beside the period before', async () => {
    const now = await all();
    const more = (p: '7' | '30' | 'all') => now[p].newUsers.count - before[p].newUsers.count;
    expect([more('7'), more('30'), more('all')]).toEqual([1, 2, 5]);
    expect(now['7'].newUsers.before! - before['7'].newUsers.before!).toBe(1); // bob, 10 days ago
    expect(now['30'].newUsers.before! - before['30'].newUsers.before!).toBe(1); // cat, 40 days ago
    expect(now.all.newUsers.before).toBeNull();
  });
  it('logins: a link opened twice at once is one sign-in', async () => {
    const now = await all();
    expect(now['7'].logins.count - before['7'].logins.count).toBe(2);
    expect(now['30'].logins.count - before['30'].logins.count).toBe(3);
    expect(now['30'].logins.people - before['30'].logins.people).toBe(2);
    expect(now.all.logins.since).not.toBeNull();
  });
  it('active users: each of the four, one person counted once, and a meeting only when both joined', async () => {
    const diff = async () => { const n = (await readPlatformStats('7')).active; const b = before['7'].active;
      return [n.people - b.people, n.sentMessage - b.sentMessage, n.joinedPod - b.joinedPod, n.registeredForEvent - b.registeredForEvent, n.hadMeeting - b.hadMeeting]; };
    expect(await diff()).toEqual([2, 1, 1, 2, 0]);
    await (globalThis as { addMeeting?: () => Promise<unknown> }).addMeeting!();
    expect(await diff()).toEqual([3, 1, 1, 2, 2]);
  });
  it('events: who took a place and who came, without the host, cancelled events or empty far-off dates', async () => {
    const mine = (s: PlatformStats) => s.events.filter((e) => e.title === 'Stats event').map((e) => [e.id, e.registered, e.attended, e.upcoming]);
    expect(mine(await readPlatformStats('7'))).toEqual([[soon, 1, 0, true], [past, 2, 1, false]]);
  });
  it('meetings: booked, held and by how many, a cancelled one and one started on the spot', async () => {
    const [a, b] = [ann, old].sort();
    await sql(`INSERT INTO meetings (conversation_id, user_a_id, user_b_id, start_at, duration_min, kind, status, confirmed_by) VALUES ($1, $2, $3, NOW() + INTERVAL '4 days', 30, 'video', 'cancelled', $2)`, [conv, a, b]);
    await sql(`INSERT INTO meetings (conversation_id, user_a_id, user_b_id, start_at, duration_min, kind, status, confirmed_by, source, joined_a_at, joined_b_at)
               VALUES ($1, $2, $3, NOW() - INTERVAL '5 days', 30, 'video', 'scheduled', $2, 'instant', NOW() - INTERVAL '5 days', NOW() - INTERVAL '5 days')`, [conv, a, b]);
    const [n, was] = [(await readPlatformStats('7')).meetings, before['7'].meetings];
    // One nobody else joined, one held, one cancelled; the one started on the spot is held but was never booked.
    expect([n.booked - was.booked, n.cancelled - was.cancelled, n.held - was.held, n.members - was.members]).toEqual([3, 1, 2, 2]);
  });
  it('sign up steps, and the source kept once, only for a new account, with an invite over it', async () => {
    await sql(`UPDATE users SET onboarding_status = 'in_progress' WHERE id = $1`, [ann]);
    await sql(`UPDATE users SET onboarding_status = 'completed', onboarding_completed = TRUE WHERE id = $1`, [bob]);
    await sql(`UPDATE users SET created_at = NOW() - INTERVAL '1 hour' WHERE id = $1`, [ann]);
    await recordSignupSource(ann, 'luma'); await recordSignupSource(ann, 'linkedin'); await recordSignupSource(bob, 'luma');
    const of = (s: PlatformStats, source: string | null) => s.sources.find((x) => x.source === source)?.count ?? 0;
    let n = await readPlatformStats('30');
    const step = (k: keyof PlatformStats['signup']) => n.signup[k] - before['30'].signup[k];
    expect([step('joined'), step('started'), step('finished'), step('didSomething')]).toEqual([2, 2, 1, 1]);
    expect([of(n, 'luma') - of(before['30'], 'luma'), of(n, 'linkedin') - of(before['30'], 'linkedin'), of(n, null) - of(before['30'], null)]).toEqual([1, 0, 1]);
    expect(n.sources.reduce((sum, s) => sum + s.count, 0)).toBe(n.signup.joined);
    await sql(`UPDATE users SET invited_by_user_id = $2 WHERE id = $1`, [ann, host]);
    n = await readPlatformStats('30');
    expect([of(n, 'luma') - of(before['30'], 'luma'), of(n, 'invite') - of(before['30'], 'invite')]).toEqual([0, 1]);
  });
  it('returning attendees, messages answered, invites and unsubscribes', async () => {
    await sql(`UPDATE sessions SET scheduled_at = NOW() - INTERVAL '50 days' WHERE id = $1`, [far]);
    await sql(`INSERT INTO session_participants (session_id, user_id, status, joined_at, created_at) VALUES ($1, $2, 'left', NOW() - INTERVAL '50 days', NOW() - INTERVAL '50 days')`, [far, ann]);
    await sql(`UPDATE session_participants SET joined_at = NOW() - INTERVAL '2 days' WHERE session_id = $1 AND user_id = $2`, [past, bob]);
    await sql(`INSERT INTO direct_messages (conversation_id, from_user_id, content, kind) VALUES ($1, $2, 'back', 'user')`, [conv, old]);
    await sql(`INSERT INTO invites (code, type, inviter_id, pod_id, status, use_count, accepted_at) VALUES ('d28a', 'pod', $1, $2, 'accepted', 1, NOW()), ('d28b', 'pod', $1, $2, 'pending', 0, NULL)`, [host, pod]);
    await recordUnsubscribe(ann, 'weekly'); await recordUnsubscribe(ann, 'weekly'); await recordUnsubscribe(ann, 'suggestions');
    const [n, was] = [(await readPlatformStats('7')).activity, before['7'].activity];
    expect([n.attendees.firstTime - was.attendees.firstTime, n.attendees.returning - was.attendees.returning]).toEqual([1, 1]);
    expect([n.messages.sent - was.messages.sent, n.messages.started - was.messages.started, n.messages.answered - was.messages.answered]).toEqual([3, 1, 1]);
    expect([n.invites.sent - was.invites.sent, n.invites.joined - was.invites.joined]).toEqual([2, 1]);
    expect([n.unsubscribes.weekly - was.unsubscribes.weekly, n.unsubscribes.suggestions - was.unsubscribes.suggestions]).toEqual([1, 1]);
    expect(n.made.pods - was.made.pods).toBe(1);
  });
  it('who went quiet, who left and how, and which pods are quiet', async () => {
    await sql(`UPDATE users SET last_active_at = NOW() - INTERVAL '31 days' WHERE id = ANY($1::uuid[])`, [[cat, guest]]);
    await sql(`UPDATE users SET last_active_at = NOW() - INTERVAL '29 days' WHERE id = $1`, [old]);
    await sql(`UPDATE pods SET status = 'active', created_at = NOW() - INTERVAL '60 days' WHERE id = $1`, [pod]);
    const quiet = randomUUID();
    await sql(`INSERT INTO pods (id, name, pod_type, status, created_by, created_at) VALUES ($1, 'Quiet pod', 'speed_networking', 'active', $2, NOW() - INTERVAL '15 days')`, [quiet, host]);
    let n = (await readPlatformStats('7')).activity;
    const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);
    expect(ids(n.inactive.people)).toContain(cat);
    for (const id of [old, guest]) expect(ids(n.inactive.people)).not.toContain(id);
    expect(ids(n.quietPods)).toContain(quiet); expect(ids(n.quietPods)).not.toContain(pod);
    await sql(`UPDATE users SET status = 'deactivated' WHERE id = ANY($1::uuid[])`, [[cat, bob]]);
    await sql(`UPDATE users SET status = 'suspended' WHERE id = $1`, [ann]);
    await sql(`INSERT INTO audit_log (actor_id, action, entity_type, entity_id, details) VALUES ($1, 'user.closed_self', 'user', $1, '{"reason":"Too many emails"}'), ($3, 'user.deleted', 'user', $2, '{}'), ($3, 'user.status_changed', 'user', $4, '{"status":"suspended"}')`, [cat, bob, host, ann]);
    n = (await readPlatformStats('7')).activity;
    const how = (id: string) => n.left.people.filter((p) => p.id === id).map((p) => [p.how, p.byName, p.reason]);
    expect([how(cat), how(bob), how(ann)]).toEqual([[['closed', null, 'Too many emails']], [['removed', 'T', null]], [['suspended', 'T', null]]]);
    expect(ids(n.inactive.people)).not.toContain(cat);
  });
  it('emails: sent and clicked once each', async () => {
    const of = (s: PlatformStats) => s.emails.kinds.find((k) => k.kind === 'event') ?? { sent: 0, clicked: 0 };
    const [n, b] = [of(await readPlatformStats('7')), of(before['7'])];
    expect([n.sent - b.sent, n.clicked - b.clicked]).toEqual([2, 1]);
  });
});
