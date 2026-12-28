// The next monthly events, put in front of every member on For You and at the top of Events (Shradha, 22 Dec 2026).
// Register takes the place in one press (Shradha, 28 Dec 2026) and View opens the event's page. Nothing is drawn when
// there are none.
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CalendarDays, CheckCircle, Loader2 } from 'lucide-react';
import { formatEventTime, sharedTitle, type HighlightedEvent } from '@rsn/shared';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { localTimeLabel } from '@/features/public/public-events';
import useRegisterFromList from './useRegisterFromList';

const HIGHLIGHTS = ['event-highlights'] as const;

export default function HighlightedEvents({ className }: { className?: string }) {
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  const { data } = useQuery({
    queryKey: HIGHLIGHTS,
    queryFn: () => api.get('/sessions/highlights').then((r) => r.data.data as HighlightedEvent[]),
    enabled: !!userId,
    meta: { entities: userId ? [E.userSessions(userId)] : [] },
  });
  const { register, isBusy } = useRegisterFromList(HIGHLIGHTS);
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
            <li key={e.id} data-testid="event-highlight" className="flex min-w-0 flex-col gap-2 rounded-[13px] border border-reason-line bg-white px-3 pb-1.5 pt-3">
              <div className="min-w-0 flex-1">
                <h3 className="text-[14px] font-bold [overflow-wrap:anywhere]">{shared?.parts[i] ?? e.title}</h3>
                <p className="text-[13px] text-[#4d5562]">{formatEventTime(e.scheduledAt, e.timezone, 'clock')}</p>
                {local && <p className="text-[12px] text-[#4d5562]">{local}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                {e.going ? (
                  <span role="status" className="flex min-h-[44px] items-center gap-1.5 text-[14px] font-bold text-green-700"><CheckCircle aria-hidden="true" className="h-4 w-4" /> Going</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void register(e)}
                    aria-disabled={isBusy(e.id) || undefined}
                    aria-label={`Register for ${e.title}`}
                    className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[11px] bg-reason-red px-4 text-[14px] font-bold text-white hover:bg-reason-red-hover"
                  >
                    {isBusy(e.id) && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
                    {isBusy(e.id) ? 'Registering…' : 'Register'}
                  </button>
                )}
                <Link to={`/sessions/${e.id}`} aria-label={`View ${e.title}`} className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 text-[13px] font-semibold text-[#4d5562] underline underline-offset-4 hover:text-reason-red-hover">View</Link>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
