// The public pages' own rules (open sign-up, 21 Dec 2026): the kept answer and the words on an event.
import fs from 'fs';
import path from 'path';
import { eventAction, eventNotes, localTimeLabel } from '../../../../client/src/features/public/public-events';
import { forgetReason, keepReason, readKeptReason } from '../../../../client/src/features/public/kept-reason';

const event = { places: 'open' as const, approval: false, opensAt: null, timezone: 'Europe/Copenhagen' };

describe('a public event', () => {
  it('names what the button does', () => {
    expect(eventAction(event)).toBe('Join this event');
    expect(eventAction({ ...event, approval: true })).toBe('Ask to join');
    expect(eventAction({ ...event, approval: true, places: 'full' })).toBe('Join the waiting list');
    expect(eventAction({ ...event, opensAt: '2027-01-01T10:00:00Z' })).toBe('See the event');
  });
  it('says what matters before joining', () => {
    expect(eventNotes({ ...event, places: 'few', approval: true })).toEqual(['a few places left', 'the host approves each person']);
  });
  it('gives the reader’s own time only when it differs', () => {
    expect(localTimeLabel('2027-01-10T18:00:00Z', 'Europe/Copenhagen', 'Europe/Paris')).toBeNull();
    expect(localTimeLabel('2027-01-10T18:00:00Z', 'Europe/Copenhagen', 'Asia/Karachi')).toMatch(/23:00.*your time$/);
    expect(localTimeLabel('2027-01-10T18:00:00Z', 'Europe/Copenhagen', 'Not/AZone')).toBeNull();
  });
});

describe('the answer kept in the tab', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
    };
  });
  it('lasts half an hour, and is gone once handed over', () => {
    keepReason('A founder', 1000);
    expect(readKeptReason(1000 + 29 * 60_000)).toBe('A founder');
    expect(readKeptReason(1000 + 31 * 60_000)).toBe('');
    keepReason('A founder');
    forgetReason();
    expect(readKeptReason()).toBe('');
  });
  it('a browser with storage switched off starts empty and never throws', () => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: () => { throw new Error('off'); }, setItem: () => { throw new Error('off'); } };
    expect(() => keepReason('x')).not.toThrow();
    expect(readKeptReason()).toBe('');
  });
});

it('the sign-in sheet does not navigate to the page it was opened on: that would undo the move into onboarding', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../../../client/src/features/public/AccessDialog.tsx'), 'utf8');
  expect(src).toContain('if (next !== openedOn) navigate(next');
});
