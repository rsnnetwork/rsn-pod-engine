// ─── A pod's chat: the service's rules, and that every pod write follows it (decision 18, 29 Nov 2026) ──────────────
//
// The rules run on a real Postgres in pod-chat.sql.test.ts (opt-in, local). Here, with the database a stand-in that
// answers by what the SQL asks, so they run everywhere: the open takes the pod chat's lock before it reads anything,
// refuses someone outside the pod (403), a pod that is not there (404) and an archived pod with no chat (409); a sync
// never makes the chat and makes its members exactly the pod's active members with a member's account; and the screens
// are told only of a change. Last, the source is read: every service that writes pod_members runs the sync, so a new
// write path cannot quietly leave a removed member reading the chat.

import * as fs from 'fs';
import * as path from 'path';

const mockTx = jest.fn();
const mockPool = jest.fn();
jest.mock('../../../db', () => ({
  query: (...a: unknown[]) => mockPool(...a),
  transaction: async (cb: (c: unknown) => Promise<unknown>) => cb({ query: (...a: unknown[]) => mockTx(...a) }),
  __esModule: true,
}));
jest.mock('../../../config/logger', () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
  __esModule: true,
}));
const mockEmitEntities = jest.fn(async () => undefined);
jest.mock('../../../realtime/emit', () => ({
  emitEntities: (...a: unknown[]) => mockEmitEntities(...(a as [])),
  getRealtimeIo: () => ({ name: 'io' }),
  setRealtimeIo: jest.fn(),
  __esModule: true,
}));

import { ErrorCodes } from '@rsn/shared';
import { openPodChat, POD_CHAT_COPY, syncPodChat, tellPodChatChange } from '../../../services/dm/pod-chat.service';
import { E } from '../../../realtime/entities';

const POD = 'p0000000-0000-4000-8000-000000000001';
const CHAT = 'g0000000-0000-4000-8000-000000000001';
const DIR = 'u-dir';
const ANA = 'u-ana';
const BEN = 'u-ben';

type Rows = Array<Record<string, unknown>>;
const flat = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();
const LOCK = /pg_advisory_xact_lock\(\$1, hashtext\(\$2::text\)\)/;
const POD_READ = /FROM pods p WHERE p\.id = \$1/;
const CHAT_ID = /^SELECT id FROM dm_groups WHERE pod_id = \$1 AND type = 'pod'$/;
const WANT = /FROM pod_members pm JOIN users u ON u\.id = pm\.user_id WHERE pm\.pod_id = \$1 AND pm\.status = 'active' AND u\.account_kind = 'member'/;
const HAVE = /^SELECT user_id, role FROM dm_group_members WHERE group_id = \$1/;

