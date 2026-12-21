// What the REASON team prepared, corrected or suggested for you, waiting for your answer (21 Dec 2026). Self-contained:
// it draws nothing when there is nothing, or where the workspace is off, so it can sit on any member page. Your profile
// and For You show it.
import PreparedReviewCard from './PreparedReviewCard';
import ProfileChangeCard from './ProfileChangeCard';
import { useMyPreparedProfile, useMyProfileChanges } from './useProfileReview';

export default function FromTheTeam() {
  const prepared = useMyPreparedProfile().data;
  const changes = useMyProfileChanges().data ?? [];
  if (!prepared && changes.length === 0) return null;
  return (
    <div id="from-the-team" className="mb-3 grid gap-3" data-testid="from-the-team">
      {prepared && <PreparedReviewCard key={`${prepared.id}-${prepared.version}`} prepared={prepared} />}
      {changes.map((c) => <ProfileChangeCard key={c.id} change={c} />)}
    </div>
  );
}
