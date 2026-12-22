// ─── Meeting Scheduler ───────────────────────────────────────────────────────
//
// Lives inside a 1:1 conversation (REASON v1 Phase 2, 19 Jul 2026). Each side
// taps or types the times that suit them on their own clock; a time is stored
// as a UTC instant, so two zones meet on the same moment. Times both saved turn
// green, and either side confirms one: the meeting (time, length, audio or
// video) lands in the thread and the partner is told.
//
// This file draws the panel. What it shows is useSchedulerData (the server's
// answer and the days on offer), what the member has not sent is
// useSchedulerDraft, each action is useSchedulerActions; the rules: scheduler-flow.ts.

import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useToastStore } from '@/stores/toastStore';
import { useAuthStore } from '@/stores/authStore';
import { cellLabels, dayKeyOf, dayTimes, hasStarted, isMeetingOver, partnerTime, stripDays, viewerZone, zoneLine, zoneName, type PartnerClock } from './scheduler-flow';
import SchedulerConfirmCard from './SchedulerConfirmCard';
import SchedulerDatePicker from './SchedulerDatePicker';
import SchedulerDayStrip from './SchedulerDayStrip';
import SchedulerLoadState from './SchedulerLoadState';
import SchedulerMeetingSummary from './SchedulerMeetingSummary';
import SchedulerOpenTimesLine from './SchedulerOpenTimesLine';
import SchedulerOverlapList from './SchedulerOverlapList';
import SchedulerSaveBar from './SchedulerSaveBar';
import SchedulerSlotGrid from './SchedulerSlotGrid';
import SchedulerTypedTime from './SchedulerTypedTime';
import SchedulerZoneNotes from './SchedulerZoneNotes';
import { useSchedulerActions } from './useSchedulerActions';
import { useSchedulerData } from './useSchedulerData';
import { useSchedulerDraft } from './useSchedulerDraft';
import { useReveal, useSchedulerScroll } from './useSchedulerScroll';
import SchedulerCalendarLine, { useSchedulerBusy } from '../calendar/SchedulerCalendar';

/** What the page can ask of the panel. */
export interface SchedulerHandle {
  /** A tap outside the panel, Escape or the header button: with unsaved times the panel asks first. */
  requestClose: () => void;
}

interface SchedulerProps {
  conversationId: string;
  onClose?: () => void;
  /** Open the confirm card on this time (the thread card's time). `at` lets the same time be asked for twice. */
  confirmRequest?: { slot: string; at: number } | null;
  /** Opened by Reschedule: bring the times into view and put the focus on the one it opens on, for the first pick. */
  focusFirstPick?: boolean;
  /** The other person's clock (29 Nov 2026): where they are, and their time under each of mine when it differs. */
  partner?: PartnerClock | null;
}

