// ─── "You should meet …" (Shradha, 11 Dec 2026): the pure rules ───────────────────────────────────────────────
// Which For You person is emailed (a strong match only, never one already asked, saved or emailed before), whether
// the email goes now, later the same day, or not today, and what it says.

import {
  SUGGESTION_HOUR, SUGGESTION_WEEKDAYS, decideSuggestionSend, pickSuggestion, suggestionEmailData, type SuggestionCandidate,
} from '../../../services/notification-email/person-suggestion.rules';

const strong = (userId: string, over: Partial<SuggestionCandidate> = {}): SuggestionCandidate => ({
  userId, displayName: `Name ${userId}`, avatarUrl: null, professionalRole: 'Author', company: null,
  theyCanBring: null, saved: false, strength: 'strong', reason: 'You are both authors', pokeStatus: null, ...over,
});

describe('which person is emailed', () => {
  it('the first strong match, in For You order', () => {
    expect(pickSuggestion([strong('a'), strong('b')], new Set())?.userId).toBe('a');
  });

  it('never a close match: the email names only people For You calls a strong fit', () => {
    expect(pickSuggestion([strong('a', { strength: 'close' }), strong('b')], new Set())?.userId).toBe('b');
    expect(pickSuggestion([strong('a', { strength: 'close' })], new Set())).toBeNull();
  });

  it('never someone with a request either way, someone saved, or someone emailed about before', () => {
    const list = [
      strong('asked', { pokeStatus: 'pending' }),
      strong('connected', { pokeStatus: 'accepted' }),
      strong('saved', { saved: true }),
      strong('emailed'),
      strong('fresh'),
    ];
    expect(pickSuggestion(list, new Set(['emailed']))?.userId).toBe('fresh');
  });

  it('nobody left is nobody, not a weaker pick', () => {
    expect(pickSuggestion([], new Set())).toBeNull();
    expect(pickSuggestion([strong('emailed')], new Set(['emailed']))).toBeNull();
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

  it('names the person, their role and company, the reason and what they can bring, and links to their profile', () => {
    const d = suggestionEmailData('Ana', strong('u1', { displayName: 'Stefan Avivson', company: 'Mister Raw', theyCanBring: 'Book publishing' }), urls);
    expect(d).toEqual({
      recipientName: 'Ana',
      personName: 'Stefan Avivson',
      personFirstName: 'Stefan',
      roleLine: 'Author · Mister Raw',
      reason: 'You are both authors',
      theyCanBring: 'Book publishing',
      avatarUrl: null,
      profileUrl: 'https://app.rsn.network/people/u1?from=For%20You',
      forYouUrl: 'https://app.rsn.network/',
      settingsUrl: 'https://app.rsn.network/settings',
      unsubscribeUrl: 'https://api/x',
    });
  });

  it('a blank name reads "A member", and blank lines are left out rather than drawn empty', () => {
    const d = suggestionEmailData('Ana', strong('u1', { displayName: '  ', professionalRole: ' ', company: null, reason: ' ', theyCanBring: '' }), urls);
    expect(d.personName).toBe('A member');
    expect(d.personFirstName).toBe('A member');
    expect(d.roleLine).toBeNull();
    expect(d.reason).toBeNull();
    expect(d.theyCanBring).toBeNull();
  });

  it('only an https photo is shown (an email never loads a plain-http or odd address)', () => {
    expect(suggestionEmailData('Ana', strong('u1', { avatarUrl: 'https://res.cloudinary.com/x.jpg' }), urls).avatarUrl).toBe('https://res.cloudinary.com/x.jpg');
    expect(suggestionEmailData('Ana', strong('u1', { avatarUrl: 'http://x/y.jpg' }), urls).avatarUrl).toBeNull();
    expect(suggestionEmailData('Ana', strong('u1', { avatarUrl: 'javascript:alert(1)' }), urls).avatarUrl).toBeNull();
  });
});
