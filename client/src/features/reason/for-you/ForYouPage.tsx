// client/src/features/reason/for-you/ForYouPage.tsx
// "Who matters to me right now, and why?" A tight shortlist (max 5), never a
// directory (Stefan's v4: do not merge For You and People).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { E } from '@/realtime/entities';
import { Skeleton } from '@/components/ui/Spinner';
import OnboardingWelcomeModal from '@/features/onboarding/OnboardingWelcomeModal';
import PageHead from '../ui/PageHead';
import ReasonSheep from '../brand/ReasonSheep';
import HumanCard, { type HumanCardPerson } from '../human/HumanCard';
import MeetSheet from '../human/MeetSheet';
import { cardMoveToast, type CardMove } from '../human/card-moves';
import { statusOf } from '../human/profile-text';
import FromTheTeam from '@/features/staff-people/member/FromTheTeam';
import HighlightedEvents from '@/features/sessions/HighlightedEvents';
import useHandedReason from '@/features/public/useHandedReason';
import CityInvite from './CityInvite';
import ForYouRail from './ForYouRail';
import ReasonDraftCard from './ReasonDraftCard';
import ForYouEmpty from './ForYouEmpty';
import ForYouWaiting from './ForYouWaiting';
import { askedSinceFetch, meetRequestUserId } from './for-you-view';
import { errorMessage, fetchForYou, personName, reasonKeys, setAlreadyMet, setPersonResponse, stateFromPoke, type ForYouMatch } from '../api';
import { CONNECTION_LOST } from '../errors';
import { visibleText } from '../person';

const SHORTLIST = 5;
// Every Save carries this key, so the page can ask which people have a Save in flight.
const SAVE_KEY = ['reason', 'save-person'] as const;
// Every Already met and Not for me carries this one (11 Dec 2026), so each card is busy for its own move.
const MOVE_KEY = ['reason', 'card-move'] as const;
type CardMoveVars = { p: HumanCardPerson; move: CardMove };
// Onboarding's first question, where the member says who they want to meet (the empty state links there too).
const EDIT_WANTS_TO = '/onboarding?edit=q1';

/** `asked`: the member sent them a request since this list was fetched, so the card says so until the list moves them. */
function toCard(m: ForYouMatch, youAreLookingFor: string | null, asked: boolean): HumanCardPerson {
  const industry = visibleText(m.industry);
  const state = stateFromPoke(m.pokeStatus, m.pokeSentByOwner);
  return {
    userId: m.userId,
    displayName: personName(m.displayName),
    avatarUrl: m.avatarUrl,
    role: m.professionalRole,
    company: m.company,
    tags: industry ? [industry] : [],
    reason: m.reason,
    theyCanBring: m.theyCanBring,
    youAreLookingFor,
    state: asked && state === 'none' ? 'requested' : state,
    saved: m.saved,
    profileBadge: m.profileBadge ?? null,
  };
}

