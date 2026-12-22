// On the page of an event that repeats every month: what it does, and the way to stop it. Admins only; nothing is drawn
// for an event that does not repeat.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import type { EventRepeat } from '@rsn/shared';
import api from '@/lib/api';
import { useConfirm } from '@/hooks/useConfirm';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { organiserSentence } from './organiser-errors';
import { OrganiserCard, QUIET_BUTTON } from './organiser-ui';

const hintOf = (r: EventRepeat): string => {
  if (!r.active) return 'Repeating is stopped. No new dates are added.';
  return `Every month on the ${r.label}.${r.tellEveryone ? ' Every member is told two weeks before and one week before.' : ''} A change here is for this date only.`;
};

export default function EventRepeatCard({ sessionId }: { sessionId: string }) {
  const role = useAuthStore((s) => s.user?.role);
  const addToast = useToastStore((s) => s.addToast);
  const qc = useQueryClient();
  const { ask, confirmDialog } = useConfirm();
  const key = ['event-repeat', sessionId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/sessions/${sessionId}/repeat`).then((r) => r.data.data as EventRepeat | null),
    enabled: role === 'admin' || role === 'super_admin',
    meta: { entities: [E.session(sessionId)] },
  });
  const stop = useMutation({
    mutationFn: () => api.delete(`/sessions/${sessionId}/repeat`),
    onSuccess: () => { addToast('This event no longer repeats.', 'success'); return qc.invalidateQueries({ queryKey: key }); },
    onError: (err) => addToast(organiserSentence(err, 'We could not stop it just now. Please try again.'), 'error'),
  });
  if (!data) return null;
  const press = async () => {
    const yes = await ask({
      title: 'Stop repeating?',
      body: 'No new dates will be added. The dates already on the calendar stay, and you can cancel each one on its own page.',
      confirmLabel: 'Stop repeating',
      cancelLabel: 'Keep repeating',
    });
    if (yes) stop.mutate();
  };
  return (
    <OrganiserCard testId="event-repeat-card" title="Repeats every month" hint={hintOf(data)}>
      {data.active && (
        <button type="button" onClick={() => void press()} disabled={stop.isPending} aria-busy={stop.isPending || undefined} className={QUIET_BUTTON}>
          <Repeat className="h-4 w-4" aria-hidden="true" /> Stop repeating
        </button>
      )}
      {confirmDialog}
    </OrganiserCard>
  );
}
