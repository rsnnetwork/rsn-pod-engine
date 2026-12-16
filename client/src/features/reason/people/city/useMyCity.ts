// The member's own "Your city" answer, and the two things they can do with it: be listed in a city, and stop.
import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MyCity } from '@rsn/shared';
import { E } from '@/realtime/entities';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { fetchMyCity, leaveMyCity, reasonKeys, saveMyCity } from '../../api';
import { errorMessage } from '../../errors';
import { CITY_LEAVE_FAILED, LEFT, listedIn } from './city-form';

export default function useMyCity() {
  const qc = useQueryClient();
  const addToast = useToastStore((s) => s.addToast);
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  // Every "Your city" read starts with this key, so the answer and the list are read again together.
  const readAgain = () => qc.invalidateQueries({ queryKey: reasonKeys.city });

  const mine = useQuery<MyCity>({
    queryKey: reasonKeys.myCity,
    queryFn: fetchMyCity,
    enabled: !!userId,
    // user:<id> too: "Show me in search and suggestions" and the profile's location are read with it.
    meta: { entities: userId ? [E.user(userId), E.userCity(userId)] : [] },
  });

  const save = useMutation({
    mutationFn: saveMyCity,
    onSuccess: (data) => {
      if (data.city) addToast(listedIn(data.city.name), 'success');
      return readAgain();
    },
  });

  const leaving = useRef(false);
  const leave = useMutation({
    mutationFn: leaveMyCity,
    onSettled: () => { leaving.current = false; },
    onSuccess: () => { addToast(LEFT, 'success'); return readAgain(); },
    onError: (err) => addToast(errorMessage(err, CITY_LEAVE_FAILED), 'error'),
  });

  // Pressed twice, it leaves once.
  const leaveOnce = () => { if (!leaving.current) { leaving.current = true; leave.mutate(); } };

  return { mine, save, leave: leaveOnce, isLeaving: leave.isPending };
}