export default function ForYouPage() {
  const user = useAuthStore((s) => s.user);
  const userId = user?.id as string | undefined;
  const addToast = useToastStore((s) => s.addToast);
  const qc = useQueryClient();
  const [meeting, setMeeting] = useState<HumanCardPerson | null>(null);
  const section = useRef<HTMLElement>(null);
  const retrying = useRef(false);
  // The people a Save is out for. A ref, not the card's busy flag: that is drawn a render after the first press, so a
  // near-instant double click reached the handler twice and sent two requests (and said "saved" twice).
  const inFlight = useRef(new Set<string>());
  useHandedReason();

  // "Still loading" is isPending: a fetch that is paused (the member is offline) is not loading and has
  // no data either, and must not read as "no one to suggest".
  const { data, dataUpdatedAt, isPending, isError, fetchStatus, refetch } = useQuery({
    queryKey: reasonKeys.forYou,
    queryFn: fetchForYou,
    enabled: !!userId,
    // The next event follows pod membership and the events themselves, so a pod change, and an event created, changed,
    // cancelled or deleted, refresh this page too. The production API announces an event change as user:<id>:sessions
    // (and user:<id>:pods) from release 6 on; before that the sessions tag came only from a member's own doing (registering
    // for an event, leaving one, answering an invite), so a change someone else made is not seen here until the page
    // refreshes for another reason. A block either way takes the person off the list at once (final review, 21 Oct 2026).
    meta: { entities: userId ? [E.user(userId), E.userInvites(userId), E.userDms(userId), E.userPods(userId), E.userSessions(userId), E.userBlocks(userId)] : [] },
  });
  // Offline with nothing to show yet: the request exists and waits for the connection. A skeleton would never
  // tell the member why, so the error says it; the request resumes by itself when the connection returns. The
  // sentence under the heading follows fetchStatus alone, so it is there too when "Try again" is held back.
  const waitingForConnection = isPending && fetchStatus === 'paused';
  // The error replaces the page only when there is nothing else to show: a refresh that fails while a list
  // is on screen (a Save's, a window coming back to the front) leaves the list as it is.
  const cannotLoad = data === undefined && (isError || waitingForConnection);

  // "Try again" is gone from under the member's finger as soon as the request starts (the error becomes a
  // skeleton). When the answer is in, focus goes to the section's heading, so the keyboard is not left nowhere.
  const tryAgain = () => { retrying.current = true; void refetch(); };
  useEffect(() => {
    if (isPending || !retrying.current) return;
    retrying.current = false;
    section.current?.querySelector<HTMLElement>('#foryou-title')?.focus();
  }, [isPending, isError]);

  const save = useMutation({
    mutationKey: SAVE_KEY,
    // With no connection a Save fails at once with the connection sentence, instead of waiting behind a card
    // that looks busy until the network comes back.
    networkMode: 'always',
    mutationFn: (p: HumanCardPerson) => setPersonResponse(p.userId, p.saved ? null : 'saved'),
    onSuccess: async (_r, p) => {
      addToast(p.saved ? `${p.displayName} removed from saved` : `${p.displayName} saved`, 'success');
      // Everything REASON has cached is stale now, so a profile opened later shows the new state...
      await qc.invalidateQueries({ queryKey: reasonKeys.all, refetchType: 'none' });
      // ...but only the list in front of the member is fetched again, and waited for: the card stays busy until it shows its new state.
      await qc.invalidateQueries({ queryKey: reasonKeys.forYou });
    },
    onError: (err) => {
      addToast(errorMessage(err, 'Could not save that right now. Try again in a moment.'), 'error');
      // A 404 means the person is gone: fetch the list again, so their card goes instead of staying with live buttons.
      // Returned, so the card stays busy until the list is in.
      return statusOf(err) === 404 ? qc.invalidateQueries({ queryKey: reasonKeys.forYou }) : undefined;
    },
    // Given back on the mutation itself, not on a .mutate() call: those callbacks are dropped once a later press (for
    // another card) takes the observer over, which would leave the first card stuck for good.
    onSettled: (_data, _error, p) => { inFlight.current.delete(p.userId); },
  });
  const toggleSave = (p: HumanCardPerson) => {
    if (inFlight.current.has(p.userId)) return;
    inFlight.current.add(p.userId);
    save.mutate(p);
  };
  // One useMutation only tracks its latest call, so each card's busy comes from every Save in flight instead.
  const saving = useMutationState({
    filters: { mutationKey: SAVE_KEY, status: 'pending' },
    select: (m) => (m.state.variables as HumanCardPerson).userId,
  });

  // Already met and Not for me (Shradha, 11 Dec 2026): the profile's own calls. Each takes the person off For You, so
  // the list is fetched again and the card goes; the toast says where to undo it.
  const moveMutation = useMutation({
    mutationKey: MOVE_KEY,
    networkMode: 'always',
    mutationFn: ({ p, move }: CardMoveVars) => (move === 'met' ? setAlreadyMet(p.userId, true) : setPersonResponse(p.userId, 'passed')),
    onSuccess: async (_r, { p, move }) => {
      const toast = cardMoveToast(move, p.displayName);
      addToast(toast.message, toast.type, { duration: 4000 });
      await qc.invalidateQueries({ queryKey: reasonKeys.all, refetchType: 'none' });
      await qc.invalidateQueries({ queryKey: reasonKeys.forYou });
    },
    onError: (err) => {
      addToast(errorMessage(err, 'Could not do that right now. Try again in a moment.'), 'error');
      return statusOf(err) === 404 ? qc.invalidateQueries({ queryKey: reasonKeys.forYou }) : undefined;
    },
    onSettled: (_data, _error, { p }) => { inFlight.current.delete(p.userId); },
  });
  const cardMove = (p: HumanCardPerson, move: CardMove) => {
    if (inFlight.current.has(p.userId)) return;
    inFlight.current.add(p.userId);
    moveMutation.mutate({ p, move });
  };
  const moving = useMutationState({
    filters: { mutationKey: MOVE_KEY, status: 'pending' },
    select: (m) => (m.state.variables as CardMoveVars).p.userId,
  });

  // 22 Nov 2026: someone the member has asked leaves the suggestions for "Waiting for their answer" once the list is
  // fetched again. Between the Meet sheet's answer and that fetch, their card says "Request sent" instead of Meet. The
  // Meet sheet's requests are told apart by what they carry (meetRequestUserId).
  const asked = useMutationState({
    filters: { status: 'success', predicate: (m) => meetRequestUserId(m.state.variables) !== null },
    select: (m) => ({ userId: meetRequestUserId(m.state.variables), submittedAt: m.state.submittedAt }),
  });
  const askedNow = askedSinceFetch(asked, dataUpdatedAt);
  const cards = (data?.matches ?? []).slice(0, SHORTLIST).map((m) => toCard(m, data?.youAreLookingFor ?? null, askedNow.has(m.userId)));
  const someWaiting = (data?.waitingCount ?? data?.waiting?.length ?? 0) > 0;

  return (
    <>
      <OnboardingWelcomeModal />
      {/* The onboarding brief's screen 8, "Your matches" (Shradha, 19 Oct 2026), word for word. */}
      <PageHead eyebrow="FOR YOU" title="People worth meeting" subtitle="Based on your answers, here are people you might want to meet." pose="match" />
      <ReasonDraftCard />
      <FromTheTeam />
      <HighlightedEvents className="mb-3" />
      <div className="grid items-start gap-3 min-[981px]:grid-cols-[minmax(0,1fr)_minmax(280px,320px)] min-[981px]:gap-[18px]">
        <section ref={section} aria-labelledby="foryou-title" className="min-w-0 rounded-[15px] border border-reason-line bg-white p-[13px] shadow-[0_6px_24px_rgba(16,18,24,.025)] min-[721px]:rounded-[18px] min-[721px]:p-[18px]">
          {cannotLoad ? (
            <div role="alert" className="flex flex-col items-start gap-3 py-4">
              <div>
                <h2 id="foryou-title" tabIndex={-1} className="text-[15px] font-bold outline-none">We could not load your people just now.</h2>
                {fetchStatus === 'paused' && <p className="mt-1 text-[13px] text-reason-muted">{CONNECTION_LOST}</p>}
              </div>
              <button type="button" onClick={tryAgain} className="min-h-[44px] rounded-[11px] bg-reason-red px-4 text-[13px] font-bold text-white hover:bg-reason-red-hover">Try again</button>
            </div>
          ) : isPending ? (
            <div className="grid gap-3.5" aria-busy="true">
              <h2 id="foryou-title" className="sr-only">Loading your people</h2>
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[150px]" />)}
            </div>
          ) : (
            <>
              {cards.length === 0 ? (
                <ForYouEmpty profileIncomplete={!!data?.profileIncomplete} someWaiting={someWaiting} />
              ) : (
                <>
                  <div className="mb-3 flex items-center justify-between gap-2 min-[721px]:mb-3.5">
                    <div className="flex min-w-0 items-center gap-2 min-[721px]:gap-2.5">
                      <ReasonSheep pose="match" className="h-9 w-9 shrink-0 min-[721px]:h-[42px] min-[721px]:w-[42px]" />
                      <h2 id="foryou-title" tabIndex={-1} className="min-w-0 text-[18px] font-bold leading-[1.12] tracking-[-0.025em] outline-none min-[721px]:text-[22px]">
                        {cards.length === 1 ? '1 person you have a reason to meet' : `${cards.length} people you have a reason to meet`}
                      </h2>
                    </div>
                    <Link to="/matches" aria-label="View all people" className="flex min-h-[44px] shrink-0 items-center px-1 text-[12px] text-[#575f6f] hover:text-reason-red">View all</Link>
                  </div>
                  {/* Two to a row from 1280px, where the list beside the rail has room for two cards with the photo beside
                      the name and View profile beside Meet; one list below (at 1024px, an iPad on its side, a half would be
                      too narrow for either). */}
                  <div className="grid gap-3.5 min-[1280px]:grid-cols-2">
                    {cards.map((p) => (
                      <HumanCard
                        key={p.userId}
                        person={p}
                        source="For You"
                        busy={saving.includes(p.userId) || moving.includes(p.userId)}
                        onMeet={setMeeting}
                        onToggleSave={toggleSave}
                        onCardMove={cardMove}
                      />
                    ))}
                  </div>
                  <p className="mt-3.5 text-[12px] leading-[1.45] text-reason-muted min-[721px]:text-[13px]">
                    When someone wants to meet you too, it becomes a match and you can book a time together.
                  </p>
                </>
              )}
              {/* 22 Nov 2026: a member who asks for many kinds of people gets suggestions as wide as the ask. */}
              {data?.wantsBroad && !data.profileIncomplete && (
                <div data-testid="foryou-narrow" className="mt-3.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-[11px] bg-reason-soft px-3 py-1.5">
                  <p className="min-w-0 text-[12px] leading-[1.45] text-[#4d5562] min-[721px]:text-[13px]">
                    You are looking for many kinds of people, so these suggestions are broad. Narrow who you want to meet for closer ones.
                  </p>
                  <Link to={EDIT_WANTS_TO} className="flex min-h-[44px] shrink-0 items-center text-[12px] font-bold text-reason-red hover:text-reason-red-hover min-[721px]:text-[13px]">Edit who I want to meet</Link>
                </div>
              )}
              <ForYouWaiting waiting={data?.waiting} waitingCount={data?.waitingCount} />
            </>
          )}
        </section>
        <ForYouRail nextEvent={data?.nextEvent} failed={cannotLoad} />
      </div>
      <CityInvite />
      <MeetSheet person={meeting} onClose={() => setMeeting(null)} />
    </>
  );
}
