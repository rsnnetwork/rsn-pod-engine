// server/src/__tests__/client/reason-your-profile.test.ts
// "Your profile, the way others see it, with edit and a banner you can change" (21 Oct 2026; Stefan: "when I
// look at my profile, I should see my profile, how other people see it - and then edit, where applicable", and
// the 19 Oct feedback: "Users should be able to change their banner from their profile").
//
// The rules (the banner crop, what each part of the page says) live in modules with no React, axios, store or
// router behind them, and are run here. The markup and wiring need a browser, so they are read from the source,
// like the other client tests; the local e2e spec presses everything for real.
import * as fs from 'fs';
import * as path from 'path';
import { ONBOARDING_V2_OFFER, canBring, shortLabelFor, type OnboardingV2Answers, type PersonBrief } from '@rsn/shared';
import { answerSummary, questionFor } from '../../../../client/src/features/onboarding/flow';
import {
  ADD_COMPANY_TO, CONNECT_LINKEDIN_TO, EDIT_ANSWERS_TO, EDIT_PROFILE_TO, LINKEDIN_PROMPT, answerLines, linkedinPrompt, needsLinkedin,
  privateRows, youCanBring,
} from '../../../../client/src/features/reason/profile/your-profile-text';
import { personFacts } from '../../../../client/src/features/reason/human/profile-text';
import { linkedinBoxValue, linkedinSave } from '../../../../client/src/features/profile/linkedin-box';

const CLIENT = path.join(__dirname, '../../../../client/src');
// Working-tree files are CRLF on Windows; normalise so patterns match either way.
const read = (rel: string) => fs.readFileSync(path.join(CLIENT, rel), 'utf8').replace(/\r\n/g, '\n');
const page = () => read('features/reason/profile/YourProfilePage.tsx');
const editor = () => read('features/reason/profile/BannerEditor.tsx');
const banner = () => read('features/reason/human/ProfileBanner.tsx');
const human = () => read('features/reason/human/HumanProfilePage.tsx');
const more = () => read('features/reason/human/ProfileMoreMenu.tsx');
const form = () => read('features/profile/ProfilePage.tsx');
const app = () => read('App.tsx');
const api = () => read('features/reason/api.ts');
const UNBLOCK_TITLE_TEXT = 'Unblock this member?';
const UNBLOCK_BODY_TEXT = 'They will be able to message you again, and you may be matched together in future events.';
const count = (src: string, re: RegExp) => src.match(re)?.length ?? 0;

type Person = PersonBrief['person'];
const person = (over: Partial<Person> = {}): Person => ({
  id: '3f2b8a4e-1c9d-4e7a-b6f0-2a5c8d1e9f03', displayName: 'Nora None', firstName: 'Nora', lastName: 'None', avatarUrl: null,
  bannerUrl: null, bio: null, company: null, jobTitle: null, industry: null, location: null, linkedinUrl: null, websiteUrl: null, instagramUrl: null, xUrl: null, facebookUrl: null, languages: [],
  professionalRole: [], expertiseText: null, whatICanHelpWith: null, profileBadge: null, ...over,
});

// ── The banner picture ────────────────────────────────────────────────────────────────────────────
// Since the 30 Oct review (T3a) the banner is placed in the picture editor and cut on the server (2400 by 800 at 0.85,
// L1): picture-editor.test.ts for the editor, server/src/__tests__/routes/users-banner.test.ts for the cut.

// ── What the page says ────────────────────────────────────────────────────────────────────────────

