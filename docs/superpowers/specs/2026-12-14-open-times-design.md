# Open meeting times — design (14 Dec 2026)

## Why
Shradha (11 Dec): "create meeting slot at once and share the same to all? because creating different slots at different
inbox can clash and only if needed, the other person can propose a slot at the inbox. so we can track what is already
booked." Stefan said yes on 13 Dec. His Reason brief (13 Dec) reuses "my open meeting times" later, so this is a base piece.

Today every conversation has its own picks (meeting_availability, migrations 075/098). A member offers the same times
again in each thread, and nothing stops two threads booking the same half hour.

## Goals
1. A member sets **Your open times** once, on Edit profile: weekly ranges on their own clock (Mon 09:00 to 12:00 ...).
2. In every conversation the other person sees those times in the scheduler and can **book one with one tap and Confirm**.
3. A time **booked in any conversation disappears** from that member's offer everywhere, and **no booking can clash**:
   the server refuses a time either person is already booked at (another conversation's meeting that still stands).
4. Picking times per conversation stays exactly as it is, for "only if needed, propose another time".

## Non-goals
- Calendar sync (still off; the free/busy hint keeps working beside this).
- Group or event slots, buffers between meetings, a daily meeting cap, date exceptions (holidays). Later if asked.

## Anti-goals
- Never book anything without a press: open times alone never create a meeting.
- Never break the current per-conversation flow or production's cached clients (the answer only gains fields).

## Approaches considered
- **A. Weekly ranges, expanded on read (chosen).** Set once and true forever; DST and odd zones (Nepal +5:45) handled
  by walking UTC half hours and reading the member's wall clock, as the client's daySlots already does.
- B. A list of dated slots shared by all threads. Goes stale as days pass, so not "set once".
- C. Copy open times into each conversation's meeting_availability on accept. Two sources of truth that drift, and
  edits would not reach existing threads.

## Design
**Data (migration 165):** `member_open_times(id, user_id → users CASCADE, weekday 0–6 (0 = Sunday), start_min,
end_min, time_zone, created_at)`; 30-minute multiples, end > start, at most 3 ranges per weekday. Saving replaces the set.

**Expansion:** slots for the next 14 days whose half hour lies wholly inside a range on the member's clock in the saved
zone, not yet started.

**Busy:** a member is busy at a slot when one of their meetings in another conversation stands (status scheduled, not
ended) and overlaps it.

**Scheduling answer gains:** `mineOpen` (my open slots, minus my busy), `theirsOpen` (theirs, minus their busy and mine),
`busy` (my busy slots), `hasOpenTimes`. `theirs` drops the partner's busy times. `overlap` = (mine ∪ mineOpen) ∩
(theirs ∪ theirsOpen), minus either person's busy.

**Booking:** Confirm accepts a time the partner offers (picked or open) when the actor also offers it **or** it is one
of the partner's open times; never when either is busy elsewhere (409 MEETING_TIME_NOT_SHARED, "That time is no longer
free for both of you."). A save that leaves exactly one shared time still books it, now judged on the same sets.

**Screens:** Edit profile gets "Your open times" under "Your meeting request" (react-hook-form + Zod, mobile first,
44px targets). The scheduler shows the partner's open times as "Open" cells (tap opens Confirm), mine as "Your open
time" (fixed, changed on Edit profile), busy as "Busy" (not tappable), and a line linking to Edit profile.

**Realtime:** saving open times, and any booking, move or cancel, emits `dm-conversation:<id>` for every conversation
of the people concerned (both participants), which the scheduler already listens for.

## Calls I made (Ali to check)
14 days ahead; at most 3 ranges a day; 30-minute steps; the open times use the zone the browser had when saving
(shown on the form); a member's own open times cannot be switched off inside one conversation.
