// The members listed in the same city, A to Z, as Everyone draws them. A request from here starts as an in person coffee.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { EveryoneMember, MemberCity } from '@rsn/shared';
import { Skeleton } from '@/components/ui/Spinner';
import { cn } from '@/lib/utils';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import MeetSheet from '../../human/MeetSheet';
import { fetchCityMembers, personName, reasonKeys } from '../../api';
import { CONNECTION_LOST } from '../../errors';
import EveryoneCard from '../EveryoneCard';

const BUTTON = 'min-h-[44px] rounded-[11px] px-4 text-[13px] font-bold';
const GRID = 'grid gap-3 min-[1024px]:grid-cols-2';
const BOX = 'rounded-2xl border border-reason-line bg-white p-4';

export default function CityMembers({ city }: { city: MemberCity }) {
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  const [meeting, setMeeting] = useState<{ userId: string; displayName: string } | null>(null);
  const { data, isPending, isError, fetchStatus, refetch, hasNextPage, fetchNextPage, isFetchingNextPage, isFetchNextPageError } = useInfiniteQuery({
    queryKey: reasonKeys.cityMembers(city.key),
    queryFn: ({ pageParam }) => fetchCityMembers(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!userId,
    // city:<key> when someone joins, leaves or moves; the rest as on Everyone (a request, a conversation, a block).
    meta: { entities: userId ? [E.city(city.key), E.userInvites(userId), E.userDms(userId), E.userBlocks(userId)] : [] },
  });
  const seen = new Set<string>();
  const people = (data?.pages ?? []).flatMap((p) => p.people).filter((p) => !seen.has(p.id) && !!seen.add(p.id));
  const meet = (p: EveryoneMember) => setMeeting({ userId: p.id, displayName: personName(p.displayName) });

  if (data === undefined && (isError || (isPending && fetchStatus === 'paused'))) {
    return (
      <div role="alert" className={cn(BOX, 'flex flex-col items-start gap-3')}>
        <div>
          <h2 className="text-[15px] font-bold">We could not load the list just now.</h2>
          {fetchStatus === 'paused' && <p className="mt-1 text-[13px] text-reason-muted">{CONNECTION_LOST}</p>}
        </div>
        <button type="button" onClick={() => void refetch()} className={cn(BUTTON, 'bg-reason-red text-white hover:bg-reason-red-hover')}>Try again</button>
      </div>
    );
  }
  if (isPending) {
    return (
      <div className={GRID} aria-busy="true">
        <h2 className="sr-only">Loading the members in {city.name}</h2>
        {[0, 1].map((i) => <Skeleton key={i} className="h-[132px]" />)}
      </div>
    );
  }
  return (
    <section aria-labelledby="city-members">
      {people.length === 0 ? (
        <div className={BOX} data-testid="city-empty">
          <h2 id="city-members" className="text-[15px] font-bold">You are the only one listed in {city.name} so far.</h2>
          <p className="mt-1 text-[13px] text-reason-muted">This list shows only members who added {city.name} here themselves. Others may have it on their profile.</p>
          <Link to={`/people/everyone?q=${encodeURIComponent(city.name)}`} className={cn(BUTTON, 'mt-3 inline-flex items-center bg-reason-red text-white hover:bg-reason-red-hover')}>Search profiles for {city.name}</Link>
        </div>
      ) : (
        <>
          <h2 id="city-members" className="mb-3 text-[17px] font-bold [overflow-wrap:anywhere]">Also in {city.name}</h2>
          <div className={GRID}>{people.map((p) => <EveryoneCard key={p.id} person={p} onMeet={meet} />)}</div>
          {isFetchNextPageError && <p role="alert" className="mt-3 text-[13px] text-reason-muted">We could not load more just now. Try again.</p>}
          {hasNextPage && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }}
                aria-disabled={isFetchingNextPage || undefined}
                className={cn(BUTTON, 'border border-reason-line bg-white text-[#2d3440] hover:bg-reason-soft', isFetchingNextPage && 'cursor-progress')}
              >
                {isFetchingNextPage ? 'Loading more…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
      <MeetSheet person={meeting} city={city.name} onClose={() => setMeeting(null)} />
    </section>
  );
}
