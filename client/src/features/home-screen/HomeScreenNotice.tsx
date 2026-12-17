// The steps, kept at the top of the notifications on a phone (Shradha, 17 Dec 2026: "I pressed done and lost it just
// like that"). It stays whatever the pop-up was answered, until the member removes it; Settings has the steps after that.
// Members only: an event guest's frame has the bell but not the sheet this opens.
import { useState } from 'react';
import { Smartphone, X } from 'lucide-react';
import { isEventGuest } from '@/features/call/guest-routes';
import { useAuthStore } from '@/stores/authStore';
import { openHomeScreenSheet, noticeShownHere, removeNotice } from './home-screen';

export default function HomeScreenNotice({ onOpen }: { onOpen?: () => void }) {
  const guest = useAuthStore((s) => isEventGuest(s.user));
  const [shown, setShown] = useState(noticeShownHere);
  if (!shown || guest) return null;
  return (
    <div data-testid="home-screen-notice" className="flex items-start border-b border-gray-100 bg-reason-pink/40">
      <button type="button" onClick={() => { onOpen?.(); openHomeScreenSheet(); }} className="flex min-h-[44px] min-w-0 flex-1 items-start gap-2.5 py-3 pl-4 text-left hover:opacity-80">
        <Smartphone aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-rsn-red" />
        <span className="min-w-0">
          <span className="block text-sm font-medium leading-snug text-gray-800">Add REASON to your home screen</span>
          <span className="mt-0.5 block text-xs text-gray-600">See how to open it with one tap.</span>
        </span>
      </button>
      <button type="button" onClick={() => { removeNotice(); setShown(false); }} aria-label="Remove the home screen steps" className="grid h-11 w-11 shrink-0 place-items-center text-gray-500 hover:text-gray-800">
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
