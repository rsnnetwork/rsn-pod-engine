// server/src/__tests__/services/user/profile-line.test.ts
// The line under a member's name (Shradha, 29 Dec 2026: a member "couldn't edit their profile's tagline"). It was read
// from the sign-up answer and nothing on Edit profile changed it. The member's own line now comes first everywhere.
import * as fs from 'fs';
import * as path from 'path';
import { PROFILE_LINE_MAX, profileLineOf, type PersonBrief } from '@rsn/shared';
import { toPublicIntentProfile, toPublicMember } from '../../../services/user/public-card';
import { personFacts } from '../../../../../client/src/features/reason/human/profile-text';

const ROOT = path.join(__dirname, '../../../../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const ANSWER = 'I dont find labels helpful. I am and do many things.';
const card = (over: Partial<PersonBrief['person']>) => personFacts({ ...toPublicMember({ id: 'u1', displayName: 'Lea' }), ...over });

describe('profileLineOf', () => {
  it('is their own line, else their sign-up answer, else their job title, else nothing', () => {
    expect(profileLineOf({ profileLine: ' Mine ', professionalRole: [ANSWER], jobTitle: 'Problem Solver' })).toBe('Mine');
    for (const blank of [null, undefined, '', '  ']) {
      expect(profileLineOf({ profileLine: blank, professionalRole: ['Founder', ' ', 'Investor'], jobTitle: 'CEO' })).toBe('Founder, Investor');
    }
    expect(profileLineOf({ professionalRole: [], jobTitle: 'Problem Solver' })).toBe('Problem Solver');
    expect(profileLineOf({ professionalRole: null, jobTitle: null })).toBeNull();
  });
});

describe('the profile shows it', () => {
  it('their own line replaces the answer under the name and in the tags', () => {
    const who = card({ profileLine: 'Mine', professionalRole: [ANSWER], jobTitle: 'Problem Solver', location: 'London' });
    expect(who.role).toBe('Mine');
    expect(who.tags).toEqual(['London']);
  });
  it('without one, nothing changes', () => {
    const who = card({ professionalRole: ['Founder'], jobTitle: 'CEO', location: 'London' });
    expect(who).toMatchObject({ role: 'Founder', tags: ['London', 'Founder'] });
  });
  it('the public card carries it, and the scorer is never given it', () => {
    expect(toPublicMember({ id: 'u1', profileLine: 'Mine' }).profileLine).toBe('Mine');
    expect(toPublicMember({ id: 'u1', profileLine: '' }).profileLine).toBeNull();
    expect(toPublicIntentProfile({ id: 'u1', profileLine: 'Mine' } as never)).not.toHaveProperty('profileLine');
  });
});

describe('the profile form', () => {
  it('has the box, and sends it only when it was changed', () => {
    const form = read('client/src/features/profile/ProfilePage.tsx');
    expect(form).toContain('Line under your name</label>');
    expect(form).toContain('...(dirtyFields.profileLine ? { profileLine } : {}),');
  });
  it('every box it fills from the session is in the session', () => {
    const form = read('client/src/features/profile/ProfilePage.tsx');
    const session = read('server/src/routes/auth.ts');
    const fields = [...form.matchAll(/\b(?:user|\(user as any\))\.([a-zA-Z]+) \|\| ''/g)].map((m) => m[1]);
    expect(fields).toEqual(expect.arrayContaining(['bio', 'websiteUrl', 'xUrl']));
    for (const f of [...fields, 'professionalRole', 'profileLine']) {
      expect({ f, sent: new RegExp(`\\n            ${f}: `).test(session) }).toEqual({ f, sent: true });
    }
  });
  it('the database holds the same limit as the form', () => {
    expect(read('server/src/db/migrations/181_profile_line.sql')).toContain(`BETWEEN 1 AND ${PROFILE_LINE_MAX}`);
  });
});
