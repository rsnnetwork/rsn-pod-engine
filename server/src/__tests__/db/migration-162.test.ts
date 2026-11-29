// ─── Migration 162: pinned chats (Shradha, 29 Nov 2026) ─────────────────────────────────────────────────────────
//
// "Pin the chat option." A pin is private to the person who pins, so it lives on their own side of the chat:
// dm_conversations gains user_a_pinned_at and user_b_pinned_at (the per-side pattern of user_a_deleted_at), and
// dm_group_members gains pinned_at. Nullable, nothing pinned for anyone, no row written. Applied files are never edited.

import * as fs from 'fs';
import * as path from 'path';
import { transactionControl } from './transaction-control';

const MIGRATIONS = path.join(__dirname, '../../db/migrations');
const FILE = '162_chat_pins.sql';
const sql = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8');
const flat = (text: string) => text.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();

describe('migration 162 (pinned chats)', () => {
  it('is the only file numbered 162, and has no top-level transaction control (the runner wraps each file)', () => {
    const numbers = fs.readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f)).map((f) => f.slice(0, 3));
    expect(numbers.filter((n) => n === '162')).toHaveLength(1);
    expect(transactionControl(sql)).toEqual([]);
  });

  it('adds each side\'s pin to a conversation and a member\'s pin to a group, only when missing and nullable', () => {
    const f = flat(sql);
    expect(f).toContain('ALTER TABLE dm_conversations ADD COLUMN IF NOT EXISTS user_a_pinned_at TIMESTAMPTZ NULL;');
    expect(f).toContain('ALTER TABLE dm_conversations ADD COLUMN IF NOT EXISTS user_b_pinned_at TIMESTAMPTZ NULL;');
    expect(f).toContain('ALTER TABLE dm_group_members ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ NULL;');
  });

  it('indexes only the pinned rows, for the cap\'s count', () => {
    const f = flat(sql);
    expect(f).toContain('CREATE INDEX IF NOT EXISTS idx_dm_conv_user_a_pinned ON dm_conversations (user_a_id) WHERE user_a_pinned_at IS NOT NULL;');
    expect(f).toContain('CREATE INDEX IF NOT EXISTS idx_dm_conv_user_b_pinned ON dm_conversations (user_b_id) WHERE user_b_pinned_at IS NOT NULL;');
    expect(f).toContain('CREATE INDEX IF NOT EXISTS idx_dm_group_members_pinned ON dm_group_members (user_id) WHERE pinned_at IS NOT NULL;');
  });

  it('writes no row and drops nothing', () => {
    const f = flat(sql);
    expect(f.split(';').map((st) => st.trim()).filter((st) => /^(UPDATE|INSERT|DELETE|TRUNCATE|DROP)\b/i.test(st))).toEqual([]);
  });
});
