// ─── A block lets go of the pair's waiting notification emails (29 Nov 2026, baseline finding 10) ─────────────────
//
// block() saves the block, then asks the email gate to let go of every email of one about the other that is still
// waiting or held. That is best-effort: the block stands even if it fails, because every send checks for a block again.
// The SQL itself runs on a real Postgres in notification-email-blocks.sql.test.ts.

const mockQuery = jest.fn();
jest.mock('../../../db', () => ({ __esModule: true, query: (...a: unknown[]) => mockQuery(...a) }));
jest.mock('../../../config/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const mockLetGo = jest.fn();
jest.mock('../../../services/notification-email/notification-email.service', () => ({
  __esModule: true,
  letGoPairEmails: (...a: unknown[]) => mockLetGo(...a),
}));

import { block, unblock } from '../../../services/block/block.service';

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockImplementation(async (sql: string) => {
    if (/SELECT id FROM users/.test(sql)) return { rows: [{ id: 'bo' }] };
    if (/INSERT INTO user_blocks/.test(sql)) {
      return { rows: [{ id: 'blk', blocker_id: 'ana', blocked_id: 'bo', reason: null, created_at: new Date() }] };
    }
    return { rows: [], rowCount: 0 };
  });
  mockLetGo.mockResolvedValue(1);
});

it('blocking lets go of the pair\'s waiting emails, after the block is saved', async () => {
  await block('ana', 'bo');
  expect(mockLetGo).toHaveBeenCalledWith('ana', 'bo');
  const saved = mockQuery.mock.invocationCallOrder[mockQuery.mock.calls.findIndex(([sql]) => /INSERT INTO user_blocks/.test(sql))];
  expect(saved).toBeLessThan(mockLetGo.mock.invocationCallOrder[0]);
});

it('the block stands when letting go of the emails fails', async () => {
  mockLetGo.mockRejectedValue(new Error('db down'));
  await expect(block('ana', 'bo')).resolves.toMatchObject({ blockerId: 'ana', blockedId: 'bo' });
});

it('a refused block (yourself) lets go of nothing', async () => {
  await expect(block('ana', 'ana')).rejects.toMatchObject({ statusCode: 400 });
  expect(mockLetGo).not.toHaveBeenCalled();
});

it('unblocking brings nothing back', async () => {
  await unblock('ana', 'bo');
  expect(mockLetGo).not.toHaveBeenCalled();
  expect(mockQuery.mock.calls.some(([sql]) => /notification_email_outbox/.test(sql))).toBe(false);
});
