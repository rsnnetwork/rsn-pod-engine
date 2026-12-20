// ─── 1:1 meeting call (W-meet, 8 Sep 2026) ──────────────────────────────────
//
// A full-page call on REASON for a scheduled meeting or a "Meet now". Reached from
// the chat meeting card, the Join button, the bell "X is calling", or the email
// link. Uses the same LiveKit stack the events use. Leaving returns to the chat.
//
// 26 Oct 2026: one person leaving no longer ends the call for the other (they
// are told, and can wait for them to come back in), and the room's token is
// minted as the person goes in, not when the page loads. The meeting's time
// is read from the same query the scheduler and the thread read, so a move
// made while this page waits on its countdown moves the countdown too.

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LiveKitRoom, MediaDeviceMenu, RoomAudioRenderer, ParticipantTile, StartMediaButton, TrackToggle, useTracks, useRoomContext, type TrackReference } from '@livekit/components-react';
import { supportsScreenSharing } from '@livekit/components-core';
import '@livekit/components-styles';
import { DisconnectReason, RoomEvent, Track } from 'livekit-client';
import { ArrowLeft, CalendarClock, Loader2, Maximize2, MessageSquare, Minimize2, PhoneOff } from 'lucide-react';
import { MEETING_JOIN_EARLY_MIN } from '@rsn/shared';
import api from '@/lib/api';
import { E } from '@/realtime/entities';
import { PageLoader } from '@/components/ui/Spinner';
import { errorMessage } from '@/features/reason/errors';
import { leaveCall, leftCallText, watchPartner } from './call-presence';
import { afterRoomLeave } from '@/features/meetings/meeting-feedback';
import { leftCallRoom } from '@/features/calls/call-api';
import PartnerSeen from './PartnerSeen';
import { isMeetingOver, viewerZone, whenWithZone } from './scheduler-flow';
import { schedulingKey, type Scheduling } from './scheduling-types';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import CallChatPanel from '@/features/meet/CallChatPanel';
import { BackgroundButton, CallCamera, CallCameraButton } from '@/features/meet/CallCamera';
import { CallReactionsProvider, ReactButton, TileReaction } from '@/features/meet/CallReactions';
import { newestAt, unreadFrom } from '@/features/meet/call-chat';
import { useThreadMessages } from './thread/useThreadMessages';
import { useConversationPartner, type ConversationPartner } from './thread/useConversationPartner';
import { afterDisconnect, readCallPermission, readCallPermissionWithin } from './call-permission';

/** A stable key for a track reference (participant + source + track sid). */
function trackId(t: TrackReference | { participant?: { identity?: string }; source?: string; publication?: { trackSid?: string } }): string {
  return `${t.participant?.identity ?? '?'}:${t.source ?? '?'}:${t.publication?.trackSid ?? 'ph'}`;
}

// A scheduled meeting can be entered from MEETING_JOIN_EARLY_MIN minutes before
// its start (the shared rule the meetings list and the meeting's page use);
// earlier than that, you land on a countdown (but can still force your way in).
// Its room stays open until isMeetingOver says the meeting has ended.
const EARLY_JOIN_MS = MEETING_JOIN_EARLY_MIN * 60_000;

/** "2h 15m", "14m 30s", "less than a minute". */
function untilLabel(ms: number): string {
  if (ms <= 0) return 'now';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (totalMin > 0) {
    const s = Math.floor((ms % 60000) / 1000);
    return `${m}m ${String(s).padStart(2, '0')}s`;
  }
  return 'less than a minute';
}

