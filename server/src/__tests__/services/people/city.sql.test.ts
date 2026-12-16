// ─── "Your city" (16 Dec 2026) against a real Postgres ───────────────────────────────────────────────────────────────
//
// city.service.ts and everyone.service.ts unchanged, their SQL run with migration 167 applied, inside one transaction
// rolled back at the end (no row is left). Pinned: who sees whom. Only members who chose the same city see each other;
// a member who did not, left, is hidden from search, is blocked or whose account is closed neither sees nor is seen;
// moving changes both lists; leaving deletes the row; everyone concerned is told (city:<key>, user:<id>:city).
//
// Opt-in, because it needs the local scratch database (it refuses anything else):
//   CITY_SQL_TEST_DB=postgresql://…@127.0.0.1:54330/rsn_c2 npx jest src/__tests__/services/people/city.sql.test.ts

import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const url = process.env.CITY_SQL_TEST_DB;
const suite = url ? describe : describe.skip;

let mockClient: Client | null = null;
jest.mock('../../../db', () => ({
  __esModule: true,
  query: (sql: string, params?: unknown[]) => mockClient!.query(sql, params),
  transaction: jest.fn(),
}));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../index', () => ({ __esModule: true, io: {} }));
const mockEmit = jest.fn();
jest.mock('../../../realtime/emit', () => ({ __esModule: true, emitEntities: async (_io: unknown, ids: string[], tags: string[]) => { mockEmit(ids, tags); } }));

import { getMyCity, leaveMyCity, listMyCity, saveMyCity } from '../../../services/people/city.service';

