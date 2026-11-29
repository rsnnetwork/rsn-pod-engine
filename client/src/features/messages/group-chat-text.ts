// ─── Group chats in Messages: what the screens say and the rules they follow (26 Oct 2026, C12, COM-04) ───
//
// Stefan, 25 Oct: "Can there be 3, 5, 10, 20, 50 people in a chat? There should be." A group chat holds 3 to 50
// people, its creator included (the server holds the line, S9), and the product says so. The people who ran a
// completed event start one with those who took part; it lives in Messages beside the one-to-one conversations.
//
// Pure (no React, axios or store), so the server's jest runs it: server/src/__tests__/client/c12-group-chats.test.ts.
import { z } from 'zod';
import { GROUP_CHAT_MAX_MEMBERS, GROUP_CHAT_MIN_MEMBERS } from '@rsn/shared';
import type {
  DmGroupLastMessage, DmGroupMember, DmGroupSummary, GroupCandidate, GroupChatMessage, GroupChatMessagePage,
} from '@rsn/shared';
import { CONNECTION_LOST, firstDetail, gotNoAnswer, memberSentence } from '../reason/errors';
import { shouldRetry, statusOf } from '../reason/human/profile-text';
import { PANEL_TITLE } from '../sessions/post-event-panel';
import { clusterMessages, type Cluster } from './bubble-look';

// ── The cap, said in the product ──
export const GROUP_LIMIT = `A chat holds up to ${GROUP_CHAT_MAX_MEMBERS} people.`;
// The server's own words for the two sizes it refuses (group.service.ts, GROUP_COPY), so a refusal and the screen agree.
export const GROUP_FULL = `This chat is full (${GROUP_CHAT_MAX_MEMBERS} people).`;
export const GROUP_TOO_SMALL = `A chat needs at least ${GROUP_CHAT_MIN_MEMBERS} people.`;

// ── Starting one from a completed event ──
export const START_TITLE = 'Start the event chat';
export const START_INTRO = 'Talk with the people who took part, all together. The chat belongs to this event and lives in Messages.';
export const START_SUBMIT = 'Start the chat';
// Points to the panel beside the card by its own title, so the two cannot drift apart.
export const START_MANY = `More than ${GROUP_CHAT_MAX_MEMBERS - 1} people took part. Choose up to ${GROUP_CHAT_MAX_MEMBERS - 1}, or use ${PANEL_TITLE} to reach them all.`;
export const START_FAILED = 'The chat could not be started. Try again.';
export const PEOPLE_LEGEND = 'People who took part';
export const PEOPLE_FAILED = "We couldn't load who took part.";
export const EVENT_GROUPS = 'Your chats from this event';

// ── The inbox ──
export const GROUPS_FAILED = "We couldn't load your event and pod chats.";
export const NO_MESSAGES_YET = 'No messages yet';

// ── The thread ──
export const GROUP_EMPTY = 'No messages yet. Say hello to everyone.';
export const GROUP_GONE = 'This chat could not be found.';
export const NOT_IN_GROUP = 'You are not in this chat.';
export const GROUP_FAILED = "We couldn't load this chat.";
export const EARLIER_FAILED = "We couldn't load the earlier messages.";
export const SEND_FAILED = 'Your message could not be sent. Try again.';
export const SHOW_EARLIER = 'Show earlier messages';
export const TRY_AGAIN = 'Try again';
export const TRYING_AGAIN = 'Trying again…';
export const BACK_TO_MESSAGES = 'Back to Messages';
export const MESSAGE_PLACEHOLDER = 'Write to everyone…';
export const MESSAGE_PLACEHOLDER_SHORT = 'Message…';

// ── The members sheet ──
export const MEMBERS_TITLE = 'Members';
export const ADMIN = 'Admin';
export const YOU = 'You';
export const CANCEL = 'Cancel';
export const REMOVE = 'Remove';
export const REMOVE_FAILED = 'They could not be removed. Try again.';
export const LEAVE = 'Leave chat';
export const LEAVE_WARNING = "You will stop getting its messages. Only the chat's admin can add you back.";
export const LEAVE_FAILED = 'You could not leave the chat. Try again.';
export const ADD_TITLE = 'Add people who took part';
export const ADD_PEOPLE = 'Add people';
export const ADD_FAILED = 'They could not be added. Try again.';
export const EVERYONE_IN = 'Everyone who took part is already in the chat.';
// The server's words (routes/groups.ts): the name a closed account goes by (the client's one constant), and an add with
// nobody chosen.
export { FORMER_MEMBER } from '../../lib/former-member';
export const CHOOSE_SOMEONE = 'Choose someone to add.';

