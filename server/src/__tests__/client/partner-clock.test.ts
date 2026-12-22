// server/src/__tests__/client/partner-clock.test.ts
// The other person's local time beside the reader's (29 Nov 2026, Shradha: "Scheduling of the meeting with an option
// to convert the time to the other person's time zone too"). The rules are pure (scheduler-flow.ts), so this runs
// them: same clock or not is decided by the offsets at the instant itself, never by the zone names (Berlin and Paris
// read the same) and never by a fixed offset (Europe and the US change their clocks on different Sundays). The second
// half reads the screens' source for the wiring: the scheduler, the thread cards and the pinned banner.

import * as fs from 'fs';
import * as path from 'path';
import {
  localizeMeetingText, offsetPhrase, partnerTime, partnerZoneLine, zoneCity, zoneOffsetMinutes,
  type PartnerClock,
} from '../../../../client/src/features/messages/scheduler-flow';

const CPH = 'Europe/Copenhagen';
const NYC = 'America/New_York';
const at = (iso: string) => Date.parse(iso);
const christofIn = (zone: string): PartnerClock => ({ name: 'Christof', zone });

describe("the partner's clock, read at the instant", () => {
  it('a zone is so many minutes ahead of UTC at an instant, summer time included', () => {
    expect(zoneOffsetMinutes(at('2026-11-30T12:00:00Z'), CPH)).toBe(60);
    expect(zoneOffsetMinutes(at('2026-07-15T12:00:00Z'), CPH)).toBe(120);
    expect(zoneOffsetMinutes(at('2026-11-30T12:00:00Z'), NYC)).toBe(-300);
    expect(zoneOffsetMinutes(at('2026-11-30T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
    expect(zoneOffsetMinutes(at('2026-11-30T12:00:00Z'), 'UTC')).toBe(0);
  });

  it('the city is the last part of the zone name, underscores as spaces', () => {
    expect(zoneCity('America/New_York')).toBe('New York');
    expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(zoneCity('Asia/Kolkata')).toBe('Kolkata');
    expect(zoneCity('UTC')).toBe('UTC');
  });

  it('says how far ahead or behind, in hours and minutes', () => {
    expect(offsetPhrase(-360)).toBe('6 hours behind you');
    expect(offsetPhrase(60)).toBe('1 hour ahead of you');
    expect(offsetPhrase(270)).toBe('4 hours 30 minutes ahead of you');
    expect(offsetPhrase(-30)).toBe('30 minutes behind you');
    expect(offsetPhrase(345)).toBe('5 hours 45 minutes ahead of you');
  });

  it('the same zone: nothing extra', () => {
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, christofIn(CPH))).toBeNull();
    expect(partnerZoneLine(CPH, christofIn(CPH), at('2026-11-30T12:00:00Z'))).toBeNull();
  });

  it('another zone on the same clock (Berlin and Paris): nothing extra', () => {
    expect(partnerTime('2026-11-30T12:00:00Z', 'Europe/Berlin', christofIn('Europe/Paris'))).toBeNull();
    expect(partnerZoneLine('Europe/Berlin', christofIn('Europe/Paris'), at('2026-11-30T12:00:00Z'))).toBeNull();
    expect(partnerTime('2026-07-15T12:00:00Z', 'Europe/Berlin', christofIn('Europe/Paris'))).toBeNull();
  });

  it('a partner six hours behind: their time and the line over the times', () => {
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, christofIn(NYC))).toBe('07:00 for Christof');
    expect(partnerZoneLine(CPH, christofIn(NYC), at('2026-11-30T12:00:00Z')))
      .toBe('Christof is in New York (6 hours behind you).');
  });

  it('a half-hour zone (Kolkata)', () => {
    const priya: PartnerClock = { name: 'Priya', zone: 'Asia/Kolkata' };
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, priya)).toBe('17:30 for Priya');
    expect(partnerTime('2026-11-30T12:30:00Z', CPH, priya)).toBe('18:00 for Priya');
    expect(partnerZoneLine(CPH, priya, at('2026-11-30T12:00:00Z'))).toBe('Priya is in Kolkata (4 hours 30 minutes ahead of you).');
  });

  it('a partner ten hours ahead, on the next day there: the day is named', () => {
    const ana: PartnerClock = { name: 'Ana', zone: 'Australia/Sydney' };
    // 23:00 Monday in Copenhagen is 09:00 Tuesday in Sydney (summer time there in November).
    expect(partnerTime('2026-11-30T22:00:00Z', CPH, ana)).toBe('09:00 Tue for Ana');
    expect(partnerTime('2026-11-30T10:00:00Z', CPH, ana)).toBe('21:00 for Ana');
    expect(partnerZoneLine(CPH, ana, at('2026-11-30T22:00:00Z'))).toBe('Ana is in Sydney (10 hours ahead of you).');
  });

  it('a partner behind, still on the day before', () => {
    // 01:30 Tuesday in Kolkata is 15:00 Monday in New York.
    expect(partnerTime('2026-11-30T20:00:00Z', 'Asia/Kolkata', christofIn(NYC))).toBe('15:00 Mon for Christof');
  });

  it('the clock-change weeks of March 2026: the US moved on the 8th and Europe on the 29th, so the gap is 5 hours between', () => {
    const stefan: PartnerClock = { name: 'Stefan', zone: CPH };
    expect(partnerZoneLine(NYC, stefan, at('2026-03-05T12:00:00Z'))).toBe('Stefan is in Copenhagen (6 hours ahead of you).');
    expect(partnerZoneLine(NYC, stefan, at('2026-03-20T12:00:00Z'))).toBe('Stefan is in Copenhagen (5 hours ahead of you).');
    expect(partnerZoneLine(NYC, stefan, at('2026-03-30T12:00:00Z'))).toBe('Stefan is in Copenhagen (6 hours ahead of you).');
    // The night Europe's clocks go forward, read half hour by half hour: 01:30 CET is followed by 03:00 CEST.
    expect(partnerTime('2026-03-29T00:30:00Z', NYC, stefan)).toBe('01:30 Sun for Stefan');
    expect(partnerTime('2026-03-29T01:00:00Z', NYC, stefan)).toBe('03:00 Sun for Stefan');
    expect(partnerTime('2026-03-20T13:00:00Z', NYC, stefan)).toBe('14:00 for Stefan');
  });

  it('a zone on the same clock now and a different one later (London and Abidjan) is judged at each instant', () => {
    const kofi: PartnerClock = { name: 'Kofi', zone: 'Africa/Abidjan' };
    expect(partnerTime('2026-01-15T12:00:00Z', 'Europe/London', kofi)).toBeNull();
    expect(partnerTime('2026-07-15T12:00:00Z', 'Europe/London', kofi)).toBe('12:00 for Kofi');
  });

  it('no partner, no saved zone, a zone this runtime does not know or no name: nothing extra, and no error', () => {
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, null)).toBeNull();
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, undefined)).toBeNull();
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, christofIn('Mars/Olympus_Mons'))).toBeNull();
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, christofIn(''))).toBeNull();
    expect(partnerTime('2026-11-30T12:00:00Z', CPH, { name: ' ', zone: NYC })).toBeNull();
    expect(partnerTime('not a time', CPH, christofIn(NYC))).toBeNull();
    expect(partnerZoneLine(CPH, null, at('2026-11-30T12:00:00Z'))).toBeNull();
    expect(partnerZoneLine(CPH, christofIn('Mars/Olympus_Mons'), at('2026-11-30T12:00:00Z'))).toBeNull();
  });

  it("a meeting line in the thread adds the partner's time, only when their clock differs", () => {
    const line = '📅 Meeting confirmed: 2026-10-25T12:00:00Z · 20 min video call';
    // 25 Oct 2026: Europe is back on winter time, the US not until 1 Nov.
    expect(localizeMeetingText(line, CPH, christofIn(NYC)))
      .toBe('📅 Meeting confirmed: Sun 25 Oct, 13:00 CET (08:00 for Christof) · 20 min video call');
    expect(localizeMeetingText(line, CPH, christofIn('Europe/Berlin')))
      .toBe('📅 Meeting confirmed: Sun 25 Oct, 13:00 CET · 20 min video call');
    expect(localizeMeetingText(line, CPH, null)).toBe('📅 Meeting confirmed: Sun 25 Oct, 13:00 CET · 20 min video call');
    expect(localizeMeetingText(line, CPH)).toBe('📅 Meeting confirmed: Sun 25 Oct, 13:00 CET · 20 min video call');
  });
});

