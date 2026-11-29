// The lines under "Times in your time zone: …". Where the other person is and how far their clock is from mine (29 Nov
// 2026, Shradha: "convert the time to the other person's time zone too"), when it differs; and, when the zone saved on
// my profile is not the one this browser is in, that the emails and bells use the saved one.

import { useAuthStore } from '@/stores/authStore';
import { knownZone, partnerZoneLine, zoneName, type PartnerClock } from './scheduler-flow';

interface Props {
  /** The zone the times are drawn in (this browser's), and its name as the panel says it. */
  zone: string;
  ownZone: string;
  partner: PartnerClock | null | undefined;
  now: number;
  /** The instant the gap is read at: the first time on the day on screen, so a clock change moves it with the day. */
  at: number;
}

export default function SchedulerZoneNotes({ zone, ownZone, partner, now, at }: Props) {
  const profileZone: unknown = useAuthStore(s => s.user?.timezone);
  const savedZone = typeof profileZone === 'string' && knownZone(profileZone) ? zoneName(profileZone, now) : null;
  const partnerLine = partnerZoneLine(zone, partner, at);
  return (
    <>
      {partnerLine && <p className="text-[11px] text-gray-700" data-testid="scheduler-partner-zone">{partnerLine}</p>}
      {savedZone && savedZone !== ownZone && (
        <p className="text-[11px] text-gray-600">Emails show times in {savedZone}, the time zone in your profile.</p>
      )}
    </>
  );
}