// ── The message box: the server's limits and its words for them (routes/groups.ts) ──
export const GROUP_MESSAGE_MAX = 4000;
export const WRITE_FIRST = 'Write a message first.';
export const MESSAGE_TOO_LONG = `Messages can be up to ${GROUP_MESSAGE_MAX} characters.`;

export const sendSchema = z.object({
  content: z.string().trim().min(1, WRITE_FIRST).max(GROUP_MESSAGE_MAX, MESSAGE_TOO_LONG),
});
export type SendValues = z.infer<typeof sendSchema>;

/** The start sheet: the people chosen, 3 to 50 with the organiser (the problem sits on the field, so the form says it). */
export const startSchema = z.object({
  memberIds: z.array(z.string()).superRefine((ids, ctx) => {
    const problem = startProblem(ids.length);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  }),
});
export type StartValues = z.infer<typeof startSchema>;

/** "Add people": at least one chosen. */
export const addSchema = z.object({ userIds: z.array(z.string()).min(1, CHOOSE_SOMEONE) });
export type AddValues = z.infer<typeof addSchema>;

/** The header's count: "12 of 50". */
export function ofMax(memberCount: number): string {
  return `${memberCount} of ${GROUP_CHAT_MAX_MEMBERS}`;
}

/**
 * What kind of chat it is, said beside its name (Stefan, 22 Nov 2026: "That's an event. Not a group."): a chat started
 * after an event is that event's chat, a pod's chat is the pod's. There are no groups of their own.
 */
export function chatKindLabel(type: DmGroupSummary['type']): string {
  if (type === 'event') return 'Event chat';
  if (type === 'pod') return 'Pod chat';
  return 'Chat';
}

/** The event an event chat belongs to, opened from the chat's header. */
export const OPEN_EVENT = 'Open the event';

// ── A pod's chat (decision 18, 29 Nov 2026: "a pod gets its own group chat for its members") ──
// Everyone in the pod is in it, and nobody else: who is in it follows the pod's members, so it has no Leave, Remove or
// Add of its own (the pod's page has them). The product says "pod", never "group".
export const POD_CHAT = 'Pod chat';
export const OPEN_POD = 'Open the pod';
export const POD_CHAT_EMPTY = 'No messages yet. Say hello to the pod.';
export const POD_CHAT_FOLLOWS_POD = "Everyone in the pod is in its chat. Joining or leaving the pod adds or takes you out.";
export const POD_CHAT_READ_ONLY = 'This pod is archived, so its chat is read-only.';
export const POD_CHAT_OPEN_FAILED = 'The pod chat could not be opened. Try again.';
export const POD_CHAT_OPENING = 'Opening…';
export const podChatHint = (podName: string) => `Chat with the members of ${podName}`;

/** What an empty thread says: a pod chat speaks to the pod. */
export function emptyThreadText(type: DmGroupSummary['type']): string {
  return type === 'pod' ? POD_CHAT_EMPTY : GROUP_EMPTY;
}

/** The header's count: a pod chat holds its whole pod ("12 people"); any other chat says its cap ("12 of 50"). */
export function headerCount(group: Pick<DmGroupSummary, 'type' | 'memberCount'>): string {
  return group.type === 'pod' ? memberCountLabel(group.memberCount) : ofMax(group.memberCount);
}

/** Who may change who is in it from the members sheet: never in a pod chat (it follows the pod). */
export function membersFollowPod(group: Pick<DmGroupSummary, 'type'>): boolean {
  return group.type === 'pod';
}

/** A pod chat's mark in the inbox and the header: the pod's first letter, so pods tell apart at a glance. */
export function podInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toLocaleUpperCase() : 'P';
}

/** "1 person", "3 people". */
export function memberCountLabel(n: number): string {
  return `${n} ${n === 1 ? 'person' : 'people'}`;
}

/** "Add 1 person", "Add 3 people". */
export function addLabel(n: number): string {
  return `Add ${memberCountLabel(n)}`;
}