suite('your city on a real Postgres (one rolled-back transaction)', () => {
  const tag = Date.now().toString(36);
  // A town nobody real lives in, so the scratch database's other rows cannot be in it.
  const here = `Zq${tag}ham, UK`;
  const there = `Zq${tag}ton, UK`;
  const ids = { ana: randomUUID(), ben: randomUUID(), cleo: randomUUID(), dora: randomUUID() };
  const sql = async (text: string, params: unknown[] = []) => (await mockClient!.query(text, params)).rows;
  const seenBy = async (id: string) => (await listMyCity(id)).people.map((p) => p.displayName);
  const told = () => mockEmit.mock.calls.map(([who, tags]) => `${[...who].length}:${(tags as string[]).join('+').replace(/[0-9a-f-]{36}/g, 'ID')}`);

  beforeAll(async () => {
    if (!/@127\.0\.0\.1:5433[0-9]\/|@127\.0\.0\.1:54329\//.test(url!)) throw new Error('Refusing: CITY_SQL_TEST_DB must be the local scratch database');
    mockClient = new Client({ connectionString: url });
    await mockClient.connect();
    await sql('BEGIN');
    await sql(readFileSync(join(__dirname, '../../../db/migrations/167_member_cities.sql'), 'utf8'));
    for (const [name, id] of Object.entries(ids)) {
      await sql(
        `INSERT INTO users (id, email, display_name, first_name, last_name, role, status, onboarding_completed, location)
         VALUES ($1, $2, $3, $3, 'Test', 'member', 'active', TRUE, $4)`,
        [id, `${name}-${tag}@getreason.app`, name, name === 'dora' ? 'London Area, United Kingdom' : here],
      );
    }
  });
  afterAll(async () => {
    await sql('ROLLBACK').catch(() => undefined);
    await mockClient?.end();
  });
  beforeEach(() => mockEmit.mockClear());

  it('the migration can run twice', async () => {
    await sql(readFileSync(join(__dirname, '../../../db/migrations/167_member_cities.sql'), 'utf8'));
  });

  it('nobody is listed by their profile\'s location: it only starts the field', async () => {
    expect(await getMyCity(ids.dora)).toEqual({ city: null, suggestion: 'London, United Kingdom', hidden: false });
    expect(await seenBy(ids.ana)).toEqual([]);
  });

  it('a member who chose sees only others who chose the same city, and they see them', async () => {
    await saveMyCity(ids.ana, here);
    expect(await seenBy(ids.ana)).toEqual([]);
    mockEmit.mockClear();
    const saved = await saveMyCity(ids.ben, here.toLowerCase());
    expect(saved.city?.key).toBe(`united-kingdom.zq${tag}ham`);
    expect(told()).toEqual(['1:user:ID:city', `2:city:united-kingdom.zq${tag}ham`]);
    expect(await seenBy(ids.ana)).toEqual(['ben']);
    expect(await seenBy(ids.ben)).toEqual(['ana']);
    // Cleo's profile says the same town; she did not choose to be listed.
    expect(await seenBy(ids.cleo)).toEqual([]);
  });

  it('a city that cannot be read changes nothing', async () => {
    await expect(saveMyCity(ids.ana, 'United Kingdom')).rejects.toMatchObject({ statusCode: 400 });
    expect((await getMyCity(ids.ana)).city?.key).toBe(`united-kingdom.zq${tag}ham`);
  });

  it('a block either way hides each from the other', async () => {
    await sql('SAVEPOINT blocked');
    await sql(`INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)`, [ids.ben, ids.ana]);
    expect(await seenBy(ids.ana)).toEqual([]);
    expect(await seenBy(ids.ben)).toEqual([]);
    await sql('ROLLBACK TO SAVEPOINT blocked');
  });

  it('hidden from search: not listed, and sees no list', async () => {
    await sql(`UPDATE users SET profile_visible = FALSE WHERE id = $1`, [ids.ben]);
    expect(await seenBy(ids.ana)).toEqual([]);
    expect(await seenBy(ids.ben)).toEqual([]);
    expect((await getMyCity(ids.ben)).hidden).toBe(true);
    await sql(`UPDATE users SET profile_visible = TRUE WHERE id = $1`, [ids.ben]);
  });

  it('a closed account is not listed', async () => {
    await sql(`UPDATE users SET status = 'deactivated' WHERE id = $1`, [ids.ben]);
    expect(await seenBy(ids.ana)).toEqual([]);
    await sql(`UPDATE users SET status = 'active' WHERE id = $1`, [ids.ben]);
  });

  it('moving takes them off one list and onto the other, and both are told', async () => {
    await saveMyCity(ids.cleo, there);
    mockEmit.mockClear();
    await saveMyCity(ids.ben, there);
    expect(told()).toEqual(['1:user:ID:city', `1:city:united-kingdom.zq${tag}ham`, `2:city:united-kingdom.zq${tag}ton`]);
    expect(await seenBy(ids.ana)).toEqual([]);
    expect(await seenBy(ids.cleo)).toEqual(['ben']);
  });

  it('leaving deletes the row, tells the others, and leaving again does nothing', async () => {
    mockEmit.mockClear();
    expect((await leaveMyCity(ids.ben)).city).toBeNull();
    expect(await sql(`SELECT 1 FROM member_cities WHERE user_id = $1`, [ids.ben])).toHaveLength(0);
    expect(await seenBy(ids.cleo)).toEqual([]);
    expect(await seenBy(ids.ben)).toEqual([]);
    expect(told()).toHaveLength(2);
    mockEmit.mockClear();
    await leaveMyCity(ids.ben);
    expect(told()).toEqual([]);
  });

  it('pages A to Z on the same cursor as Everyone', async () => {
    await saveMyCity(ids.ana, there);
    await saveMyCity(ids.ben, there);
    const first = await listMyCity(ids.cleo, { limit: 1 });
    expect(first.people.map((p) => p.displayName)).toEqual(['ana']);
    const second = await listMyCity(ids.cleo, { limit: 1, cursor: first.nextCursor });
    expect(second.people.map((p) => p.displayName)).toEqual(['ben']);
    expect(second.nextCursor).toBeNull();
  });
});
