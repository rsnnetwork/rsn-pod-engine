// "Pick a date" (Shradha, 22 Dec 2026): any day up to about six months ahead, beside the strip's next seven. The
// browser's own date field, so a phone shows its own calendar and a keyboard can type the date.

import { useEffect, useState } from 'react';
import { dateRange, dayLabel, pickableDay } from './scheduler-flow';

interface Props {
  /** The day on screen. */
  dayKey: string;
  now: number;
  zone: string;
  onPick: (dayKey: string) => void;
}

export default function SchedulerDatePicker({ dayKey, now, zone, onPick }: Props) {
  const [text, setText] = useState(dayKey);
  const [refused, setRefused] = useState(false);
  useEffect(() => { setText(dayKey); setRefused(false); }, [dayKey]);
  const { first, last } = dateRange(now, zone);

  const change = (value: string) => {
    setText(value);
    setRefused(false);
    if (pickableDay(value, now, zone)) onPick(value);
  };
  // Left half typed, it goes back to the day on screen; a whole date out of reach says what can be picked.
  const leave = () => {
    if (!text) setText(dayKey);
    else setRefused(!pickableDay(text, now, zone));
  };

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="date-picker">
      <label htmlFor="scheduler-date" className="text-[11px] font-medium text-gray-700">Pick a date</label>
      <input
        id="scheduler-date"
        type="date"
        min={first}
        max={last}
        value={text}
        onChange={e => change(e.target.value)}
        onBlur={leave}
        aria-invalid={refused}
        aria-describedby="scheduler-date-note"
        className="h-11 min-w-[150px] rounded-lg border border-gray-200 bg-white px-2 text-base text-gray-800 sm:text-sm"
      />
      <span id="scheduler-date-note" role={refused ? 'alert' : undefined} className={`text-[11px] ${refused ? 'text-red-700' : 'text-gray-500'}`}>
        {refused ? `Pick a date from ${dayLabel(first)} to ${dayLabel(last)}.` : 'Up to six months ahead.'}
      </span>
    </div>
  );
}
