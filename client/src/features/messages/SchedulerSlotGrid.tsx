// The selected day's times still ahead, in one scrollable frame. A green cell (a time both people saved) opens the
// confirm card for its own time; it never takes your pick away (on 25 Oct "the green" did exactly that). Any other
// cell toggles your pick; the booked time shows the meeting.
//
// No overscroll-contain here: on a small phone this timeline is taller than the whole panel frame, so a lock would
// mean a drag that starts on it never carries on into the panel, stranding the person away from the confirm step. The
// panel's own lock still keeps the gesture off the page behind it.

import type { RefObject } from 'react';
import { cellAriaLabel, cellState, cellText, dayLabel, shortSlot, type CellState, type OpenCells } from './scheduler-flow';
import { BUSY_ARIA_SUFFIX, BUSY_CELL_WORD } from '../calendar/calendar-words';

const CELL_CLASS: Record<CellState, string> = {
  agreed: 'border-emerald-400 bg-emerald-100 text-emerald-800 hover:bg-emerald-200',
  booked: 'border-emerald-600 bg-emerald-600 text-white',
  'unsent-both': 'border-rsn-red bg-rsn-red-light text-rsn-red',
  mine: 'border-rsn-red bg-rsn-red-light text-rsn-red',
  theirs: 'border-gray-300 bg-white text-gray-700 hover:border-gray-400',
  free: 'border-gray-200 bg-white text-gray-600 hover:border-gray-300',
  // Open meeting times (14 Dec 2026): theirs to book, mine set on Edit profile, and a time I am booked at elsewhere.
  open: 'border-dashed border-emerald-500 bg-white text-emerald-800 hover:bg-emerald-50',
  'own-open': 'border-dashed border-rsn-red bg-white text-rsn-red',
  taken: 'border-gray-200 bg-gray-100 text-gray-500',
};

/** The cells a tap picks or unpicks; the others open the confirm card, show the meeting or say why not. */
const TOGGLES = new Set<CellState>(['free', 'mine', 'theirs', 'unsent-both']);

interface Props {
  gridRef: RefObject<HTMLDivElement>;
  dayKey: string;
  /** The day's times that have not started, earliest first (its half hours and any other time offered), and the words
   *  on each. */
  slots: readonly string[];
  labels: readonly string[];
  /** The other person's time at each, when their clock differs ("15:00 for Christof"), else null (29 Nov 2026). */
  partnerLines?: readonly (string | null)[];
  mine: ReadonlySet<string>;
  saved: ReadonlySet<string>;
  theirs: ReadonlySet<string>;
  booked: string | null;
  flashKey: string | null;
  onPress: (state: CellState, key: string) => void;
  /**
   * Times busy in the member's OWN connected calendar (Shirley pilot S8): striped and labelled, never disabled, so a
   * busy time can still be picked. Empty when no calendar is connected or calendar free/busy is off.
   */
  busy?: ReadonlySet<string>;
  /** Open meeting times (14 Dec 2026): each person's, and the times the member is booked at elsewhere. */
  open?: OpenCells;
}

export default function SchedulerSlotGrid({
  gridRef, dayKey, slots, labels, partnerLines, mine, saved, theirs, booked, flashKey, onPress, busy, open,
}: Props) {
  return (
    <div
      ref={gridRef}
      className="relative max-h-[300px] overflow-y-auto rounded-lg border border-gray-100 bg-white/60 p-1.5"
      data-testid="slot-grid"
      aria-label={`Times on ${dayLabel(dayKey)}, scroll for earlier or later`}
    >
      {slots.length === 0 ? (
        <p className="px-2 py-3 text-sm text-gray-600">No times are left on this day. Pick another day.</p>
      ) : (
        <div className="grid grid-cols-3 gap-1.5 min-[420px]:grid-cols-4 md:grid-cols-6">
          {slots.map((key, i) => {
            const state = cellState({ key, mine, saved, theirs, booked, open });
            const isBusy = busy?.has(key) === true;
            const short = shortSlot(state, key, open);
            const text = [cellText(state) || (isBusy ? BUSY_CELL_WORD : ''), short && `${short} min`].filter(Boolean).join(' ');
            const theirTime = partnerLines?.[i] ?? null;
            return (
              <button
                key={key}
                type="button"
                data-slot={key}
                onClick={() => onPress(state, key)}
                aria-pressed={TOGGLES.has(state) ? mine.has(key) : undefined}
                aria-disabled={state === 'taken' ? true : undefined}
                aria-label={cellAriaLabel(state, labels[i]) + (short ? `, ${short} minutes` : '') + (theirTime ? `, ${theirTime}` : '') + (isBusy ? BUSY_ARIA_SUFFIX : '')}
                data-busy={isBusy ? 'true' : undefined}
                className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center rounded-lg border px-1 py-0.5 text-center leading-tight transition-colors ${
                  CELL_CLASS[state]
                } ${isBusy ? 'rsn-busy-stripes' : ''} ${flashKey === key ? 'ring-2 ring-rsn-red ring-offset-1' : ''}`}
              >
                <span className="text-xs font-semibold">{labels[i]}</span>
                {text && <span className="text-[10px]">{text}</span>}
                {theirTime && (
                  <span className="max-w-full text-[10px] opacity-80 [overflow-wrap:anywhere]" data-testid="slot-partner-time" aria-hidden="true">
                    {theirTime}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
