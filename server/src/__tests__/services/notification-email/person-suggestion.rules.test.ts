// ─── "You should meet …" (Shradha, 11 Dec 2026): the pure rules ───────────────────────────────────────────────
// Who may be emailed about (never one already asked, saved or emailed before), whether the email goes now, later the
// same day, or not today, and what it says. Why it goes: person-reason.rules.test.ts.

import {
  SUGGESTED_PER_WEEK, SUGGESTION_HOUR, SUGGESTION_WEEKDAYS, decideSuggestionSend, maySuggest, suggestionEmailData, type SuggestionCandidate,
} from '../../../services/notification-email/person-suggestion.rules';

const person = (userId: string, over: Partial<SuggestionCandidate> = {}): SuggestionCandidate => ({
  userId, displayName: `Name ${userId}`, avatarUrl: null, professionalRole: 'Author', company: null, saved: false, pokeStatus: null, ...over,
});

describe('who may be emailed about', () => {
  it('never someone with a request either way, someone saved, or someone emailed about before; the rest in For You order', () => {
    const list = [
      person('asked', { pokeStatus: 'pending' }),
      person('connected', { pokeStatus: 'accepted' }),
      person('saved', { saved: true }),
      person('emailed'),
      person('b'),
      person('a'),
    ];
    expect(maySuggest(list, new Set(['emailed'])).map((p) => p.userId)).toEqual(['b', 'a']);
    expect(maySuggest([], new Set())).toEqual([]);
  });

  it('one person is named to a few members a week, not to everybody', () => {
    expect(SUGGESTED_PER_WEEK).toBe(3);
  });
});

describe('when it goes', () => {
  it('twice a week, Tuesday and Thursday, from 10:00 on the member\'s own clock (Monday is the weekly digest)', () => {
    expect(SUGGESTION_WEEKDAYS).toEqual([2, 4]);
    expect(SUGGESTION_HOUR).toBe(10);
  });

  it('a member on REASON right now, who asked to be emailed only while away, is tried again later the same day', () => {
    expect(decideSuggestionSend({ awayOnly: true, onlineNow: true, sentToday: 0, dailyMax: 3 })).toBe('later');
  });

  it('a member who wants emails straight away gets it while online too', () => {
    expect(decideSuggestionSend({ awayOnly: false, onlineNow: true, sentToday: 0, dailyMax: 3 })).toBe('send');
  });

  it('counts towards "Most emails a day": a member at their limit gets none that day', () => {
    expect(decideSuggestionSend({ awayOnly: true, onlineNow: false, sentToday: 3, dailyMax: 3 })).toBe('skip');
    expect(decideSuggestionSend({ awayOnly: true, onlineNow: false, sentToday: 1, dailyMax: 1 })).toBe('skip');
    expect(decideSuggestionSend({ awayOnly: true, onlineNow: false, sentToday: 2, dailyMax: 3 })).toBe('send');
  });
});

describe('what it says', () => {
  const urls = { clientUrl: 'https://app.rsn.network', settingsUrl: 'https://app.rsn.network/settings', unsubscribeUrl: 'https://api/x' };

  const why = { reason: 'You want help with your first book. Stefan has published three.', theirWords: 'published three books' };

  it('names the person, their role and company, the reason and their own words, and links to their profile', () => {
    const d = suggestionEmailData('Ana', person('u1', { displayName: 'STEFAN AVIVSON', company: 'Mister Raw' }), why, urls);
    expect(d).toEqual({
      recipientName: 'Ana',
      personName: 'Stefan Avivson',
      personFirstName: 'Stefan',
      roleLine: 'Author · Mister Raw',
      ...why,
      avatarUrl: null,
      profileUrl: 'https://app.rsn.network/people/u1?from=For%20You',
      forYouUrl: 'https://app.rsn.network/',
      settingsUrl: 'https://app.rsn.network/settings',
      unsubscribeUrl: 'https://api/x',
    });
  });

  it('a blank name reads "A member", and a blank role line is left out rather than drawn empty', () => {
    const d = suggestionEmailData('Ana', person('u1', { displayName: '  ', professionalRole: ' ' }), why, urls);
    expect(d.personName).toBe('A member');
    expect(d.personFirstName).toBe('A member');
    expect(d.roleLine).toBeNull();
  });

  it('only an https photo is shown (an email never loads a plain-http or odd address)', () => {
    const photo = (avatarUrl: string) => suggestionEmailData('Ana', person('u1', { avatarUrl }), why, urls).avatarUrl;
    expect(photo('https://res.cloudinary.com/x.jpg')).toBe('https://res.cloudinary.com/x.jpg');
    expect(photo('http://x/y.jpg')).toBeNull();
    expect(photo('javascript:alert(1)')).toBeNull();
  });
});
