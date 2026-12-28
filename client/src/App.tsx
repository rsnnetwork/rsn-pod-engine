import { Suspense, lazy, useEffect, useRef } from 'react';
import { Routes, Route, Navigate, useParams } from 'react-router-dom';
import { connectSocket, disconnectSocket, getSocket, reconnectSocket } from '@/lib/socket';
import { useEntityChangedHandler } from '@/realtime/useEntityChangedHandler';
import { useSessionFollowsServer } from '@/realtime/useSessionFollowsServer';
import { useToastStore } from '@/stores/toastStore';
import { useTabTitleCount } from '@/hooks/useTabTitleCount';
import { useMessageChime } from '@/hooks/useMessageChime';
import { useUnsentVoiceGuard } from '@/features/messages/voice/useLeaveGuard';

// Backward-compat: old invite emails (pre-cbcef30) pointed users at
// `/sessions/:id/live` (plural). The actual route is `/session/:id/live`
// (singular). Anyone who still has an old email in their inbox keeps
// working forever because we redirect the bad URL to the right one.
function LiveRedirectCompat() {
  const { sessionId } = useParams();
  return <Navigate to={`/session/${sessionId}/live`} replace />;
}
import { useAuthStore } from '@/stores/authStore';
import ReasonShell from '@/features/reason/shell/ReasonShell';
import ForYouPage from '@/features/reason/for-you/ForYouPage';
import HumanProfilePage from '@/features/reason/human/HumanProfilePage';
import EntitiesPage from '@/features/reason/entities/EntitiesPage';
import EntityProfilePage from '@/features/reason/entities/EntityProfilePage';
import ProtectedRoute from '@/components/layout/ProtectedRoute';
import PublicPage from '@/features/public/PublicPage';
import LoginPage from '@/features/auth/LoginPage';
import VerifyPage from '@/features/auth/VerifyPage';
import ProfilePage from '@/features/profile/ProfilePage';
import PublicProfilePage from '@/features/profile/PublicProfilePage';
import YourProfilePage from '@/features/reason/profile/YourProfilePage';
import ProfilePreviewPage from '@/features/reason/profile/ProfilePreviewPage';
import SharedProfilePage from '@/features/reason/profile/SharedProfilePage';
import PodsPage from '@/features/pods/PodsPage';
import PodDetailPage from '@/features/pods/PodDetailPage';
import SessionsPage from '@/features/sessions/SessionsPage';
import SessionDetailPage from '@/features/sessions/SessionDetailPage';
import CreateSessionPage from '@/features/sessions/CreateSessionPage';
import InvitesPage from '@/features/invites/InvitesPage';
import InviteAcceptPage from '@/features/invites/InviteAcceptPage';
import LiveSessionPage from '@/features/live/LiveSessionPage';
import SessionGuard from '@/features/live/SessionGuard';
import HostDashboardPage from '@/features/host/HostDashboardPage';
import RecapPage from '@/features/sessions/RecapPage';
import MatchingBoardPage from '@/features/schedule/MatchingBoardPage';
import { PageLoader } from '@/components/ui/Spinner';
import MeetingDetailPage from '@/features/meetings/MeetingDetailPage';
import MessagesPage from '@/features/messages/MessagesPage';
import MeetPage from '@/features/messages/MeetPage';
import EncounterHistoryPage from '@/features/sessions/EncounterHistoryPage';
import MatchesPage from '@/features/matches/MatchesPage';
import AgentsPage from '@/features/agents/AgentsPage';
import SearchPage from '@/features/search/SearchPage';
import ConnectionsPage from '@/features/reason/people/ConnectionsPage';
import EveryonePage from '@/features/reason/people/EveryonePage';
import CityPage from '@/features/reason/people/city/CityPage';
import AgentDetailPage from '@/features/agents/AgentDetailPage';
import CirclesPage from '@/features/circles/CirclesPage';
import CircleDetailPage from '@/features/circles/CircleDetailPage';
import AdminDashboardPage from '@/features/admin/AdminDashboardPage';
import AdminAnalyticsPage from '@/features/admin/AdminAnalyticsPage';
import AdminJoinRequestActionPage from '@/features/admin/AdminJoinRequestActionPage';
import AdminUsersPage from '@/features/admin/AdminUsersPage';
import AdminUserInspectorPage from '@/features/admin/AdminUserInspectorPage';
import AdminPeoplePage from '@/features/staff-people/AdminPeoplePage';
import PreparedProfilePage from '@/features/staff-people/PreparedProfilePage';
import StaffMemberPage from '@/features/staff-people/StaffMemberPage';
import AdminJoinRequestsPage from '@/features/admin/AdminJoinRequestsPage';
import AdminCircleRequestsPage from '@/features/admin/AdminCircleRequestsPage';
import AdminPodsPage from '@/features/admin/AdminPodsPage';
import AdminSessionsPage from '@/features/admin/AdminSessionsPage';
import AdminModerationPage from '@/features/admin/AdminModerationPage';
import AdminTemplatesPage from '@/features/admin/AdminTemplatesPage';
import AdminEmailPage from '@/features/admin/AdminEmailPage';
import AdminSupportPage from '@/features/admin/AdminSupportPage';
import AdminFeedbackPage from '@/features/admin/AdminFeedbackPage';
import SettingsPage from '@/features/settings/SettingsPage';
import NotificationsPage from '@/features/notifications/NotificationsPage';
import BillingPage from '@/features/billing/BillingPage';
import SupportPage from '@/features/support/SupportPage';
import NotFoundPage from '@/features/misc/NotFoundPage';
import RequestToJoinPage from '@/features/auth/RequestToJoinPage';
import OnboardingFlow from '@/features/onboarding/OnboardingFlow';
import ToastContainer from '@/components/ui/Toast';
import CallLayer from '@/features/calls/CallLayer';
import { CALL_LINK_BASE_PATH, EVENT_LINK_BASE_PATH } from '@rsn/shared';
import useTellCameFrom from '@/features/stats/useTellCameFrom';
import CallLinkPage from '@/features/call/CallLinkPage';
import GuestHome from '@/features/call/GuestHome';
import { GUEST_HOME_PATH } from '@/features/call/guest-routes';

