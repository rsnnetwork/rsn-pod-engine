// Small pieces the People workspace's pages share: a text area and a select that match ui/Input, a section card, the
// page's guard for anyone who is not an admin (or where the workspace is off), and the duplicate list.
import { forwardRef, useId, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Shield } from 'lucide-react';
import type { PossibleDuplicate } from '@rsn/shared';
import Badge from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import { MATCH_LABEL } from './people-text';

const BOX = 'w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-2.5 text-base sm:text-sm text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] disabled:opacity-60';
export const FIELD = 'min-h-[44px]';

interface Common { label: string; error?: string; hint?: string }

function Frame({ id, label, error, hint, children }: Common & { id: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-gray-600">{label}</label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className="mt-1 text-xs text-gray-500">{hint}</p>}
      {error && <p id={`${id}-error`} className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
const described = (id: string, error?: string, hint?: string) => (error ? `${id}-error` : hint ? `${id}-hint` : undefined);

export const TextArea = forwardRef<HTMLTextAreaElement, Common & TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ label, error, hint, className, rows = 3, ...props }, ref) => {
    const id = useId();
    return (
      <Frame id={id} label={label} error={error} hint={hint}>
        <textarea ref={ref} id={id} rows={rows} aria-invalid={error ? true : undefined} aria-describedby={described(id, error, hint)} className={cn(BOX, error && 'border-red-500', className)} {...props} />
      </Frame>
    );
  },
);
TextArea.displayName = 'TextArea';

export const Select = forwardRef<HTMLSelectElement, Common & SelectHTMLAttributes<HTMLSelectElement>>(
  ({ label, error, hint, className, children, ...props }, ref) => {
    const id = useId();
    return (
      <Frame id={id} label={label} error={error} hint={hint}>
        <select ref={ref} id={id} aria-invalid={error ? true : undefined} aria-describedby={described(id, error, hint)} className={cn(BOX, FIELD, error && 'border-red-500', className)} {...props}>{children}</select>
      </Frame>
    );
  },
);
Select.displayName = 'Select';

export function Section({ title, line, children, testId }: { title: string; line?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6" data-testid={testId}>
      <h2 className="text-base font-semibold text-[#1a1a2e]">{title}</h2>
      {line && <p className="mt-1 text-sm text-gray-500">{line}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

export function BackToPeople() {
  return (
    <Link to="/admin/people" className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-[#1a1a2e]">
      <ArrowLeft className="h-4 w-4" aria-hidden="true" /> People
    </Link>
  );
}

/** What anyone else sees on these pages. */
export function NotHere({ admin }: { admin: boolean }) {
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <Shield className="mx-auto mb-4 h-16 w-16 text-gray-300" aria-hidden="true" />
      <h2 className="mb-2 text-xl font-bold text-[#1a1a2e]">{admin ? 'Not switched on' : 'Admin only'}</h2>
      <p className="mb-4 text-gray-500">{admin ? 'The People workspace is not switched on yet.' : 'This page is restricted to administrators.'}</p>
      <Link to={admin ? '/admin' : '/'} className="inline-flex min-h-[44px] items-center rounded-xl border border-gray-200 bg-gray-100 px-4 text-sm font-medium text-gray-700">Go back</Link>
    </div>
  );
}

export function CouldNotLoad({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-2xl border border-gray-200 bg-white p-6 text-center">
      <p className="text-sm text-gray-600">{message}</p>
      <Button variant="secondary" className="mt-3" onClick={onRetry}>Try again</Button>
    </div>
  );
}

export function DuplicateList({ people }: { people: PossibleDuplicate[] }) {
  return (
    <ul className="space-y-2">
      {people.map((d) => (
        <li key={`${d.kind}-${d.id}`}>
          <Link
            to={d.kind === 'member' ? `/admin/people/members/${d.id}` : `/admin/people/prepared/${d.id}`}
            className="flex min-h-[44px] flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm hover:bg-amber-50"
          >
            <span className="font-semibold text-[#1a1a2e] [overflow-wrap:anywhere]">{d.name}</span>
            <Badge variant="warning">{MATCH_LABEL[d.match]}</Badge>
            <span className="text-gray-500 [overflow-wrap:anywhere]">{d.kind === 'member' ? 'Member' : 'Prepared'}{[d.jobTitle, d.company, d.email].filter(Boolean).map((x) => `, ${x}`)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
