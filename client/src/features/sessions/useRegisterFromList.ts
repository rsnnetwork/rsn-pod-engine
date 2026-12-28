// Register pressed on a list of events (Shradha, 28 Dec 2026): one press takes the place and the list says Going. An
// event that cannot take someone in one press (it is full, asks something first or needs the host's yes) opens its own
// page, with the server's sentence, where the rest is asked.
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import api from '@/lib/api';
import { useToastStore } from '@/stores/toastStore';
import { registerFailure } from './register-from-list';

export default function useRegisterFromList(queryKey: readonly unknown[]) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  // A second press before the first is answered sends nothing; the ref is there before React draws the busy button.
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (id: string, on: boolean) => {
    if (on) inFlight.current.add(id); else inFlight.current.delete(id);
    setBusy(new Set(inFlight.current));
  };

  const register = async (event: { id: string; title: string }) => {
    if (inFlight.current.has(event.id)) return;
    mark(event.id, true);
    try {
      await api.post(`/sessions/${event.id}/register`);
      addToast(`You are registered for ${event.title}.`, 'success');
      await qc.invalidateQueries({ queryKey });
    } catch (err) {
      const failed = registerFailure(err);
      if (failed.next === 'going') await qc.invalidateQueries({ queryKey });
      else addToast(failed.message, failed.next === 'page' ? 'info' : 'error');
      if (failed.next === 'page') navigate(`/sessions/${event.id}`);
    } finally {
      mark(event.id, false);
    }
  };
  return { register, isBusy: (id: string) => busy.has(id) };
}
