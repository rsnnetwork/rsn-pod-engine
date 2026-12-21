// One member, as staff work with them (/admin/people/members/:id): correct a fact, suggest what they may want, keep a
// follow-up, and see the whole history. What the member decides themselves is only ever suggested from here.
import { Link, useParams } from 'react-router-dom';
import Avatar from '@/components/ui/Avatar';
import Badge from '@/components/ui/Badge';
import { PageLoader } from '@/components/ui/Spinner';
import FactsForm from './FactsForm';
import FollowUpForm from './FollowUpForm';
import PersonHistory from './PersonHistory';
import SuggestionsSection from './SuggestionsSection';
import { BackToPeople, CouldNotLoad, NotHere } from './parts';
import { STATUS_LABEL, failureText } from './people-text';
import { useMemberDetail, useStaffAccess } from './useStaffPeople';

export default function StaffMemberPage() {
  const { id } = useParams();
  const { admin, on } = useStaffAccess();
  const detail = useMemberDetail(id);

  if (!on) return <NotHere admin={admin} />;
  if (detail.isPending) return <PageLoader />;
  if (!detail.data) return <div className="mx-auto max-w-3xl"><BackToPeople /><CouldNotLoad message={failureText(detail.error)} onRetry={() => void detail.refetch()} /></div>;

  const m = detail.data;
  return (
    // Keyed by member, so nothing typed about one person is ever left in another's form.
    <div key={m.id} className="mx-auto max-w-3xl space-y-4">
      <BackToPeople />
      <header className="flex items-start gap-3">
        <Avatar src={m.avatarUrl} name={m.values.displayName ?? m.email} size="lg" className="shrink-0" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-[#1a1a2e] [overflow-wrap:anywhere]">{m.values.displayName ?? 'No name yet'}</h1>
          <p className="mt-0.5 text-sm text-gray-500 [overflow-wrap:anywhere]">{m.email}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge variant="success">Member</Badge>
            {!m.onboarded && <Badge variant="warning">Has not finished onboarding</Badge>}
          </div>
          <Link to={`/admin/users/${m.id}`} className="mt-1 inline-flex min-h-[44px] items-center text-sm font-medium text-gray-700 underline">Open the full account</Link>
        </div>
      </header>

      {m.prepared.length > 0 && (
        <ul className="space-y-2">
          {m.prepared.map((p) => (
            <li key={p.id}>
              <Link to={`/admin/people/prepared/${p.id}`} className="flex min-h-[44px] flex-wrap items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm hover:bg-gray-50">
                <span className="[overflow-wrap:anywhere]">Prepared profile: {p.displayName}</span>
                <Badge variant={p.status === 'prepared' ? 'info' : 'default'}>{p.status === 'prepared' ? 'Waiting for them' : STATUS_LABEL[p.status]}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <FactsForm id={m.id} values={m.values} />
      <SuggestionsSection id={m.id} values={m.values} changes={m.changes} />
      <FollowUpForm id={m.id} care={m.care} />
      <PersonHistory entries={m.history} />
    </div>
  );
}
