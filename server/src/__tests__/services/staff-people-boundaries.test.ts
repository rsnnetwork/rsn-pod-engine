// ─── What must never cross from the staff People workspace to members (Stefan's release blockers, 21 Dec 2026) ───
//
// A prepared profile is never discoverable; staff notes never leave staff routes; an edit never silently erases a
// member's choice. The routes and rows are tried for real in e2e/tests/r1-staff-people.spec.ts. These hold the shape of
// the code, so a later change cannot open a way out without failing here.

import * as fs from 'fs';
import * as path from 'path';
import { PERSON_FACT_FIELDS, PERSON_FIELDS, PERSON_INTENTION_FIELDS, cleanPersonValue } from '@rsn/shared';
import { conflictsOf } from '../../services/staff-people/member-values';

jest.mock('../../db', () => ({ __esModule: true, query: jest.fn(), transaction: jest.fn() }));

const SRC = path.join(__dirname, '../..');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === '__tests__' ? [] : files(full);
  return e.name.endsWith('.ts') ? [full] : [];
});
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const code = (text: string) => text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

describe('a prepared profile is never discoverable', () => {
  it('no code outside the workspace reads its tables', () => {
    const outside = files(SRC).filter((f) => !f.includes(`${path.sep}staff-people${path.sep}`))
      .filter((f) => /prepared_profiles|person_care|member_profile_changes|person_history/.test(code(fs.readFileSync(f, 'utf8'))));
    expect(outside.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('only the two routers reach the workspace, and the staff one is admins only', () => {
    const importers = files(SRC).filter((f) => !f.includes(`${path.sep}staff-people${path.sep}`))
      .filter((f) => /services\/staff-people\//.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f)).sort();
    expect(importers).toEqual(['my-profile-review.ts', 'staff-people.ts']);
    expect(read('routes/staff-people.ts')).toContain('router.use(staffProfilesOn, authenticate, requireRole(UserRole.ADMIN));');
  });
});

describe('staff notes never leave staff routes', () => {
  it("the member's side never selects or names a note, an owner or a next action", () => {
    for (const file of ['services/staff-people/my-review.service.ts', 'routes/my-profile-review.ts']) {
      expect(code(read(file))).not.toMatch(/staff_note|staffNote|owner_id|ownerId|ownerName|next_action|nextAction|review_on|readHistory|getPrepared|getMemberDetail/);
    }
  });

  it('nothing in the workspace sends an email', () => {
    for (const f of files(path.join(SRC, 'services/staff-people'))) expect(fs.readFileSync(f, 'utf8')).not.toMatch(/email\.service|queueNotificationEmail/);
  });
});

describe("an edit never silently erases a member's choice", () => {
  it('a value that is no longer what staff saw is a conflict that carries both', () => {
    expect(conflictsOf({ company: 'Newer' }, [{ field: 'company', seen: 'Old', value: 'Staff' }])).toEqual([{ field: 'company', current: 'Newer', yours: 'Staff' }]);
    expect(conflictsOf({ company: 'Newer' }, [{ field: 'company', seen: null, value: null }])).toHaveLength(1);
  });

  it('is not a conflict when it still stands, when blank and nothing are the same, or when both say the same', () => {
    expect(conflictsOf({ company: 'Old' }, [{ field: 'company', seen: 'Old', value: 'Staff' }])).toEqual([]);
    expect(conflictsOf({ company: null }, [{ field: 'company', seen: '', value: 'Staff' }])).toEqual([]);
    expect(conflictsOf({ company: 'Staff' }, [{ field: 'company', seen: 'Old', value: 'Staff' }])).toEqual([]);
  });

  it('what a person wants is never a fact, and the sign-in email is no field at all', () => {
    expect(PERSON_FACT_FIELDS.some((f) => (PERSON_INTENTION_FIELDS as readonly string[]).includes(f))).toBe(false);
    expect(PERSON_INTENTION_FIELDS.every((f) => PERSON_FIELDS[f].kind === 'intention')).toBe(true);
    expect(Object.keys(PERSON_FIELDS)).not.toContain('email');
  });
});

describe('the rule for each field', () => {
  it('leaves an unknown blank on a prepared profile, but never empties a member name or location', () => {
    expect(cleanPersonValue('location', '  ', 'prepared')).toEqual({ ok: true, value: null });
    expect(cleanPersonValue('location', '', 'member').ok).toBe(false);
    expect(cleanPersonValue('displayName', ' ', 'member').ok).toBe(false);
    expect(cleanPersonValue('company', '', 'member')).toEqual({ ok: true, value: null });
  });

  it('stores one form of a link, refuses a bad one, and asks a member for a city', () => {
    expect(cleanPersonValue('linkedinUrl', 'linkedin.com/in/Ana', 'prepared')).toMatchObject({ ok: true, value: expect.stringContaining('https://www.linkedin.com/in/') });
    expect(cleanPersonValue('linkedinUrl', 'javascript:alert(1)', 'prepared').ok).toBe(false);
    expect(cleanPersonValue('websiteUrl', 'javascript:alert(1)', 'member').ok).toBe(false);
    expect(cleanPersonValue('location', 'Denmark', 'member').ok).toBe(false);
    expect(cleanPersonValue('location', 'Denmark', 'prepared').ok).toBe(true);
  });

  it('takes the longest value and refuses one more', () => {
    expect(cleanPersonValue('offer', 'x'.repeat(120), 'member').ok).toBe(true);
    expect(cleanPersonValue('offer', 'x'.repeat(121), 'member').ok).toBe(false);
  });
});
