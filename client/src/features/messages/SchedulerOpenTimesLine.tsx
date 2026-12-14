// What open meeting times mean in this conversation (14 Dec 2026): how to book one of theirs, and where the member's
// own are set (Edit profile, once, for every conversation).
import { Link } from 'react-router-dom';
import { OPEN_TIMES_ANCHOR } from '@/features/profile/open-times-form';

interface Props {
  /** The other person has open times on offer here. */
  theirsOpen: boolean;
  /** The member has saved open times of their own. */
  hasOpenTimes: boolean;
}

export default function SchedulerOpenTimesLine({ theirsOpen, hasOpenTimes }: Props) {
  return (
    <div className="space-y-0.5" data-testid="scheduler-open-times">
      {theirsOpen && (
        <p className="text-[11px] text-gray-700">Times marked Open are their open times. Tap one to book it.</p>
      )}
      <Link
        to={`/profile/edit#${OPEN_TIMES_ANCHOR}`}
        className="inline-flex min-h-[44px] items-center text-[11px] font-semibold text-rsn-red hover:text-rsn-red-hover"
      >
        {hasOpenTimes ? 'Change your open times' : 'Set your open times once, and every conversation offers them'}
      </Link>
    </div>
  );
}
