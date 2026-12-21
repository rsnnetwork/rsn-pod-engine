// The staff side's reads and saves (/api/admin/people). Every save refetches what it changed through the entity tags
// it declares, on this admin's screen at once and on every other admin's through the server's own emit.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  PersonFactField, PersonIntentionField, PreparedProfile, PreparedProfileDetail, StaffMemberDetail, StaffOption, StaffPeopleList, StaffPeopleView,
} from '@rsn/shared';
import api from '@/lib/api';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { isAdmin } from '@/lib/utils';
import { useStaffProfilesSwitch } from './useStaffProfilesSwitch';

const BASE = '/admin/people';

export function useStaffAccess(): { admin: boolean; on: boolean } {
  const admin = useAuthStore((s) => isAdmin(s.user?.role));
  const on = useStaffProfilesSwitch();
  return { admin, on: admin && on };
}

export function usePeopleList(view: StaffPeopleView, search: string, page: number) {
  const { on } = useStaffAccess();
  return useQuery<StaffPeopleList>({
    queryKey: ['staff-people', view, search, page],
    queryFn: () => api.get(BASE, { params: { view, page, ...(search ? { search } : {}) } }).then((r) => r.data.data),
    enabled: on,
    placeholderData: keepPreviousData,
    meta: { entities: [E.adminPeople, E.adminUsers] },
  });
}

export function useStaffOptions() {
  const { on } = useStaffAccess();
  return useQuery<StaffOption[]>({
    queryKey: ['staff-people-staff'],
    queryFn: () => api.get(`${BASE}/staff`).then((r) => r.data.data),
    enabled: on,
    meta: { entities: [E.adminUsers] },
  });
}

export function usePreparedDetail(id: string | undefined) {
  const { on } = useStaffAccess();
  return useQuery<PreparedProfileDetail>({
    queryKey: ['staff-prepared', id],
    queryFn: () => api.get(`${BASE}/prepared/${id}`).then((r) => r.data.data),
    enabled: on && !!id,
    meta: { entities: [E.adminPeople] },
  });
}

export function useMemberDetail(id: string | undefined) {
  const { on } = useStaffAccess();
  return useQuery<StaffMemberDetail>({
    queryKey: ['staff-member', id],
    queryFn: () => api.get(`${BASE}/members/${id}`).then((r) => r.data.data),
    enabled: on && !!id,
    meta: { entities: id ? [E.adminPeople, E.adminUsers, E.user(id)] : [E.adminPeople] },
  });
}

/** Everything this workspace shows is read again after a save. */
function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([['staff-people'], ['staff-prepared'], ['staff-member']].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

export type PreparedBody = Omit<PreparedProfile, 'id' | 'status' | 'version' | 'ownerName' | 'claimedByUserId' | 'claimedAt' | 'createdAt' | 'updatedAt'>;

export function useSavePrepared(id: string | undefined) {
  const refresh = useRefresh();
  return useMutation<PreparedProfile, unknown, PreparedBody & { version?: number; reason?: string; confirmDuplicates?: boolean }>({
    mutationFn: (body) => (id ? api.put(`${BASE}/prepared/${id}`, body) : api.post(`${BASE}/prepared`, body)).then((r) => r.data.data),
    onSettled: refresh,
  });
}

export function useArchivePrepared(id: string | undefined) {
  const refresh = useRefresh();
  return useMutation<PreparedProfile, unknown, 'archive' | 'restore'>({
    mutationFn: (step) => api.post(`${BASE}/prepared/${id}/${step}`, {}).then((r) => r.data.data),
    onSettled: refresh,
  });
}

export function useCorrectFacts(id: string) {
  const refresh = useRefresh();
  return useMutation<StaffMemberDetail, unknown, { changes: Array<{ field: PersonFactField; seen: string | null; value: string | null }>; source: string; reason: string }>({
    mutationFn: (body) => api.put(`${BASE}/members/${id}/facts`, body).then((r) => r.data.data),
    onSettled: refresh,
  });
}

export function useSuggest(id: string) {
  const refresh = useRefresh();
  return useMutation<StaffMemberDetail, unknown, { field: PersonIntentionField; value: string; source: string; reason: string }>({
    mutationFn: (body) => api.post(`${BASE}/members/${id}/suggestions`, body).then((r) => r.data.data),
    onSettled: refresh,
  });
}

export function useWithdrawSuggestion(id: string) {
  const refresh = useRefresh();
  return useMutation<StaffMemberDetail, unknown, string>({
    mutationFn: (changeId) => api.delete(`${BASE}/members/${id}/suggestions/${changeId}`).then((r) => r.data.data),
    onSettled: refresh,
  });
}

export function useSaveFollowUp(id: string) {
  const refresh = useRefresh();
  return useMutation<StaffMemberDetail, unknown, { version: number; ownerId: string | null; nextAction: string; reviewOn: string; staffNote: string }>({
    mutationFn: (body) => api.put(`${BASE}/members/${id}/follow-up`, body).then((r) => r.data.data),
    onSettled: refresh,
  });
}
