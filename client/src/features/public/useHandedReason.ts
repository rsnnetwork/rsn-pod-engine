// Someone already signed in who typed on rsn.network: their words become the offer on For You, which they keep or let go.
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { E } from '@/realtime/entities';
import { invalidateEntities } from '@/realtime/invalidate-entities';
import { useAuthStore } from '@/stores/authStore';
import { giveKeptReason } from './give-kept-reason';
import { takeHandedReason } from './handed-reason';

export default function useHandedReason(): void {
  const qc = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id as string | undefined);
  useEffect(() => {
    if (!userId || !takeHandedReason()) return;
    void giveKeptReason().then((given) => (given ? invalidateEntities(qc, [E.userReasonDraft(userId)]) : undefined));
  }, [userId, qc]);
}
