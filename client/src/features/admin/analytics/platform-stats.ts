// The words beside the platform's stats. No imports but types, so the server's test suite runs it.
import type { PlatformActivity, StatsPeriod } from '@rsn/shared';

/** " (40%)", or nothing when there is nothing to be a share of. */
export const rate = (part: number, whole: number): string => (whole > 0 ? ` (${Math.round((part / whole) * 100)}%)` : '');

export function changeLine(n: { count: number; before: number | null }, period: StatsPeriod): string {
  if (n.before === null) return 'Since the start';
  return `${n.before} in the ${period} days before`;
}

export const statsDay = (at: string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export function leftLine(p: PlatformActivity['left']['people'][number]): string {
  if (p.how === 'closed') return `Closed their own account, ${statsDay(p.at)}`;
  return `${p.how === 'removed' ? 'Removed' : 'Suspended or banned'}${p.byName ? ` by ${p.byName}` : ''}, ${statsDay(p.at)}`;
}

export function sinceLine(since: string | null): string {
  if (!since) return 'Counting starts with the next one.';
  return `Counted since ${statsDay(since)}.`;
}
