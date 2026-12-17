// ─── The reason in "You should meet …" (Stefan, 17 Dec 2026: "So this is a problem"): the pure rules ──────────────
// Only the member's own typed words and the other person's public card are ever read; a reason is accepted only when
// the words it rests on are really there, on both sides, and say more than "founder".

import {
  acceptReason, cardForReason, ownWords, reasonRequest, tidyName, type ReasonAnswer, type ReasonCard,
} from '../../../services/notification-email/person-reason.rules';
import { MEET_V2_SIGNALS, FIND_V2_SIGNALS, OFFER_V2_TEXT } from '../../../services/matching/option-signals';

const TICKS = Object.values(MEET_V2_SIGNALS).map((s) => s.wantText).join('; ');
const FIND_TICKS = Object.values(FIND_V2_SIGNALS).map((s) => s.intentText).filter(Boolean).join('; ');
const brice = {
  whoIWantToMeet: `I'd like to meet experienced B2B sales professionals who know customer acquisition; ${TICKS}`,
  myIntent: `${FIND_TICKS}; I'm building DocMetrics, a tool for B2B salespeople`,
  whyIWantToMeet: 'Building alone makes it hard to get honest perspectives.',
};
const row = {
  userId: 'kim', displayName: 'Kim Vale', professionalRole: ['Founder', 'Advisor'], jobTitle: 'CEO', company: 'Vale Sales',
  industry: 'Sales training', expertiseText: 'I ran B2B sales teams for 12 years.', bio: null,
  whatICanHelpWith: `${OFFER_V2_TEXT.offer_products_services}; ${OFFER_V2_TEXT.offer_introductions}; knowledge from my work as CEO; pricing reviews`,
};
const kim = cardForReason(row) as ReasonCard;
const good: ReasonAnswer = {
  person: 1, member_words: 'experienced B2B sales professionals', person_words: 'I ran B2B sales teams for 12 years',
  reason: 'You want to meet experienced B2B sales professionals. Kim ran B2B sales teams for 12 years.',
};

describe('what the member wrote', () => {
  it('keeps their own words and drops every tick box', () => {
    const own = ownWords(brice)!;
    expect(own).toContain('experienced B2B sales professionals');
    expect(own).toContain("I'm building DocMetrics");
    expect(own).toContain('honest perspectives');
    for (const tick of [...TICKS.split('; '), ...FIND_TICKS.split('; ')]) expect(own).not.toContain(tick);
  });

  it('a member who only ticked boxes wrote nothing (Stefan, with all eight kinds ticked)', () => {
    expect(ownWords({ whoIWantToMeet: TICKS, myIntent: FIND_TICKS, whyIWantToMeet: null })).toBeNull();
    expect(ownWords({ whoIWantToMeet: TICKS, myIntent: null, whyIWantToMeet: ' . ' })).toBeNull();
  });
});

describe('the other person', () => {
  it('is their public card only, their own words without the tick boxes', () => {
    expect(kim).toEqual({
      userId: 'kim', name: 'Kim Vale', role: 'Founder, Advisor, CEO', company: 'Vale Sales', industry: 'Sales training',
      about: 'I ran B2B sales teams for 12 years.', offers: 'pricing reviews',
    });
  });

  it('the first form\'s tick boxes, joined by commas, are not their words either (Claus, 17 Dec 2026)', () => {
    const ticks = 'mentoring and advice, investment, introductions to my network, partnerships and collaboration';
    expect(cardForReason({ ...row, whatICanHelpWith: ticks })!.offers).toBeNull();
    expect(cardForReason({ ...row, whatICanHelpWith: `${ticks}, podcast editing, sound design` })!.offers).toBe('podcast editing, sound design');
  });

  it('a card that only says founder gives no reason, so it is not considered', () => {
    expect(cardForReason({ ...row, jobTitle: 'Founder', professionalRole: ['Founder', 'Business owner'], industry: null, expertiseText: null, whatICanHelpWith: OFFER_V2_TEXT.offer_introductions })).toBeNull();
  });

  it('the request holds nothing but those two things: no id and no private wants', () => {
    const text = reasonRequest(ownWords(brice)!, [{ ...kim, whoIWantToMeet: 'SECRET' } as ReasonCard]);
    expect(text).toContain('Vale Sales');
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('"kim"');
  });
});

describe('which answers are accepted', () => {
  const own = ownWords(brice)!;
  it('a reason whose words are really there on both sides', () => {
    expect(acceptReason(good, own, [kim])).toEqual({ userId: 'kim', reason: good.reason, theirWords: 'I ran B2B sales teams for 12 years' });
  });

  it('spacing, capitals and curly quotes do not matter', () => {
    expect(acceptReason({ ...good, member_words: 'Experienced  B2B sales professionals' }, own, [kim])).not.toBeNull();
  });

  it('nobody fits is nobody', () => {
    expect(acceptReason({ person: 0, member_words: '', person_words: '', reason: '' }, own, [kim])).toBeNull();
    expect(acceptReason({ ...good, person: 2 }, own, [kim])).toBeNull();
  });

  it('words that neither of them wrote are refused', () => {
    expect(acceptReason({ ...good, member_words: 'wants to raise a seed round' }, own, [kim])).toBeNull();
    expect(acceptReason({ ...good, person_words: 'sold three companies' }, own, [kim])).toBeNull();
  });

  it('"Founder", "CEO" or "business owner" is never the reason, on either side', () => {
    for (const w of ['Founder', 'CEO', 'Founder, Advisor', 'Founder, Advisor, CEO']) expect(acceptReason({ ...good, person_words: w }, own, [kim])).toBeNull();
    expect(acceptReason({ ...good, member_words: 'founders' }, 'I want founders and great people', [kim])).toBeNull();
  });

  it('a link, an address, a long text or an empty one never reaches an email', () => {
    for (const reason of ['', 'See https://x.y now.', 'Write to a@b.co today.', 'Go to spam.com for this.', 'word '.repeat(80)]) {
      expect(acceptReason({ ...good, reason }, own, [kim])).toBeNull();
    }
  });
});

describe('a name in an email', () => {
  it('typed all in capitals reads as a name; anything else is left as written', () => {
    expect(tidyName('BRICE EKUKA AKAMA')).toBe('Brice Ekuka Akama');
    expect(tidyName("ANNE-MARIE O'NEIL")).toBe("Anne-Marie O'Neil");
    expect(tidyName('kelseyfons')).toBe('kelseyfons');
    expect(tidyName('Stefan Avivson aka. Mr. Raw')).toBe('Stefan Avivson aka. Mr. Raw');
    expect(tidyName('JP')).toBe('JP');
  });
});
