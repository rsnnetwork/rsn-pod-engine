// Events by month and a day's shared name (22 Dec 2026).
import { groupByMonth, sharedTitle } from '@rsn/shared';
import { dayNotice, type DayEvent } from '../../services/session/event-series.worker';

const when = (e: { at: string | null; zone?: string }) => ({ at: e.at, zone: e.zone ?? 'Europe/London' });

describe('groupByMonth', () => {
  const list = [{ at: '2027-02-04T13:00:00Z' }, { at: null }, { at: '2027-01-07T18:00:00Z' }, { at: '2027-01-07T13:00:00Z' }];
  it('puts the nearest month and date first, and the undated last', () => {
    const g = groupByMonth(list, when);
    expect(g.map((m) => m.label)).toEqual(['January 2027', 'February 2027', 'No date yet']);
    expect(g[0].items.map((e) => e.at)).toEqual(['2027-01-07T13:00:00Z', '2027-01-07T18:00:00Z']);
  });
  it('turns round for the past, the undated still last', () => {
    expect(groupByMonth(list, when, 'latest').map((m) => m.label)).toEqual(['February 2027', 'January 2027', 'No date yet']);
  });
  it("uses the event's own month, not UTC's", () => {
    expect(groupByMonth([{ at: '2027-01-31T20:00:00Z', zone: 'Asia/Tokyo' }], when)[0].label).toBe('February 2027');
  });
  it('is empty for no events', () => expect(groupByMonth([], when)).toEqual([]));
});

describe("a day's shared name", () => {
  const titles = ['EUROPE', 'ATLANTIC', 'AMERICAS'].map((r) => `Raw Speed Networking - ${r}`);
  it('splits one name with a part each, and nothing else', () => {
    expect(sharedTitle(titles)).toEqual({ name: 'Raw Speed Networking', parts: ['EUROPE', 'ATLANTIC', 'AMERICAS'] });
    expect(sharedTitle(['A', 'B'])).toBeNull();
    expect(sharedTitle(['A - x', 'B - y'])).toBeNull();
    expect(sharedTitle(['A - x'])).toBeNull();
  });
  it('the bell names each region with its time', () => {
    const events = titles.map((title, i): DayEvent => ({ id: String(i), title, scheduled_at: new Date(`2027-01-07T${[13, 16, 18][i]}:00:00Z`), timezone: 'Europe/London', day: '2027-01-07', kind: 'week' }));
    expect(dayNotice(events)).toEqual({
      title: 'Raw Speed Networking on Thursday 7 January',
      body: 'EUROPE at 13:00 GMT, ATLANTIC at 16:00 GMT and AMERICAS at 18:00 GMT. Join the one that suits you.',
      link: '/sessions',
    });
  });
});
