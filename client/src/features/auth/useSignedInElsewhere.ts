// The waiting screen continues by itself when the emailed link is opened in another tab of this browser: that tab writes
// the session to storage, and this one adopts it. It adopts only what the other tab wrote and never writes it back (the
// 7 Sep 2026 bug that clobbered a fresh refresh token).
import { useEffect, useRef } from 'react';
import { useAuthStore } from '@/stores/authStore';

export function useSignedInElsewhere(waiting: boolean, onSignedIn: () => void): void {
  const checkSession = useAuthStore((s) => s.checkSession);
  const handling = useRef(false);
  const done = useRef(onSignedIn);
  done.current = onSignedIn;

  useEffect(() => {
    if (!waiting) return undefined;
    const adopt = async () => {
      if (handling.current || !useAuthStore.getState().adoptStoredTokens()) return;
      handling.current = true;
      try {
        await checkSession();
        done.current();
      } finally {
        handling.current = false;
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'rsn_tokens' || event.key === 'rsn_auth_completed_at') void adopt();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [waiting, checkSession]);
}
