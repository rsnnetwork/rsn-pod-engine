// Your city (Shradha, 11 Dec 2026: "members can find people in the same city too, for in person meeting ... we ask for
// the consent and for the ones interested they get the list"). Off until the member writes a city and presses the
// button; from then on they and the others who chose that city see each other, and nobody else does.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin } from 'lucide-react';
import { Skeleton } from '@/components/ui/Spinner';
import { cn } from '@/lib/utils';
import PageHead from '../../ui/PageHead';
import CityForm from './CityForm';
import CityMembers from './CityMembers';
import useMyCity from './useMyCity';

const QUIET = 'min-h-[44px] rounded-[11px] border border-reason-line bg-white px-4 text-[13px] font-bold text-[#2d3440] hover:bg-reason-soft disabled:opacity-60';
const BOX = 'rounded-2xl border border-reason-line bg-white p-4';

function HiddenNote() {
  return (
    <div className={cn(BOX, 'mb-4')} data-testid="city-hidden">
      <h2 className="text-[15px] font-bold">You are hidden from search</h2>
      <p className="mt-1 text-[13px] text-reason-muted">
        “Show me in search and suggestions” is off in your settings, so nobody sees you here and you do not see them. Turn
        it on to see who is in your city.
      </p>
      <Link to="/settings" className="mt-3 inline-flex min-h-[44px] items-center rounded-[11px] bg-reason-red px-4 text-[13px] font-bold text-white hover:bg-reason-red-hover">Open settings</Link>
    </div>
  );
}

export default function CityPage() {
  const { mine, save, leave, isLeaving } = useMyCity();
  const [changing, setChanging] = useState(false);
  const { data } = mine;
  const list = (city: string) => save.mutateAsync(city).then(() => setChanging(false));

  return (
    <>
      <PageHead eyebrow="PEOPLE" title="Your city" subtitle="Meet members in your city in person. Only people who choose to be listed see each other." pose="match" />
      {!data ? (
        mine.isError || mine.fetchStatus === 'paused' ? (
          <div role="alert" className={cn(BOX, 'flex flex-col items-start gap-3')}>
            <h2 className="text-[15px] font-bold">We could not load your city just now.</h2>
            <button type="button" onClick={() => void mine.refetch()} className={QUIET}>Try again</button>
          </div>
        ) : (
          <div aria-busy="true"><span role="status" className="sr-only">Loading your city</span><Skeleton className="h-[150px]" /></div>
        )
      ) : (
        <>
          {data.hidden && <HiddenNote />}
          {!data.city ? (
            <section className={BOX} aria-labelledby="city-ask" data-testid="city-off">
              <h2 id="city-ask" className="text-[17px] font-bold">See who is in your city</h2>
              <p className="mb-4 mt-1 text-[13px] leading-[1.5] text-reason-muted">
                Write your city to be listed there. You will see the members who chose the same city, and they will see
                you. Nobody else does, and you can leave the list at any time.
              </p>
              <CityForm start={data.suggestion ?? ''} button="List me in my city" saving={save.isPending} onSave={list} />
            </section>
          ) : (
            <>
              <section className={cn(BOX, 'mb-5')} aria-label="Your city" data-testid="city-on">
                {changing ? (
                  <CityForm start={data.city.label} button="Save" saving={save.isPending} onSave={list} onCancel={() => setChanging(false)} />
                ) : (
                  <div className="flex flex-col gap-3 min-[560px]:flex-row min-[560px]:items-center min-[560px]:justify-between">
                    <p className="flex min-w-0 items-start gap-2 text-[14px]">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-reason-red" aria-hidden="true" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{data.hidden ? 'Your city is' : 'You are listed in'} <strong>{data.city.label}</strong></span>
                    </p>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <button type="button" onClick={() => setChanging(true)} className={QUIET}>Change city</button>
                      <button type="button" onClick={leave} disabled={isLeaving} className={QUIET}>
                        {isLeaving ? 'Leaving…' : 'Leave the list'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
              {!data.hidden && <CityMembers key={data.city.key} city={data.city} />}
            </>
          )}
        </>
      )}
    </>
  );
}