describe('Your profile: what it says', () => {
  it('"What you can bring" is your offer, or your expertise when you have not written one, as others are shown it', () => {
    expect(youCanBring({ whatICanHelpWith: ' Intros to retail buyers ', expertiseText: 'pricing' })).toBe('Intros to retail buyers');
    expect(youCanBring({ whatICanHelpWith: '   ', expertiseText: ' pricing ' })).toBe('pricing');
    expect(youCanBring({ whatICanHelpWith: null, expertiseText: null })).toBeNull();
  });

  // Fix round 1: the box says "this is what members read", so it must be what the brief gives them, not the raw text.
  it('is cut at 160 characters, as the brief cuts it: 161 become 159 and an ellipsis', () => {
    expect(youCanBring({ whatICanHelpWith: 'a'.repeat(161), expertiseText: 'pricing' })).toBe(`${'a'.repeat(159)}…`);
    expect(youCanBring({ whatICanHelpWith: 'a'.repeat(160), expertiseText: null })).toBe('a'.repeat(160));
  });

  it('treats an offer with no letter or digit as none, as the brief does, and shows the expertise instead', () => {
    expect(youCanBring({ whatICanHelpWith: '.', expertiseText: ' pricing ' })).toBe('pricing');
    expect(youCanBring({ whatICanHelpWith: '…', expertiseText: '!!' })).toBeNull();
    expect(youCanBring({ whatICanHelpWith: '.', expertiseText: null })).toBeNull();
  });

  it('is the very rule the brief uses (canBring, in @rsn/shared), not a copy of it', () => {
    expect(read('features/reason/profile/your-profile-text.ts')).toMatch(/import \{ canBring, type OnboardingV2Answers, type PublicMember \} from '@rsn\/shared';/);
    expect(read('features/reason/profile/your-profile-text.ts')).toMatch(/return canBring\(card\);/);
    for (const card of [
      { whatICanHelpWith: 'Intros', expertiseText: 'x' }, { whatICanHelpWith: ' . ', expertiseText: 'b'.repeat(200) },
      { whatICanHelpWith: '🙂', expertiseText: '42' }, { whatICanHelpWith: null, expertiseText: '   ' },
    ]) expect(youCanBring(card)).toBe(canBring(card));
  });

  // Final review (C9): it showed the wording the matcher keeps ("students, interns and recent graduates"), and fell
  // back to the reason given on the request form. It shows the member's own answers, by their short labels, as screen 7
  // does, with their own words in quotes.
  const ANSWERS: OnboardingV2Answers = {
    lookingToMeet: ['meet_investors', 'meet_other'], meetOther: ' bakers who sell abroad ',
    hopingToFind: ['find_funding'], findOther: null, findSpecific: ' A lead investor for a seed round ',
    canOffer: ['offer_advice_mentoring'], offerOther: null, selfKinds: ['self_founder_owner'], selfOther: null,
  };
  const state = (answers: Partial<OnboardingV2Answers>, timezone: string | null = 'America/New_York') => ({
    answers: { ...ANSWERS, ...answers }, profile: { timezone },
  });

  it('"Only you see this": who you want to meet and what you are hoping to find as you answered them, and your time zone', () => {
    expect(privateRows(state({}))).toEqual([
      // Q1 (27 Nov 2026): your own words first, on a line of their own, then what you ticked.
      { label: 'Who you want to meet', lines: ['“bakers who sell abroad”', 'Investors'], empty: 'Not answered yet.' },
      { label: "What you're hoping to find", lines: ['Raising funding', '“A lead investor for a seed round”'], empty: 'Not answered yet.' },
      { label: 'Time zone', lines: ['America/New York'], empty: 'Not set yet.' },
    ]);
  });

  it('reads exactly as screen 7 does: the same summary, from the same catalogue', () => {
    const [meet, find] = privateRows(state({ lookingToMeet: ['meet_students_early_career', 'meet_founders_owners'], hopingToFind: ['find_customers', 'find_cofounder'], findSpecific: null }));
    expect(meet.lines.join(' · ')).toEqual(answerSummary(questionFor('q1')!, { ...ANSWERS, lookingToMeet: ['meet_students_early_career', 'meet_founders_owners'] }));
    expect(find.lines).toEqual([answerSummary(questionFor('q2')!, { ...ANSWERS, hopingToFind: ['find_customers', 'find_cofounder'] })]);
    // Never the matcher's wording for them.
    expect(JSON.stringify(privateRows(state({ lookingToMeet: ['meet_students_early_career'] })))).not.toMatch(/interns|recent graduates/);
  });

  // Fix round 1 (M-2): the profile form shows the same answers, by the same rule, for what you can offer too.
  it('answerLines: a question\'s answers as you gave them, the specific wish on its own line, and nothing for none', () => {
    expect(answerLines('q1', ANSWERS)).toEqual(['“bakers who sell abroad”', 'Investors']);
    expect(answerLines('q1', { ...ANSWERS, lookingToMeet: [], meetOther: 'potters in Porto' })).toEqual(['“potters in Porto”']);
    expect(answerLines('q1', { ...ANSWERS, meetOther: null })).toEqual(['Investors']);
    expect(answerLines('q2', ANSWERS)).toEqual(['Raising funding', '“A lead investor for a seed round”']);
    expect(answerLines('q3', { ...ANSWERS, canOffer: ['offer_advice_mentoring', 'offer_other'], offerOther: ' bread classes ' }))
      .toEqual([answerSummary(questionFor('q3')!, { ...ANSWERS, canOffer: ['offer_advice_mentoring', 'offer_other'], offerOther: ' bread classes ' })]);
    expect(answerLines('q3', ANSWERS)[0]).not.toMatch(/as an advisor and mentor/);
    expect(answerLines('q3', { ...ANSWERS, canOffer: [] })).toEqual([]);
    expect(answerLines('q2', { ...ANSWERS, hopingToFind: [], findSpecific: '  ' })).toEqual([]);
    // Your profile's private rows are made from it.
    const [meet, find] = privateRows(state({}));
    expect([meet.lines, find.lines]).toEqual([answerLines('q1', ANSWERS), answerLines('q2', ANSWERS)]);
  });

  it('says so when a question is not answered, or there is no time zone, and never falls back to anything else', () => {
    expect(privateRows(state({ lookingToMeet: [], meetOther: null, hopingToFind: [], findSpecific: '   ' }, null)).map((r) => r.lines))
      .toEqual([[], [], []]);
    // "Something else" with no words says nothing more than the label (Q3).
    expect(answerLines('q3', { ...ANSWERS, canOffer: ['offer_other'], offerOther: '  ' })).toEqual([shortLabelFor(ONBOARDING_V2_OFFER, 'offer_other')]);
    // Q1's old "Something else" tick with no words is no answer: it says nothing (27 Nov 2026).
    expect(privateRows(state({ lookingToMeet: ['meet_other'], meetOther: '  ' }))[0].lines).toEqual([]);
  });

  it('the LinkedIn card shows only while there is no LinkedIn on the card', () => {
    expect(needsLinkedin({ linkedinUrl: null })).toBe(true);
    expect(needsLinkedin({ linkedinUrl: '   ' })).toBe(true);
    expect(needsLinkedin({ linkedinUrl: 'https://linkedin.com/in/nora' })).toBe(false);
  });

  // Fix round 1 (M-3): any stored text hid the card, while the hero links only an https address on LinkedIn, so a junk or
  // http address left the member with neither a link nor the way to add one. The card follows the hero's own parse.
  // Shirley pilot S6: an http or bare LinkedIn profile address is linked now (in https), so it needs no card.
  it('the LinkedIn card shows whenever the hero has no LinkedIn link to show: text that is no LinkedIn link too', () => {
    for (const linkedinUrl of ['not a link', 'https://evil.example/in/nora', 'javascript:alert(1)']) {
      expect({ linkedinUrl, card: needsLinkedin({ linkedinUrl }) }).toEqual({ linkedinUrl, card: true });
    }
    for (const linkedinUrl of ['https://www.linkedin.com/in/nora', 'https://www.linkedin.com/in/jane?utm_source=share&utm_medium=ios_app', 'https://uk.linkedin.com/in/nora/', 'http://www.linkedin.com/in/nora', 'linkedin.com/in/nora']) {
      expect({ linkedinUrl, card: needsLinkedin({ linkedinUrl }) }).toEqual({ linkedinUrl, card: false });
    }
    // The very parse the hero links with.
    for (const linkedinUrl of [null, 'http://www.linkedin.com/in/nora', 'https://www.linkedin.com/in/nora', 'junk']) {
      expect(needsLinkedin({ linkedinUrl })).toBe(personFacts(person({ linkedinUrl })).linkedin === null);
    }
  });

  // Final review (C2): "Edit answers" opened the first question alone, a dead end. It opens screen 7, with every
  // answer's [Edit].
  it('every link goes where the brief says, and Edit answers opens every answer, on screen 7', () => {
    expect([EDIT_PROFILE_TO, EDIT_ANSWERS_TO, ADD_COMPANY_TO, CONNECT_LINKEDIN_TO])
      .toEqual(['/profile/edit', '/onboarding?edit=profile', '/entities?create=1', '/profile/edit#linkedin']);
  });

  it('the hero lists the industry, then the location, then the roles, at most four, on your page and on everyone else\'s', () => {
    expect(personFacts(person({ industry: 'Fintech', location: ' Berlin, DE ', professionalRole: ['Investor', 'Advisor'] })).tags)
      .toEqual(['Fintech', 'Berlin, DE', 'Investor', 'Advisor']);
    expect(personFacts(person({ industry: null, location: 'Lisbon', professionalRole: ['A', 'B', 'C', 'D'] })).tags)
      .toEqual(['Lisbon', 'A', 'B', 'C']);
    expect(personFacts(person({ location: '  ' })).tags).toEqual([]);
  });
});