function answer(rules: Array<[RegExp, Rows]>) {
  mockTx.mockImplementation(async (sql: string) => {
    const rule = rules.find(([re]) => re.test(flat(sql)));
    const rows = rule ? rule[1] : [];
    return { rows, rowCount: rows.length };
  });
}
const sqls = () => mockTx.mock.calls.map(([sql]) => flat(sql));
const db = { query: (...a: unknown[]) => mockTx(...a) } as never;
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  jest.clearAllMocks();
  mockPool.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('openPodChat', () => {
  const pod = (over: Record<string, unknown> = {}) => [{ name: 'Founders', status: 'active', created_by: DIR, is_member: true, ...over }];

  it('takes the pod chat lock before it reads anything, then makes the chat with everyone in the pod', async () => {
    answer([
      [POD_READ, pod()], [/INSERT INTO dm_groups/, [{ id: CHAT }]],
      [WANT, [{ user_id: DIR, role: 'admin' }, { user_id: ANA, role: 'member' }]],
    ]);
    const out = await openPodChat(POD, ANA);
    expect(sqls()[0]).toMatch(LOCK);
    expect(mockTx.mock.calls[0][1]).toEqual([expect.any(Number), POD]);
    expect(out.chat).toEqual({ id: CHAT, name: 'Founders', podId: POD, created: true });
    expect(out.change).toEqual({ groupId: CHAT, added: [DIR, ANA], removed: [], roleChanged: [] });
    const insert = mockTx.mock.calls.find(([s]) => /INSERT INTO dm_groups/.test(flat(s)))!;
    expect(flat(insert[0])).toContain("VALUES ($1, 'pod', $2, $3)");
    expect(insert[1]).toEqual(['Founders', POD, DIR]);
  });

  it('opens the chat that is there, matching only the opener', async () => {
    answer([[POD_READ, pod()], [CHAT_ID, [{ id: CHAT }]], [WANT, [{ user_id: BEN, role: 'member' }]], [HAVE, [{ user_id: BEN, role: 'member' }]]]);
    const out = await openPodChat(POD, BEN);
    expect(out.chat.created).toBe(false);
    expect(sqls().some((s) => /INSERT INTO dm_groups/.test(s))).toBe(false);
    const want = mockTx.mock.calls.find(([s]) => WANT.test(flat(s)))!;
    expect(flat(want[0])).toContain('AND pm.user_id = ANY($2::uuid[])');
    expect(want[1]).toEqual([POD, [BEN]]);
  });

  it('refuses someone who is not an active member with a member account (403), and writes nothing', async () => {
    answer([[POD_READ, pod({ is_member: false })]]);
    await expect(openPodChat(POD, BEN)).rejects.toMatchObject({ statusCode: 403, message: POD_CHAT_COPY.notMember });
    expect(sqls().find((s) => POD_READ.test(s))).toMatch(/pm\.status = 'active' AND u\.account_kind = 'member'/);
    expect(sqls().some((s) => /INSERT|DELETE|UPDATE/.test(s))).toBe(false);
  });

  it('says a pod that is not there is not found (404)', async () => {
    answer([]);
    await expect(openPodChat(POD, ANA)).rejects.toMatchObject({ statusCode: 404, message: POD_CHAT_COPY.podNotFound });
  });

  it('starts no chat for an archived pod (409), and opens one it already has', async () => {
    answer([[POD_READ, pod({ status: 'archived' })]]);
    await expect(openPodChat(POD, ANA)).rejects.toMatchObject({ statusCode: 409, code: ErrorCodes.POD_CHAT_READ_ONLY });
    answer([[POD_READ, pod({ status: 'archived' })], [CHAT_ID, [{ id: CHAT }]]]);
    expect((await openPodChat(POD, ANA)).chat.id).toBe(CHAT);
  });
});

describe('syncPodChat', () => {
  it('never makes the chat: no chat, nothing written, null', async () => {
    answer([]);
    expect(await syncPodChat(db, POD, [ANA])).toBeNull();
    expect(sqls()[0]).toMatch(LOCK);
    expect(sqls().some((s) => /INSERT|DELETE|UPDATE/.test(s))).toBe(false);
  });

  it('takes out whoever is no longer an active member, puts in who is, and moves a changed role', async () => {
    answer([
      [CHAT_ID, [{ id: CHAT }]],
      [WANT, [{ user_id: ANA, role: 'admin' }, { user_id: BEN, role: 'member' }]],
      [HAVE, [{ user_id: ANA, role: 'member' }, { user_id: DIR, role: 'admin' }]],
    ]);
    const change = await syncPodChat(db, POD);
    expect(change).toEqual({ groupId: CHAT, added: [BEN], removed: [DIR], roleChanged: [ANA] });
    const del = mockTx.mock.calls.find(([s]) => /DELETE FROM dm_group_members/.test(flat(s)))!;
    expect(del[1]).toEqual([CHAT, [DIR]]);
    const ins = mockTx.mock.calls.find(([s]) => /INSERT INTO dm_group_members/.test(flat(s)))!;
    expect(ins[1]).toEqual([CHAT, [BEN], ['member']]);
    const upd = mockTx.mock.calls.find(([s]) => /UPDATE dm_group_members SET role/.test(flat(s)))!;
    expect(upd[1]).toEqual([CHAT, ANA, 'admin']);
  });

  it('reads the pod members as members only, so an event guest is never put in', async () => {
    answer([[CHAT_ID, [{ id: CHAT }]]]);
    await syncPodChat(db, POD, ['u-guest']);
    expect(sqls().find((s) => WANT.test(s))).toBeDefined();
    expect(sqls().some((s) => /INSERT INTO dm_group_members/.test(s))).toBe(false);
  });
});

