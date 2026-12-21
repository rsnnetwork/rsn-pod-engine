import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import { ArrowRight, AlertCircle, KeyRound, Mail } from 'lucide-react';
import CheckEmailPanel from './CheckEmailPanel';
import GoogleButton from './GoogleButton';
import { useSignedInElsewhere } from './useSignedInElsewhere';
import { useOpenSignup } from '@/features/public/useOpenSignup';
import { safeReturnPath } from './return-path';
import { rememberReturnPath, takeReturnPath } from './kept-return-path';
// Note: inviteCode is never entered manually — it arrives via URL param from /invite/:code flow
// and is passed silently to Google OAuth and magic link endpoints.

// 1 Nov 2026 (30 Oct review: Stefan expected a password). Said where the sign-in starts.
const NO_PASSWORD = "No password needed — we'll email you a link and a code.";

const ERROR_MESSAGES: Record<string, string> = {
  google_auth_failed: 'Google sign-in failed. Please try again.',
  // The server refused a Google return that did not come back to the browser that started it.
  google_try_again: 'Google sign-in did not finish in this browser. Please try again.',
  INVALID_INVITE: 'The invite code is invalid or expired.',
  REGISTRATION_BLOCKED: 'You need an approved join request to sign up. Please request to join first.',
  ACCOUNT_CLOSED: 'This account was closed. Ask to join again, and you can sign in as soon as you are approved.',
  USER_SUSPENDED: 'This account is suspended. Please contact the REASON team if you think this is a mistake.',
};

