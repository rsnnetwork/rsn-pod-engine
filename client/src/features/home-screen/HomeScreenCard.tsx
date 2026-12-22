// Settings: the same help for whoever closed the pop-up. On a computer (or in another app's own browser), which cannot
// add it, the card says where to do it (Shradha looked for it there, 22 Dec 2026). Nothing once opened from the home screen.
import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import Card from '@/components/ui/Card';
import { isStandalone, openHomeScreenSheet, thisPhone } from './home-screen';

export default function HomeScreenCard() {
  const [phone] = useState(thisPhone);
  const [added] = useState(isStandalone);
  if (added) return null;
  return (
    <Card className="animate-fade-in-up">
      <div className="mb-2 flex items-center gap-2">
        <Smartphone aria-hidden="true" className="h-5 w-5 text-rsn-red" />
        <h2 className="font-semibold text-[#1a1a2e]">REASON on your phone</h2>
      </div>
      <p className="text-sm text-gray-500">Put REASON on your home screen and open it with one tap, like your other apps.</p>
      {!phone && (
        <p data-testid="home-screen-elsewhere" className="mt-2 text-sm text-gray-700">
          Do this on your phone: open app.rsn.network in Safari or Chrome, sign in, then go to Settings and tap Add to home screen.
        </p>
      )}
      {phone && <button type="button" onClick={openHomeScreenSheet} className="mt-3 inline-flex min-h-[44px] items-center rounded-[11px] border border-gray-200 bg-white px-4 text-sm font-bold text-[#1a1a2e]">
        Add to home screen
      </button>}
    </Card>
  );
}
