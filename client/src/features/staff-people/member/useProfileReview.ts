// The member's own reads and answers (/api/me): a profile prepared for them, and what staff corrected or suggested.
// Both follow user:<me>, which every change to them sends. Asked for only where the workspace is on, and never for a guest.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MyPreparedProfile, MyProfileChange, PersonField } from '@rsn/shared';
import api from '@/lib/api';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { memberIdOf } from '@/features/call/guest-routes';
import { useStaffProfilesSwitch } from '../useStaffProfilesSwitch';

export function useMyPreparedProfile() {
  const me = memberIdOf(useAuthStore((s) => s.user));
  const on = useStaffProfilesSwitch();
  return useQuery<MyPreparedProfile | null>({
    queryKey: ['my-prepared-profile', me],
    queryFn: () => api.get('/me/prepared-profile').then((r) => r.data.data),
    enabled: on && !!me,
    meta: { entities: me ? [E.user(me)] : [] },
  });
}

export function useMyProfileChanges() {
  const me = memberIdOf(useAuthStore((s) => s.user));
  const on = useStaffProfilesSwitch();
  return useQuery<MyProfileChange[]>({
    queryKey: ['my-profile-changes', me],
    queryFn: () => api.get('/me/profile-changes').then((r) => r.data.data),
    enabled: on && !!me,
    meta: { entities: me ? [E.user(me)] : [] },
  });
}

/** Their card, answers and session all show what these change, so they are read again with the two lists. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: ['my-prepared-profile'] }),
    qc.invalidateQueries({ queryKey: ['my-profile-changes'] }),
  ]);
}

export function useAnswerPrepared() {
  const refresh = useRefresh();
  return useMutation<unknown, unknown, { id: string; accept?: { version: number; fields: Array<{ field: PersonField; seen: string | null; value: string }> } }>({
    mutationFn: ({ id, accept }) => (accept
      ? api.post('/me/prepared-profile/accept', { id, ...accept })
      : api.post('/me/prepared-profile/discard', { id })),
    onSettled: refresh,
  });
}

export type ChangeAnswer = { id: string; answer: 'undo' | 'keep' | 'decline' } | { id: string; answer: 'accept'; seen: string | null; value: string };
export function useAnswerChange() {
  const refresh = useRefresh();
  return useMutation<unknown, unknown, ChangeAnswer>({
    mutationFn: (a) => api.post(`/me/profile-changes/${a.id}/${a.answer}`, a.answer === 'accept' ? { seen: a.seen, value: a.value } : {}),
    onSettled: refresh,
  });
}
