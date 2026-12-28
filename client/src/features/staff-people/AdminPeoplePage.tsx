// The staff People workspace (release 1, 21 Dec 2026): members and prepared profiles in one list, with the questions staff
// start from as filters (who is prepared, who has no Reason, who is due, who is mine). A row opens that person.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import type { StaffPeopleView, StaffPersonRow } from '@rsn/shared';
import Avatar from '@/components/ui/Avatar';
import Badge from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/ui/Spinner';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { cn } from '@/lib/utils';
import { CouldNotLoad, NotHere } from './parts';
import { STATUS_LABEL, VIEWS, failureText } from './people-text';
import { usePeopleList, useStaffAccess } from './useStaffPeople';

const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function PersonRow({ p }: { p: StaffPersonRow }) {
  const role = [p.jobTitle, p.company].filter(Boolean).join(' at ');
  return (
    <li>
      <Link
        to={p.kind === 'member' ? `/admin/people/members/${p.id}` : `/admin/people/prepared/${p.id}`}
        className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-4 shadow-sm hover:border-gray-300 hover:bg-gray-50"
        data-testid="staff-person"
      >
        <Avatar src={p.avatarUrl} name={p.name} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-[#1a1a2e] [overflow-wrap:anywhere]">{p.name}</span>
            {p.status ? <Badge variant={p.status === 'prepared' ? 'info' : 'default'}>{STATUS_LABEL[p.status]}</Badge> : <Badge variant="success">Member</Badge>}
            {p.duplicate && <Badge variant="danger">Possible duplicate</Badge>}
            {!p.hasReason && <Badge variant="warning">No Reason yet</Badge>}
            {p.reviewDue && <Badge variant="warning">Due for review</Badge>}
            {p.openSuggestions > 0 && <Badge>{p.openSuggestions} waiting for them</Badge>}
          </div>
          {role && <p className="mt-0.5 text-sm text-gray-600 [overflow-wrap:anywhere]">{role}</p>}
          <p className="mt-0.5 text-sm text-gray-500 [overflow-wrap:anywhere]">{[p.email ?? 'No email yet', p.location].filter(Boolean).join(', ')}</p>
          {(p.nextAction || p.ownerName || p.reviewOn) && (
            <p className="mt-1.5 text-sm text-[#1a1a2e] [overflow-wrap:anywhere]">
              {[p.nextAction && `Next: ${p.nextAction}`, p.ownerName && `Owner: ${p.ownerName}`, p.reviewOn && `Review ${dayLabel(p.reviewOn)}`].filter(Boolean).join('. ')}
            </p>
          )}
        </div>
        <ChevronRight className="mt-2 h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
      </Link>
    </li>
  );
}

export default function AdminPeoplePage() {
  const { admin, on } = useStaffAccess();
  // The filter lives in the address, so Back from a person returns to the same list.
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.view === params.get('view')) ?? VIEWS[0];
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 300);
  const [page, setPage] = useState(1);
  const list = usePeopleList(view.view, term, page);

  if (!on) return <NotHere admin={admin} />;

  const choose = (next: StaffPeopleView) => { setPage(1); setParams(next === 'all' ? {} : { view: next }, { replace: true }); };
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[#1a1a2e]">People</h1>
          <p className="mt-1 text-sm text-gray-600">
            Profiles: correct a member’s details, or prepare one for someone who has not joined.
            To change a role or remove someone, open <Link to="/admin/users" className="-my-3 inline-block py-3 font-medium text-rsn-red hover:underline">Users</Link>.
          </p>
        </div>
        <Link to="/admin/people/new" className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#ca321d] px-4 text-sm font-medium text-white shadow-md hover:opacity-90 sm:w-auto">
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" /> Create profile
        </Link>
      </div>

      <label className="relative block">
        <span className="sr-only">Search by name, email, company or role</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden="true" />
        <input
          type="search"
          value={search}
          maxLength={100}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Search name, email, company or role"
          className="min-h-[44px] w-full rounded-xl border border-gray-200 bg-gray-50 py-2.5 pl-10 pr-4 text-base text-[#1a1a2e] placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] sm:text-sm"
        />
      </label>

      <div role="group" aria-label="Filter people" className="flex flex-wrap gap-2">
        {VIEWS.map((v) => (
          <button
            key={v.view}
            type="button"
            aria-pressed={v.view === view.view}
            onClick={() => choose(v.view)}
            className={cn(
              'min-h-[44px] rounded-full border px-3.5 text-sm font-medium',
              v.view === view.view ? 'border-[#1a1a2e] bg-[#1a1a2e] text-white' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50',
            )}
          >
            {v.label}{data ? ` (${data.counts[v.view]})` : ''}
          </button>
        ))}
      </div>

      {list.isPending ? <PageLoader /> : !data ? (
        <CouldNotLoad message={failureText(list.error)} onRetry={() => void list.refetch()} />
      ) : data.people.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-600" data-testid="staff-people-empty">
          {term ? 'Nobody here matches that search.' : view.empty}
        </p>
      ) : (
        <ul className="space-y-2" aria-busy={list.isFetching}>{data.people.map((p) => <PersonRow key={`${p.kind}-${p.id}`} p={p} />)}</ul>
      )}

      {data && pages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-gray-500">Page {data.page} of {pages}</p>
          <div className="flex gap-2">
            <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" /> Prev</Button>
            <Button variant="ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next <ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
          </div>
        </div>
      )}
    </div>
  );
}
