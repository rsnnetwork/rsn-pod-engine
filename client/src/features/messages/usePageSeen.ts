// Whether the page is in front of the member now: a message shown in a tab in the background has not been read. Shared
// by the pod chat and the 1:1 thread (30 Nov 2026), which both mark newly arrived messages read only while it is.

import { useEffect, useState } from 'react';

export function usePageSeen(): boolean {
  const [seen, setSeen] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setSeen(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return seen;
}
