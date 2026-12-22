// What the scheduler shows, as the server says it: both people's saved times, the times both can still confirm, the
// meeting, and the days with times on the reader's own clock. The clock moves each minute, so a time that starts while
// the panel is open drops out.

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { E } from '@/realtime/entities';
import api from '@/lib/api';
import {
  SLOT_MINUTES, confirmable, dayKeyOf, daySlots, dayTimes, hasStarted, isSlotKey, meetingStands, pickableDay, stripDays, upcomingDays,
  type OpenCells,
} from './scheduler-flow';
import { schedulingKey, type Scheduling } from './scheduling-types';

/** The days always on the strip; any later one is reached with Pick a date. */
const DAYS_SHOWN = 7;

export function useSchedulerData(conversationId: string, zone: string, selectedDay: string | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const query = useQuery<Scheduling>({
    queryKey: schedulingKey(conversationId),
    queryFn: () => api.get(`/dm/conversations/${conversationId}/scheduling`).then(r => r.data.data),
    refetchInterval: 15_000, // partner's picks appear without a refresh
    // The confirmed window lives on dm_conversations, so a confirm on either
    // side (which emits the dm-conversation entity) refreshes this panel live.
    meta: { entities: [E.dmConversation(conversationId), E.dmSchedule(conversationId)] },
  });
  const data = query.data;

  // The next days that still have a time. Built again every half hour, so
  // late at night today gives way to tomorrow.
  const halfHour = Math.floor(now / (SLOT_MINUTES * 60_000));
  const nextDays = useMemo(
    () => upcomingDays(Date.now(), zone, DAYS_SHOWN),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- halfHour is the clock this list follows
    [zone, halfHour],
  );

  const savedMine = useMemo(() => new Set((data?.mine ?? []).filter(isSlotKey)), [data]);
  const theirSet = useMemo(() => new Set((data?.theirs ?? []).filter(isSlotKey)), [data]);
  // Open meeting times (14 Dec 2026): each person's, and the times I am booked at in another conversation.
  const open = useMemo<OpenCells>(() => ({
    mineOpen: new Set(data?.mineOpen ?? []),
    theirsOpen: new Set(data?.theirsOpen ?? []),
    taken: new Set(data?.busy ?? []),
    mineSpans: data?.mineOpenSpans,
    theirsSpans: data?.theirsOpenSpans,
  }), [data]);
  const standing = meetingStands(data?.confirmed, now);
  const bookedKey = standing && data?.confirmed && isSlotKey(data.confirmed.window) ? data.confirmed.window : null;
  // What can still be confirmed: times BOTH have saved, still ahead. With a
  // meeting standing, the others are where it can be moved to.
  const confirmables = confirmable(data?.overlap ?? [], now).filter(k => k !== bookedKey);

  // Until the member picks a day, open on the first day where you both can,
  // else where they can, else the first day on offer — so what matters is
  // visible at once. Derived (not an effect) so the strip never paints today
  // first and then jumps.
  const autoDay = useMemo(() => {
    const ahead = (k: string) => !hasStarted(k, now);
    const bothDays = new Set(confirmable(data?.overlap ?? [], now).map(k => dayKeyOf(k, zone)));
    const theirDays = new Set([...theirSet, ...open.theirsOpen].filter(ahead).map(k => dayKeyOf(k, zone)));
    const withTheirs = stripDays(nextDays, [...theirSet, ...open.theirsOpen], null, now, zone);
    return withTheirs.find(d => bothDays.has(d)) ?? withTheirs.find(d => theirDays.has(d)) ?? nextDays[0];
  }, [nextDays, data, theirSet, open, zone, now]);
  // Any day up to six months ahead (22 Dec 2026); one that has gone by meanwhile gives way to the next.
  const dayKey = selectedDay && pickableDay(selectedDay, now, zone) ? selectedDay : autoDay;
  const halfHours = useMemo(() => daySlots(dayKey, zone), [dayKey, zone]);
  // Its half hours, and any other time on it that either of us offers or that is booked (15 Dec 2026: 18:15).
  const offered = [...savedMine, ...theirSet, ...open.mineOpen, ...open.theirsOpen, ...(bookedKey ? [bookedKey] : [])];
  const current = { dayKey, slots: dayTimes(halfHours, offered, dayKey, zone) };
  // Times that have started are not offered: nobody can meet in the past.
  const visible = current.slots.filter(k => !hasStarted(k, now));

  return {
    query, data, now, nextDays, savedMine, theirSet, open, standing, bookedKey, confirmables, current, visible,
    /** When the server last answered: a card judges "no longer shared" only on an answer newer than itself. */
    dataUpdatedAt: query.dataUpdatedAt,
  };
}

export type SchedulerData = ReturnType<typeof useSchedulerData>;
