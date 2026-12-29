// shared/src/profile/line.ts
// The line under a member's name (30 Dec 2026). It used to be read only from their sign-up answer to "How would you
// describe yourself?", so the profile form had nothing that changed it. A member can now write the line themselves
// (users.profile_line). Without one it is what it always was: their answer, else their job title.

/** The longest line a member may write. */
export const PROFILE_LINE_MAX = 160;

const some = (text: string | null | undefined): string | null => text?.trim() || null;

export interface ProfileLineSource {
  profileLine?: string | null;
  professionalRole?: string[] | null;
  jobTitle?: string | null;
}

/** What shows under the name: the member's own line, else what they answered at sign-up, else their job title. */
export function profileLineOf(p: ProfileLineSource): string | null {
  const answered = (p.professionalRole ?? []).map(some).filter((r): r is string => r !== null);
  return some(p.profileLine) ?? (answered.join(', ') || some(p.jobTitle));
}
