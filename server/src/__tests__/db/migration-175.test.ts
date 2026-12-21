// ─── Migration 175: the staff People workspace (21 Dec 2026) ─────────────────────────────────────────────────────
// The file was also run twice against the scratch database, and its append-only trigger is tried there
// (e2e/tests/r1-staff-people.spec.ts, A4).

import * as fs from 'fs';
import * as path from 'path';
import { PERSON_FIELDS } from '@rsn/shared';
import { transactionControl } from './transaction-control';

const MIGRATIONS = path.join(__dirname, '../../db/migrations');
const sql = fs.readFileSync(path.join(MIGRATIONS, '175_staff_people.sql'), 'utf8');
const flat = sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');

describe('migration 175 (staff people)', () => {
  it('is the only file numbered 175, and has no top-level transaction control', () => {
    expect(fs.readdirSync(MIGRATIONS).filter((f) => f.startsWith('175_'))).toHaveLength(1);
    expect(transactionControl(sql)).toEqual([]);
  });

  it('is additive: no row is changed or removed, and every statement can run twice', () => {
    expect(flat).not.toMatch(/\b(TRUNCATE|DELETE FROM|DROP TABLE|DROP COLUMN|INSERT INTO|UPDATE \w+ SET)\b/i);
    expect(flat).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/);
    expect(flat).not.toMatch(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/);
    expect(flat).toContain('ADD COLUMN IF NOT EXISTS meeting_conditions');
  });

  it('says what happens to every reference when a person is deleted', () => {
    const references = flat.match(/REFERENCES \w+\(id\)/g) ?? [];
    expect(references.length).toBeGreaterThan(0);
    expect(flat.match(/REFERENCES \w+\(id\) ON DELETE (CASCADE|SET NULL|RESTRICT)/g)).toHaveLength(references.length);
  });

  it('holds each prepared field to the shared limit', () => {
    const column = { displayName: 'display_name', company: 'company', jobTitle: 'job_title', location: 'location', experience: 'experience',
      meet: 'possible_reasons', offer: 'possible_offers', conditions: 'meeting_conditions' } as const;
    for (const [field, name] of Object.entries(column)) {
      expect(flat).toMatch(new RegExp(`${name} VARCHAR\\(${PERSON_FIELDS[field as keyof typeof column].max}\\)`));
    }
  });
});
