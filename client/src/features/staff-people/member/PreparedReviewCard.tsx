// "We prepared a profile for you": the member keeps, changes or leaves out each part. Where they already have something,
// theirs is shown beside it and stays unless they tick the prepared one. Nothing is saved until they press Save.
import { useState } from 'react';
import { PERSON_FIELDS, cleanPersonValue, type MyPreparedProfile, type PersonField } from '@rsn/shared';
import { useConfirm } from '@/hooks/useConfirm';
import { useToastStore } from '@/stores/toastStore';
import { failureText } from '../people-text';
import { ReviewButton, ReviewCard, ReviewNote, ReviewSource, WordsBox } from './review-ui';
import { useAnswerPrepared } from './useProfileReview';

type Draft = Record<string, { use: boolean; value: string }>;

export default function PreparedReviewCard({ prepared }: { prepared: MyPreparedProfile }) {
  const addToast = useToastStore((s) => s.addToast);
  const answer = useAnswerPrepared();
  const { ask, confirmDialog } = useConfirm();
  const [open, setOpen] = useState(false);
  // Ticked only where they have nothing yet: what they already said is never replaced by default.
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(prepared.fields.map((f) => [f.field, { use: !f.current, value: f.suggested }])));
  const [errors, setErrors] = useState<Partial<Record<PersonField, string>>>({});
  const set = (field: PersonField, change: Partial<Draft[string]>) => {
    setDraft((d) => ({ ...d, [field]: { ...d[field], ...change } }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  const save = () => {
    const chosen = prepared.fields.filter((f) => draft[f.field].use);
    const wrong = Object.fromEntries(chosen.flatMap((f) => {
      const r = cleanPersonValue(f.field, draft[f.field].value, 'member');
      return r.ok && r.value ? [] : [[f.field, r.ok ? 'Write something, or untick it.' : r.message]];
    }));
    setErrors(wrong);
    if (Object.keys(wrong).length) return;
    answer.mutate({ id: prepared.id, accept: { version: prepared.version, fields: chosen.map((f) => ({ field: f.field, seen: f.current, value: draft[f.field].value })) } }, {
      onSuccess: () => addToast(chosen.length ? 'Saved to your profile.' : 'Done. Your profile is as it was.', 'success'),
    });
  };
  const discard = async () => {
    if (!(await ask({ title: 'Discard what we prepared?', body: 'Your own profile stays exactly as it is.', confirmLabel: 'Discard it', tone: 'danger' }))) return;
    answer.mutate({ id: prepared.id }, { onSuccess: () => addToast('Discarded. Your profile is as it was.', 'success') });
  };

  return (
    <ReviewCard kicker="Only you see this" title="We prepared a profile for you" testId="prepared-review">
      <ReviewNote>
        {prepared.fields.length ? 'Keep what is right, change what is not, or discard it all.' : 'It matches what you already have.'}
      </ReviewNote>
      {!open ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {prepared.fields.length > 0
            ? <ReviewButton tone="main" onClick={() => setOpen(true)}>Review it</ReviewButton>
            : <ReviewButton tone="main" disabled={answer.isPending} onClick={save}>Got it</ReviewButton>}
          <ReviewButton disabled={answer.isPending} onClick={() => void discard()}>Discard</ReviewButton>
        </div>
      ) : (
        <>
          <ul className="mt-4 grid gap-3">
            {prepared.fields.map((f) => {
              const info = PERSON_FIELDS[f.field];
              const d = draft[f.field];
              return (
                <li key={f.field} className="min-w-0 rounded-[14px] bg-reason-soft p-3.5" data-testid={`prepared-field-${f.field}`}>
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-[14px] font-bold">
                    <input type="checkbox" checked={d.use} onChange={(e) => set(f.field, { use: e.target.checked })} className="h-5 w-5 shrink-0 accent-[#ca321d]" />
                    <span className="min-w-0">{info.yourLabel}</span>
                  </label>
                  {f.current && <p className="text-[14px] text-[#505762] [overflow-wrap:anywhere]">You have now: {f.current}</p>}
                  {d.use
                    ? <WordsBox label={info.yourLabel} long={info.long} max={info.max} value={d.value} onChange={(value) => set(f.field, { value })} />
                    : <p className="mt-1 text-[14px] text-[#646a77] [overflow-wrap:anywhere]">We prepared: {f.suggested}</p>}
                  {errors[f.field] && <p role="alert" className="mt-1 text-[13px] text-[#b42318]">{errors[f.field]}</p>}
                </li>
              );
            })}
          </ul>
          <ReviewNote>Only what you tick is saved. Everything else on your profile stays as it is.</ReviewNote>
          <div className="mt-4 flex flex-wrap gap-2">
            <ReviewButton tone="main" disabled={answer.isPending} aria-busy={answer.isPending} onClick={save}>{answer.isPending ? 'Saving…' : 'Save to my profile'}</ReviewButton>
            <ReviewButton disabled={answer.isPending} onClick={() => void discard()}>Discard it all</ReviewButton>
          </div>
        </>
      )}
      <ReviewSource source={prepared.source} />
      {answer.isError && <ReviewNote alert>{failureText(answer.error)}</ReviewNote>}
      {confirmDialog}
    </ReviewCard>
  );
}
