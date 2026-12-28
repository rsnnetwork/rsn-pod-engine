// The words beside the platform's stats. No imports but types, so the server's test suite runs it.
import type { StatsPeriod } from '@rsn/shared';

/** " (40%)", or nothing when there is nothing to be a share of. */
export const rate = (part: number, whole: number): string => (whole > 0 ? ` (${Math.round((part / whole) * 100)}%)` : '');

export function changeLine(n: { count: number; before: number | null }, period: StatsPeriod): string {
  if (n.before === null) return 'Since the start';
  return `${n.before} in the ${period} days before`;
}

export function sinceLine(since: string | null): string {
  if (!since) return 'Counting starts with the next one.';
  return `Counted since ${new Date(since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`;
}
