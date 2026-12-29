// The platform's stats for admins (Shradha's review of 28 Dec 2026, part 2).

export const STATS_PERIODS = ['7', '30', 'all'] as const;
export type StatsPeriod = (typeof STATS_PERIODS)[number];

/** What an email was about. Every email names one, so sends and clicks can be compared by kind. */
export const EMAIL_KINDS = ['sign-in', 'invite', 'event', 'meeting', 'messages', 'suggestion', 'digest', 'application', 'staff'] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** Where a new member came from. 'direct': typed or opened from somewhere that does not say. */
export const SIGNUP_SOURCES = ['luma', 'linkedin', 'whatsapp', 'email', 'invite', 'search', 'website', 'other', 'direct'] as const;
export type SignupSource = (typeof SIGNUP_SOURCES)[number];

export interface PlatformStatsMember { id: string; name: string }
/** The last set. `inactive` and `quietPods` are as of now; the rest is the period's. Lists are capped, counts are not. */
export interface PlatformActivity {
  inactive: { count: number; people: Array<PlatformStatsMember & { lastActiveAt: string | null }> };
  /** `closed`: by themselves. `byName`: who did it, when it was someone else. `reason`: their own words, when they gave any. */
  left: { count: number; people: Array<PlatformStatsMember & { at: string; how: 'closed' | 'removed' | 'suspended'; byName: string | null; reason: string | null }> };
  attendees: { firstTime: number; returning: number };
  messages: { sent: number; started: number; answered: number };
  made: { pods: number; circles: number };
  quietPods: Array<{ id: string; name: string; lastActivityAt: string }>;
  invites: { sent: number; joined: number };
  unsubscribes: { weekly: number; suggestions: number };
}

export interface PlatformStatsEvent {
  id: string;
  title: string;
  scheduledAt: string;
  timezone: string | null;
  /** People who took a place and did not give it back. The host is not counted. */
  registered: number;
  /** Of them, the people who came into the live event. */
  attended: number;
  upcoming: boolean;
}

export interface PlatformStats {
  period: StatsPeriod;
  /** `before`: the same length of time just before it; null for all time. */
  newUsers: { count: number; before: number | null };
  /** `since`: the day sign-ins began to be recorded. */
  logins: { count: number; people: number; since: string | null };
  /** Members who did at least one of the four; one person can be in several. */
  active: { people: number; sentMessage: number; joinedPod: number; registeredForEvent: number; hadMeeting: number };
  events: PlatformStatsEvent[];
  /** 1:1 meetings. `held`: both people joined the call. `members`: people who had at least one of those. */
  meetings: { booked: number; cancelled: number; held: number; members: number };
  /** Of the people who joined in the period, how far each has got since. */
  signup: { joined: number; started: number; finished: number; didSomething: number };
  /** Of the same people; null is not known. */
  sources: Array<{ source: SignupSource | null; count: number }>;
  activity: PlatformActivity;
  emails: { since: string | null; kinds: Array<{ kind: EmailKind; sent: number; clicked: number }> };
}
