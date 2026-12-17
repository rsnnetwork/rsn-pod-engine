// The sheet that puts REASON on the home screen: one button where the browser can do it (Android), else the steps.
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { MoreVertical, Share, SquarePlus } from 'lucide-react';
import Sheet from '@/features/reason/ui/Sheet';
import { acceptOffer, hasOffer, noticeShownHere, rememberAnswer, subscribeToOffer, type Phone } from './home-screen';

const BUTTON = 'inline-flex min-h-[44px] items-center justify-center rounded-[11px] px-4 text-[14px] font-bold disabled:opacity-60';
const ICON = 'mx-0.5 inline h-[18px] w-[18px] align-[-4px]';

const STEPS: Record<Phone, ReactNode[]> = {
  iphone: [
    <>Tap <Share aria-hidden="true" className={ICON} /> <strong>Share</strong> in your browser. If you do not see it, tap the three dots first.</>,
    <>Scroll down and tap <SquarePlus aria-hidden="true" className={ICON} /> <strong>Add to Home Screen</strong>.</>,
    <>Tap <strong>Add</strong>.</>,
  ],
  android: [
    <>Open your browser's menu <MoreVertical aria-hidden="true" className={ICON} />.</>,
    <>Tap <strong>Add to home screen</strong> or <strong>Install app</strong>.</>,
    <>Tap <strong>Add</strong> or <strong>Install</strong>.</>,
  ],
};

export default function HomeScreenSheet({ phone, open, onClose }: { phone: Phone; open: boolean; onClose: () => void }) {
  const oneTap = useSyncExternalStore(subscribeToOffer, hasOffer);
  const [adding, setAdding] = useState(false);

  const close = (answer: 'not-now' | 'done') => { rememberAnswer(answer); onClose(); };
  const add = async () => {
    setAdding(true);
    try {
      close((await acceptOffer()) ? 'done' : 'not-now');
    } catch {
      setAdding(false); // The browser took its offer back: the sheet now shows the steps.
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => close('not-now')}
      title="Keep REASON on your phone"
      footer={
        <>
          <button type="button" onClick={() => close('not-now')} className={`${BUTTON} border border-reason-line bg-white text-reason-ink`}>Not now</button>
          {oneTap || adding
            ? <button type="button" onClick={() => void add()} disabled={adding} className={`${BUTTON} bg-reason-red text-white`}>{adding ? 'Adding…' : 'Add to home screen'}</button>
            : <button type="button" onClick={() => close('done')} className={`${BUTTON} bg-reason-red text-white`}>I've added it</button>}
        </>
      }
    >
      <div className="flex items-center gap-3.5 pb-1 pt-3">
        <img src="/icon-192.png" alt="" width={56} height={56} className="h-14 w-14 shrink-0 rounded-[14px] border border-reason-line" />
        <p className="min-w-0 text-[14px] leading-relaxed text-[#4b515c]">Put REASON on your home screen and open it with one tap, like your other apps.</p>
      </div>
      {!oneTap && !adding && (
        <ol className="grid gap-3 py-3">
          {STEPS[phone].map((step, i) => (
            <li key={i} className="flex gap-3 text-[15px] leading-relaxed">
              <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-reason-pink text-[13px] font-bold text-reason-red-hover">{i + 1}</span>
              <span className="min-w-0 pt-0.5">{step}</span>
            </li>
          ))}
        </ol>
      )}
      {phone === 'iphone' && <p className="pb-2 text-[13px] leading-relaxed text-[#646a77]">The first time you open it there, sign in again with the code we email you.</p>}
      {noticeShownHere() && <p className="pb-2 text-[13px] leading-relaxed text-[#646a77]">You can find this again in your notifications.</p>}
    </Sheet>
  );
}
