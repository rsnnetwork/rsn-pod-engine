// "Continue with Google", the same on the sign-in page and the public pages' sheet.
import { useEffect, useState } from 'react';
import { API_BASE_URL } from '@/lib/runtimeEndpoints';

interface Props {
  inviteCode?: string;
  /** Runs just before the browser leaves for Google. */
  onLeave?: () => void;
}

export default function GoogleButton({ inviteCode, onLeave }: Props) {
  const [googleLoading, setGoogleLoading] = useState(false);

  // Back from Google, the browser may put this page back from its back-forward cache exactly as it was
  // left, the button still reading "Redirecting...". No code runs again then, but a pageshow event with
  // `persisted` set does, and it is the cue to let the member try again.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setGoogleLoading(false);
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  const handleGoogleLogin = () => {
    if (googleLoading) return;
    setGoogleLoading(true);
    onLeave?.();
    const googleUrl = new URL(`${API_BASE_URL}/auth/google`, window.location.origin);
    if (inviteCode) {
      googleUrl.searchParams.set('inviteCode', inviteCode);
    }
    // Where Google should bring the member back to: the site they are on (the app or the preview), the
    // same way the magic link names it. The server only honours its own sites, anything else lands on the app.
    googleUrl.searchParams.set('origin', window.location.origin);
    window.location.href = googleUrl.toString();
  };

  return (
    <button
      type="button"
      onClick={handleGoogleLogin}
      disabled={googleLoading}
      className="w-full min-h-[44px] flex items-center justify-center gap-3 px-4 py-2.5 rounded-xl border border-gray-200 bg-white text-gray-800 hover:bg-gray-100 hover:border-gray-300 transition-all text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {googleLoading ? (
        <div className="h-5 w-5 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
      ) : (
        <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
        </svg>
      )}
      {googleLoading ? 'Redirecting...' : 'Continue with Google'}
    </button>
  );
}
