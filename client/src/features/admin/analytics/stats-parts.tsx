// The pieces the Platform stats are laid out with.
import type { ReactNode } from 'react';

export function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="text-base font-semibold text-gray-900">{title}</h3>
      <p className="mb-2 text-[13px] text-gray-600">{note}</p>
      {children}
    </section>
  );
}

/** Two numbers beside a name, on one line where there is room. */
export function Row({ name, sub, said, figures }: { name: ReactNode; sub?: string; said?: string | null; figures: Array<[string, string | number]> }) {
  return (
    <li className="flex flex-col gap-1 border-t border-gray-100 px-4 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div className="text-sm font-medium text-gray-900 [overflow-wrap:anywhere]">{name}</div>
        {sub && <div className="text-[13px] text-gray-600">{sub}</div>}
        {said && <div className="text-[13px] text-gray-600 [overflow-wrap:anywhere]">Why they left: {said}</div>}
      </div>
      <dl className="flex shrink-0 gap-5">
        {figures.map(([label, value]) => (
          <div key={label} className="sm:w-20 sm:text-right">
            <dt className="text-[12px] text-gray-600">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums text-gray-900">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}
