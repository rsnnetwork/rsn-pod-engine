// Replaces AppLayout for every signed-in page on the preview. Socket life,
// entity invalidation and the incoming-call banner live in App.tsx, so they
// keep working here unchanged.
//
// <main> is the scroll area, exactly as it was in AppLayout, and not the
// window. Old pages were built for that: Messages sizes itself to what <main>
// gives it, the Admin bulk bars stick to the top of <main> (a sticky top bar
// outside it would hide them), and a page that is wider than the screen scrolls
// inside <main> instead of dragging the whole window sideways.
import { useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { isAdmin } from '@/lib/utils';
import { useMessagesUnread } from '@/features/messages/useMessagesUnread';
import ToastContainer from '@/components/ui/Toast';
import OnboardingTour from '@/features/onboarding/OnboardingTour';
import HomeScreenPrompt from '@/features/home-screen/HomeScreenPrompt';
import CalendarReturnWatcher from '@/features/calendar/CalendarReturnWatcher';
import ShellSidebar from './ShellSidebar';
import ShellTopbar from './ShellTopbar';
import MobileNav from './MobileNav';
import PeopleTabs, { PEOPLE_TABS } from './PeopleTabs';
import AdminTabs from './AdminTabs';
import useMainScrollMemory from './useMainScrollMemory';
import { NAV_BY_KEY, onAdmin, onChatThread } from './nav';
import GuestShell from '@/features/call/GuestShell';
import { isEventGuest } from '@/features/call/guest-routes';

/**
 * The signed-in frame. An event guest (Part 2, Task 12) gets the guest frame instead: no member navigation, no Messages
 * badge, no tour, so their browser never asks for a member-only read. Two components, so neither's hooks depend on the
 * kind (a guest made a member mid-visit swaps frames cleanly).
 */
export default function ReasonShell() {
  const guest = useAuthStore((s) => isEventGuest(s.user));
  return guest ? <GuestShell /> : <MemberShell />;
}

function MemberShell() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  // <main> is the scroll area, so it is what keeps its place when the page inside it changes: opening For You after
  // scrolling Circles landed mid-list. A page opens at its top, and Back (from another page, or from a profile, which is
  // outside the shell) returns to the place the member left (CON-01). Only the path decides whether a page is a new one
  // (?tab=, ?q= and ?view= are the same page); it is done before paint so no frame is drawn mid-list.
  useMainScrollMemory(main);
  const user = useAuthStore((s) => s.user);
  // The Messages badge: unread one-to-one messages and, since group chats (26 Oct 2026, C12), every group's unread. The
  // browser tab's "(N) REASON" reads the same number (useMessagesUnread).
  const unreadCount = useMessagesUnread();
  const inPeople = PEOPLE_TABS.some((t) => pathname === t.to || pathname.startsWith(`${t.to}/`));
  const inAdmin = isAdmin(user?.role) && onAdmin(pathname);
  // The old layout's nudge, kept. For You says the same thing in its own card. Messages
  // does without it: that page sizes itself to what <main> has left, and a pinned nudge
  // above it pushes the message box under the phone bar on a window about 640px tall.
  const inMessages = NAV_BY_KEY.messages.match(pathname);
  const nudgeProfile = user?.onboardingCompleted === false && pathname !== '/' && !inMessages;
  // A conversation open (29 Nov 2026): on a phone the thread runs edge to edge, so <main> drops its side and top padding,
  // and keeps at its foot exactly what the bottom bar covers (its 69px and the safe area) instead of 96px, so the message
  // box sits right on the bar. From 721px nothing changes.
  const chatThread = onChatThread(pathname);

  return (
    <div className="h-[100dvh] overflow-hidden bg-white font-reason text-reason-ink antialiased">
      <ShellSidebar unreadCount={unreadCount} />
      <div className="flex h-full min-w-0 flex-col min-[721px]:pl-[calc(82px+env(safe-area-inset-left))] min-[981px]:pl-[calc(232px+env(safe-area-inset-left))]">
        <ShellTopbar />
        {/* Outside <main>, as AppLayout had it: Messages sizes itself to what <main> has
            left, and anything else inside <main> pushes its composer off the screen. */}
        {nudgeProfile && (
          <div className="shrink-0 pl-[max(13px,env(safe-area-inset-left))] pr-[max(13px,env(safe-area-inset-right))] pt-4 min-[721px]:pl-[22px] min-[721px]:pr-[max(22px,env(safe-area-inset-right))] min-[721px]:pt-[22px]">
            <div className="mx-auto flex w-full max-w-[1400px] flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#f3dcb8] bg-[#fff8ec] px-4 py-3 text-[13px]">
              <span><strong>Complete your profile</strong> so REASON can suggest people with a reason to meet you.</span>
              <Link to="/onboarding" className="flex min-h-[44px] items-center rounded-[11px] bg-reason-red px-4 font-bold text-white">Complete now</Link>
            </div>
          </div>
        )}
        {/* Below 721px the bottom bar (MobileNav, 69px and the safe area) is fixed over the foot of <main>. The bottom
            padding lets the last thing on a page scroll up above it; the scroll padding, the same amount, keeps anything
            the browser scrolls into view (a focused field, an anchor, scrollIntoView) above it too, instead of right
            behind the bar at the foot of <main> (F7 fix round 3: End event landed under the bar). From 721px there is
            no bar, so no scroll padding. With a conversation open on a phone (data-chat-thread) the foot is the bar's
            own height, and the sides and top are the safe area only. */}
        <main ref={main} className="max-[720px]:data-[chat-thread]:pb-[calc(69px+env(safe-area-inset-bottom))] max-[720px]:data-[chat-thread]:pt-0 max-[720px]:data-[chat-thread]:pl-[env(safe-area-inset-left)] max-[720px]:data-[chat-thread]:pr-[env(safe-area-inset-right)] min-h-0 flex-1 overflow-y-auto pb-[calc(96px+env(safe-area-inset-bottom))] scroll-pb-[calc(96px+env(safe-area-inset-bottom))] min-[721px]:scroll-pb-0 pl-[max(13px,env(safe-area-inset-left))] pr-[max(13px,env(safe-area-inset-right))] pt-4 min-[721px]:pb-10 min-[721px]:pl-[22px] min-[721px]:pr-[max(22px,env(safe-area-inset-right))] min-[721px]:pt-[22px]" data-chat-thread={chatThread || undefined}>
          <div className="mx-auto w-full max-w-[1400px]">
            {inPeople && <PeopleTabs />}
            {inAdmin && <AdminTabs />}
            <Outlet />
          </div>
        </main>
      </div>
      <MobileNav unreadCount={unreadCount} />
      <OnboardingTour />
      <HomeScreenPrompt />
      {/* Back from Google or Microsoft after connecting a calendar (Shirley pilot S8): finishes it and says how it went. */}
      <CalendarReturnWatcher />
      <ToastContainer />
    </div>
  );
}