// ---- the screens, read from source -------------------------------------------------------------------------------

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '../../../../client/src', rel), 'utf8').replace(/\r\n/g, '\n');
const part = (file: string) => read(`features/messages/${file}`);

describe("the partner's time on screen", () => {
  it('the scheduling answer carries the partner zone, and the page makes it a clock with their first name', () => {
    expect(part('scheduling-types.ts')).toMatch(/partnerTimeZone\?: string \| null;/);
    const page = part('MessagesPage.tsx');
    expect(page).toMatch(/const partnerClock: PartnerClock \| null = /);
    expect(page).toMatch(/<MeetingScheduler[\s\S]*?partner=\{partnerClock\}/);
    expect(page).toMatch(/<ThreadMeetingBanner[^>]*partner=\{partnerClock\}/);
    expect(page).toMatch(/localizeMeetingText\(m\.content, undefined, partnerClock\)/);
    expect(page).toMatch(/<SystemMessageCard[\s\S]*?partnerClock=\{partnerClock\}/);
  });

  it('the scheduler says where they are, under the line that names the reader\'s own zone', () => {
    const panel = part('MeetingScheduler.tsx');
    expect(panel).toMatch(/data-testid="scheduler-zone">\{zoneLine\(zone, shownAt\)\}<\/p>\s*<SchedulerZoneNotes [^>]*partner=\{partner\}/);
    // The gap is read on the day on screen (its first time still ahead), so a clock change moves it with the day.
    expect(panel).toMatch(/const shownAt = visible\[0\] \? Date\.parse\(visible\[0\]\) : now;/);
    expect(panel).toMatch(/<SchedulerZoneNotes [^>]*at=\{shownAt\}/);
    const notes = part('SchedulerZoneNotes.tsx');
    expect(notes).toMatch(/partnerZoneLine\(zone, partner, at\)/);
    expect(notes).toMatch(/data-testid="scheduler-partner-zone"/);
    // The note about the zone saved on the profile stays, read as before.
    expect(notes).toMatch(/Emails show times in \{savedZone\}, the time zone in your profile\./);
  });

  it("each time in the grid, the list of shared times and the confirm card shows the partner's time", () => {
    expect(part('MeetingScheduler.tsx')).toMatch(/partnerLines=\{visible\.map\(k => partnerTime\(k, zone, partner\)\)\}/);
    expect(part('SchedulerSlotGrid.tsx')).toMatch(/data-testid="slot-partner-time"/);
    expect(part('SchedulerOverlapList.tsx')).toMatch(/partnerTime\(w, zone, partner\)/);
    expect(part('SchedulerConfirmCard.tsx')).toMatch(/partnerTime\(slot, zone, partner\)/);
    expect(part('SchedulerMeetingSummary.tsx')).toMatch(/partnerTime\(meeting\.startAt, zone, partnerClock\)/);
  });

  it('the thread cards and the pinned banner show it too', () => {
    const card = part('SystemMessageCard.tsx');
    expect(card).toMatch(/partnerTime\(meta\.startAt, viewerZone\(\), partnerClock\)/);
    expect(card).toMatch(/partnerTime\(s, viewerZone\(\), partnerClock\)/);
    expect(part('ThreadMeetingBanner.tsx')).toMatch(/partnerTime\(c\.startAt, zone, partner\)/);
  });
});
