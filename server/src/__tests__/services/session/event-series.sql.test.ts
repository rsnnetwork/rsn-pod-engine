// Monthly events on a real Postgres: the worker makes each date once, and rings each member once a day, new members too.
// Opt-in, on a local scratch database only, where it leaves nothing (its own rows are removed by id):
//   SERIES_SQL_TEST_DB=postgresql://…@127.0.0.1:54332/rsn_r1_open npx jest src/__tests__/services/session/event-series.sql.test.ts
import { randomUUID } from 'crypto';
const url = process.env.SERIES_SQL_TEST_DB;
if (url && !/@127\.0\.0\.1:5433[0-9]\//.test(url)) throw new Error('Refusing: SERIES_SQL_TEST_DB must be the local scratch database');
if (url) process.env.DATABASE_URL = url;
const suite = url ? describe : describe.skip;

suite('monthly events', () => {
  /* eslint-disable @typescript-eslint/no-var-requires -- loaded after DATABASE_URL is set */
  const { query, pool } = url ? require('../../../db') : ({} as never);
  const { addDueDates, createRepeatingEvent } = url ? require('../../../services/session/event-series.service') : ({} as never);
  const { ringSeriesDays } = url ? require('../../../services/session/event-series.worker') : ({} as never);
  const ids = { host: randomUUID(), ann: randomUUID(), out: randomUUID(), late: randomUUID() };
  const pod = randomUUID();
  const bells = async (id: string) => (await query(`SELECT title, body, link FROM notifications WHERE user_id = $1 AND type = 'event_invite'`, [id])).rows;
  const person = (id: string, optOut = false) => query(
    `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, onboarding_completed, invite_opt_out_public_events)
     VALUES ($1, $2, 'Rep', 'Rep', 'Test', $3, 'active', TRUE, $4)`, [id, `rep-${id}@example.com`, id === ids.host ? 'admin' : 'member', optOut]);
  const body = (at: string) => ({
    podId: pod, title: 'Raw Speed Networking', scheduledAt: at, timezone: 'Europe/London', format: 'speed_networking', visibility: 'public', config: {},
  });
  const inDays = (n: number, hour: number) => `${new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)}T${hour}:00:00.000Z`;
  const settle = () => query(`UPDATE sessions SET created_at = NOW() - INTERVAL '1 hour' WHERE pod_id = $1`, [pod]);

  beforeAll(async () => {
    await person(ids.host); await person(ids.ann); await person(ids.out, true);
    await query(`INSERT INTO pods (id, name, pod_type, visibility, status, created_by) VALUES ($1, 'Rep pod', 'speed_networking', 'private', 'active', $2)`, [pod, ids.host]);
  });
  afterAll(async () => {
    await query(`DELETE FROM sessions WHERE pod_id = $1`, [pod]);
    await query(`DELETE FROM pods WHERE id = $1`, [pod]);
    await query(`DELETE FROM event_series_notices WHERE created_at > NOW() - INTERVAL '10 minutes'`);
    await query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [Object.values(ids)]);
    await pool.end();
  });

  it('three events on one day are one bell each member, once, and never before they have settled', async () => {
    for (const hour of [13, 16, 18]) await createRepeatingEvent(ids.host, body(inDays(5, hour)), 'admin', true);
    await ringSeriesDays();
    expect(await bells(ids.ann)).toHaveLength(0);
    await settle();
    await Promise.all([ringSeriesDays(), ringSeriesDays()]);
    await ringSeriesDays();
    const [bell, ...more] = await bells(ids.ann);
    expect(more).toHaveLength(0);
    expect(bell.title).toMatch(/^Raw Speed Networking on \w+ \d+ \w+$/);
    expect(bell.body).toMatch(/^At \d\d:00 \S+, \d\d:00 \S+ and \d\d:00 \S+\. Join the one that suits you\.$/);
    expect(bell.link).toBe('/sessions');
    expect(await bells(ids.out)).toHaveLength(0);
  });

  it('a member who joins that week is told by the next run', async () => {
    await person(ids.late);
    await ringSeriesDays();
    expect(await bells(ids.late)).toHaveLength(1);
    expect(await bells(ids.ann)).toHaveLength(1);
  });

  it('two instances make a date once, and a deleted date is not made again', async () => {
    const count = async () => (await query(`SELECT COUNT(*)::int AS n, COUNT(DISTINCT (series_id, series_day))::int AS d FROM sessions WHERE pod_id = $1`, [pod])).rows[0];
    const first = await count();
    expect(first.n).toBeGreaterThanOrEqual(6);
    expect(first.d).toBe(first.n);
    await query(`DELETE FROM sessions WHERE id = (SELECT id FROM sessions WHERE pod_id = $1 ORDER BY scheduled_at DESC LIMIT 1)`, [pod]);
    await Promise.all([addDueDates(), addDueDates()]);
    expect((await count()).n).toBe(first.n - 1);
    await query(`UPDATE event_series SET last_day = last_day - 20 WHERE pod_id = $1`, [pod]);
    await Promise.all([addDueDates(), addDueDates()]);
    const after = await count();
    expect(after.d).toBe(after.n);
  });
});
