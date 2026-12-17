// Settings: the same help for whoever closed the pop-up. On a phone's browser only.
import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import Card from '@/components/ui/Card';
import HomeScreenSheet from './HomeScreenSheet';
import { thisPhone } from './home-screen';

export default function HomeScreenCard() {
  const [phone] = useState(thisPhone);
  const [open, setOpen] = useState(false);
  if (!phone) return null;
  return (
    <Card className="animate-fade-in-up">
      <div className="mb-2 flex items-center gap-2">
        <Smartphone aria-hidden="true" className="h-5 w-5 text-rsn-red" />
        <h2 className="font-semibold text-[#1a1a2e]">REASON on your phone</h2>
      </div>
      <p className="text-sm text-gray-500">Put REASON on your home screen and open it with one tap, like your other apps.</p>
      <button type="button" onClick={() => setOpen(true)} className="mt-3 inline-flex min-h-[44px] items-center rounded-[11px] border border-gray-200 bg-white px-4 text-sm font-bold text-[#1a1a2e]">
        Add to home screen
      </button>
      <HomeScreenSheet phone={phone} open={open} onClose={() => setOpen(false)} />
    </Card>
  );
}
