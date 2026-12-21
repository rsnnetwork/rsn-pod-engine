// Whether this server has the staff People workspace on (GET /api/public/config, STAFF_PROFILES). Off while unknown, so
// nothing of it is drawn, or asked for, where it is switched off.
import { usePublicConfig } from '@/features/calendar/useCalendar';

export function useStaffProfilesSwitch(): boolean {
  return usePublicConfig().data?.staffProfiles === true;
}
