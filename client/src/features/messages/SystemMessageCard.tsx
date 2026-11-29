// ─── System message card ─────────────────────────────────────────────────────
//
// A line in the thread that the product wrote, not a person (21 Sep 2026,
// Shradha's deck, P0). Before this, saving availability wrote rows and told
// nobody: "SO HOW DO WE DO THAT, we both have saved our availability?" /
// "I have no clue!!!". Now the chat says what happened and what to do next.
//
// Drawn the SAME for both people — centred, neutral, no avatar, no "seen", no
// reactions — because neither of them wrote it.
// Final fix wave C1 (2 Nov 2026): a meeting card offers Join and Call now by thread-call-rules.ts (a video call follows
// canCall), and with someone who is no longer a member it offers nothing to join, call, schedule or add to a calendar.

import { CalendarCheck, CalendarClock, Clock, Video, Phone } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { isMeetingOver, partnerTime, slotLabel, viewerZone, type PartnerClock } from './scheduler-flow';
import SheepAvatar from '@/components/brand/SheepAvatar';
import AddToCalendar from '@/components/calendar/AddToCalendar';
import { meetingEntry } from '@/components/calendar/calendar-links';
import { conversationMeetingFile, meetingFile } from '@/components/calendar/calendar-files';
import { inviteEmailed, inviteLine } from '@/components/calendar/invite-words';
import type { InviteEmailState } from '@rsn/shared';
import ReasonLineBox from './ReasonLineBox';
import { meetingBannerAction } from './thread-call-rules';

export type DmMessageKind = 'user' | 'system';

export type DmSystemMeta =
  | { type: 'availability_shared' }
  | { type: 'meeting_proposal'; slots: string[] }
  | {
      type: 'meeting_confirmed'; startAt: string; durationMin: number;
      meetingType: 'audio' | 'video'; joinPath: string;
      /** Set when this replaced a time that was already agreed. */
      movedFrom?: string;
      /** The meeting's own record (26 Oct 2026). Absent on cards written before meetings had one. */
      meetingId?: string;
    }
  /** The first line of a conversation a meeting request opened (30 Oct 2026): who asked whom, and REASON's line. */
  | { type: 'introduction'; requesterId: string; recipientId: string; reasonLine: string | null };

/** One instant, in the reader's own time zone, in the form the scheduler and the emails use: "Sun 25 Oct, 13:00". */
export function localWhen(iso: string): string {
  if (isNaN(Date.parse(iso))) return iso;
  return slotLabel(iso, viewerZone());
}

interface Props {
  content: string;
  meta?: DmSystemMeta | null;
  /** The times both still share, from the scheduler, so a proposal card never
   *  offers a time that has since been taken off the table. Undefined until
   *  the scheduling has loaded; the card's own stored times stand in till then. */
  liveSlots?: string[];
  /** A time on a proposal card: opens the scheduler on that time's confirm
   *  card (26 Oct 2026; it used to drop the time and only open the panel). */
  onPickSlot?: (slot: string) => void;
  onOpenScheduler?: () => void;
  /** Hidden once a meeting is set: the proposal has been answered. */
  meetingConfirmed?: boolean;
  /**
   * Add to calendar on a "Meeting confirmed" card (1 Nov 2026, T7): the conversation and the other person's name, and
   * (11 Nov 2026, RSN 09) whether my invitation for the meeting as it stands now went by email.
   */
  calendar?: { conversationId: string; partnerName: string; inviteEmail?: InviteEmailState | null };
  /** Ring them instead, once the meeting's own time has passed. Only offered
   *  when calls are unlocked — the first meeting is what unlocks them. */
  onCallNow?: (kind: 'audio' | 'video') => void;
  callsUnlocked?: boolean;
  /** A video call may ring (the scheduling answer's canCall). */
  canCall?: boolean;
  /** The other person is no longer a member of REASON: nothing to join, call or schedule. */
  former?: boolean;
  /** The thread's current meeting has ended. A card can also be over on its
   *  own terms (an older meeting under a newer one); either makes it over. */
  meetingOver?: boolean;
  /** The thread's meeting as it stands now, once the scheduling has loaded
   *  (null: none stands, it was cancelled). A card for another time is history. */
  currentMeeting?: { startAt: string | null } | null;
  /** Who is reading, and the other person's first name: the introduction card is worded for its reader. */
  viewerId?: string;
  partnerName?: string;
  /** The other person's clock: their time under mine on a meeting's time when it differs (29 Nov 2026). */
  partnerClock?: PartnerClock | null;
}

