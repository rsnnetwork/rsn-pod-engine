// Sign in and Sign up: one sheet over the public page (Stefan's brief, page 3). The browser's own modal dialog, so the
// page behind is out of reach, Escape closes it and focus goes back to the button that opened it. The words typed on the
// front page are shown as they were written, and go with the email on the server, never in an address.
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { Button } from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import CheckEmailPanel from '@/features/auth/CheckEmailPanel';
import GoogleButton from '@/features/auth/GoogleButton';
import { takeReturnPath } from '@/features/auth/kept-return-path';
import { useSignedInElsewhere } from '@/features/auth/useSignedInElsewhere';
import { errorMessage } from '@/features/reason/errors';
import { forgetReason, readKeptReason } from './kept-reason';

export type AccessMode = 'in' | 'up';

interface Props { mode: AccessMode; onMode: (mode: AccessMode) => void; onClose: () => void }

const SEND_FAILED = 'We could not send the email. Please try again.';
const WORDS = {
  in: { title: 'Sign in', explain: "No password needed. We'll email you a link and a code.", swap: 'New here? Sign up' },
  up: { title: 'Sign up', explain: 'Create your account with your email. What you tell us stays private until you choose to share it.', swap: 'Already a member? Sign in' },
} as const;

const codeOf = (err: unknown): string | undefined =>
  (err as { response?: { data?: { error?: { code?: string } } } } | null)?.response?.data?.error?.code;

export default function AccessDialog({ mode, onMode, onClose }: Props) {
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason] = useState(() => readKeptReason().trim());
  const [openedOn] = useState(() => window.location.pathname);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devLink, setDevLink] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ message: string; closed: boolean } | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<{ email: string }>();

  useEffect(() => {
    const el = dialog.current;
    if (!el) return undefined;
    el.showModal();
    // The title, not the Close button the browser would pick: a screen reader starts at the top, and nothing is ringed.
    el.querySelector<HTMLElement>('#access-title')?.focus();
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = before; el.close(); };
  }, []);

  const signedIn = () => {
    forgetReason();
    localStorage.removeItem('rsn_magic_link_sent');
    // On the front page the signed-in Home takes its place by itself, and sends someone new on into onboarding. Going to
    // the page we are already on in that same moment would undo that move and leave them here.
    const next = takeReturnPath() ?? '/';
    if (next !== openedOn) navigate(next, { replace: true });
  };
  useSignedInElsewhere(sentTo !== null, signedIn);

  const send = async (email: string) => {
    const response = await login(email, window.location.origin, undefined, undefined, reason || undefined);
    setDevLink(response?.data?.devLink ?? null);
  };
  const onSubmit = async ({ email }: { email: string }) => {
    setProblem(null);
    try {
      await send(email.trim());
      localStorage.setItem('rsn_magic_link_sent', '1');
      setSentTo(email.trim());
    } catch (err) {
      setProblem({ message: errorMessage(err, SEND_FAILED), closed: codeOf(err) === 'ACCOUNT_CLOSED' });
    }
  };

  const words = WORDS[mode];
  return (
    <dialog
      ref={dialog}
      aria-labelledby="access-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}
      className="m-auto max-h-[92dvh] w-[min(440px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-2xl border-0 bg-white p-0 text-left text-[#101010] shadow-[0_12px_48px_rgba(0,0,0,.2)] backdrop:bg-black/55 backdrop:backdrop-blur-sm"
    >
      <div className="p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:p-9">
        <button type="button" aria-label="Close" onClick={onClose} className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-md hover:bg-[#f7f6f3]">
          <X aria-hidden="true" />
        </button>
        <p className="font-bold">RSN</p>
        <h2 id="access-title" tabIndex={-1} className="mb-3 mt-4 text-[32px] font-bold uppercase leading-none tracking-[-.04em] outline-none focus-visible:ring-0 focus-visible:ring-offset-0 md:text-[36px]">{words.title}</h2>
        {reason && (
          <blockquote data-testid="access-reason" className="mb-3 max-h-[18svh] overflow-y-auto whitespace-pre-wrap rounded-lg bg-[#f7f6f3] px-4 py-3.5 text-[16px] leading-[1.4] text-[#222] [overflow-wrap:anywhere]">{reason}</blockquote>
        )}

        {sentTo ? (
          <CheckEmailPanel email={sentTo} devLink={devLink} onResend={() => send(sentTo)} onDifferentEmail={() => setSentTo(null)} onSignedIn={signedIn} />
        ) : (
          <>
            <p className="mb-5 text-[16px] leading-[1.45] text-[#505050]">{reason ? `We’ll pick up where you left off. ${words.explain}` : words.explain}</p>
            {problem && (
              <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-[14px] text-red-700">
                <p>{problem.message}</p>
                {problem.closed && <Link to="/request-to-join?reopen=1" className="mt-1 inline-flex min-h-[44px] items-center font-semibold underline">Ask to join again</Link>}
              </div>
            )}
            <GoogleButton onLeave={() => setProblem(null)} />
            <p className="my-3 text-center text-[13px] text-[#666]">or use email</p>
            <form onSubmit={handleSubmit(onSubmit)} noValidate className="space-y-3">
              <Input
                label="Email address"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                className="min-h-[48px]"
                error={errors.email?.message}
                {...register('email', { required: 'Enter your email address.', pattern: { value: /^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/, message: 'Enter a valid email address.' } })}
              />
              <Button type="submit" isLoading={isSubmitting} className="min-h-[48px] w-full rounded-md text-[15px] font-semibold">Continue</Button>
            </form>
            <button type="button" onClick={() => onMode(mode === 'in' ? 'up' : 'in')} className="mt-2 min-h-[44px] w-full text-[14px] underline underline-offset-4">{words.swap}</button>
          </>
        )}
      </div>
    </dialog>
  );
}
