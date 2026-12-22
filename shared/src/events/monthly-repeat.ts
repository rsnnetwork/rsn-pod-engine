// ─── An event that repeats every month on the same weekday (Shradha, 22 Dec 2026: "recurring every first thursday") ──
//
// A rule is a weekday and which one of the month it is: 1 to 4, or 5 for the last. A date on the 29th, 30th or 31st is
// "the last": not every month has a fifth. Days are plain YYYY-MM-DD on the event's own clock; no zone is read here.

export interface MonthlyRule {
  /** 1 to 4: the first to the fourth; 5: the last. */
  week: number;
  /** 0 Sunday to 6 Saturday. */
  weekday: number;
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_NAMES = ['', 'first', 'second', 'third', 'fourth', 'last'];
const DAY_SHAPE = /^(\d{4})-(\d{2})-(\d{2})/;

const dayOf = (year: number, month: number, day: number): string => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** The rule a day follows ("2027-01-07" is the first Thursday). Null for a day that is not one. */
export function monthlyRuleOf(day: string): MonthlyRule | null {
  const m = DAY_SHAPE.exec(day);
  if (!m) return null;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== m[0]) return null;
  return { week: Math.min(5, Math.ceil(at.getUTCDate() / 7)), weekday: at.getUTCDay() };
}

/** The rule's day in the month after `day`'s month. */
export function nextMonthlyDay(rule: MonthlyRule, day: string): string {
  const m = DAY_SHAPE.exec(day);
  if (!m) return day;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (rule.week === 5) {
    const last = new Date(Date.UTC(year, month + 1, 0));
    return dayOf(year, month + 1, 0 - ((last.getUTCDay() - rule.weekday + 7) % 7));
  }
  const first = new Date(Date.UTC(year, month, 1));
  return dayOf(year, month, 1 + ((rule.weekday - first.getUTCDay() + 7) % 7) + (rule.week - 1) * 7);
}

/** "first Thursday", "last Monday". */
export const monthlyRuleLabel = (rule: MonthlyRule): string => `${WEEK_NAMES[rule.week]} ${WEEKDAY_NAMES[rule.weekday]}`;

/** What an event's page shows its admins about its repeating. */
export interface EventRepeat {
  /** "first Thursday" */
  label: string;
  tellEveryone: boolean;
  /** False once someone stopped it: no new dates are added. */
  active: boolean;
}