export const removeAsk = (name: string) => `Remove ${name} from the chat?`;
export const removedSentence = (name: string) => `${name} is no longer in the chat.`;
export const leftSentence = (groupName: string) => `You left ${groupName}.`;
export const addedSentence = (n: number) => `Added ${memberCountLabel(n)}.`;

// ── The inbox ────────────────────────────────────────────────────────────────

/** The last message's line in the inbox: "You: …" for the reader's own, else "{sender}: …". */
export function groupPreview(last: DmGroupLastMessage | null, myUserId: string | undefined): string | null {
  if (!last) return null;
  return `${last.fromUserId === myUserId ? YOU : last.senderName}: ${last.content}`;
}

/** The groups' part of the Messages badge. */
export function groupUnreadTotal(groups: DmGroupSummary[] | undefined): number {
  return (groups ?? []).reduce((sum, g) => sum + g.unreadCount, 0);
}

export type InboxRow<C> =
  | { kind: 'dm'; key: string; at: string | null; conversation: C }
  | { kind: 'group'; key: string; at: string | null; group: DmGroupSummary };

const timeOf = (at: string | null) => (at ? Date.parse(at) : Number.NEGATIVE_INFINITY);

/**
 * The inbox: one-to-one conversations and groups in one list, the latest activity first. A conversation's is its last
 * message (none yet: last, as the server lists them); a group's is its last message the reader can see, or when it was
 * started. The sort is stable, so each list keeps the server's own order between equal times, conversations first.
 * The chats the member pinned come before all of these (29 Nov 2026), the most recently pinned first, whatever their
 * activity: a pinned chat that gets a new message stays where its pin puts it.
 */
export function mergeInbox<C extends { conversationId: string; lastMessageAt: string | null; pinnedAt?: string | null }>(
  conversations: C[],
  groups: DmGroupSummary[],
): InboxRow<C>[] {
  const rows: InboxRow<C>[] = [
    ...conversations.map((c): InboxRow<C> => ({ kind: 'dm', key: `c:${c.conversationId}`, at: c.lastMessageAt, conversation: c })),
    ...groups.map((g): InboxRow<C> => ({ kind: 'group', key: `g:${g.id}`, at: g.lastMessageAt ?? g.createdAt, group: g })),
  ];
  return rows.sort((a, b) => {
    const pa = timeOf(pinnedAtOf(a));
    const pb = timeOf(pinnedAtOf(b));
    if (pa !== pb) return pb > pa ? 1 : -1;
    const ta = timeOf(a.at);
    const tb = timeOf(b.at);
    return ta === tb ? 0 : tb > ta ? 1 : -1;
  });
}

/** When the member pinned the row's chat; null when they have not (or the server is one from before pins). */
function pinnedAtOf<C extends { pinnedAt?: string | null }>(row: InboxRow<C>): string | null {
  return (row.kind === 'dm' ? row.conversation.pinnedAt : row.group.pinnedAt) ?? null;
}

// ── The thread ───────────────────────────────────────────────────────────────

/** The pages read so far (each newest first, each next one older), as one list oldest first, every message once. */
export function threadInOrder(pages: GroupChatMessagePage[]): GroupChatMessage[] {
  const byId = new Map<string, GroupChatMessage>();
  for (const page of pages) for (const m of page.messages) if (!byId.has(m.id)) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** The newest message someone else wrote (the list is oldest first): the read mark follows it. */
export function newestFromOthers(messages: GroupChatMessage[], myUserId: string | undefined): string | null {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].fromUserId !== myUserId) return messages[i].id;
  return null;
}

// ── The read budget ──────────────────────────────────────────────────────────
// The server allows 120 group reads a minute per member, and every change to a group (a message, and the member's own
// read mark) has their list, the group's details and its thread read again. So the open thread marks the group read
// once per burst of messages, and not at all when nothing is unread; and a read refused for going too fast keeps what
// is shown and is tried again once the limit's window has passed.

/** How long the read mark waits for the burst to end: each newer message starts the wait again. */
export const MARK_READ_DEBOUNCE_MS = 1000;
/** The longest a mark waits however fast messages keep coming (P1 item 21): a burst that never pauses is still marked. */
export const MARK_READ_MAX_WAIT_MS = 5000;

/** How long to wait before marking, given since when a mark has been waiting (null: none was). */
export function markReadDelay(waitingSince: number | null, now: number): number {
  if (waitingSince === null) return MARK_READ_DEBOUNCE_MS;
  return Math.max(0, Math.min(MARK_READ_DEBOUNCE_MS, waitingSince + MARK_READ_MAX_WAIT_MS - now));
}