// The organisers' event report (Part 3 Task 9): a page few people open, so it loads only when it is.
const EventReportPage = lazy(() => import('@/features/sessions/report/EventReportPage'));

export default function App() {
  const { checkSession } = useAuthStore();
  // Bug 32 (19 May Ali) — keep ONE Socket.IO connection alive for the
  // user's whole authenticated session. Pre-fix the socket was created
  // with autoConnect:false and only connectSocket()-ed by
  // useSessionSocket inside live event pages. On every other page
  // (Home, Pods, Invites, etc.) the WebSocket was never opened — so the
  // server's pod:membership_updated / entity:changed broadcasts had
  // nowhere to land in the browser. NotificationBell registered
  // listeners on a socket that wasn't connected; nothing fired. Connect
  // here on app boot whenever a token is present, refresh when it
  // changes, disconnect on logout. Live-event pages call connectSocket
  // again, which is a no-op when already connected.
  const accessToken = useAuthStore((s) => s.accessToken);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isSessionChecked = useAuthStore((s) => s.isSessionChecked);
  const addToast = useToastStore((s) => s.addToast);

  // Track the last token we handed the socket so we can distinguish "first
  // connect" from "token rotated" — the latter needs a hard
  // disconnect+connect to escape socket.io's reconnect-retry state if a
  // stale token put us there.
  const lastConnectedTokenRef = useRef<string | null>(null);
  const connectErrorBannerShownRef = useRef(false);

  useEffect(() => {
    // 7 Sep 2026 (Stefan's test): do NOT run the boot session check on the
    // magic-link callback route. VerifyPage installs the fresh session there,
    // and a concurrent boot check carrying the user's stale localStorage token
    // could fail and clear auth out from under the just-completed verify,
    // bouncing the user to /login on the first click. VerifyPage runs its own
    // checkSession after installing the new tokens.
    if (window.location.pathname.startsWith('/auth/verify')) return;
    checkSession();
  }, []);

  useEffect(() => {
    // Bug 32 (19 May Ali) — do NOT connect until checkSession has finished
    // validating whatever token came out of localStorage. Connecting with a
    // stale token sends socket.io into reconnect-backoff, after which
    // subsequent connect() calls are no-ops and the new token (when refresh
    // succeeds) keeps trying to ride the dead connection.
    if (!isSessionChecked) return;

    if (!(isAuthenticated && accessToken)) {
      disconnectSocket();
      lastConnectedTokenRef.current = null;
      connectErrorBannerShownRef.current = false;
      return;
    }

    const previousToken = lastConnectedTokenRef.current;
    if (previousToken && previousToken !== accessToken) {
      // Token rotated mid-session (refresh path). Force a fresh handshake
      // — plain connect() is a no-op while the engine is in retry-backoff.
      reconnectSocket(accessToken);
    } else {
      connectSocket(accessToken);
    }
    lastConnectedTokenRef.current = accessToken;
    // Reset the banner suppression — a new token means we're allowed to
    // notify the user again if THIS one also fails.
    connectErrorBannerShownRef.current = false;
  }, [accessToken, isAuthenticated, isSessionChecked]);

  // Bug 32 (19 May Ali) — surface persistent socket failures to the user.
  // socket.io retries silently up to 20× by default; without this listener
  // the UI just looks "frozen" while realtime is dead. Console-log every
  // attempt for dev visibility, toast a single banner after N failures so
  // we don't spam.
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;
    const CONNECT_ERROR_THRESHOLD = 3;
    let attempts = 0;

    const onConnect = () => {
      attempts = 0;
      connectErrorBannerShownRef.current = false;
    };
    const onConnectError = (err: Error) => {
      attempts += 1;
      // eslint-disable-next-line no-console
      console.warn(`[socket] connect_error (attempt ${attempts}):`, err?.message ?? err);
      if (attempts >= CONNECT_ERROR_THRESHOLD && !connectErrorBannerShownRef.current) {
        connectErrorBannerShownRef.current = true;
        addToast('Live updates disconnected — trying to reconnect…', 'error');
      }
    };

    socket.on('connect', onConnect);
    socket.on('connect_error', onConnectError);
    return () => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
    };
  }, [addToast]);

  // App-level presence heartbeat (8 Sep 2026, Ali) — tell the server we're
  // actually on the platform while the tab is open and in the foreground, so a
  // member reads as "online" (DM dot + Meet-now gate) only when genuinely here,
  // not from a lingering/backgrounded socket. Stops when hidden; the server key
  // expires within a minute, flipping them to offline.
  // 11 Nov 2026 (Shirley Palmer's RSN 07): the tab going to the background says so at once (`presence:away`), so the
  // member reads as away (still reachable by a call) instead of waiting a minute for the key to lapse, and a
  // (re)connection says where the tab is straight away: the server no longer marks anyone online just for connecting.
  useEffect(() => {
    if (!(isAuthenticated && accessToken)) return;
    const socket = getSocket();
    // Only on a live connection: a word queued while disconnected would arrive late and out of date. The connect
    // handler says where the tab is the moment the connection is back.
    const ping = () => {
      if (socket.connected && document.visibilityState === 'visible') socket.emit('presence:ping');
    };
    const onVisibility = () => {
      if (!socket.connected) return;
      if (document.visibilityState === 'visible') socket.emit('presence:ping');
      else socket.emit('presence:away');
    };
    ping();
    const iv = setInterval(ping, 25_000);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', ping);
    socket.on('connect', ping);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', ping);
      socket.off('connect', ping);
    };
  }, [isAuthenticated, accessToken]);

  // Realtime migration Phase 1 (19 May Ali) — mount the generic
  // entity:changed handler at the app root. Every query that declares
  // meta.entities will be auto-invalidated when the server emits a
  // matching entity. Replaces NotificationBell's hard-coded query-key
  // list as queries migrate to the new pattern over Phases 3a–3g.
  // Phase 5 — useLegacyInvalidationBridge deleted. useEntityChangedHandler
  // now owns all realtime cache invalidation; every query declares
  // meta.entities and the server emits entity:changed for every mutation.
  useEntityChangedHandler();
  // The session in the auth store (the onboarding gate, the top bar) follows the member's own user:<id> on every tab
  // and device, as the cached reads follow their tags (final sweep F1, 2 Nov 2026).
  useSessionFollowsServer();

  // 30 Oct 2026 (L8): "(N) REASON" in the browser tab while messages are unread, and a chime when one comes in. Here,
  // not in the shell: the profile and the meeting room are outside it. Signed out, the tab reads "REASON" and nothing
  // sounds.
  const signedInId = useAuthStore((s) => (s.isAuthenticated ? s.user?.id : undefined));
  useTabTitleCount();
  useTellCameFrom();
  useMessageChime(signedInId);
  // A voice note this member has not sent, kept in a conversation: closing or reloading the tab from ANY page asks
  // first, the full-screen ones outside the shell too (a profile, the meeting room, a live event, onboarding), since
  // the note outlives the Messages page but not the tab (11 Nov 2026).
  useUnsentVoiceGuard(signedInId);

  return (
    <>
      {/* A call rings, and enters the room when answered, from every screen (1 Nov 2026). */}
      {isAuthenticated && <CallLayer />}
      <Routes>
      {/* Public pages */}
      <Route path="/welcome" element={<Navigate to="/login" replace />} />
      {/* The public pages (open sign-up, 21 Dec 2026). While it is off each goes to Home, which asks to sign in. */}
      <Route path="/how-it-works" element={<PublicPage page="how" />} />
      <Route path="/events" element={<PublicPage page="events" />} />
      <Route path="/about" element={<PublicPage page="about" />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/request-to-join" element={<RequestToJoinPage />} />
      <Route path="/auth/verify" element={<VerifyPage />} />
      <Route path="/invite/:code" element={<InviteAcceptPage />} />
      {/* An event's call link (Part 2, Task 12): anyone holding it, signed in or not, and never platform
          onboarding on the way in. The path is the shared constant's (Stefan still has to confirm the naming). */}
      <Route path={`${CALL_LINK_BASE_PATH}/:code`} element={<CallLinkPage />} />
      {/* The event link (Stefan, 11 Nov 2026): /events/<name>-<n>[-<tail>] opens the same entry; the server reads the slug
          where it reads a code. */}
      <Route path={`${EVENT_LINK_BASE_PATH}/:code`} element={<CallLinkPage />} />
      {/* Admin email-action page — token IS the auth, no session required. */}
      <Route path="/admin/jr/:token" element={<AdminJoinRequestActionPage />} />
      {/* A member's public profile link (Shirley pilot S6, D5): the public card only, open signed out. */}
      <Route path="/p/:token" element={<><SharedProfilePage /><ToastContainer /></>} />

      {/* Protected with layout */}
      <Route element={<ProtectedRoute><ReasonShell /></ProtectedRoute>}>
        <Route path="/" element={<ForYouPage />} />
        <Route path="/entities" element={<EntitiesPage />} />
        <Route path="/introductions" element={<Navigate to="/" replace />} />
        {/* 21 Oct 2026: your profile the way others see it; the form it used to be is one tap away at /profile/edit,
            which a fixed path ranks ahead of /profile/:userId. */}
        <Route path="/profile" element={<YourProfilePage />} />
        <Route path="/profile/edit" element={<ProfilePage />} />
        <Route path="/profile/:userId" element={<PublicProfilePage />} />
        <Route path="/pods" element={<PodsPage />} />
        <Route path="/pods/:podId" element={<PodDetailPage />} />
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/sessions/new" element={<CreateSessionPage />} />
        <Route path="/sessions/:sessionId" element={<SessionDetailPage />} />
        <Route path="/sessions/:sessionId/recap" element={<RecapPage />} />
        {/* The organisers' event report (10 Nov 2026 spec 03, Part 3 Task 9), loaded when opened. */}
        <Route path="/sessions/:sessionId/report" element={<Suspense fallback={<PageLoader />}><EventReportPage /></Suspense>} />
        {/* The organisers' matching board of a rounds event (10 Nov 2026 spec, Part 2 Task 13). */}
        <Route path="/sessions/:sessionId/board" element={<MatchingBoardPage />} />
        {/* A meeting two members agreed (26 Oct 2026), under Events. */}
        <Route path="/meetings/:meetingId" element={<MeetingDetailPage />} />
        <Route path="/encounters" element={<EncounterHistoryPage />} />
        <Route path="/matches" element={<MatchesPage />} />
        {/* Wave 2: agents are the primary way to look for people. /matches
            stays as the browse-everyone fallback. */}
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/search" element={<SearchPage />} />
        <Route path="/connections" element={<ConnectionsPage />} />
        <Route path="/people/everyone" element={<EveryonePage />} />
        <Route path="/people/city" element={<CityPage />} />
        <Route path="/agents/:id" element={<AgentDetailPage />} />
        <Route path="/circles" element={<CirclesPage />} />
        <Route path="/circles/:circleId" element={<CircleDetailPage />} />
        <Route path="/messages" element={<MessagesPage />} />
        {/* Feature 18 (13 May spec) — one-click DM open. The recap, profile,
            and post-event pages send users to /messages/new/:userId, which
            renders the same page in "compose new" mode for that target user.
            Order matters: this must precede /:conversationId so "new" isn't
            interpreted as a conversation id. */}
        <Route path="/messages/new/:userId" element={<MessagesPage />} />
        {/* A group chat (26 Oct 2026, COM-04): Messages with the group's thread open beside the inbox. */}
        <Route path="/messages/g/:groupId" element={<MessagesPage />} />
        <Route path="/messages/:conversationId" element={<MessagesPage />} />
        <Route path="/invites" element={<InvitesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        {/* The events someone joined from a link: an event guest's home (ReasonShell gives a guest the guest frame). */}
        <Route path={GUEST_HOME_PATH} element={<GuestHome />} />
        {/* Every notification in one list (30 Oct 2026); the bell's foot links here. */}
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/billing" element={<BillingPage />} />
        <Route path="/support" element={<SupportPage />} />
        <Route path="/admin" element={<AdminDashboardPage />} />
        <Route path="/admin/analytics" element={<AdminAnalyticsPage />} />
        <Route path="/admin/users" element={<AdminUsersPage />} />
        <Route path="/admin/users/:id" element={<AdminUserInspectorPage />} />
        <Route path="/admin/people" element={<AdminPeoplePage />} />
        <Route path="/admin/people/new" element={<PreparedProfilePage />} />
        <Route path="/admin/people/prepared/:id" element={<PreparedProfilePage />} />
        <Route path="/admin/people/members/:id" element={<StaffMemberPage />} />
        <Route path="/admin/join-requests" element={<AdminJoinRequestsPage />} />
        {/* Ben field test (13 Nov 2026): members ask for a circle; an admin approves or declines. */}
        <Route path="/admin/circle-requests" element={<AdminCircleRequestsPage />} />
        <Route path="/admin/pods" element={<AdminPodsPage />} />
        <Route path="/admin/sessions" element={<AdminSessionsPage />} />
        <Route path="/admin/moderation" element={<AdminModerationPage />} />
        <Route path="/admin/templates" element={<AdminTemplatesPage />} />
        <Route path="/admin/email" element={<AdminEmailPage />} />
        <Route path="/admin/support" element={<AdminSupportPage />} />
        {/* Feedback after meetings (30 Oct 2026): every answer, and a CSV of them. */}
        <Route path="/admin/feedback" element={<AdminFeedbackPage />} />
      </Route>

      {/* Protected without layout (full-screen) */}
      {/* 7 Sep 2026: the toast container lives in the signed-in shell, which this
          full-screen route never mounts, so nothing said during onboarding
          ("Photo added.", the Google photo outcome) was ever visible. */}
      <Route path="/onboarding" element={<ProtectedRoute><><OnboardingFlow /><ToastContainer /></></ProtectedRoute>} />
      <Route path="/people/:userId" element={<ProtectedRoute><><HumanProfilePage /><ToastContainer /></></ProtectedRoute>} />
      {/* Shirley pilot S6: your Human Profile as a member with no connection to you sees it. Full screen like theirs; a
          fixed path, so it ranks ahead of /profile/:userId. */}
      <Route path="/profile/preview" element={<ProtectedRoute><><ProfilePreviewPage /><ToastContainer /></></ProtectedRoute>} />
      <Route path="/entities/:entityId" element={<ProtectedRoute><><EntityProfilePage /><ToastContainer /></></ProtectedRoute>} />
      <Route path="/meet/:conversationId" element={<ProtectedRoute><MeetPage /></ProtectedRoute>} />
      <Route path="/session/:sessionId/live" element={<ProtectedRoute><SessionGuard><LiveSessionPage /></SessionGuard></ProtectedRoute>} />
      <Route path="/session/:sessionId/host" element={<ProtectedRoute><HostDashboardPage /></ProtectedRoute>} />
      <Route path="/sessions/:sessionId/live" element={<LiveRedirectCompat />} />

      <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </>
  );
}
