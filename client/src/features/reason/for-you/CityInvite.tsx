// For You's way to "Your city" (Shradha, 22 Dec 2026: the list was empty because members had not heard of it). Shown
// until the member is listed in a city or closes it; what was closed is kept on the device. It lists nobody by itself.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, X } from 'lucide-react';
import useMyCity from '../people/city/useMyCity';

const CLOSED_KEY = 'rsn:city-invite-closed';
function wasClosed(): boolean {
  try {
    return localStorage.getItem(CLOSED_KEY) === '1';
  } catch {
    return false; // storage blocked: it is shown again on the next visit
  }
}

export default function CityInvite() {
  const [closed, setClosed] = useState(wasClosed);
  const { mine } = useMyCity();
  if (closed || !mine.data || mine.data.city || mine.data.hidden) return null;
  const close = () => {
    try { localStorage.setItem(CLOSED_KEY, '1'); } catch { /* storage blocked: closed for this visit only */ }
    setClosed(true);
  };
  return (
    <section data-testid="city-invite" aria-labelledby="city-invite-title" className="mt-3 flex items-center gap-3 rounded-[15px] border border-reason-line bg-white p-3 min-[721px]:rounded-[18px] min-[721px]:p-4">
      <MapPin aria-hidden="true" className="h-5 w-5 shrink-0 text-reason-red" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-52">
          <h2 id="city-invite-title" className="text-[14px] font-bold">Meet people in your city</h2>
          <p className="text-[13px] leading-[1.45] text-reason-muted">Add your city to see the members who added the same one.</p>
        </div>
        <Link to="/people/city" className="inline-flex min-h-[44px] items-center rounded-[11px] bg-reason-red px-4 text-[13px] font-bold text-white hover:bg-reason-red-hover">Add my city</Link>
      </div>
      <button type="button" onClick={close} aria-label="Close the city suggestion" className="grid h-11 w-11 shrink-0 place-items-center self-start rounded-lg text-gray-500 hover:bg-reason-soft">
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </section>
  );
}
