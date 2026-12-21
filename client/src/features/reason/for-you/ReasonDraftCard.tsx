// A member signed in from the public front page with something new in mind (open sign-up, 21 Dec 2026). Their profile and
// their other searches are untouched: this offers to look for it too, in their words or changed ones, or lets it go.
import { useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { REASON_DRAFT_MAX_LEN, charCount, type ReasonDraft, type ReasonDraftState } from '@rsn/shared';
import api from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { E } from '@/realtime/entities';
import { invalidateEntities } from '@/realtime/invalidate-entities';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { useOpenSignup } from '@/features/public/useOpenSignup';
import { errorMessage } from '../errors';

const FAILED = 'We could not do that just now. Please try again.';

function Offer({ draft, userId }: { draft: ReasonDraft; userId: string }) {
  const [editing, setEditing] = useState(false);
  const fieldId = useId();
  const qc = useQueryClient();
  const addToast = useToastStore((s) => s.addToast);
  const { register, handleSubmit, formState: { errors } } = useForm<{ text: string }>({ defaultValues: { text: draft.text } });
  const settled = () => invalidateEntities(qc, [E.userReasonDraft(userId), E.user(userId)]);
  const keep = useMutation({
    mutationFn: (text: string) => api.post(`/reason-drafts/${draft.id}/keep`, { text }),
    onSuccess: () => { addToast('We are looking for them now.', 'success'); return settled(); },
    onError: (err) => { addToast(errorMessage(err, FAILED), 'error'); return settled(); },
  });
  const discard = useMutation({
    mutationFn: () => api.post(`/reason-drafts/${draft.id}/discard`),
    onSuccess: settled,
    onError: (err) => { addToast(errorMessage(err, FAILED), 'error'); return settled(); },
  });
  const busy = keep.isPending || discard.isPending;

  return (
    <section data-testid="reason-draft" aria-labelledby={`${fieldId}-title`} className="mb-5 rounded-2xl border border-reason-line bg-reason-warm p-4 sm:p-5">
      <h2 id={`${fieldId}-title`} className="text-[16px] font-bold">You told us who you would like to meet</h2>
      <form onSubmit={handleSubmit(({ text }) => keep.mutate(text.trim()))} noValidate>
        {editing ? (
          <>
            <label htmlFor={fieldId} className="sr-only">Who you would like to meet</label>
            <textarea
              id={fieldId}
              rows={3}
              autoFocus
              aria-invalid={errors.text ? true : undefined}
              className="mt-2 w-full rounded-xl border border-gray-300 bg-white p-3 text-[16px] leading-snug"
              {...register('text', { validate: (v) => (!v.trim() ? 'Tell us who you would like to meet.' : charCount(v.trim()) > REASON_DRAFT_MAX_LEN ? `Keep this under ${REASON_DRAFT_MAX_LEN} characters.` : true) })}
            />
            {errors.text && <p role="alert" className="mt-1 text-[14px] text-reason-red">{errors.text.message}</p>}
          </>
        ) : (
          <p className="mt-2 text-[16px] leading-snug [overflow-wrap:anywhere]">“{draft.text}”</p>
        )}
        <p className="mt-2 text-[14px] text-reason-muted">Your profile stays as it is. This adds one more search.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="submit" isLoading={keep.isPending} disabled={busy}>Look for them</Button>
          {!editing && <Button type="button" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>Edit</Button>}
          <Button type="button" variant="ghost" isLoading={discard.isPending} disabled={busy} onClick={() => discard.mutate()}>Discard</Button>
        </div>
      </form>
    </section>
  );
}

export default function ReasonDraftCard() {
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  const { on } = useOpenSignup();
  const { data } = useQuery<ReasonDraftState>({
    queryKey: ['reason-draft'],
    queryFn: () => api.get('/reason-drafts/mine').then((r) => r.data.data),
    enabled: on && !!userId,
    meta: { entities: userId ? [E.userReasonDraft(userId)] : [] },
  });
  return on && userId && data?.draft ? <Offer key={data.draft.id} draft={data.draft} userId={userId} /> : null;
}