/**
 * "Shradha wanted to meet you. You accepted." for the person who was asked, "You asked to meet
 * Stefan. Stefan accepted." for the person who asked (30 Oct 2026), or the card's own words for
 * anyone else, which the server writes in nobody's voice.
 */
function introductionHeadline(meta: { requesterId: string; recipientId: string }, content: string, viewerId?: string, partnerName?: string): string {
  const name = partnerName?.trim();
  if (!name) return content;
  if (viewerId === meta.recipientId) return `${name} wanted to meet you. You accepted.`;
  if (viewerId === meta.requesterId) return `You asked to meet ${name}. ${name} accepted.`;
  return content;
}

const sameInstant = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && Date.parse(a) === Date.parse(b);

export default function SystemMessageCard({
  content, meta, liveSlots, onPickSlot, onOpenScheduler, meetingConfirmed, calendar,
  onCallNow, callsUnlocked, canCall, former, meetingOver, currentMeeting, viewerId, partnerName, partnerClock,
}: Props) {
  const navigate = useNavigate();

  if (meta?.type === 'introduction') {
    // REASON introduces the two, in its own voice: the member's note, if they wrote one, follows as
    // their own message.
    const headline = introductionHeadline(meta, content, viewerId, partnerName);
    return (
      <Shell tone="plain" icon={<SheepAvatar pose="matched" size={44} />} card="introduction">
        <p className="text-sm font-medium text-[#1a1a2e] [overflow-wrap:anywhere]">{headline}</p>
        {meta.reasonLine && <ReasonLineBox line={meta.reasonLine} className="mt-2" />}
      </Shell>
    );
  }

  if (meta?.type === 'meeting_confirmed') {
    // The card outlives the meeting it announces. While the time is still
    // ahead (plus the grace period) it is the way in; afterwards there is no
    // room to join, so it offers the call instead — the same two states the
    // pinned banner has had since 8 Sep 2026. The banner reads the thread's
    // current meeting and the card carries its own; a card must never offer a
    // way in while the banner above it says the meeting ended, so either one
    // being over settles it.
    const over = !!meetingOver || isMeetingOver(meta.startAt, meta.durationMin);
    // 26 Oct 2026: a meeting can be moved (Reschedule) or cancelled. The card
    // for a time that no longer stands says so and offers nothing to press;
    // its Join used to open the room for a time nobody was keeping.
    const replaced = !over && currentMeeting !== undefined && !(currentMeeting && sameInstant(currentMeeting.startAt, meta.startAt));
    const settled = over || replaced;
    // Whether my invitation for the meeting as it stands now went by email (RSN 09), on the card for that time only.
    const invite = calendar ? inviteLine(calendar.inviteEmail, !!meta.movedFrom, 'card') : null;
    const emailed = inviteEmailed(calendar?.inviteEmail);
    const action = meetingBannerAction({ over, kind: meta.meetingType, callsUnlocked: !!callsUnlocked, canCall: !!canCall, former: !!former });
    const theirTime = settled ? null : partnerTime(meta.startAt, viewerZone(), partnerClock);
    return (
      // The deck puts the sheep in message threads, matched pose, on exactly
      // this moment: "MATCHED - match found; meeting confirmed in the chat."
      // Once the meeting is behind them it is a record, not a celebration, so
      // the calendar tick comes back.
      <Shell
        tone="confirmed"
        icon={settled
          ? <CalendarCheck className="h-4 w-4 text-emerald-600" />
          : <SheepAvatar pose="matched" size={44} />}
      >
        <p className="text-sm font-semibold text-emerald-800">
          {meta.movedFrom ? 'Meeting moved' : 'Meeting confirmed'}
        </p>
        <p className="text-sm text-emerald-900">{localWhen(meta.startAt)}</p>
        {theirTime && <p className="text-[11px] text-emerald-800" data-testid="card-partner-time">{theirTime}</p>}
        {meta.movedFrom && (
          <p className="text-[11px] text-emerald-700 line-through decoration-emerald-400">
            {localWhen(meta.movedFrom)}
          </p>
        )}
        <p className="text-[11px] text-emerald-700">
          {meta.durationMin} minutes · {meta.meetingType === 'audio' ? 'Audio call' : 'Video call'} · your local time
        </p>
        {calendar && !settled && !replaced && invite && (
          <p className="mt-1 text-[11px] font-medium text-emerald-800" data-testid="invite-line">{invite}</p>
        )}
        {replaced && (
          <p className="mt-1 text-[11px] font-medium text-gray-700" data-testid="meeting-card-replaced">
            {currentMeeting === null ? 'This meeting was cancelled.' : 'This meeting moved to another time.'}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap justify-center gap-2">
          {!settled && action === 'join' && (
            <button
              type="button"
              onClick={() => navigate(meta.joinPath)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-sm font-medium text-white hover:bg-emerald-700"
            >
              {meta.meetingType === 'audio' ? <Phone className="h-4 w-4" /> : <Video className="h-4 w-4" />} Join meeting
            </button>
          )}
          {over && action === 'call' && onCallNow && (
            <button
              type="button"
              onClick={() => onCallNow(meta.meetingType)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-sm font-medium text-white hover:bg-emerald-700"
            >
              {meta.meetingType === 'audio' ? <Phone className="h-4 w-4" /> : <Video className="h-4 w-4" />} Call now
            </button>
          )}
          {/* Google Calendar, Outlook.com or the file (1 Nov 2026, T7). The file is this card's own meeting, so an
              older card never adds the meeting booked after it; a card older than meeting ids reads the conversation's. */}
          {calendar && !settled && (
            <AddToCalendar
              entry={meetingEntry({
                partnerName: calendar.partnerName,
                kind: meta.meetingType,
                startAt: meta.startAt,
                durationMin: meta.durationMin,
                joinUrl: window.location.origin + meta.joinPath,
              })}
              file={meta.meetingId ? meetingFile(meta.meetingId) : conversationMeetingFile(calendar.conversationId)}
              icon={<CalendarCheck className="h-4 w-4" />}
              emailed={emailed}
              className={emailed
                ? 'inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-emerald-700 underline-offset-2 hover:underline'
                : 'inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 text-sm font-medium text-emerald-700 hover:bg-emerald-100'}
            />
          )}
        </div>
      </Shell>
    );
  }

  if (meta?.type === 'meeting_proposal') {
    // Once a meeting is set the card has served its purpose; leave the text so
    // the history still reads, but drop the times nobody should pick any more.
    // The same for a time that has started, or that one of them took back.
    // data-scheduler-trigger: these buttons open or point the scheduler, so the
    // panel's "tap outside closes it" must not treat them as outside.
    const slots = (liveSlots ?? meta.slots).filter(s => Date.parse(s) > Date.now()).slice(0, 3);
    return (
      <Shell tone="proposal" icon={<Clock className="h-4 w-4 text-emerald-600" />}>
        <p className="text-sm text-[#1a1a2e]">You are both free. Pick one to confirm.</p>
        {!meetingConfirmed && !former && (slots.length > 0 || onOpenScheduler) && (
          <div className="mt-1.5 flex flex-wrap justify-center gap-1.5">
            {slots.map(s => {
              const theirTime = partnerTime(s, viewerZone(), partnerClock);
              return (
                <button
                  key={s}
                  type="button"
                  data-scheduler-trigger
                  onClick={() => onPickSlot?.(s)}
                  className="inline-flex min-h-[44px] flex-col items-center justify-center rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-800 hover:bg-emerald-100"
                >
                  <span>{localWhen(s)}</span>
                  {theirTime && <span className="text-[11px] font-normal text-emerald-700" data-testid="card-partner-time">{theirTime}</span>}
                </button>
              );
            })}
            {onOpenScheduler && (
              <button
                type="button"
                data-scheduler-trigger
                onClick={onOpenScheduler}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-700 hover:bg-gray-50"
              >
                See all times
              </button>
            )}
          </div>
        )}
      </Shell>
    );
  }

  // availability_shared, and any card kind an older client does not know yet.
  return (
    <Shell tone="plain" icon={<CalendarClock className="h-4 w-4 text-gray-400" />}>
      <p className="text-sm text-[#1a1a2e]">{content}</p>
      {meta?.type === 'availability_shared' && onOpenScheduler && (
        <div className="mt-1.5 flex justify-center">
          <button
            type="button"
            data-scheduler-trigger
            onClick={onOpenScheduler}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Add my times
          </button>
        </div>
      )}
    </Shell>
  );
}

function Shell({ tone, icon, children, card }: {
  tone: 'plain' | 'proposal' | 'confirmed'; icon: React.ReactNode; children: React.ReactNode;
  /** Which card this is, for the specs that look for one (data-card). */
  card?: string;
}) {
  const skin = tone === 'confirmed'
    ? 'border-emerald-200 bg-emerald-50'
    : tone === 'proposal'
      ? 'border-emerald-200 bg-white'
      : 'border-gray-200 bg-white';
  return (
    <div className="flex justify-center py-2">
      <div className={`max-w-[85%] rounded-xl border px-3 py-2.5 text-center ${skin}`} data-testid="system-message-card" data-card={card}>
        <div className="mb-1 flex justify-center">{icon}</div>
        {children}
      </div>
    </div>
  );
}