/**
 * What the open thread should mark read now, as "{group}:{newest message from someone else}", or null: before the group
 * and its messages have loaded, from a tab in the background, when nothing from anyone else is unread (a group opened
 * already read), or when that newest message has been marked already.
 */
export function readMarkKey(input: {
  loaded: boolean;
  seen: boolean;
  unread: number;
  groupId: string;
  newestOther: string | null;
  marked: string | null;
}): string | null {
  if (!input.loaded || !input.seen || input.unread === 0) return null;
  const key = `${input.groupId}:${input.newestOther ?? ''}`;
  return key === input.marked ? null : key;
}

/** A read the server refused for going too fast. */
export function isRateLimited(err: unknown): boolean {
  return statusOf(err) === 429;
}

/** The group limits' window, when the browser does not show the page how long to wait (it does not, cross-origin). */
const RATE_WINDOW_MS = 60_000;

/** How long the server asked to wait (Retry-After, or RateLimit-Reset, in seconds), else the limits' window. */
export function rateLimitWaitMs(err: unknown): number {
  const headers = asFailed(err).response?.headers;
  // axios gives response headers by their lower-case names.
  const header = (name: string) => (headers && typeof headers === 'object' ? (headers as Record<string, unknown>)[name] : undefined);
  const seconds = Number(header('retry-after') ?? header('ratelimit-reset'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : RATE_WINDOW_MS;
}

/**
 * Group reads: a 429 is tried once more, after the limit's wait, then said with Try again (P1 item 20: twice more kept
 * Show earlier spinning for about two minutes); any other 4xx is an answer; a lost connection or a 5xx gets one more try.
 */
export function groupReadRetry(failures: number, err: unknown): boolean {
  return isRateLimited(err) ? failures < 1 : shouldRetry(failures, err);
}

/** A 429 waits the limit out; anything else waits as React Query does by default (1 s, then 2 s…). */
export function groupReadRetryDelay(failures: number, err: unknown): number {
  return isRateLimited(err) ? rateLimitWaitMs(err) : Math.min(1000 * 2 ** failures, 30_000);
}

/** How often the earlier page is asked for when a change to the group lands while it is on its way. */
export const EARLIER_PAGE_TRIES = 3;

interface EarlierPageAnswer { data?: { pages: unknown[] }; hasNextPage: boolean; isFetchNextPageError: boolean }

/**
 * Asks for the earlier page until it has come. A change to the group landing while the page is on its way (a message,
 * the member's own read mark) starts a refetch of what is shown, and React Query drops the page fetch in flight for it:
 * the pages do not grow, and nothing would appear under "Show earlier messages". So the page is asked for again, three
 * times at most; `before` runs ahead of each ask (the thread notes where the reader is). It stops when the pages have
 * grown, when there is nothing earlier, or when the fetch failed (the thread says so itself).
 */
export async function untilEarlierPage<T extends EarlierPageAnswer>(
  ask: () => Promise<T>,
  had: number,
  before: () => void = () => {},
): Promise<T> {
  let answer: T;
  let asked = 0;
  do {
    before();
    answer = await ask();
    asked += 1;
  } while ((answer.data?.pages.length ?? 0) <= had && answer.hasNextPage && !answer.isFetchNextPageError && asked < EARLIER_PAGE_TRIES);
  return answer;
}

export type GroupCluster = Cluster<GroupChatMessage>;

/**
 * Messages one person sent within a minute of each other, on the same day, are drawn together under one name: the
 * one-to-one thread's rule, shared (bubble-look.ts, P18).
 */
export function clusterGroupMessages(messages: GroupChatMessage[]): GroupCluster[] {
  return clusterMessages(messages);
}

// ── What went wrong ──────────────────────────────────────────────────────────

interface FailedRequest {
  isAxiosError?: unknown;
  request?: unknown;
  response?: { status?: number; headers?: unknown; data?: { error?: { message?: unknown; details?: unknown } } };
}

const asFailed = (err: unknown): FailedRequest => (typeof err === 'object' && err !== null ? err : {}) as FailedRequest;

/** Why a group could not be opened: it is not there (404), the reader is not in it (403), or it failed to load. */
export function groupLoadProblem(err: unknown): 'gone' | 'not-member' | 'failed' {
  const status = asFailed(err).response?.status;
  if (status === 404) return 'gone';
  if (status === 403) return 'not-member';
  return 'failed';
}

/**
 * One sentence for a group request that failed: the server's own words when they are ones a member can read (every
 * refusal of the group routes is a sentence: full, too small, not the admin, not in the group, slow down), the
 * connection when there was no answer, else the caller's plain sentence.
 */
export function groupErrorSentence(err: unknown, fallback: string): string {
  const failed = asFailed(err);
  const response = failed.response;
  if (!response) return gotNoAnswer(err) ? CONNECTION_LOST : fallback;
  const error = response.data?.error;
  switch (response.status) {
    case 400:
      // A 400 with details is a validation failure, whose generic message ("Validation failed") is never shown.
      if (error?.details != null) return memberSentence(firstDetail(error.details)) ?? fallback;
      return memberSentence(error?.message) ?? fallback;
    case 403:
    case 404:
    case 409:
    case 429:
      return memberSentence(error?.message) ?? fallback;
    default:
      return fallback;
  }
}

// ── Choosing people: starting a group from an event, and adding to one ────────

/** Someone who can be chosen for a group: a row of the server's candidates, as the pickers draw it. */
export interface EventPerson {
  userId: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}

/**
 * The people who can be chosen, from GET /groups/event/:sessionId/candidates (P1 item 37): the server already keeps to
 * those who took part, whose account is open and who are not blocked either way with the reader, so nobody offered is
 * refused. Never anyone in `exclude` (the reader, the group's members), and each person once.
 */
export function choosable(candidates: GroupCandidate[], exclude: Iterable<string>): EventPerson[] {
  const skip = new Set(exclude);
  const out: EventPerson[] = [];
  for (const c of candidates) {
    if (skip.has(c.id)) continue;
    skip.add(c.id);
    out.push({ userId: c.id, displayName: c.displayName, avatarUrl: c.avatarUrl });
  }
  return out;
}

const nameOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const nameOf = (p: { displayName?: string | null }) => p.displayName?.trim() ?? '';

/** People to choose from, by name ("Guest 2" before "Guest 10"), as a new list. */
export function byName<P extends { displayName?: string | null }>(people: P[]): P[] {
  return [...people].sort((a, b) => nameOrder.compare(nameOf(a), nameOf(b)));
}

/** A group's members as the sheet lists them: the admin first, then by when they joined, people who joined together by name. */
export function membersInOrder(members: DmGroupMember[]): DmGroupMember[] {
  return [...members].sort((a, b) =>
    Number(b.role === 'admin') - Number(a.role === 'admin')
    || Date.parse(a.joinedAt) - Date.parse(b.joinedAt)
    || nameOrder.compare(nameOf(a), nameOf(b)));
}

/** Who is chosen when the start sheet opens: everyone, when they all fit with the organiser; else nobody yet. */
export function startChosen(candidates: EventPerson[]): string[] {
  return candidates.length <= GROUP_CHAT_MAX_MEMBERS - 1 ? candidates.map((p) => p.userId) : [];
}

/** Why a group of the organiser and `chosenOthers` people cannot start, in the server's words, or null when it can. */
export function startProblem(chosenOthers: number): string | null {
  const total = chosenOthers + 1;
  if (total < GROUP_CHAT_MIN_MEMBERS) return GROUP_TOO_SMALL;
  if (total > GROUP_CHAT_MAX_MEMBERS) return GROUP_FULL;
  return null;
}

/** How many more people a group of `memberCount` with `chosen` more on the way can still take. */
export function roomLeft(memberCount: number, chosen: number): number {
  return Math.max(0, GROUP_CHAT_MAX_MEMBERS - memberCount - chosen);
}

/**
 * The start request. Everyone who took part chosen: no list, so the server takes everyone who took part (and skips
 * anyone it would refuse, such as a closed account). Otherwise the chosen people, by id.
 */
export function startBody(chosen: string[], candidates: EventPerson[]): { memberIds?: string[] } {
  const picked = new Set(chosen);
  const everyone = candidates.length <= GROUP_CHAT_MAX_MEMBERS - 1
    && candidates.length === picked.size
    && candidates.every((p) => picked.has(p.userId));
  return everyone ? {} : { memberIds: chosen };
}