export default function LoginPage() {
  const navigate = useNavigate();
  const { login } = useAuthStore();
  // Anyone may join: the same form signs a member in and makes a new account, and nobody is sent to ask first.
  const { on: openSignup } = useOpenSignup();
  const [closed, setClosed] = useState(false);
  // Set when the server ended a session because the account itself was refused.
  const signOutReason = useAuthStore((s) => s.signOutReason);
  const [params] = useSearchParams();
  const [sent, setSent] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [devLink, setDevLink] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const inviteCodeFromUrl = params.get('inviteCode');
  const hasInvite = !!inviteCodeFromUrl;
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<{ email: string }>();

  // Invite code comes silently from URL params (via /invite/:code flow) — no manual input needed
  const inviteCodeValue = inviteCodeFromUrl || '';

  // The page to come back to after sign-in (a signed-out visit to a protected page sends it here; 1 Nov 2026). This
  // tab keeps it for Google and the code; the emailed link carries it for another tab or device. Same-site paths only.
  const returnPath = safeReturnPath(params.get('redirect'));
  useEffect(() => {
    if (returnPath) rememberReturnPath(returnPath);
  }, [returnPath]);

  // Show error from OAuth redirect (e.g. ?error=INVITE_REQUIRED)
  const urlError = params.get('error');
  const displayError = authError
    || (urlError ? (ERROR_MESSAGES[urlError] || urlError) : null)
    || (signOutReason ? ERROR_MESSAGES[signOutReason] ?? null : null);

  useSignedInElsewhere(sent, () => navigate(takeReturnPath() ?? '/', { replace: true }));

  const onSubmit = async (data: { email: string }) => {
    setAuthError(null);
    setClosed(false);
    setDevLink(null);
    try {
      const response = await login(data.email, window.location.origin, inviteCodeValue || undefined, returnPath ?? undefined);
      setSentTo(data.email.trim());
      setSent(true);
      // Signal that this login tab is waiting for magic link verification
      localStorage.setItem('rsn_magic_link_sent', '1');
      // Capture devLink if returned (dev mode only)
      // Backend returns { success, data: { devLink, sent, message } }
      if (response?.data?.devLink) {
        setDevLink(response.data.devLink);
      }
    } catch (err: any) {
      const msg = err?.response?.data?.error?.message || err?.response?.data?.data?.message || 'We could not send the email. Please try again.';
      setAuthError(msg);
      setClosed(err?.response?.data?.error?.code === 'ACCOUNT_CLOSED');
    }
  };

  // A new email from the waiting screen: a new link and a new code (the older ones stop working). Errors go back to it.
  const resend = async () => {
    const response = await login(sentTo, window.location.origin, inviteCodeValue || undefined, returnPath ?? undefined);
    setDevLink(response?.data?.devLink ?? null);
  };

  // Signed in with the code, in this tab: on to the page the member was going to.
  const onCodeSignedIn = () => {
    localStorage.removeItem('rsn_magic_link_sent');
    navigate(takeReturnPath() ?? '/', { replace: true });
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-white p-4 font-display">
      <div className="w-full max-w-md animate-fade-in-up">
        {/* REASON logo + header */}
        <div className="text-center mb-10">
          <img src="/reason-logo.png" alt="REASON" width={204} height={44} className="h-11 w-auto mx-auto mb-6" />
          <h1 className="text-3xl md:text-4xl font-extrabold text-[#1a1a2e] tracking-tight">CONNECT WITH REASON</h1>
          {hasInvite && (
            <p className="mt-4 text-sm text-gray-500">You&apos;ve been invited — sign in to accept your invite</p>
          )}
        </div>

        {displayError && (
          <div className="mb-6 p-3 rounded-lg bg-red-50 border border-red-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
            <div className="text-sm text-red-600">
              <p>{displayError}</p>
              {/* A closed account comes back only through a person, whoever may join (account-access.ts). */}
              {openSignup && (closed || urlError === 'ACCOUNT_CLOSED' || signOutReason === 'ACCOUNT_CLOSED') && (
                <Link to="/request-to-join?reopen=1" className="inline-flex min-h-[44px] items-center font-semibold underline">Ask to join again</Link>
              )}
            </div>
          </div>
        )}

        {!sent ? (
          <div className="space-y-5">
            {/* Path 1: Existing User */}
            <div className="rounded-2xl border border-gray-200 bg-gray-50/60 p-6">
              <div className="flex items-center gap-2 mb-4">
                <KeyRound className="h-5 w-5 text-[#1a1a2e]" />
                <h2 className="text-base font-semibold text-[#1a1a2e]">{openSignup ? 'Sign in or sign up' : 'Already a member? Sign in'}</h2>
              </div>
              <p className="text-sm text-gray-500 -mt-2 mb-4">{NO_PASSWORD}</p>

              <div className="mb-3">
                <GoogleButton inviteCode={inviteCodeValue || undefined} onLeave={() => setAuthError(null)} />
              </div>

              <div className="relative my-4">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-gray-200" /></div>
                <div className="relative flex justify-center text-xs"><span className="bg-gray-50 px-3 text-gray-400">or use email</span></div>
              </div>

              <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
                <Input
                  label="Email address"
                  type="email"
                  placeholder="you@example.com"
                  className="min-h-[44px]"
                  error={errors.email?.message}
                  {...register('email', { required: 'Email is required', pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: 'Invalid email' } })}
                />
                <Button type="submit" className="w-full group" isLoading={isSubmitting}>
                  <Mail className="h-4 w-4 mr-2" />
                  Email me a link and a code
                  <ArrowRight className="ml-2 h-4 w-4 transition-transform group-hover:translate-x-1" />
                </Button>
              </form>
            </div>

            {/* Path 2: New User — Request to Join (hidden when arriving via invite) */}
            {!hasInvite && !openSignup && (
              <div className="rounded-2xl border border-gray-200 bg-gray-50/60 p-6 text-center">
                <h2 className="text-base font-semibold text-[#1a1a2e] mb-2">New here? Request access</h2>
                <p className="text-sm text-gray-500 mb-4">REASON is invite-only. Apply and we&apos;ll review your request.</p>
                <button
                  onClick={() => navigate('/request-to-join')}
                  className="bg-rsn-red text-white px-6 py-2.5 min-h-[44px] rounded-full text-sm font-semibold hover:bg-rsn-red-hover transition-all hover:scale-[1.02] shadow-md inline-flex items-center gap-2"
                >
                  Request to Join <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            )}

            {returnPath && (
              <p className="text-xs text-gray-400 text-center">You&apos;ll be redirected after signing in</p>
            )}
          </div>
        ) : (
          <CheckEmailPanel
            email={sentTo}
            devLink={devLink}
            onResend={resend}
            onDifferentEmail={() => setSent(false)}
            onSignedIn={onCodeSignedIn}
          />
        )}

      </div>
    </div>
  );
}
