// Once someone is signed in as a member, the server is told where this browser first came from (came-from.ts). An event
// guest has not joined yet: it waits until they do.
import { useEffect } from 'react';
import api from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import { tellCameFrom } from './came-from';

export default function useTellCameFrom(): void {
  const memberId = useAuthStore((s) => (s.isAuthenticated && s.user && s.user.accountKind !== 'event_guest' ? s.user.id : undefined));
  useEffect(() => {
    if (memberId) void tellCameFrom(window.localStorage, (url, body) => api.post(url, body));
  }, [memberId]);
}
