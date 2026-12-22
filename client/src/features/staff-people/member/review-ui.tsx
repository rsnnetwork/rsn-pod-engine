// The look the member's review cards share (the profile page's own cards and buttons).
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

const BUTTON = 'inline-flex min-h-[44px] items-center justify-center rounded-[11px] px-4 text-[14px] font-bold disabled:opacity-60';
export function ReviewButton({ tone = 'quiet', className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'main' | 'quiet' }) {
  return (
    <button
      type="button"
      className={cn(BUTTON, tone === 'main' ? 'bg-[#ca321d] text-white enabled:hover:opacity-90' : 'border border-reason-line bg-white text-reason-ink enabled:hover:bg-reason-soft', className)}
      {...props}
    />
  );
}

export function ReviewCard({ kicker, title, testId, children }: { kicker: string; title: string; testId: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-[19px] border border-reason-line bg-white p-[17px] md:rounded-[24px] md:p-6" data-testid={testId}>
      <p className="text-[11px] font-extrabold uppercase tracking-[0.11em] text-[#646a77]">{kicker}</p>
      <h2 className="mt-2 text-[18px] font-bold leading-snug [overflow-wrap:anywhere] md:text-[20px]">{title}</h2>
      {children}
    </section>
  );
}

export function ReviewNote({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <p role={alert ? 'alert' : undefined} className={cn('mt-2 text-[14px] leading-relaxed [overflow-wrap:anywhere]', alert ? 'text-[#b42318]' : 'text-[#505762]')}>{children}</p>;
}

/** Why the team wrote something and where it came from: there for whoever looks, never the point of the card (Stefan, 21 Dec 2026: "yes, but subtle"). */
export function ReviewSource({ reason, source }: { reason?: string; source: string }) {
  return (
    <p className="mt-3 text-[12px] leading-snug text-[#646a77] [overflow-wrap:anywhere]" data-testid="review-source">
      {reason && <>Why: {reason}<br /></>}From: {source}
    </p>
  );
}

export function WordsBox({ label, long, value, max, onChange }: { label: string; long?: boolean; value: string; max: number; onChange: (v: string) => void }) {
  const box = 'mt-1.5 w-full min-h-[44px] rounded-[11px] border border-reason-line bg-white px-3 py-2.5 text-[16px] text-reason-ink focus:outline-none focus:ring-2 focus:ring-reason-ink md:text-[14px]';
  return long
    ? <textarea aria-label={label} rows={3} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} className={box} />
    : <input aria-label={label} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} className={box} />;
}
