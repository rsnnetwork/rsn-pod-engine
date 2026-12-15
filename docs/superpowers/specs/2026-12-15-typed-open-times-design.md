# Typed open times and short slots: design (15 Dec 2026)

## Why
Shradha, on "Your open times" the day it went live: "it must let me type my options too like 18:00 then in case i want
15 or 20 mins slot there must be that option. like how it is in personal inbox. rn i can only choose from the list."

Two limits stood behind the list: the server and migration 165 took half hours only, and the scheduler offered only
whole half hours, so 18:00 to 18:15 could never be booked. The inbox had the first one too: its "Another time" turned a
typed 18:15 into 18:30.

## Goals
1. Edit profile: both time boxes take typing (18:15, 1815, 6pm) and keep a list. The end list starts 15, 20, 30, 45 and
   60 minutes after the start. Steps of 5 minutes, at least 10 minutes long.
2. A short open time is one slot of its own length. The confirm card opens at that length and cannot run past its end.
3. Clashes are judged on the real minutes: a meeting 18:00 to 18:15 leaves 18:15 free.
4. The inbox keeps a typed 18:15 as 18:15.

## Non-goals
More than three open times a day, buffers, a slot length setting, minutes off the 5-minute step.

## Approaches
- **A. Keep weekly ranges; offer real stretches of time (chosen, approved by Ali 15 Dec).** A range is cut into slots of
  30 minutes from its own start, the last one shorter. Existing half-hour ranges give exactly the slots they gave.
- B. Only let the boxes take typing. Members could save times nobody can book.
- C. A 15-minute grid everywhere. Twice the cells on a phone, and still no 20 minutes.

## Design
- **Shared** (`shared/src/types/open-times.ts`): the 5-minute step, the 10-minute least, `OpenSpan { from, to }` and
  `openMinutesLeft(spans, key)`. Server and client judge "how long may this meeting be" with the same function.
- **Migration 166:** the two `% 30` checks of member_open_times become `% 5`. No row changes.
- **Server:** `openSpans` turns ranges into stretches of time (per range, never joined, so 18:00 to 18:20 and 18:20 to
  18:40 stay two slots); `freeSpans` takes meetings out; `spanSlots` gives the keys. The answer gains `mineOpenSpans` and
  `theirsOpenSpans`. A booking resting on an open time alone lies inside one stretch. A time typed inside someone's open
  time counts as one they offer.
- **Client:** `TimeField` (a typed box with a list), off-grid times as extra cells on their day, "Open 20 min" on a
  short cell, and the card's length capped.
- Cached clients keep working: the answer only gains fields, and keys they do not draw are ignored.
