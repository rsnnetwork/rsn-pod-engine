import { monthlyRuleLabel, monthlyRuleOf, nextMonthlyDay, zonedWallTimeToUtc } from '@rsn/shared';

describe('an event that repeats every month on the same weekday', () => {
  it('reads the rule from the date', () => {
    expect(monthlyRuleLabel(monthlyRuleOf('2027-01-07T13:00')!)).toBe('first Thursday');
    expect(monthlyRuleLabel(monthlyRuleOf('2027-01-28')!)).toBe('fourth Thursday');
    expect(monthlyRuleLabel(monthlyRuleOf('2027-01-29')!)).toBe('last Friday');
    expect(monthlyRuleOf('')).toBeNull();
    expect(monthlyRuleOf('2027-02-30')).toBeNull();
  });
  it('first Thursdays, a year of them', () => {
    const rule = monthlyRuleOf('2027-01-07')!;
    const days: string[] = [];
    for (let d = '2027-01-07'; days.length < 12; ) { d = nextMonthlyDay(rule, d); days.push(d); }
    expect(days).toEqual(['2027-02-04', '2027-03-04', '2027-04-01', '2027-05-06', '2027-06-03', '2027-07-01', '2027-08-05', '2027-09-02', '2027-10-07', '2027-11-04', '2027-12-02', '2028-01-06']);
  });
  it('the last weekday, in months with four and with five', () => {
    const rule = monthlyRuleOf('2027-01-29')!;
    expect(nextMonthlyDay(rule, '2027-01-29')).toBe('2027-02-26');
    expect(nextMonthlyDay(rule, '2027-03-26')).toBe('2027-04-30');
    expect(nextMonthlyDay(rule, '2027-11-26')).toBe('2027-12-31');
  });
  it('keeps the clock when summer time starts', () => {
    expect(zonedWallTimeToUtc('2027-03-04T13:00', 'Europe/London')).toBe('2027-03-04T13:00:00.000Z');
    expect(zonedWallTimeToUtc('2027-04-01T13:00', 'Europe/London')).toBe('2027-04-01T12:00:00.000Z');
  });
});
