// The next monthly events, put in front of every member on For You and at the top of Events (Shradha, 22 Dec 2026).
// Each opens its own page, where Register is pressed: nothing here registers anyone. Nothing is drawn when there are none.
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CalendarDays, CheckCircle, ChevronRight } from 'lucide-react';
import { formatEventTime, sharedTitle, type HighlightedEvent } from '@rsn/shared';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { localTimeLabel } from '@/features/public/public-events';

export default function HighlightedEvents({ className }: { className?: string }) {
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  const { data } = useQuery({
    queryKey: ['event-highlights'],
    queryFn: () => api.get('/sessions/highlights').then((r) => r.data.data as HighlightedEvent[]),
    enabled: !!userId,
    meta: { entities: userId ? [E.userSessions(userId)] : [] },
  });
  if (!data?.length) return null;
  const shared = sharedTitle(data.map((e) => e.title));
  const day = formatEventTime(data[0].scheduledAt, data[0].timezone, 'long', { withZone: false }).split(',')[0];
  return (
    <section data-testid="event-highlights" aria-labelledby="event-highlights-title" className={cn('rounded-[18px] border border-[#ffc9c4] bg-reason-pink p-4 font-reason text-reason-ink', className)}>
      <div className="flex items-start gap-3">
        <CalendarDays aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-reason-red" />
        <div className="min-w-0">
          <h2 id="event-highlights-title" className="text-[17px] font-extrabold leading-snug tracking-[-0.02em] [overflow-wrap:anywhere]">{shared?.name ?? (data.length === 1 ? data[0].title : 'Next events')}</h2>
          <p className="text-[14px] text-[#4d5562]">{day}. Every {data[0].repeats} of the month.</p>
        </div>
      </div>
      <ul className="mt-3 grid gap-2 min-[721px]:grid-cols-3">
        {data.map((e, i) => {
          const local = localTimeLabel(e.scheduledAt, e.timezone);
          return (
            <li key={e.id} className="min-w-0">
              <Link to={`/sessions/${e.id}`} data-testid="event-highlight" className="flex h-full min-h-[56px] items-center gap-2 rounded-[13px] border border-reason-line bg-white px-3 py-2 hover:border-reason-red">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-bold [overflow-wrap:anywhere]">{shared?.parts[i] ?? e.title}</span>
                  <span className="block text-[13px] text-[#4d5562]">{formatEventTime(e.scheduledAt, e.timezone, 'clock')}</span>
                  {local && <span className="block text-[12px] text-[#4d5562]">{local}</span>}
                </span>
                {e.going
                  ? <span className="flex shrink-0 items-center gap-1 text-[12px] font-bold text-green-700"><CheckCircle aria-hidden="true" className="h-4 w-4" /> Going</span>
                  : <span className="flex shrink-0 items-center text-[13px] font-bold text-reason-red-hover">View<ChevronRight aria-hidden="true" className="h-4 w-4" /></span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
