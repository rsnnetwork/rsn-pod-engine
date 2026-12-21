// Prepare a profile for someone who has not joined, or edit one (/admin/people/new, /admin/people/prepared/:id). Private:
// only the person whose verified email is on it is ever offered it, and never the "Only staff see this" part.
import { useNavigate, useParams } from 'react-router-dom';
import Badge from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/ui/Spinner';
import { useConfirm } from '@/hooks/useConfirm';
import { useToastStore } from '@/stores/toastStore';
import PersonHistory from './PersonHistory';
import PreparedForm from './PreparedForm';
import { BackToPeople, CouldNotLoad, DuplicateList, NotHere } from './parts';
import { STATUS_LABEL, blankOr, duplicateAdvice, failureText, fieldLabel } from './people-text';
import { useArchivePrepared, usePreparedDetail, useStaffAccess } from './useStaffPeople';

const READ_ONLY = ['email', 'linkedinUrl', 'jobTitle', 'company', 'location', 'experience', 'meet', 'offer', 'conditions', 'source', 'staffNote'] as const;

export default function PreparedProfilePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { admin, on } = useStaffAccess();
  const addToast = useToastStore((s) => s.addToast);
  const detail = usePreparedDetail(id);
  const archive = useArchivePrepared(id);
  const { ask, confirmDialog } = useConfirm();

  if (!on) return <NotHere admin={admin} />;
  if (id && detail.isPending) return <PageLoader />;
  if (id && !detail.data) return <div className="mx-auto max-w-3xl"><BackToPeople /><CouldNotLoad message={failureText(detail.error)} onRetry={() => void detail.refetch()} /></div>;

  const profile = detail.data?.profile;
  const move = async (step: 'archive' | 'restore') => {
    if (step === 'archive' && !(await ask({
      title: `Archive ${profile!.displayName}?`, body: 'It stops waiting for them. You can bring it back later, and its history stays.', confirmLabel: 'Archive', tone: 'danger',
    }))) return;
    archive.mutate(step, {
      onSuccess: () => addToast(step === 'archive' ? 'Archived.' : 'Brought back.', 'success'),
      onError: (err) => addToast(failureText(err), 'error'),
    });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <BackToPeople />
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[#1a1a2e] [overflow-wrap:anywhere]">{profile ? profile.displayName : 'Create profile'}</h1>
          <p className="mt-1 text-sm text-gray-500">
            {profile ? <Badge variant={profile.status === 'prepared' ? 'info' : 'default'}>{STATUS_LABEL[profile.status]}</Badge> : 'Private. They are not a member, and nothing is sent to them.'}
          </p>
        </div>
        {profile?.status === 'prepared' && <Button variant="secondary" isLoading={archive.isPending} onClick={() => void move('archive')}>Archive</Button>}
        {profile?.status === 'archived' && <Button variant="secondary" isLoading={archive.isPending} onClick={() => void move('restore')}>Bring back</Button>}
      </header>

      {!!detail.data?.duplicates.length && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4" data-testid="duplicate-warning">
          <h2 className="text-sm font-semibold text-[#1a1a2e]">This may also be</h2>
          <p className="mb-3 mt-1 text-sm text-gray-600">{duplicateAdvice(detail.data.duplicates)}</p>
          <DuplicateList people={detail.data.duplicates} />
        </section>
      )}

      {!profile || profile.status === 'prepared' ? (
        // A saved profile keeps its form: a newer save elsewhere is said in the form, never written over what is typed here.
        <PreparedForm key={id ?? 'new'} profile={profile} onSaved={(saved) => { if (!id) navigate(`/admin/people/prepared/${saved.id}`, { replace: true }); }} />
      ) : (
        <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
          {profile.claimedByUserId && (
            <Button variant="secondary" className="mb-4" onClick={() => navigate(`/admin/people/members/${profile.claimedByUserId}`)}>Open the member</Button>
          )}
          <dl className="grid gap-3 sm:grid-cols-2">
            {READ_ONLY.map((f) => (
              <div key={f} className="min-w-0">
                <dt className="text-xs font-medium text-gray-500">{fieldLabel(f)}</dt>
                <dd className="mt-0.5 whitespace-pre-line text-sm text-[#1a1a2e] [overflow-wrap:anywhere]">{blankOr(profile[f])}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {detail.data && <PersonHistory entries={detail.data.history} />}
      {confirmDialog}
    </div>
  );
}
