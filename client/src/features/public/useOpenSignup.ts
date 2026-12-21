// Whether anyone may join, and so whether the public pages show (the server's OPEN_SIGNUP, read from
// GET /api/public/config). Off while unknown or unreadable, so an older server keeps today's sign-in page.
import { usePublicConfig } from '@/features/calendar/useCalendar';

export function useOpenSignup(): { on: boolean; known: boolean } {
  const { data, isPending } = usePublicConfig();
  return { on: data?.openSignup === true, known: !isPending };
}
