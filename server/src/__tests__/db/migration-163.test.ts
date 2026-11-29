// ─── Migration 163: Q1's own words hold 500 characters (27 Nov 2026) ─────────────────────────────────────────────
//
// Stefan: "I should free text style, write WHOM I want to meet". users.meet_other (VARCHAR(120), migration 106) is
// widened to the shared limit. Additive: a widening rewrites no row, and nothing is backfilled, dropped or narrowed.
// The file was also run twice against the scratch database (see the report).

import * as fs from 'fs';
import * as path from 'path';
import { ONBOARDING_V2_LIMITS } from '@rsn/shared';
import { transactionControl } from './transaction-control';

const MIGRATIONS = path.join(__dirname, '../../db/migrations');
const FILE = '163_meet_words_500.sql';
const sql = fs.readFileSync(path.join(MIGRATIONS, FILE), 'utf8');
const flat = (text: string) => text.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();

describe('migration 163 (Q1 own words, 500 characters)', () => {
  it('is the only file numbered 163, and has no top-level transaction control (the runner wraps each file)', () => {
    const numbers = fs.readdirSync(MIGRATIONS).filter((f) => /^\d{3}_.*\.sql$/.test(f)).map((f) => f.slice(0, 3));
    expect(numbers.filter((n) => n === '163')).toHaveLength(1);
    expect(transactionControl(sql)).toEqual([]);
  });

  it('widens users.meet_other to the shared limit, and only while it is narrower, so a second run does nothing', () => {
    const f = flat(sql);
    expect(ONBOARDING_V2_LIMITS.meetWordsMaxLen).toBe(500);
    expect(f).toContain(`ALTER TABLE users ALTER COLUMN meet_other TYPE VARCHAR(${ONBOARDING_V2_LIMITS.meetWordsMaxLen});`);
    expect(f).toMatch(new RegExp(`column_name = 'meet_other' AND character_maximum_length < ${ONBOARDING_V2_LIMITS.meetWordsMaxLen}`));
  });

  it('changes no data and no other column', () => {
    const f = flat(sql);
    expect(f).not.toMatch(/\b(UPDATE|INSERT|DELETE|DROP|TRUNCATE)\b/i);
    expect(f.match(/ALTER COLUMN (\w+)/g)).toEqual(['ALTER COLUMN meet_other']);
  });
});
