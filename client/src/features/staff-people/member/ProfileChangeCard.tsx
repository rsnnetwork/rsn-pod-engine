// One thing the team did to your profile. A correction is already in place: keep it, undo it, or put it right yourself.
// A suggestion has changed nothing: take it (in your own words if you like) or say no.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PERSON_FIELDS, cleanPersonValue, type MyProfileChange } from '@rsn/shared';
import { useToastStore } from '@/stores/toastStore';
import { blankOr, failureText } from '../people-text';
import { ReviewButton, ReviewCard, ReviewNote, WordsBox } from './review-ui';
import { useAnswerChange, type ChangeAnswer } from './useProfileReview';

export default function ProfileChangeCard({ change }: { change: MyProfileChange }) {
  const addToast = useToastStore((s) => s.addToast);
  const answer = useAnswerChange();
  const [value, setValue] = useState(change.newValue ?? '');
  const [wrong, setWrong] = useState<string | null>(null);
  const info = PERSON_FIELDS[change.field];
  const send = (a: ChangeAnswer, done: string) => answer.mutate(a, { onSuccess: () => addToast(done, 'success') });
  const accept = () => {
    const r = cleanPersonValue(change.field, value, 'member');
    if (!r.ok || !r.value) { setWrong(r.ok ? 'Write something, or say no.' : r.message); return; }
    setWrong(null);
    send({ id: change.id, answer: 'accept', seen: change.current, value: r.value }, 'Saved. That is what you want now.');
  };
  const why = <ReviewNote>Why: {change.reason}. Where it came from: {change.source}</ReviewNote>;
  const busy = answer.isPending;

  if (change.kind === 'correction') {
    return (
      <ReviewCard kicker="From the REASON team" title={`We corrected: ${info.yourLabel}`} testId="profile-correction">
        <ReviewNote>It was: {blankOr(change.previousValue)}</ReviewNote>
        <p className="mt-1 text-[14px] font-bold [overflow-wrap:anywhere]">It is now: {blankOr(change.newValue)}</p>
        {why}
        <div className="mt-4 flex flex-wrap gap-2">
          <ReviewButton tone="main" disabled={busy} onClick={() => send({ id: change.id, answer: 'keep' }, 'Thank you.')}>That&apos;s right</ReviewButton>
          <ReviewButton disabled={busy} onClick={() => send({ id: change.id, answer: 'undo' }, 'Put back to what it was.')}>Undo</ReviewButton>
          <Link to="/profile/edit" className="inline-flex min-h-[44px] items-center px-2 text-[14px] font-bold underline">Correct it myself</Link>
        </div>
        {answer.isError && <ReviewNote alert>{failureText(answer.error)}</ReviewNote>}
      </ReviewCard>
    );
  }
  return (
    <ReviewCard kicker="A suggestion, nothing has changed" title={info.yourLabel} testId="profile-suggestion">
      <ReviewNote>You say now: {change.current ?? 'nothing yet'}</ReviewNote>
      <p className="mt-2 text-[14px] font-bold">We suggest (change it if you like):</p>
      <WordsBox label={info.yourLabel} long={info.long} max={info.max} value={value} onChange={(v) => { setValue(v); setWrong(null); }} />
      {wrong && <ReviewNote alert>{wrong}</ReviewNote>}
      {why}
      <div className="mt-4 flex flex-wrap gap-2">
        <ReviewButton tone="main" disabled={busy} onClick={accept}>Use this</ReviewButton>
        <ReviewButton disabled={busy} onClick={() => send({ id: change.id, answer: 'decline' }, 'Declined. Nothing changed.')}>No thanks</ReviewButton>
      </div>
      {answer.isError && <ReviewNote alert>{failureText(answer.error)}</ReviewNote>}
    </ReviewCard>
  );
}
