// The front page: one question (Stefan's brief, page 2). The arrow or Enter opens Sign in with the exact words shown and
// Sign up one tap away; the next question is asked after that, in onboarding.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowUp, Mic } from 'lucide-react';
import { REASON_DRAFT_MAX_LEN } from '@rsn/shared';
import { cn } from '@/lib/utils';
import PublicLayout from './PublicLayout';
import type { AccessMode } from './AccessDialog';
import { takeHandedReason } from './handed-reason';
import { keepReason, readKeptReason } from './kept-reason';
import { useDictation } from './useDictation';

const QUESTION = 'Who would you like to meet?';
/** The room left is said once it is getting short. */
const SAY_ROOM_AT = 60;

function Question({ open }: { open: (mode: AccessMode) => void }) {
  const [text, setText] = useState(readKeptReason);
  const box = useRef<HTMLTextAreaElement>(null);
  const [params, setParams] = useSearchParams();

  const write = (next: string) => {
    const kept = Array.from(next).slice(0, REASON_DRAFT_MAX_LEN).join('');
    setText(kept);
    keepReason(kept);
  };
  const voice = useDictation((words) => write(`${text} ${words}`.trim()));

  // The box grows with the words, up to five lines.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  // An old "request to join" link lands here and asks for the sign-up at once.
  const wantsSignup = params.get('signup') === '1';
  useEffect(() => {
    if (!wantsSignup) return;
    setParams({}, { replace: true });
    open('up');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the address the page opened with
  }, [wantsSignup]);

  // Typed on rsn.network's front page, whose arrow led here: on to Sign in, as this page's own arrow does.
  useEffect(() => {
    if (takeHandedReason()) open('in');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the words the page opened with
  }, []);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) { box.current?.focus(); return; }
    voice.cancel();
    keepReason(text);
    open('in');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const left = REASON_DRAFT_MAX_LEN - Array.from(text).length;

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4 pb-[max(36px,10svh)] pt-9 text-center md:px-[5vw]">
      <p className="text-[clamp(15px,1.65vw,26px)] text-[#505050]">There are 8 billion people in the world.</p>
      <h1 id="question" className="mx-auto mt-[18px] max-w-[1400px] text-balance text-[clamp(30px,9.4vw,54px)] font-bold uppercase leading-[.99] tracking-[-.035em] md:text-[clamp(44px,5.05vw,86px)]">{QUESTION}</h1>
      <form
        onSubmit={submit}
        className="mt-[30px] flex w-full max-w-[800px] items-end gap-1 rounded-xl border border-[#cfcfcd] py-1.5 pl-3 pr-1.5 shadow-[0_4px_16px_rgba(17,17,17,.07)] focus-within:border-[#777] md:mt-[42px] md:gap-2.5 md:py-2 md:pl-[22px] md:pr-2"
      >
        <textarea
          ref={box}
          rows={1}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={onKeyDown}
          aria-labelledby="question"
          aria-describedby="answer-note"
          placeholder="Tell us in your own words..."
          enterKeyHint="go"
          className="max-h-[134px] min-w-0 flex-1 resize-none self-center border-0 bg-transparent p-0 py-2 text-left text-[16px] leading-[26px] outline-none placeholder:text-[#6b6b6b] focus:ring-0 md:text-[19px]"
        />
        {voice.supported && (
          <button
            type="button"
            aria-label={voice.listening ? 'Stop listening' : 'Speak your answer'}
            aria-pressed={voice.listening}
            onClick={voice.listening ? voice.stop : voice.start}
            className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-md hover:bg-[#f7f6f3]', voice.listening && 'animate-pulse text-rsn-red')}
          >
            <Mic aria-hidden="true" className="h-[22px] w-[22px]" />
          </button>
        )}
        <button type="submit" aria-label="Continue" className="grid h-11 w-12 shrink-0 place-items-center rounded-md bg-rsn-red text-white hover:bg-rsn-red-hover">
          <ArrowUp aria-hidden="true" />
        </button>
      </form>
      <p id="answer-note" role="status" className="mt-4 min-h-[22px] max-w-[620px] text-[15px] leading-normal text-[#555]">
        {voice.problem ?? (voice.listening ? 'Listening. You can change the words before you continue.' : left <= SAY_ROOM_AT ? `${left} characters left` : '')}
      </p>
    </div>
  );
}

export default function PublicHome() {
  return <PublicLayout title={QUESTION} logoOnly>{(open) => <Question open={open} />}</PublicLayout>;
}