describe('tellPodChatChange', () => {
  it('tells every member as they are now, and whoever the change took out, their own two tags', async () => {
    mockPool.mockImplementation(async (sql: string) => (
      /SELECT user_id FROM dm_group_members WHERE group_id = \$1/.test(flat(sql))
        ? { rows: [{ user_id: DIR }, { user_id: ANA }] } : { rows: [] }));
    tellPodChatChange({ groupId: CHAT, added: [], removed: [BEN], roleChanged: [] });
    await settle();
    await settle();
    expect(mockEmitEntities.mock.calls.map((c) => [(c as unknown[])[1], (c as unknown[])[2]])).toEqual(
      [DIR, ANA, BEN].map((id) => [[id], [E.dmGroup(CHAT), E.userDms(id)]]),
    );
  });

  it('tells nobody when nothing changed, or there is no chat', async () => {
    tellPodChatChange(null);
    tellPodChatChange({ groupId: CHAT, added: [], removed: [], roleChanged: [] });
    await settle();
    expect(mockEmitEntities).not.toHaveBeenCalled();
  });
});

// ─── Every pod write follows the chat ────────────────────────────────────────

const SRC = path.resolve(__dirname, '../../..');
const WRITE = /(INSERT\s+INTO\s+pod_members|UPDATE\s+pod_members\s+SET|DELETE\s+FROM\s+pod_members)/;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return ['__tests__', 'migrations'].includes(d.name) ? [] : sourceFiles(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

/** The exported function around each write to pod_members, by name. */
function writersIn(source: string): string[] {
  const names: string[] = [];
  const fn = /export async function (\w+)/g;
  const starts: Array<{ name: string; at: number }> = [];
  for (let m = fn.exec(source); m; m = fn.exec(source)) starts.push({ name: m[1], at: m.index });
  starts.forEach((s, i) => {
    const body = source.slice(s.at, starts[i + 1]?.at ?? source.length);
    if (WRITE.test(body)) names.push(s.name);
  });
  return names;
}

describe('every write to pod_members runs the pod chat sync', () => {
  // Writes that never touch an active member: a new pod (it has no chat yet), a pending ask turned down, an invitation
  // declined, and a pod deleted for good (its chat goes with it, and its people are told: tellPodChatGone).
  const NEVER_ACTIVE = new Set(['createPod', 'rejectMember', 'declineMember', 'hardDeletePod']);
  // Seeds and the test-data wipe are not product paths.
  const NOT_PRODUCT = ['db/seed.ts', 'db/clean-test-data.ts'];
  const files = sourceFiles(SRC).filter((f) => !NOT_PRODUCT.some((n) => f.replace(/\\/g, '/').endsWith(n)));
  const writing = files.filter((f) => WRITE.test(fs.readFileSync(f, 'utf8')));

  it('finds the writers it expects (the scan works)', () => {
    const rel = writing.map((f) => path.relative(SRC, f).replace(/\\/g, '/')).sort();
    expect(rel).toEqual(expect.arrayContaining([
      'services/identity/identity.service.ts', 'services/pod/pod.service.ts', 'services/session/session.service.ts',
    ]));
  });

  it.each(['services/identity/identity.service.ts', 'services/pod/pod.service.ts', 'services/session/session.service.ts'])(
    '%s: each function that writes pod_members syncs the chat in it', (rel) => {
      const source = fs.readFileSync(path.join(SRC, rel), 'utf8');
      const starts = [...source.matchAll(/export async function (\w+)|^async function (\w+)/gm)].map((m) => ({ name: m[1] ?? m[2], at: m.index ?? 0 }));
      for (const [i, s] of starts.entries()) {
        const body = source.slice(s.at, starts[i + 1]?.at ?? source.length);
        if (!WRITE.test(body) || NEVER_ACTIVE.has(s.name)) continue;
        expect([s.name, /syncPodChats?\(/.test(body)]).toEqual([s.name, true]);
      }
    },
  );

  it('no other file writes pod_members without the sync', () => {
    for (const f of writing) {
      const source = fs.readFileSync(f, 'utf8');
      const unsynced = writersIn(source).filter((n) => !NEVER_ACTIVE.has(n));
      if (unsynced.length === 0) continue;
      expect([path.relative(SRC, f), /syncPodChats?\(/.test(source)]).toEqual([path.relative(SRC, f), true]);
    }
  });
});