const MeetingScheduler = forwardRef<SchedulerHandle, SchedulerProps>(function MeetingScheduler(
  { conversationId, onClose, confirmRequest, focusFirstPick, partner },
  ref,
) {
  const { addToast } = useToastStore();
  const zone = useMemo(viewerZone, []);
  const me = useAuthStore(s => s.user?.id) as string | undefined;
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  // The panel scrolls inside the thread column, the timeline inside the panel.
  const panelRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const saveBarRef = useRef<HTMLDivElement>(null);
  const confirmCardRef = useRef<HTMLDivElement>(null);

  const model = useSchedulerData(conversationId, zone, selectedDay);
  const { data, query, now, current, savedMine, theirSet, open, bookedKey, confirmables, standing } = model;
  const revealState = useReveal();
  const { flashKey, reveal } = revealState;
  const draft = useSchedulerDraft({
    conversationId, data, savedMine, dataUpdatedAt: model.dataUpdatedAt, dayKey: current.dayKey, zone, now, reveal,
  });
  const { mine, saved, unsaved, asking, addTypedTime } = draft;
  const visible = dayTimes(model.visible, [...mine].filter(k => !hasStarted(k, now)), current.dayKey, zone); // a typed time too
  const act = useSchedulerActions({
    conversationId, zone, me, onClose, model, draft, selectDay: setSelectedDay, reveal, panelRef, confirmRequest,
  });
  const { finalizing, confirming, pressCell, requestClose } = act;
  const headline = !data ? 'none' : data.confirmed ? 'confirmed' : confirmables.length > 0 ? 'overlap' : 'none';
  useSchedulerScroll({
    panelRef, gridRef, saveBarRef, confirmCardRef, revealState, dayKey: current.dayKey, daySlots: current.slots,
    loaded: !!data, saved, theirs: theirSet, bookedKey, zone, focusFirstPick, finalizing, headline,
  });
  useImperativeHandle(ref, () => ({ requestClose }));
  const [showAllOverlap, setShowAllOverlap] = useState(false);
  // Shirley pilot S8: the member's own busy times, when calendar free/busy is on and a calendar is connected. A hint
  // only: booking never reads it, and the picker works the same without it.
  const calendar = useSchedulerBusy(visible, zone, now);

  if (!data) return <SchedulerLoadState failed={query.isError} onRetry={() => void query.refetch()} />;

  const ownZone = zoneName(zone, now);
  const hint = unsaved
    ? 'Sending tells them when you are free.'
    : confirmables.length > 0 ? 'Tap a green time to confirm it.' : 'Tap the times that suit you, then send.';
  // The zone is the one of the day on screen: clocks change between now and a day months ahead.
  const shownAt = visible[0] ? Date.parse(visible[0]) : now;
  const offered = [new Set([...mine, ...open.mineOpen]), new Set([...theirSet, ...open.theirsOpen])]; // open times too
  return (
    <div
      ref={panelRef}
      className={`min-h-0 overflow-y-auto overscroll-contain border-b border-gray-200 bg-gray-50/60 px-3 py-3 space-y-3 ${unsaved ? 'scroll-pb-24' : ''}`}
      data-testid="meeting-scheduler"
    >
      {data.confirmed && (
        <SchedulerMeetingSummary
          conversationId={conversationId}
          meeting={data.confirmed}
          over={isMeetingOver(data.confirmed.startAt, data.confirmed.durationMin, now)}
          zone={zone}
          partnerClock={partner}
        />
      )}

      {(confirmables.length > 0 || finalizing) && (
        <SchedulerOverlapList
          standing={standing}
          times={confirmables}
          open={finalizing}
          showAll={showAllOverlap}
          onShowAll={() => setShowAllOverlap(true)}
          onPick={act.openConfirm}
          busy={confirming !== null}
          zone={zone}
          partner={partner}
          card={finalizing && (
            <SchedulerConfirmCard
              cardRef={confirmCardRef}
              slot={finalizing}
              zone={zone}
              partner={partner}
              zoneText={ownZone}
              moving={standing}
              reason={act.cardReason}
              durationText={act.cardText} most={act.cardMost}
              onDuration={act.setCardText}
              kind={draft.meetingKind}
              onKind={draft.setMeetingKind}
              busy={confirming !== null}
              sendingThis={confirming === finalizing}
              canRemove={saved.has(finalizing)}
              onConfirm={() => act.confirm(finalizing)}
              onCancel={() => act.setFinalizing(null)}
              onRemove={() => act.removeTime(finalizing)}
            />
          )}
        />
      )}

      <div className="space-y-2">
        <p className="text-[11px] text-gray-600">Tap the times you are free. Green means you both can.</p>
        <p className="text-[11px] font-medium text-gray-700" data-testid="scheduler-zone">{zoneLine(zone, shownAt)}</p>
        <SchedulerZoneNotes zone={zone} ownZone={ownZone} partner={partner} now={now} at={shownAt} />
        <SchedulerCalendarLine state={calendar} />
        <SchedulerOpenTimesLine theirsOpen={open.theirsOpen.size > 0} hasOpenTimes={data.hasOpenTimes === true} />
        <SchedulerDayStrip
          days={stripDays(model.nextDays, [...mine, ...offered[1], ...(bookedKey ? [bookedKey] : [])], current.dayKey, now, zone)}
          current={current.dayKey}
          mine={offered[0]} theirs={offered[1]}
          dayOf={new Map([...offered[0], ...offered[1]].map(k => [k, dayKeyOf(k, zone)] as const))}
          onSelect={setSelectedDay}
        />
        <SchedulerDatePicker dayKey={current.dayKey} now={now} zone={zone} onPick={setSelectedDay} />
        <SchedulerSlotGrid
          gridRef={gridRef}
          dayKey={current.dayKey}
          slots={visible}
          labels={cellLabels(visible, zone)}
          partnerLines={visible.map(k => partnerTime(k, zone, partner))}
          mine={mine} saved={saved} theirs={theirSet} booked={bookedKey}
          flashKey={flashKey} onPress={pressCell}
          busy={calendar.busyKeys} open={open}
        />
        <p className="text-[11px] text-gray-500">Scroll the times for earlier or later in the day.</p>
        <SchedulerTypedTime
          dayKey={current.dayKey}
          value={draft.customTime}
          onChange={draft.setCustomTime}
          onAdd={addTypedTime}
          onEmpty={() => addToast('Enter a time like 21:30.', 'error')}
        />
      </div>

      <SchedulerSaveBar
        barRef={saveBarRef}
        unsaved={unsaved}
        asking={asking}
        saving={act.saving}
        hint={hint}
        closable={!!onClose}
        onRequestClose={requestClose}
        onSave={act.save}
        onDiscard={act.discard}
      />
    </div>
  );
});

export default MeetingScheduler;