// The call stage. Any tile can be maximized (focused) — and a screen share is
// focused automatically — so a viewer can make what they're watching bigger or
// smaller as they like (Ali, 8 Sep 2026).
function CallStage() {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const [focusedId, setFocusedId] = useState<string | null>(null);

  // Auto-focus a screen share the moment one starts (the usual thing to watch).
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare);
  const screenKey = screen ? trackId(screen) : null;
  useEffect(() => {
    if (screenKey) setFocusedId(screenKey);
  }, [screenKey]);

  const focused = tracks.find((t) => trackId(t) === focusedId) ?? null;

  if (focused) {
    const others = tracks.filter((t) => trackId(t) !== focusedId);
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg">
          <ParticipantTile trackRef={focused} className="h-full w-full" />
          {focused.source === Track.Source.Camera && <TileReaction identity={focused.participant.identity} />}
          <button
            onClick={() => setFocusedId(null)}
            className="absolute right-3 top-3 z-10 flex h-11 w-11 items-center justify-center rounded-lg bg-black/50 text-white hover:bg-black/70"
            title="Shrink to grid"
            aria-label="Shrink this view back to the grid"
          >
            <Minimize2 className="h-4.5 w-4.5" />
          </button>
        </div>
        {others.length > 0 && (
          <div className="flex shrink-0 gap-2 overflow-x-auto">
            {others.map((t) => (
              <button
                key={trackId(t)}
                onClick={() => setFocusedId(trackId(t))}
                className="relative h-24 w-36 shrink-0 overflow-hidden rounded-lg ring-1 ring-white/10 hover:ring-white/40"
                title="Make this the big view"
                aria-label="Maximize this view"
              >
                <ParticipantTile trackRef={t} className="h-full w-full" />
                {t.source === Track.Source.Camera && <TileReaction identity={t.participant.identity} small />}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 p-2">
      <div className={`grid h-full gap-2 ${tracks.length <= 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'}`}>
        {tracks.map((t) => (
          <div key={trackId(t)} className="relative min-h-0 overflow-hidden rounded-lg">
            <ParticipantTile trackRef={t} className="h-full w-full" />
            {t.source === Track.Source.Camera && <TileReaction identity={t.participant.identity} />}
            <button
              onClick={() => setFocusedId(trackId(t))}
              className="absolute right-2 top-2 z-10 flex h-11 w-11 items-center justify-center rounded-lg bg-black/50 text-white hover:bg-black/70"
              title="Make this bigger"
              aria-label="Maximize this view"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// When the other person leaves, the call goes on for whoever is still in it
// (26 Oct 2026). It used to end for both: this swapped the room for a "Call
// ended" screen and went back to the chat 3.5 s later, so Script B's "leave
// and rejoin without ending the other person's meeting" could not be done.
// Now the one still here is told who left, and chooses: Wait (stay in the
// room; the notice clears by itself when they come back in) or Leave.
// 1 Nov 2026 (leave fix): it also hands the leave, which sits outside the room, this side's departure: the goodbye
// the other side's watcher hears at once, then the disconnect (call-presence.ts, leaveCall). Fix round 3 (2 Nov 2026):
// between the two it also asks our server to take this connection out of the room, so the other person is told even
// when neither the goodbye nor LiveKit's own leave reaches the room.
function CallEndWatcher({ conversationId, onLeave, leaving, depart }: {
  conversationId: string;
  onLeave: () => void;
  leaving: boolean;
  depart: MutableRefObject<() => Promise<void>>;
}) {
  const room = useRoomContext();
  // Who left ('' when the room has no name for them); null while nobody has, or once they are back.
  const [leftName, setLeftName] = useState<string | null>(null);
  useEffect(() => watchPartner(room, setLeftName), [room]);
  useEffect(() => {
    depart.current = () => leaveCall(room, { onLeaving: (sid) => leftCallRoom(conversationId, sid) });
    return () => { depart.current = noDeparture; };
  }, [room, depart, conversationId]);
  if (leftName === null) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center px-3">
      <div
        role="status"
        aria-live="polite"
        data-testid="partner-left"
        className="pointer-events-auto w-full max-w-sm rounded-xl border border-white/15 bg-[#14141f]/95 p-4 text-center shadow-lg"
      >
        <PhoneOff className="mx-auto h-5 w-5 text-white/70" aria-hidden="true" />
        <p className="mt-2 text-base font-semibold">{leftCallText(leftName)}</p>
        <p className="mt-1 text-sm text-white/70">Wait for them to come back, or leave too.</p>
        <div className="mt-3 flex justify-center gap-2">
          <button
            type="button"
            onClick={() => setLeftName(null)}
            className="inline-flex min-h-[44px] min-w-[88px] items-center justify-center rounded-lg bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20"
          >
            Wait
          </button>
          <button
            type="button"
            onClick={onLeave}
            disabled={leaving}
            aria-busy={leaving}
            className="inline-flex min-h-[44px] min-w-[88px] items-center justify-center rounded-lg bg-rsn-red px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-70"
          >
            {leaving ? 'Leaving…' : 'Leave'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The room losing its connection asks the server whether the call may still go on (S5 fix 6): a block made meanwhile
 * ends it at once instead of leaving the person in LiveKit's reconnect loop.
 */
function RecheckOnReconnect({ recheck }: { recheck: () => unknown }) {
  const room = useRoomContext();
  useEffect(() => {
    const onReconnecting = () => { void recheck(); };
    room.on(RoomEvent.Reconnecting, onReconnecting);
    room.on(RoomEvent.SignalReconnecting, onReconnecting);
    return () => {
      room.off(RoomEvent.Reconnecting, onReconnecting);
      room.off(RoomEvent.SignalReconnecting, onReconnecting);
    };
  }, [room, recheck]);
  return null;
}

/** The top bar's buttons: an icon on a phone, with its word from 768px. */
const TOOL = 'inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium text-white/85 hover:bg-white/10 hover:text-white disabled:opacity-50';

const SHARE_OPTIONS = { audio: true, selfBrowserSurface: 'include' } as const;

/** What the thread says when the call's room was closed under both people. */
export const CALL_ENDED = 'The call has ended.';

/** The leave before the room is there (or after it has gone): nothing to say goodbye to. */
const noDeparture = (): Promise<void> => Promise.resolve();

export default function MeetPage() {
  const { conversationId } = useParams<{ conversationId: string }>();
  const [params] = useSearchParams();
  const kind = params.get('kind') === 'audio' ? 'audio' : 'video';
  // Only a scheduled meeting is time-gated; an instant "Meet now" is never
  // gated (it's happening right now).
  const isScheduled = params.get('scheduled') === '1';
  const navigate = useNavigate();
  // The token belongs to one room and kind: `room` keeps it from being reused if the page moves to another call.
  // `meetingId` is the meeting the server counted this entry as attending (a booked one, or an answered call's own).
  const [conn, setConn] = useState<{ token: string; url: string; room: string; meetingId: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const [forceJoin, setForceJoin] = useState(false);

  // Every way out of the room REPLACES it in the history (11 Nov 2026, Shirley Palmer's RSN 08): Back from the
  // conversation never re-enters the call, which asked for a call token again on arrival.
  const leave = useCallback(() => navigate(`/messages/${conversationId}`, { replace: true }), [navigate, conversationId]);
  // Feedback after meetings (30 Oct 2026): whether the other person has been in the room with me. Leaving the room
  // after that asks how a scheduled meeting went; the room's own leave can fire twice (its button, then the
  // disconnect), so it goes once.
  const hadPartner = useRef(false);
  const leftRoom = useRef(false);
  const partnerSeen = useCallback(() => { hadPartner.current = true; }, []);
  // Whether anyone else is in the room right now, asked as the person leaves (PartnerSeen sets it inside the room).
  const partnerProbe = useRef<() => boolean>(() => false);
  // This side's departure from the room (goodbye, then disconnect), set inside the room by CallEndWatcher.
  const departRef = useRef<() => Promise<void>>(noDeparture);
  // Pressed: the leave buttons show it at once, while the leave may wait (up to LEAVE_READ_MS) on the meeting's read.
  const [leaving, setLeaving] = useState(false);
  const queryClient = useQueryClient();

  // A scheduled meeting's start and length: the scheduler's own query, kept live
  // by the dm-conversation entity, so a move (or a cancel) reaches a page that is
  // already open. The page decides on a fresh read (never on what an earlier
  // page left in the cache); with no schedule to read (none, or the request
  // failed) it does not gate, and the server says whether there is a meeting.
  const readScheduling = useCallback(
    (): Promise<Scheduling> => api.get(`/dm/conversations/${conversationId}/scheduling`).then(r => r.data.data),
    [conversationId],
  );
  const schedule = useQuery<Scheduling>({
    queryKey: schedulingKey(conversationId ?? ''),
    queryFn: readScheduling,
    enabled: isScheduled && !!conversationId,
    refetchOnMount: 'always',
    meta: { entities: conversationId ? [E.dmConversation(conversationId), E.dmSchedule(conversationId)] : [] },
  });
  const meeting = isScheduled ? schedule.data?.confirmed ?? null : null;
  const startMs = meeting?.startAt ? Date.parse(meeting.startAt) : null;
  const scheduleChecked = !isScheduled || schedule.isFetchedAfterMount;
  const roomKey = `${conversationId}:${kind}`;
  // Fix round 2 (1 Nov 2026): when the scheduler's read named no meeting (it failed, or had not answered), the leave
  // reads it once more rather than sending someone who met the other person back to the chat unasked.
  const readMeetingId = useCallback(
    () => queryClient.fetchQuery({ queryKey: schedulingKey(conversationId ?? ''), queryFn: readScheduling, staleTime: 0 })
      .then((s) => s.confirmed?.meetingId),
    [queryClient, conversationId, readScheduling],
  );
  // Decided as the person leaves, from what the room holds then: who is in it now, as well as who it said came in.
  // The page moves on once this side has left the room too (leave fix, 1 Nov 2026): the goodbye is said and the
  // disconnect done while the page is still here, not left to the room's unmount after the address has changed.
  const leaveRoom = useCallback(() => {
    if (leftRoom.current) return;
    leftRoom.current = true;
    setLeaving(true);
    void Promise.all([
      afterRoomLeave({
        conversationId: conversationId ?? '',
        // The scheduler's meeting, else the one the room's token named: an answered direct call asks too (5 Nov 2026).
        meetingId: meeting?.meetingId || conn?.meetingId,
        hadPartner: hadPartner.current,
        partnerHere: partnerProbe.current(),
        readMeetingId: isScheduled ? readMeetingId : undefined,
      }),
      departRef.current(),
    ]).then(([to]) => navigate(to, { replace: true }));
  }, [navigate, conversationId, meeting?.meetingId, conn?.meetingId, isScheduled, readMeetingId]);
  // The room was closed under both people (a block during the call, S5 fix round 2): straight back to the chat, with
  // no "How did your meeting go?", which would ask each to rate the person just blocked (or the one who blocked them).
  // It says "The call has ended." itself, once (S5 fix 6: three signals can lead here, see CallRoom).
  const addToast = useToastStore((s) => s.addToast);
  const leaveClosedRoom = useCallback(() => {
    if (leftRoom.current) return;
    leftRoom.current = true;
    setLeaving(true);
    addToast(CALL_ENDED, 'info');
    navigate(`/messages/${conversationId}`, { replace: true });
  }, [navigate, conversationId, addToast]);
  const live = conn && conn.room === roomKey ? conn : null;

  // A scheduled meeting opened early waits on a countdown; one long over says
  // so. Once the person is in the room, neither takes them out of it again.
  const gated = isScheduled && !forceJoin && !live;
  const waiting = gated && startMs !== null && now < startMs - EARLY_JOIN_MS;
  const ended = gated && isMeetingOver(meeting?.startAt, meeting?.durationMin, now);
  // The room's token is minted as the person goes in: once the start time is
  // known, after the countdown or "Join now anyway". Minted on page load, a page
  // opened early entered later on a token from outside the meeting's window,
  // and the server never counted that person as there (calls never unlocked).
  const entering = scheduleChecked && !waiting && !ended;

  useEffect(() => {
    if (!entering) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await api.post(`/dm/conversations/${conversationId}/call-token`, { kind });
        if (!cancelled) {
          setConn({
            token: data.data.token, url: data.data.url, room: `${conversationId}:${kind}`,
            meetingId: typeof data.data.meetingId === 'string' ? data.data.meetingId : null,
          });
        }
      } catch (e) {
        if (!cancelled) setError(errorMessage(e, 'Could not start the call. Try again from the chat.'));
      }
    })();
    return () => { cancelled = true; };
  }, [entering, conversationId, kind]);

  // Tick the countdown while we're waiting for a scheduled meeting to open.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);

  if (error) {
    return (
      <div
        className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[#0b0b12] px-6 text-center text-white"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <p className="max-w-sm text-lg">{error}</p>
        <button onClick={leave} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-white/10 px-4 text-sm font-medium hover:bg-white/20">
          <ArrowLeft className="h-4 w-4" /> Back to chat
        </button>
      </div>
    );
  }

  // A scheduled meeting whose window has fully ended (isMeetingOver) — don't
  // drop into an empty room; point them back to the chat to call now.
  if (ended && meeting?.startAt) {
    return (
      <div
        className="flex min-h-[100dvh] flex-col items-center justify-center gap-5 bg-[#0b0b12] px-6 text-center text-white"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10">
          <CalendarClock className="h-7 w-7 text-white/60" />
        </div>
        <div className="space-y-1">
          <p className="text-lg font-semibold">This meeting has ended</p>
          <p className="text-sm text-white/50">{whenWithZone(meeting.startAt, viewerZone())}</p>
        </div>
        <p className="max-w-xs text-xs text-white/40">You can start a new call from the chat.</p>
        <button onClick={leave} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-white/10 px-4 text-sm font-medium hover:bg-white/20">
          <ArrowLeft className="h-4 w-4" /> Back to chat
        </button>
      </div>
    );
  }

  // A scheduled meeting opened early — show a countdown, but never trap the user:
  // they can join now anyway, or go back.
  if (waiting && meeting?.startAt && startMs !== null) {
    const remaining = startMs - now;
    const localTime = whenWithZone(meeting.startAt, viewerZone());
    return (
      <div
        className="flex min-h-[100dvh] flex-col items-center justify-center gap-5 bg-[#0b0b12] px-6 text-center text-white"
        style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-white/10">
          <CalendarClock className="h-7 w-7 text-white/80" />
        </div>
        <div className="space-y-1">
          <p className="text-white/60 text-sm">Your meeting starts in</p>
          <p className="text-3xl font-bold tabular-nums">{untilLabel(remaining)}</p>
          <p className="text-white/50 text-sm">{localTime}</p>
        </div>
        <p className="max-w-xs text-xs text-white/40">
          You can wait here — it opens automatically {MEETING_JOIN_EARLY_MIN} minutes before — or join now if you're ready early.
        </p>
        <div className="flex flex-col items-center gap-3">
          <button
            onClick={() => setForceJoin(true)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Join now anyway
          </button>
          <button onClick={leave} className="inline-flex min-h-[44px] items-center gap-2 text-sm text-white/70 hover:text-white">
            <ArrowLeft className="h-4 w-4" /> Back to chat
          </button>
        </div>
      </div>
    );
  }

  // Don't flash into the room before we know a scheduled meeting's start time,
  // or before its token is here.
  if (!live || (isScheduled && !scheduleChecked)) {
    return <div className="min-h-[100dvh] bg-[#0b0b12]"><PageLoader /></div>;
  }

  return <CallRoom conversationId={conversationId ?? ''} kind={kind} live={live} leaveRoom={leaveRoom} onRoomClosed={leaveClosedRoom} leaving={leaving} onPartnerSeen={partnerSeen} partnerProbe={partnerProbe} departRef={departRef} />;
}

/**
 * The room itself: the top bar, the stage, LiveKit's controls and, since 1 Nov 2026 (T7, 30 Oct review 5a), the
 * pair's chat. The chat is closed when the room opens (the video is the point of it) and the Chat button counts
 * what the other person writes meanwhile. Open, it sits beside the stage from 640px and under the controls on a
 * phone, with the stage shrinking above it; it lives inside the LiveKit room, so the call runs on while they type.
 * The page is 100dvh and keeps the iPhone's home-indicator inset clear under whatever is lowest.
 */
function CallRoom({ conversationId, kind, live, leaveRoom, onRoomClosed, leaving, onPartnerSeen, partnerProbe, departRef }: {
  conversationId: string;
  kind: 'audio' | 'video';
  live: { token: string; url: string };
  /** Leaving the room: to the feedback question after a meeting the other person was in, else to the chat (T8). */
  leaveRoom: () => void;
  /** The room was closed under both people: back to the chat, asking nothing. */
  onRoomClosed: () => void;
  /** The person has pressed leave and is on their way out. */
  leaving: boolean;
  onPartnerSeen: () => void;
  /** Set inside the room: whether anyone else is in it now, read by the leave (outside the room). */
  partnerProbe: MutableRefObject<() => boolean>;
  /** Set inside the room: this side's departure (goodbye, then disconnect), awaited by the leave. */
  departRef: MutableRefObject<() => Promise<void>>;
}) {
  const myUserId = useAuthStore((s) => s.user?.id);
  // Whether this call may go on (S5 fix 6, call-permission.ts): read as the room opens, and again the moment a block
  // changes (user:<me>:blocks reaches both people) or the room starts reconnecting. Refused, the call ends for this
  // side exactly as a closed room does, whatever LiveKit has or has not said.
  const permission = useQuery({
    queryKey: ['call-permission', conversationId],
    queryFn: () => readCallPermission(conversationId),
    enabled: !!myUserId && !!conversationId,
    retry: false,
    // Never decided on an answer an earlier call left behind (a block since lifted): read afresh, kept for no one.
    refetchOnMount: 'always',
    gcTime: 0,
    meta: { entities: myUserId ? [E.userBlocks(myUserId)] : [] },
  });
  const recheckPermission = permission.refetch;
  const refusedNow = permission.isFetchedAfterMount && !permission.isFetching && permission.data === 'refused';
  useEffect(() => {
    if (refusedNow) onRoomClosed();
  }, [refusedNow, onRoomClosed]);
  // Kept once known: a block made during the call takes the conversation off the inbox, and the panel must still
  // try the send, so the person reads the server's refusal instead of a Send that went dead.
  const found = useConversationPartner(conversationId);
  const [partner, setPartner] = useState<ConversationPartner | null>(null);
  useEffect(() => {
    if (found) setPartner(found);
  }, [found?.userId, found?.name, found?.isFormerMember]); // eslint-disable-line react-hooks/exhaustive-deps -- the fields stand for the object
  const { data: messages } = useThreadMessages(conversationId, { markRead: false });
  const [chatOpen, setChatOpen] = useState(false);
  // The newest message's time when the panel was last open (or when the room opened): what came after is unread.
  const [seenAt, setSeenAt] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!messages) return;
    if (seenAt === undefined || chatOpen) setSeenAt(newestAt(messages));
  }, [messages, chatOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- seenAt is what this effect sets
  const unread = chatOpen || !messages || seenAt === undefined ? 0 : unreadFrom(messages, partner?.userId, seenAt);

  return (
    <div
      className="flex h-[100dvh] flex-col bg-[#0b0b12] text-white"
      data-lk-theme="default"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <LiveKitRoom
        token={live.token}
        serverUrl={live.url}
        connect
        // The camera is put in the room by CallCamera, with the person's background on it.
        video={false}
        audio
        onDisconnected={(reason) => {
          // The room was closed under both people (a block during the call, 11 Nov 2026): said calmly on the thread,
          // and no question about a meeting with someone just blocked.
          if (reason === DisconnectReason.ROOM_DELETED) {
            onRoomClosed();
            return;
          }
          // This side's own leave (its button, or the page moving on): the leave already under way.
          if (reason === DisconnectReason.CLIENT_INITIATED) {
            leaveRoom();
            return;
          }
          // Any other disconnect (S5 fix 6): a call no longer allowed ends as a closed room does, never as a meeting to
          // rate; otherwise the ordinary leave. The read is bounded, so the page always moves on.
          void readCallPermissionWithin(conversationId).then((now) => {
            if (afterDisconnect(reason, now) === 'closed') onRoomClosed();
            else leaveRoom();
          });
        }}
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'transparent' }}
      >
        <CallReactionsProvider>
          {/* Slim top bar — leave affordance + what kind of call this is, then background, reactions and the chat.
              Inside the room since 20 Dec 2026: the first two need it. */}
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-white/10 px-4">
            <button
              onClick={leaveRoom}
              disabled={leaving}
              aria-busy={leaving}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-70"
              aria-label="Leave call and go back to chat"
            >
              {leaving ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <ArrowLeft className="h-5 w-5" />}
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{kind === 'audio' ? 'Audio call' : 'Video call'}</p>
              <p className="text-[11px] text-white/50">Connected on REASON</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <BackgroundButton className={TOOL} />
              <ReactButton className={TOOL} />
              <button
                type="button"
                onClick={() => setChatOpen((v) => !v)}
                aria-pressed={chatOpen}
                aria-label={unread > 0 ? `Chat, ${unread} unread` : 'Chat'}
                data-testid="call-chat-toggle"
                className={`relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-3 text-sm font-medium ${chatOpen ? 'bg-white text-gray-900' : 'text-white/85 hover:bg-white/10 hover:text-white'}`}
              >
                <MessageSquare className="h-5 w-5" aria-hidden="true" />
                <span className="hidden md:inline">Chat</span>
                {unread > 0 && (
                  <span
                    data-testid="call-chat-unread"
                    className="absolute -right-0.5 -top-0.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-rsn-red px-1 text-[11px] font-bold leading-none text-white"
                  >
                    {unread > 9 ? '9+' : unread}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              <CallStage />
              <CallEndWatcher conversationId={conversationId} onLeave={leaveRoom} leaving={leaving} depart={departRef} />
              <PartnerSeen onSeen={onPartnerSeen} probe={partnerProbe} />
              <RecheckOnReconnect recheck={recheckPermission} />
              <div className={`shrink-0 pb-[env(safe-area-inset-bottom)] ${chatOpen ? 'max-sm:pb-0' : ''}`}>
                {/* LiveKit's own controls, without its Leave (it disconnects the room itself, before any goodbye can be
                    said, fix round 1) and without its camera button (it would open a second camera, with no background). */}
                <div className="lk-control-bar [&_.lk-button-group>.lk-button]:min-h-[44px] [&>.lk-button]:min-h-[44px] [&_.lk-button-group-menu>.lk-button]:min-h-[44px]">
                  <div className="lk-button-group">
                    <TrackToggle source={Track.Source.Microphone} aria-label="Microphone" title="Microphone" />
                    <div className="lk-button-group-menu">
                      <MediaDeviceMenu kind="audioinput" aria-label="Choose a microphone" />
                    </div>
                  </div>
                  <CallCameraButton />
                  {supportsScreenSharing() && (
                    <TrackToggle source={Track.Source.ScreenShare} captureOptions={SHARE_OPTIONS} aria-label="Share your screen" title="Share your screen" />
                  )}
                  <StartMediaButton />
                  <button
                    type="button"
                    onClick={leaveRoom}
                    disabled={leaving}
                    aria-busy={leaving}
                    aria-label="Leave call"
                    title="Leave call"
                    data-testid="call-hang-up"
                    className="lk-disconnect-button min-h-[44px] min-w-[44px]"
                  >
                    {leaving ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <PhoneOff className="h-5 w-5" aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </div>
            <aside className={`h-[45dvh] shrink-0 sm:h-auto sm:w-80 ${chatOpen ? 'flex flex-col' : 'hidden'}`} aria-label="Chat panel">
              {/* Keyed by the conversation, like the Messages box (11 Nov 2026): a draft never moves to another call's chat. */}
              <CallChatPanel
                key={conversationId}
                conversationId={conversationId}
                open={chatOpen}
                onClose={() => setChatOpen(false)}
                partner={partner}
                myUserId={myUserId}
              />
            </aside>
          </div>
        </CallReactionsProvider>
        <CallCamera autoStart={kind === 'video'} />
        <RoomAudioRenderer />
      </LiveKitRoom>
    </div>
  );
}

