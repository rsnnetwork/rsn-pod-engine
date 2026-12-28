/** When a period of the platform's stats starts; $1 is its days, NULL for all time. */
export const SINCE = `COALESCE(NOW() - make_interval(days => $1::int), '-infinity'::timestamptz)`;