// ── The page ──────────────────────────────────────────────────────────────────────────────────────

describe('Your profile: the page', () => {
  it('/profile is the new page and the old form moved to /profile/edit, ahead of /profile/:userId', () => {
    expect(app()).toMatch(/<Route path="\/profile" element=\{<YourProfilePage \/>\} \/>/);
    expect(app()).toMatch(/<Route path="\/profile\/edit" element=\{<ProfilePage \/>\} \/>/);
    expect(app()).toMatch(/<Route path="\/profile\/:userId" element=\{<PublicProfilePage \/>\} \/>/);
    expect(app().indexOf('path="/profile/edit"')).toBeLessThan(app().indexOf('path="/profile/:userId"'));
  });

  it('the hero is your card from GET /people/me/card, and the private part is your answers (GET /onboarding/v2/state), both refreshed by user:<you>', () => {
    expect(api()).toMatch(/export const fetchMyCard = \(\) => api\.get\('\/people\/me\/card'\)/);
    expect(count(page(), /\buseQuery\(/g)).toBe(1);
    expect(count(page(), /meta: \{ entities: me \? \[E\.user\(me\)\] : \[\] \}/g)).toBe(1);
    expect(page()).toMatch(/queryFn: fetchMyCard,/);
    // The onboarding's own state, the one screen 7 reads: its query is pinned to user:<you> in onboarding-v2-screens.
    expect(page()).toMatch(/import \{ useOnboardingV2State \} from '@\/features\/onboarding\/useOnboardingV2';/);
    expect(page()).toMatch(/const answers = useOnboardingV2State\(\);/);
    expect(page()).toMatch(/privateRows\(answers\.data\)/);
    // Nothing reads GET /users/me for this page any more, so its key and its call are gone.
    expect(api()).not.toMatch(/fetchMyProfile|myProfile:/);
    for (const src of [page(), editor()]) expect(src).not.toMatch(/setQueryData|refetchInterval|setInterval/);
  });

  it('opens its two columns by the width of the page beside the sidebar, so the panel never squeezes the card at 1024 or 1280', () => {
    const hero = read('features/reason/human/ProfileHero.tsx');
    expect(hero).toMatch(/shell: 'grid grid-cols-\[minmax\(0,1fr\)\][^']* min-\[1213px\]:grid-cols-\[minmax\(0,1fr\)_330px\] min-\[1432px\]:grid-cols-\[minmax\(0,1fr\)_380px\]',/);
    expect(page()).toMatch(/<HeroFrame\s+fit="shell"/);
  });

  it('has the same look as the Human Profile hero: it is drawn by the same frame', () => {
    expect(page()).toMatch(/import \{ DarkPanel, HeroFrame, NoteBox, Offer \} from '\.\.\/human\/ProfileHero';/);
    // What you can bring sits in the very box other members read it in.
    expect(page()).toMatch(/<Offer label="They can bring" text=\{bring\} \/>/);
    expect(page()).toMatch(/<HeroFrame\b/);
    expect(page()).toMatch(/personFacts\(card\.data\)/);
  });

  it('has the section headed "Only you see this", the two edit links, and your entities with "Add your company"', () => {
    expect(count(page(), />Only you see this</g)).toBe(1);
    expect(page()).toMatch(/to=\{EDIT_PROFILE_TO\}/);
    expect(page()).toMatch(/to=\{EDIT_ANSWERS_TO\}/);
    expect(page()).toMatch(/>Edit profile</);
    expect(page()).toMatch(/>Edit answers</);
    // Task 11 (item 5): the company placeholder is your entities now, with the same link (pinned in reason-entities-pages).
    expect(page()).toMatch(/<ProfileEntities \/>/);
    const entities = read('features/reason/entities/ProfileEntities.tsx');
    expect(entities).toMatch(/to=\{ADD_COMPANY_TO\}/);
    expect(entities).toMatch(/>Add your company</);
  });

  // Shirley pilot S6 (RSN 13): "connect LinkedIn" while there is none, "needs fixing" while what is saved opens nothing.
  it('shows "Optimize your profile: connect LinkedIn" only when there is no LinkedIn, and "needs fixing" for one nobody can open', () => {
    expect(page()).toMatch(/const linkedin = linkedinPrompt\(card\.data\);/);
    expect(page()).toMatch(/\{linkedin && \(/);
    expect(page()).toMatch(/\{LINKEDIN_PROMPT\[linkedin\]\.title\}/);
    expect(page()).toMatch(/to=\{CONNECT_LINKEDIN_TO\}/);
    expect(linkedinPrompt({ linkedinUrl: null })).toBe('missing');
    expect(linkedinPrompt({ linkedinUrl: '  ' })).toBe('missing');
    expect(linkedinPrompt({ linkedinUrl: 'not a link' })).toBe('fix');
    expect(linkedinPrompt({ linkedinUrl: 'http://linkedin.com/in/nora' })).toBeNull();
    expect(LINKEDIN_PROMPT.missing.title).toBe('Optimize your profile: connect LinkedIn');
    expect(LINKEDIN_PROMPT.fix.title).toBe('Your LinkedIn link needs fixing');
  });

  it('side by side, the company card and "Only you see this" keep their own heights: no blank card beside the answers', () => {
    expect(page()).toMatch(/min-\[981px\]:grid-cols-2 min-\[981px\]:items-start/);
  });

  it('has a loading, an error and an empty state', () => {
    expect(page()).toMatch(/aria-busy="true"/);
    expect(page()).toMatch(/We could not load your profile just now\./);
    expect(page()).toMatch(/onClick=\{\(\) => void card\.refetch\(\)\}/);
    expect(page()).toMatch(/row\.lines\.length \? row\.lines\.map\(/);
    expect(page()).toMatch(/: <dd className="[^"]*">\{row\.empty\}<\/dd>/);
    expect(page()).toMatch(/onClick=\{\(\) => void answers\.refetch\(\)\}/);
  });

  it('says "event", never "session", and uses neither a failing grey nor red text', () => {
    for (const src of [page(), editor(), banner(), more(), read('features/reason/human/useBlockedByYou.ts')]) {
      expect(src).not.toMatch(/\bsessions?\b/i);
      expect(src).not.toMatch(/#7b8190|#8b8f96/i);
      expect(src).not.toMatch(/(?<![\w-])text-reason-red(?!-hover)/);
    }
  });
});

describe('Your profile: the banner', () => {
  // 30 Oct review (T3a): the pencil replaced "Change banner"; the banner is placed in the picture editor and cut on the server.
  it('the pencil opens the picture editor, which sends PUT /users/me/banner; Remove asks first, then sends DELETE', () => {
    expect(api()).toMatch(/export const savePictureRequest = \(kind: PictureKind, body: PictureBody\) => api\.put\(`\/users\/me\/\$\{kind\}`, body\);/);
    expect(api()).toMatch(/export const removeBannerRequest = \(\) => api\.delete\('\/users\/me\/banner'\);/);
    expect(editor()).toMatch(/const banner = useMemberPicture\('banner'\);/);
    // Shirley pilot S6 (RSN 13): the pencil is named "Change banner", the control with none "Add banner".
    expect(editor()).toMatch(/<PencilButton label="Change banner" onClick=\{banner\.edit\} disabled=\{busy\} \/>/);
    expect(editor()).toMatch(/<PictureEditor \{\.\.\.banner\.editor\} \/>/);
    expect(editor()).toMatch(/title="Remove your banner\?"/);
    expect(editor()).toMatch(/mutationFn: removeBannerRequest/);
    // The file is checked before it is read, and the same file can be chosen again after a failure (in the editor).
    const pictureEditor = read('components/picture/PictureEditor.tsx');
    // T15 review M6: with how the picture is named (still "your {name}" for a member's).
    expect(pictureEditor).toMatch(/pictureFileProblem\(file, name, named\)/);
    expect(pictureEditor).toMatch(/e\.target\.value = '';/);
    expect(pictureEditor).toMatch(/accept=\{PICTURE_TYPES\.join\(','\)\}/);
  });

  it('after a change it refreshes your card and your profile, and keeps its button busy until they are in', () => {
    expect(count(editor(), /return qc\.invalidateQueries\(\{ queryKey: reasonKeys\.mine \}\);/g)).toBe(1);
    expect(read('components/picture/useMemberPicture.ts')).toMatch(/await Promise\.all\(\[\s*qc\.invalidateQueries\(\{ queryKey: reasonKeys\.mine \}\)/);
    expect(editor()).toMatch(/networkMode: 'always'/);
    expect(editor()).toMatch(/addToast\(errorMessage\(err, /);
  });

  it('a picture that fails to load draws the default banner, the way a failed photo draws initials', () => {
    expect(banner()).toMatch(/const \[failedSrc, setFailedSrc\] = useState<string \| null>\(null\);/);
    expect(banner()).toMatch(/onError=\{\(\) => setFailedSrc\(src\)\}/);
    expect(banner()).toMatch(/bg-gradient-to-r from-\[#1a1a2e\] via-\[#3a1f3d\] to-reason-red/);
    expect(banner()).toMatch(/aspect-\[3\/1\]/);
  });

  it('the Human Profile draws the person\'s banner, and your page draws yours, with the same component', () => {
    expect(human()).toMatch(/<ProfileBanner src=\{brief\.person\.bannerUrl\} \/>/);
    expect(editor()).toMatch(/<ProfileBanner src=\{bannerUrl\}>/);
  });
});

// ── The Human Profile's More menu ──────────────────────────────────────────────────────────────────

describe('Human Profile: More, with Block member and Report member', () => {
  it('sits in the header while a profile is on screen', () => {
    expect(human()).toMatch(/<ProfileMoreMenu\b/);
    expect(more()).toMatch(/aria-expanded=\{open\}/);
    expect(more()).toMatch(/aria-label="More"/);
    // 11 Nov 2026 (Shirley Palmer's item 16): the words, from the one place every safety entry point reads them.
    expect(more()).toMatch(/>\{BLOCK_MEMBER\}</);
    expect(more()).toMatch(/>\{REPORT_MEMBER\}</);
  });

  it('Block says what it does before it is done (11 Nov 2026), asked in the page, and makes its call', () => {
    // T2 (1 Nov 2026): asked in the page (ConfirmDialog through useConfirm) rather than window.confirm.
    // From a profile there may be no conversation: the profile's wording says "any conversation" (fix round 1).
    expect(human()).toContain("await ask({ title: blockTitle(name), body: blockConsequence(name, 'profile'), confirmLabel: 'Block', tone: 'danger' })");
    expect(api()).toMatch(/export const blockMember = \(userId: string\) => api\.post\(`\/users\/\$\{memberSegment\(userId\)\}\/block`\);/);
    expect(human()).toMatch(/mutationFn: \(\) => blockMember\(userId\)/);
  });

  it('Report opens the old public profile\'s report dialog, and the move bar steps aside while it is open', () => {
    expect(human()).toMatch(/<ReportUserModal\b/);
    expect(human()).toMatch(/const showBar = !hideBar && !connected;/);
    expect(human()).toMatch(/\{showBar && \(/);
    expect(human()).toMatch(/hideBar=\{reportOpen\}/);
  });

  it('"also block" in the report dialog leaves the profile once, and is cleared for the next profile the page shows', () => {
    expect(human()).toMatch(/onBlocked=\{\(\) => setBlockedInReport\(true\)\}/);
    expect(human()).toMatch(/const closeReport = \(\) => \{\s*setReportOpen\(false\);\s*setBlockedInReport\(false\);\s*if \(blockedInReport\) leaveBlocked\(\);\s*\};/);
  });

  it('the brief also listens for blocks, so a block in either direction takes the profile away without a refresh', () => {
    expect(human()).toMatch(/entities: me && userId \? \[E\.user\(me\), E\.user\(userId\), E\.userInvites\(me\), E\.userDms\(me\), E\.userBlocks\(me\), E\.userEntities\(userId\), E\.userEntities\(me\)\] : \[\]/);
  });

  // Fix round 1: a profile you blocked is a 404, so Unblock cannot live on the profile or in More. Without it on the
  // notice, a block could not be undone once every people link opens the Human Profile.
  it('a profile YOU blocked says so on its notice and offers Unblock, asking first; the plain notice stays for anyone else', () => {
    const hook = read('features/reason/human/useBlockedByYou.ts');
    expect(human()).toMatch(/const blocked = useBlockedByYou\(userId, me, view === 'unavailable' && validId\);/);
    expect(human()).toMatch(/view === 'unavailable' && blocked\.blockedByYou \? \(\s*<Notice title="You blocked this member\."/);
    expect(human()).toMatch(/onClick=\{blocked\.askToUnblock\}/);
    expect(human()).toMatch(/\{blocked\.unblocking \? 'Unblocking\.\.\.' : 'Unblock'\}/);
    expect(count(human(), /This profile is not available\./g)).toBe(1);
    // The skeleton stays while the answer is on its way, so the plain notice never flashes first.
    expect(human()).toMatch(/view === 'loading' \|\| \(view === 'unavailable' && blocked\.checking\)/);
    // Asked only about a member id, only while "not available" is on screen, and refreshed by any block or unblock.
    expect(hook).toMatch(/queryFn: \(\) => fetchBlockStatus\(userId\),\s*enabled: asking && !!me,/);
    expect(hook).toMatch(/meta: \{ entities: me \? \[E\.userBlocks\(me\)\] : \[\] \}/);
    expect(hook).toMatch(/blockedByYou: status\.data\?\.hasBlocked === true/);
    // The old profile unblocked at once; now a question comes first, in the dialog Block uses.
    // T2 (1 Nov 2026): the question is a ConfirmDialog in the page, never window.confirm, and the page renders it.
    expect(hook).toMatch(/if \(await ask\(\{ title: UNBLOCK_TITLE, body: UNBLOCK_BODY, confirmLabel: 'Unblock' \}\)\) unblock\.mutate\(\);/);
    expect(`${UNBLOCK_TITLE_TEXT} ${UNBLOCK_BODY_TEXT}`).toBe('Unblock this member? They will be able to message you again, and you may be matched together in future events.');
    expect(hook).toContain(`const UNBLOCK_TITLE = '${UNBLOCK_TITLE_TEXT}';`);
    expect(hook).toContain(`const UNBLOCK_BODY = '${UNBLOCK_BODY_TEXT}';`);
    expect(human()).toContain('{blocked.confirmDialog}');
    expect(hook).toMatch(/mutationFn: \(\) => unblockMember\(userId\)/);
    // Final review (C8): said plainly, as the profile comes back on screen.
    expect(hook).toMatch(/addToast\('Unblocked\.', 'success'\);/);
    // The refresh is returned, so Unblock stays busy until the brief is back and the profile is on screen.
    expect(hook).toMatch(/return qc\.invalidateQueries\(\{ queryKey: reasonKeys\.all \}\);/);
    expect(hook).toMatch(/onError: \(err\) => addToast\(errorMessage\(err, /);
    expect(api()).toMatch(/export const unblockMember = \(userId: string\) => api\.delete\(`\/users\/\$\{memberSegment\(userId\)\}\/block`\);/);
    expect(api()).toMatch(/api\.get\(`\/users\/\$\{memberSegment\(userId\)\}\/block-status`\)/);
  });

  it('keeps the promise Messages makes when you block someone ("You can unblock them from their profile.")', () => {
    expect(read('components/safety/safety-words.ts')).toMatch(/You can unblock them from the conversation or their profile\./);
    expect(read('features/messages/MessagesPage.tsx')).toContain('body: blockConsequence(name)');
    expect(human()).toMatch(/<Notice title="You blocked this member\."[\s\S]*?'Unblock'/);
  });

  it('closes on Escape or a tap outside it, like the account menu', () => {
    expect(more()).toMatch(/e\.key !== 'Escape'/);
    expect(more()).toMatch(/addEventListener\('pointerdown', onOutside\)/);
  });
});

// ── The old form, at /profile/edit ─────────────────────────────────────────────────────────────────

describe('the old form at /profile/edit', () => {
  it('has a way back to your profile', () => {
    expect(form()).toMatch(/<Link to="\/profile"[^>]*>[\s\S]*?Back to your profile[\s\S]*?<\/Link>/);
  });

  it('has the LinkedIn field the LinkedIn card links to, and takes you to it', () => {
    expect(form()).toMatch(/id="linkedin"/);
    expect(form()).toMatch(/hash === '#linkedin'/);
    expect(form()).toMatch(/scrollIntoView\(/);
  });

  // Fix round 1: at 360px a long name or e-mail squeezed the photo into a thin oval and could push the card sideways.
  it('the form\'s header keeps the photo round at any width, and a long name or e-mail wraps beside it', () => {
    expect(form()).toMatch(/<div className="relative shrink-0">\s*\{user\.avatarUrl \?/);
    expect(form()).toMatch(/<div className="min-w-0 \[overflow-wrap:anywhere\]">\s*<p className="text-lg font-semibold text-\[#1a1a2e\]">\{user\.displayName \|\| 'Set your name'\}<\/p>/);
  });

  it('the Google photo comes back to the form, where its outcome is read', () => {
    expect(form()).toMatch(/api\.post\('\/auth\/google\/photo-state', \{ redirect: '\/profile\/edit' \}\)/);
  });

  // Final review (C2): the next save of the answers writes over these three, and no search ever reads them, so a change
  // made here was lost. They are shown as they are, with the way to the answers.
  const ANSWER_FIELDS = ['whatICanHelpWith', 'whoIWantToMeet', 'myIntent'];
  it('"What I can help with", "Who I want to meet" and "My intent" are shown, not edited, with Edit answers beside them', () => {
    for (const field of ANSWER_FIELDS) {
      expect(form()).not.toMatch(new RegExp(`register\\('${field}'\\)`));
      // Fix round 1 (M-2): never the stored text, which is the matcher's wording for them.
      expect(form()).not.toMatch(new RegExp(`user\\.${field}\\b`));
    }
    // The member's own answers, by the rule Your profile uses: Q3, Q1 and Q2, from the onboarding's own state.
    for (const [label, step] of [['What I can help with', 'q3'], ['Who I want to meet', 'q1'], ['My intent', 'q2']]) {
      expect(form()).toContain(`{ label: '${label}', icon: `);
      expect(form()).toMatch(new RegExp(`label: '${label}', icon: \\w+, step: '${step}' \\}`));
    }
    expect(form()).toMatch(/import \{ EDIT_ANSWERS_TO, answerLines \} from '@\/features\/reason\/profile\/your-profile-text';/);
    expect(form()).toMatch(/import \{ useOnboardingV2State \} from '@\/features\/onboarding\/useOnboardingV2';/);
    expect(form()).toMatch(/const lines = answerLines\(step, state\.data\.answers\);/);
    expect(form()).toMatch(/<Link to=\{EDIT_ANSWERS_TO\} className="[^"]*\bmin-h-\[44px\][^"]*">Edit answers<\/Link>/);
    expect(form()).toMatch(/\(lines\.length \? lines : \['Not answered yet\.'\]\)/);
    // Loading and a failed load each say so; a failed one can be tried again.
    expect(form()).toMatch(/aria-busy="true"/);
    expect(form()).toMatch(/We could not load your answers just now\./);
    expect(form()).toMatch(/onClick=\{\(\) => void state\.refetch\(\)\}/);
    // The two that only this form writes stay editable.
    for (const field of ['whatICareAbout', 'whyIWantToMeet']) expect(form()).toMatch(new RegExp(`register\\('${field}'\\)`));
  });

  // Final review (C5): the form's own clean-up turned "linkedin.com/in/jane" into
  // "https://linkedin.com/in/linkedin.com/in/jane" and kept share queries. Your profile's "connect LinkedIn" card sends
  // members here, so it uses the request form's clean-up (normalizeLinkedinInput, run in join-form-linkedin.test.ts).
  it('the LinkedIn field is cleaned up by the request form\'s own rule, and a link that is not a profile is said next to the field', () => {
    const submit = form().slice(form().indexOf('const onSubmit = async'), form().indexOf('if (!user) return null;'));
    expect(form()).toMatch(/import \{ LINKEDIN_LINK_HELP \} from '@\/features\/auth\/linkedin-link';/);
    expect(form()).not.toMatch(/normalizeLinkedInUrl|isValidLinkedInUrl|https:\/\/linkedin\.com\/in\/\$\{/);
    expect(read('features/profile/linkedin-box.ts')).toMatch(/import \{ normalizeLinkedinInput \} from '\.\.\/auth\/linkedin-link';/);
    expect(submit).toMatch(/if \(linkedin\.kind === 'refuse'\) \{\s*setError\('linkedinUrl', \{ message: LINKEDIN_LINK_HELP \}, \{ shouldFocus: true \}\);\s*return;\s*\}/);
    // Said under the field, never as a toast, and the field says it is the one that is wrong.
    expect(submit).not.toMatch(/addToast\([^)]*LinkedIn/);
    expect(form()).toMatch(/aria-invalid=\{errors\.linkedinUrl \? true : undefined\}/);
    expect(form()).toMatch(/aria-describedby=\{errors\.linkedinUrl \? 'linkedin-error' : undefined\}/);
    expect(form()).toMatch(/<p id="linkedin-error" role="alert"[^>]*>\{errors\.linkedinUrl\.message\}<\/p>/);
  });

  // Fix round 1 (I-1): the box showed a stored address with only its prefix taken off, and every save checked it, so a
  // stored share link (or ?originalSubdomain=, a #section, a page under the profile) refused every save until the member
  // edited a field they never touched.
  const SHARE = 'https://www.linkedin.com/in/jane?utm_source=share&utm_medium=ios_app';
  const STORED_FORMS = [
    [SHARE, 'jane'],
    ['https://www.linkedin.com/in/stefan/?originalSubdomain=de', 'stefan'],
    ['https://www.linkedin.com/in/jane#about', 'jane'],
    ['https://www.linkedin.com/in/jane/details/experience', 'jane'],
  ] as const;
  it.each(STORED_FORMS)('a stored %s shows its name, %s, in the box', (stored, name) => {
    expect(linkedinBoxValue(stored)).toBe(name);
  });
  it('the box shows the plain stored name as it is, nothing for none, and anything that does not open as a LinkedIn link as it is stored, to be put right', () => {
    expect(linkedinBoxValue('https://www.linkedin.com/in/Jane-Doe')).toBe('Jane-Doe');
    expect(linkedinBoxValue('https://uk.linkedin.com/in/jane/')).toBe('jane');
    for (const none of [null, undefined, '', '   ']) expect(linkedinBoxValue(none)).toBe('');
    // Shirley pilot S6: an http or bare LinkedIn profile address opens now, so the box shows its name too.
    expect(linkedinBoxValue('http://www.linkedin.com/in/jane')).toBe('jane');
    expect(linkedinBoxValue('linkedin.com/in/jane')).toBe('jane');
    for (const odd of ['not a link', 'https://evil.example/in/jane', 'https://www.linkedin.com/company/acme']) {
      expect({ odd, shown: linkedinBoxValue(odd) }).toEqual({ odd, shown: odd });
    }
  });
  it('a save checks and sends the box only when the member changed it: an untouched stored address never blocks a save and is never rewritten', () => {
    for (const [stored] of STORED_FORMS) expect(linkedinSave(linkedinBoxValue(stored), false)).toEqual({ kind: 'keep' });
    // Even text that is no link at all, left as it was, never stops another field being saved.
    expect(linkedinSave('not a link', false)).toEqual({ kind: 'keep' });
    expect(linkedinSave('ada-lovelace', true)).toEqual({ kind: 'send', url: 'https://www.linkedin.com/in/ada-lovelace' });
    expect(linkedinSave(`linkedin.com/in/jane?utm_source=share`, true)).toEqual({ kind: 'send', url: 'https://www.linkedin.com/in/jane' });
    expect(linkedinSave('   ', true)).toEqual({ kind: 'send', url: '' });
    expect(linkedinSave('facebook.com/jane', true)).toEqual({ kind: 'refuse' });
  });
  it('the form fills the box with that rule, and a save sends LinkedIn only when react-hook-form has the field as changed', () => {
    const submit = form().slice(form().indexOf('const onSubmit = async'), form().indexOf('if (!user) return null;'));
    expect(form()).toMatch(/linkedinUrl: linkedinBoxValue\(user\.linkedinUrl\),/);
    expect(form()).toMatch(/formState: \{ isSubmitting, isDirty, errors, dirtyFields \}/);
    expect(submit).toMatch(/const \{ profileLine, linkedinUrl: typedLinkedin, websiteUrl, instagramUrl, xUrl, facebookUrl, \.\.\.fields \} = data;/);
    expect(submit).toMatch(/const linkedin = linkedinSave\(typedLinkedin, !!dirtyFields\.linkedinUrl\);/);
    expect(submit).toMatch(/api\.put\('\/users\/me', \{\s*\.\.\.fields,\s*\.\.\.\(linkedin\.kind === 'send' \? \{ linkedinUrl: linkedin\.url \} : \{\}\),\s*\.\.\.socialBody,/);
    expect(submit).not.toMatch(/\.\.\.data\b/);
  });

  it('a save on the form never sends those three, so it never writes over the answers', () => {
    const submit = form().slice(form().indexOf('const onSubmit = async'), form().indexOf('if (!user) return null;'));
    expect(submit).toMatch(/api\.put\('\/users\/me', \{/);
    for (const field of ANSWER_FIELDS) expect(submit).not.toContain(field);
    const fields = form().slice(form().indexOf('interface ProfileForm {'), form().indexOf('}', form().indexOf('interface ProfileForm {')));
    for (const field of ANSWER_FIELDS) expect(fields).not.toContain(field);
  });
});
