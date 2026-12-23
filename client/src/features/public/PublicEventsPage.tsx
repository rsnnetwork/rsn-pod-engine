// The public Events page: what an RSN event is, and the upcoming ones anyone may join (GET /api/public/events). Each opens
// its own link, which signs a visitor in for that event only: nobody is put through the front page's question to book.
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { EVENT_FORMATS, groupByMonth, type PublicEvent } from '@rsn/shared';
import api from '@/lib/api';
import { Skeleton } from '@/components/ui/Spinner';
import { useAuthStore } from '@/stores/authStore';
import { durationLabel, eventTimeLabel } from '@/features/call/call-entry';
import { REGISTER_PRESSED } from '@/features/call/guest-routes';
import EventImage from '@/features/sessions/EventImage';
import PublicLayout from './PublicLayout';
import PublicStory, { STORY_CTA, STORY_LINK, StoryRow } from './PublicStory';
import { eventAction, eventNotes, localTimeLabel } from './public-events';

const OPEN_PAGE = 'inline-flex min-h-[44px] items-center justify-center rounded-md border border-[#101010] bg-white px-5 text-[15px] font-semibold text-[#101010] hover:bg-[#f5f5f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#101010]';

function EventCard({ event }: { event: PublicEvent }) {
  const action = eventAction(event);
  const local = localTimeLabel(event.startsAt, event.timezone);
  return (
    <li data-testid="public-event" className="flex flex-col gap-4 border-t border-[#ddd] py-6 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 sm:flex-1">
        <EventImage src={event.imageUrl} className="mb-3" />
        <h4 className="text-[20px] font-bold leading-snug tracking-[-.01em] [overflow-wrap:anywhere]">{event.title}</h4>
        <p className="mt-1 text-[16px]">{eventTimeLabel(event.startsAt, event.timezone)}</p>
        {local && <p className="text-[15px] text-[#505050]">{local}</p>}
        <p className="mt-1 text-[15px] text-[#505050]">
          {[EVENT_FORMATS[event.format].label, event.durationMinutes ? durationLabel(event.durationMinutes) : null, ...eventNotes(event)].filter(Boolean).join(', ')}
        </p>
      </div>
      <div className="flex w-full shrink-0 flex-col gap-2 sm:w-44">
        {action && <Link to={event.path} state={REGISTER_PRESSED} aria-label={`${action}: ${event.title}`} className={STORY_CTA}>{action}</Link>}
        <Link to={event.path} aria-label={`Open event page: ${event.title}`} className={OPEN_PAGE}>Open event page</Link>
      </div>
    </li>
  );
}

function UpcomingEvents() {
  // realtime: skip — signed-out visitors have no socket; read again on every visit and when the tab comes back
  const { data, isPending, isError, refetch } = useQuery<PublicEvent[]>({
    queryKey: ['public-events'],
    queryFn: () => api.get('/public/events').then((r) => r.data.data.events),
    staleTime: 60_000,
  });
  return (
    <section aria-labelledby="upcoming" id="upcoming-events" className="clear-both scroll-mt-6 pb-8">
      <h2 id="upcoming" className="mb-4 text-[24px] font-bold tracking-[-.02em] md:text-[28px]">Upcoming events</h2>
      {isPending && <div role="status" aria-label="Loading events" className="space-y-4">{[0, 1].map((i) => <Skeleton key={i} className="h-24 w-full rounded-xl" />)}</div>}
      {isError && (
        <div role="alert" className="border-t border-[#ddd] py-6 text-[17px]">
          <p>We couldn’t load the events just now.</p>
          <button type="button" onClick={() => void refetch()} className={STORY_LINK}>Try again</button>
        </div>
      )}
      {data?.length === 0 && (
        <p data-testid="no-events" className="border-t border-[#ddd] py-6 text-[17px] text-[#505050]">No dates are open right now. Sign up and tell us who you would like to meet, and we can look for them in the meantime.</p>
      )}
      {groupByMonth(data ?? [], (e) => ({ at: e.startsAt, zone: e.timezone })).map((month) => (
        <section key={month.key} aria-label={month.label} className="mb-6">
          <h3 className="mb-3 text-[17px] font-bold text-[#505050]">{month.label}</h3>
          <ul>{month.items.map((e) => <EventCard key={e.path} event={e} />)}</ul>
        </section>
      ))}
    </section>
  );
}

export default function PublicEventsPage() {
  const signedIn = useAuthStore((s) => !!s.user);
  return (
    <PublicLayout title="RSN events">
      {(open) => (
        <PublicStory
          tag="RSN events"
          heading={<>Five conversations.<br />One hour.</>}
          lead="Meet five people online, one at a time. Each conversation lasts eight minutes. We leave time for introductions and switching between rounds."
          actions={<>
            <a href="#upcoming-events" className={STORY_CTA}>See upcoming events</a>
            {signedIn ? <Link to="/sessions" className={STORY_LINK}>Your events</Link> : <button type="button" onClick={() => open('up')} className={STORY_LINK}>Sign up</button>}
          </>}
        >
          <UpcomingEvents />
          <StoryRow title="Before you join">Choose an event that fits your time zone. Bring one question you would genuinely like another person to answer.</StoryRow>
          <StoryRow title="In the room">Skip the pitch, the weather and “What do you do?” Try “What’s a decision you’re struggling with at the moment?” Give each other room to talk.</StoryRow>
          <StoryRow title="After eight minutes">Move on to the next conversation. If you both want more time, arrange to speak again afterwards.</StoryRow>
        </PublicStory>
      )}
    </PublicLayout>
  );
}
