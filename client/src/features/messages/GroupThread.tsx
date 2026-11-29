import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Calendar, Lock, Loader2, Pin, PinOff, Send, Smile, Users } from 'lucide-react';
import type { DmGroupDetail, GroupChatMessage } from '@rsn/shared';
import Avatar from '@/components/ui/Avatar';
import PersonLink, { isFormerMemberName } from '@/components/people/PersonLink';
import EmojiPicker, { pickInto } from '@/components/chat/EmojiPicker';
import { isComposingEnter } from '@/components/chat/emoji';
import Linkify from '@/components/ui/Linkify';
import { Spinner } from '@/components/ui/Spinner';
import { formResolver } from '@/lib/form-resolver';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import { useToastStore } from '@/stores/toastStore';
import { TEXT_BUTTON } from './buttons';
import { BUBBLE_LINK, bubbleLook } from './bubble-look';
import ReplyQuote from './ReplyQuote';
import ReplyStrip from './ReplyStrip';
import type { ReplyTarget } from './reply-text';
import GroupMembersSheet from './GroupMembersSheet';
import GroupChatMark from './GroupChatMark';
import ReportUserModal, { type ReportSubject } from '@/components/ReportUserModal';
import { MENU_ITEM, MessageMoreButton, ThreadMoreMenu } from './thread/ThreadSafety';
import { useChatPin } from './useChatPin';
import { PIN_CHAT, UNPIN_CHAT } from './chat-pin';
import {
  ACTION_BUTTON, BUBBLE_COLUMN, MessageActionBar, MessageActionSheet, PRESS_TARGET, ReplyActionButton,
  copyMessageText, messageSheetTitle, useMessageLongPress,
} from './thread/MessageActions';
import { dayHeaderLabel, sameLocalDay, timeOnly } from './message-time';
import { groupKeys, isGroupId, useGroup, useGroupMessages, useMarkGroupRead, useMyGroups, useSendGroupMessage } from './useGroups';
import {
  BACK_TO_MESSAGES, EARLIER_FAILED, GROUP_FAILED, GROUP_GONE, GROUP_MESSAGE_MAX, MESSAGE_PLACEHOLDER,
  MESSAGE_PLACEHOLDER_SHORT, NOT_IN_GROUP, OPEN_POD, POD_CHAT_READ_ONLY, SEND_FAILED, SHOW_EARLIER, TRY_AGAIN, TRYING_AGAIN,
  clusterGroupMessages, emptyThreadText, groupErrorSentence, groupLoadProblem, headerCount, isRateLimited, newestFromOthers,
  OPEN_EVENT, chatKindLabel, markReadDelay, readMarkKey, sendSchema, threadInOrder, untilEarlierPage, type SendValues,
} from './group-chat-text';

// ─── A group chat, open in Messages (26 Oct 2026, C12, COM-04) ───
//
// The right pane of Messages at /messages/g/:groupId, laid out as a one-to-one thread is: the header (the group's name
// and "{n} of 50", which opens its members), the messages a page at a time with "Show earlier messages" above them, and
// the message box. Others' messages arrive live (dm-group:<id>). The group is marked read when it opens with something
// unread and again after a burst of newer messages from others, while the page is in front of the member, so the unread
// counts in the inbox and on the Messages badge clear without a reload.

const BACK = '-ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg hover:bg-gray-100 lg:hidden';
/** How close to the end the member must be reading for a new message to scroll into view. */
const NEAR_BOTTOM_PX = 80;

/** Whether the page is in front of the member now: a tab in the background has not been read. */
function usePageSeen(): boolean {
  const [seen, setSeen] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setSeen(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return seen;
}

export default function GroupThread({ groupId }: { groupId: string }) {
  const myUserId = useAuthStore((s) => s.user?.id as string | undefined);
  const detail = useGroup(groupId);
  const thread = useGroupMessages(groupId);
  const { mutate: markRead } = useMarkGroupRead(groupId);
  const pageSeen = usePageSeen();
  const [membersOpen, setMembersOpen] = useState(false);
  // The message being replied to (30 Oct 2026, L7): "Replying to …" above the box until it is sent or cancelled.
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  // Someone else's message being reported (11 Nov 2026, item 16): the sheet opens over the chat, which stays.
  const [reporting, setReporting] = useState<{ m: GroupChatMessage } | null>(null);
  const composerBox = useRef<HTMLTextAreaElement | null>(null);
  const replyTo = useCallback((m: GroupChatMessage, mine: boolean) => {
    setReplyTarget({ id: m.id, senderName: m.senderName, content: m.content, mine });
    composerBox.current?.focus();
  }, []);
  // A long press on a message opens its actions on a touch screen (29 Nov 2026): Reply, Copy text, and Report message on
  // someone else's. One set of handlers on the list.
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const longPress = useMessageLongPress(setActionsFor);
  const addToast = useToastStore((s) => s.addToast);

  const messages = useMemo(() => threadInOrder(thread.data?.pages ?? []), [thread.data]);
  const newestOther = newestFromOthers(messages, myUserId);
  const readable = detail.isSuccess && thread.isSuccess;

  // Read when the group opens with something unread, and when someone else's newer message arrives; never from a tab in
  // the background, and once per burst (readMarkKey and markReadDelay: each mark costs the member's group reads). The
  // clean-up cancels a waiting mark when a newer message comes first, so a burst ends in one mark; a burst that never
  // pauses is still marked within five seconds of the first wait (P1 item 21). A mark that fails is not the member's to
  // put right: the next one tries again, so it is not reported.
  const marked = useRef<string | null>(null);
  const waitingSince = useRef<number | null>(null);
  const unread = detail.data?.unreadCount ?? 0;
  useEffect(() => {
    const mark = readMarkKey({ loaded: readable, seen: pageSeen, unread, groupId, newestOther, marked: marked.current });
    if (!mark) { waitingSince.current = null; return; }
    const delay = markReadDelay(waitingSince.current, Date.now());
    if (waitingSince.current === null) waitingSince.current = Date.now();
    const timer = window.setTimeout(() => {
      waitingSince.current = null;
      marked.current = mark;
      markRead(undefined, { onError: () => { marked.current = null; } });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [readable, pageSeen, unread, groupId, newestOther, markRead]);

  // Try again on a group that could not load: a first read refused for going too fast waits out the limit before its
  // own retry, and a plain refetch would only join that wait. So the waiting reads are stopped and asked again at once,
  // and the button says so meanwhile (P1 items 18 and 19).
  const qc = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  const tryAgain = async () => {
    if (retrying) return;
    setRetrying(true);
    await Promise.all([
      qc.cancelQueries({ queryKey: groupKeys.detail(groupId) }),
      qc.cancelQueries({ queryKey: groupKeys.messages(groupId) }),
    ]);
    await Promise.allSettled([detail.refetch(), thread.refetch()]);
    setRetrying(false);
  };

  // A new message at the end (or the first page) comes into view while the member reads near the end, and always when it
  // is their own; an earlier page loaded above keeps the place they were reading. The list is drawn only once the group's
  // details and its messages have both arrived, in either order: "shown" runs the first scroll then.
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const keepPlace = useRef<{ height: number; top: number } | null>(null);
  const pagesSeen = useRef(0);
  const pagesLength = thread.data?.pages.length ?? 0;
  const newest = messages[messages.length - 1];
  const shown = !!detail.data && !!thread.data;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const earlierPage = pagesSeen.current > 0 && pagesLength > pagesSeen.current;
    pagesSeen.current = pagesLength;
    if (earlierPage && keepPlace.current) {
      el.scrollTop = el.scrollHeight - keepPlace.current.height + keepPlace.current.top;
      keepPlace.current = null;
      return;
    }
    if (nearBottom.current || newest?.fromUserId === myUserId) el.scrollTop = el.scrollHeight;
  }, [shown, newest?.id, newest?.fromUserId, pagesLength, myUserId]);

  // A change to the group landing while the earlier page is on its way (a message, the member's own read mark) starts
  // a refetch that drops the page fetch in flight, so the page is asked for again until it has come (untilEarlierPage);
  // the place is noted again before each ask, since the refetch may have added to the list meanwhile. The ask never
  // cancels a refetch in flight either (cancelRefetch: false): it yields to it, the pages do not grow, and the next ask
  // brings the page. With the default, the page fetch dropped the refetch carrying a new message, the thread kept the
  // old newest message, no read mark fired, and the message stayed hidden (seen on the preview, 26 Oct 2026).
  const showEarlier = () => {
    const el = scroller.current;
    void untilEarlierPage(
      () => thread.fetchNextPage({ cancelRefetch: false }),
      thread.data?.pages.length ?? 0,
      () => { if (el) keepPlace.current = { height: el.scrollHeight, top: el.scrollTop }; },
    );
  };

  if (!isGroupId(groupId)) return <ThreadProblem text={GROUP_GONE} />;
  const failure = detail.error ?? thread.error;
  const problem = failure ? groupLoadProblem(failure) : null;
  // A refusal (gone, not in it) stands even over what was read before; a failure to load only when nothing was.
  if (problem === 'gone') return <ThreadProblem text={GROUP_GONE} />;
  if (problem === 'not-member') return <ThreadProblem text={NOT_IN_GROUP} />;
  if (!detail.data || !thread.data) {
    // A first read refused for going too fast is tried again once the limit's window has passed; until then it is said,
    // with Try again, rather than left loading for a minute.
    const limited = isRateLimited(detail.failureReason) || isRateLimited(thread.failureReason);
    if (problem === 'failed' || limited) {
      return <ThreadProblem text={GROUP_FAILED} onRetry={tryAgain} busy={retrying} />;
    }
    return <ThreadLoading />;
  }
  const group = detail.data;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="group-thread">
      <ThreadHeader group={group} onMembers={() => setMembersOpen(true)} />
      <div
        ref={scroller}
        data-testid="group-thread-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-2 min-[721px]:px-4 min-[721px]:py-3"
        {...longPress}
      >
        {thread.hasNextPage && (
          <button
            type="button"
            onClick={showEarlier}
            disabled={thread.isFetchingNextPage}
            className={`${TEXT_BUTTON} mb-2 w-full border border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100`}
          >
            {thread.isFetchingNextPage && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {SHOW_EARLIER}
          </button>
        )}
        {thread.isFetchNextPageError && <p role="alert" className="mb-2 text-center text-sm text-red-600">{EARLIER_FAILED}</p>}
        {messages.length === 0
          ? <p data-testid="group-thread-empty" className="py-8 text-center text-sm text-gray-500">{emptyThreadText(group.type)}</p>
          : <MessageList messages={messages} myUserId={myUserId} onReply={replyTo} onReport={(m) => setReporting({ m })} />}
      {/* Report message (11 Nov 2026, item 16): the person stays in the group chat; the REASON team reviews it. */}
      <ReportUserModal
        open={!!reporting}
        onClose={() => setReporting(null)}
        reportedId={reporting?.m.fromUserId ?? ''}
        reportedDisplayName={reporting?.m.senderName}
        subject={reporting ? { kind: 'group_message', id: reporting.m.id, excerpt: reporting.m.content } satisfies ReportSubject : null}
      />
      </div>
      {(() => {
        const m = actionsFor ? messages.find((x) => x.id === actionsFor) : undefined;
        if (!m) return null;
        const mine = m.fromUserId === myUserId;
        return (
          <MessageActionSheet
            open
            onClose={() => setActionsFor(null)}
            title={messageSheetTitle(mine, m.senderName)}
            excerpt={m.content}
            onReply={() => replyTo(m, mine)}
            onCopy={() => copyMessageText(m.content, addToast)}
            onReport={mine ? undefined : () => setReporting({ m })}
          />
        );
      })()}
      {/* A pod chat whose pod is archived keeps its messages to read, and nobody writes in it (29 Nov 2026). */}
      {group.readOnly
        ? <ReadOnlyNote />
        : <GroupComposer groupId={groupId} replyTarget={replyTarget} onReplyDone={() => setReplyTarget(null)} boxRef={composerBox} />}
      <GroupMembersSheet open={membersOpen} onClose={() => setMembersOpen(false)} group={group} myUserId={myUserId ?? ''} />
    </div>
  );
}

function ThreadHeader({ group, onMembers }: { group: DmGroupDetail; onMembers: () => void }) {
  // Pinned or not is read from the Messages list (user:<id>:dms), which every pin and unpin refreshes (29 Nov 2026).
  const myGroups = useMyGroups();
  const pinned = !!myGroups.data?.find((g) => g.id === group.id)?.pinnedAt;
  const { togglePin } = useChatPin();
  return (
    <div className="flex items-center gap-2 border-b border-gray-200 px-2 py-1 min-[721px]:px-4 min-[721px]:py-2">
      <Link to="/messages" className={BACK} aria-label="Back to inbox">
        <ArrowLeft className="h-4 w-4 text-gray-500" />
      </Link>
      {/* The name and the count open the members, as a group chat's header does. */}
      <button
        type="button"
        onClick={onMembers}
        aria-haspopup="dialog"
        title="Members"
        data-testid="group-header"
        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-3 rounded-lg px-1 text-left hover:bg-gray-50"
      >
        <GroupChatMark group={group} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold text-[#1a1a2e]">{group.name}</span>
          <span data-testid="group-member-count" className="block text-xs text-gray-500">{chatKindLabel(group.type)} · {headerCount(group)}</span>
        </span>
      </button>
      {/* A pod's chat belongs to its pod (decision 18), so its header leads back to the pod's page. */}
      {group.type === 'pod' && group.podId && (
        <Link
          to={`/pods/${group.podId}`}
          data-testid="group-open-pod"
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-rsn-red hover:bg-rsn-red/5"
        >
          <Users className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">{OPEN_POD}</span>
          <span className="sm:hidden">Pod</span>
        </Link>
      )}
      {/* An event chat belongs to its event (Stefan, 22 Nov 2026), so its header leads back to it. */}
      {group.type === 'event' && group.sessionId && (
        <Link
          to={`/sessions/${group.sessionId}`}
          data-testid="group-open-event"
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-rsn-red hover:bg-rsn-red/5"
        >
          <Calendar className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">{OPEN_EVENT}</span>
          <span className="sm:hidden">Event</span>
        </Link>
      )}
      {/* Pin chat / Unpin chat (29 Nov 2026), in the same labelled menu a conversation's header has. */}
      <ThreadMoreMenu dot={false}>
        {(close) => (
          <button type="button" role="menuitem" data-testid="thread-pin"
            onClick={() => { close(); togglePin({ kind: 'group', id: group.id }, pinned); }}
            className={MENU_ITEM}>
            {pinned
              ? <><PinOff className="h-4 w-4 text-gray-400" aria-hidden="true" /> {UNPIN_CHAT}</>
              : <><Pin className="h-4 w-4 text-gray-400" aria-hidden="true" /> {PIN_CHAT}</>}
          </button>
        )}
      </ThreadMoreMenu>
    </div>
  );
}

/**
 * The messages oldest first, one person's within a minute under one name, a line between days. A sender's name and
 * picture open their profile (30 Oct 2026, L7); a former member's do not. Each message offers Reply, and a reply shows
 * the message it answers.
 */
function MessageList({ messages, myUserId, onReply, onReport }: {
  messages: GroupChatMessage[];
  myUserId: string | undefined;
  onReply: (m: GroupChatMessage, mine: boolean) => void;
  /** Someone else's message, reported from its "⋯" (11 Nov 2026). */
  onReport: (m: GroupChatMessage) => void;
}) {
  const loadedIds = new Set(messages.map((m) => m.id));
  const rows: ReactNode[] = [];
  let previousDay: Date | null = null;
  clusterGroupMessages(messages).forEach((cluster, ci) => {
    const first = cluster.messages[0];
    const last = cluster.messages[cluster.messages.length - 1];
    const firstDate = new Date(first.createdAt);
    if (!previousDay || !sameLocalDay(firstDate, previousDay)) {
      rows.push(
        <li key={`day-${first.id}`} className="flex justify-center py-3">
          <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-500">{dayHeaderLabel(firstDate)}</span>
        </li>,
      );
    }
    previousDay = new Date(last.createdAt);
    const mine = cluster.senderId === myUserId;
    rows.push(
      <li key={first.id} className={cn('flex items-end gap-2', mine ? 'justify-end' : 'justify-start', ci > 0 && 'mt-3')}>
        {!mine && (
          <PersonLink
            userId={first.fromUserId}
            from="Messages"
            former={isFormerMemberName(first.senderName)}
            className="-m-1.5 shrink-0 rounded-full p-1.5"
            title={`View ${first.senderName}'s profile`}
          >
            <Avatar src={first.senderAvatarUrl} name={first.senderName} size="sm" />
          </PersonLink>
        )}
        <div className={cn('flex min-w-0 flex-col', BUBBLE_COLUMN, mine ? 'items-end' : 'items-start')}>
          {!mine && (
            // The padding, taken back by the margin, makes the name a 44px target without moving the bubble.
            <PersonLink
              userId={first.fromUserId}
              from="Messages"
              former={isFormerMemberName(first.senderName)}
              className="-mt-3.5 -mb-3 block max-w-full truncate px-1 py-3.5 text-[11px] font-semibold text-gray-500 hover:underline"
              title={`View ${first.senderName}'s profile`}
            >
              {first.senderName}
            </PersonLink>
          )}
          {cluster.messages.map((m, i) => (
            // The bubble, with Reply and "⋯" beside it where there is a mouse, and the press target of a touch screen's
            // long press (data-press-id), 29 Nov 2026.
            <div
              key={m.id}
              data-press-id={m.id}
              className={cn('group/bubble relative flex max-w-full', PRESS_TARGET, i > 0 && 'mt-0.5')}
            >
              <div
                data-message-id={m.id}
                data-testid={mine ? 'bubble-own' : 'bubble-theirs'}
                className={cn(
                  'min-w-0 whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm [overflow-wrap:anywhere]',
                  bubbleLook(mine),
                  i === cluster.messages.length - 1 && (mine ? 'rounded-br-sm' : 'rounded-bl-sm'),
                )}
              >
                {m.replyTo && <ReplyQuote quote={m.replyTo} loaded={loadedIds.has(m.replyTo.id)} mine={mine} />}
                <Linkify text={m.content} className={BUBBLE_LINK} />
              </div>
              <MessageActionBar mine={mine}>
                <ReplyActionButton onReply={() => onReply(m, mine)} />
                {!mine && <MessageMoreButton triggerClassName={ACTION_BUTTON} menuAlign="right" onReport={() => onReport(m)} />}
              </MessageActionBar>
            </div>
          ))}
          <p className="mt-1 px-1 text-[11px] text-gray-400">{timeOnly(new Date(last.createdAt))}</p>
        </div>
      </li>,
    );
  });
  return <ol data-testid="group-messages">{rows}</ol>;
}

/**
 * The message box: the server's 1 to 4000 characters; a refusal keeps the words and says why. A reply being written
 * shows "Replying to …" above it (30 Oct 2026, L7), and the emoji picker beside it stays open for several picks (L9).
 */
function GroupComposer({ groupId, replyTarget, onReplyDone, boxRef }: {
  groupId: string;
  replyTarget: ReplyTarget | null;
  onReplyDone: () => void;
  boxRef: MutableRefObject<HTMLTextAreaElement | null>;
}) {
  const send = useSendGroupMessage(groupId);
  const addToast = useToastStore((s) => s.addToast);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const closeEmoji = useCallback(() => setEmojiOpen(false), []);
  const emojiToggle = useRef<HTMLButtonElement>(null);
  // 360px phones: the long prompt wraps under its own first word beside the send button.
  const narrowPhone = typeof window !== 'undefined' && window.matchMedia('(max-width: 379px)').matches;
  const { register, handleSubmit, reset, watch, setValue } = useForm<SendValues>({
    defaultValues: { content: '' },
    resolver: formResolver(sendSchema),
  });
  const content = watch('content') ?? '';
  const typed = content.trim().length > 0;
  const field = register('content');

  const submit = handleSubmit((values) => {
    if (send.isPending) return;
    setEmojiOpen(false);
    send.mutate({ ...values, replyToId: replyTarget?.id ?? null }, {
      onSuccess: () => { reset({ content: '' }); onReplyDone(); },
      onError: (err) => addToast(groupErrorSentence(err, SEND_FAILED), 'error'),
    });
  });

  return (
    <form
      onSubmit={submit}
      noValidate
      // The safe area is kept only where no bottom bar sits under the box (from 721px); on a phone the bar holds it.
      className="border-t border-gray-200 px-3 pt-2 pb-2 min-[721px]:pb-[max(env(safe-area-inset-bottom),0.5rem)]"
    >
      <div className="relative">
        <EmojiPicker
          open={emojiOpen}
          onClose={closeEmoji}
          toggleRef={emojiToggle}
          onPick={(e) => pickInto(boxRef.current, content, e, (next) => setValue('content', next, { shouldDirty: true }))}
          className="absolute bottom-full left-0 right-0 mb-2"
        />
      </div>
      {replyTarget && <ReplyStrip target={replyTarget} onCancel={onReplyDone} />}
      <div className="flex items-end gap-2">
        {/* The smile stays hidden on a phone, whose keyboard has its own emoji panel. */}
        <button
          ref={emojiToggle}
          type="button"
          onClick={() => setEmojiOpen((o) => !o)}
          aria-label="Add emoji"
          aria-expanded={emojiOpen}
          title="Add emoji"
          className="hidden h-11 w-11 shrink-0 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 sm:flex"
        >
          <Smile className="h-5 w-5" />
        </button>
        <label htmlFor={`group-message-${groupId}`} className="sr-only">Message</label>
        <textarea
          id={`group-message-${groupId}`}
          rows={1}
          maxLength={GROUP_MESSAGE_MAX}
          placeholder={narrowPhone ? MESSAGE_PLACEHOLDER_SHORT : MESSAGE_PLACEHOLDER}
          {...field}
          ref={(el) => { field.ref(el); boxRef.current = el; }}
          // A phone keyboard coming up puts the picker out of the way.
          onFocus={() => setEmojiOpen(false)}
          onKeyDown={(e) => {
            // Not while a word is still being composed (Japanese, Chinese, Korean input): there Enter picks the word.
            // Safari sends the Enter that confirms the word after composition has ended, as keyCode 229 (P22).
            if (e.key === 'Enter' && !e.shiftKey && !isComposingEnter(e.nativeEvent)) {
              e.preventDefault();
              void submit();
            }
          }}
          // 16px on a phone, so iOS does not zoom in on the box; at least 44px tall on every width, like the Send beside it.
          className="max-h-32 min-h-[44px] min-w-0 flex-1 resize-none rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-rsn-red"
        />
        <button
          type="submit"
          disabled={!typed || send.isPending}
          aria-label="Send message"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-rsn-red text-white transition-colors hover:bg-rsn-red-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </form>
  );
}

/** In place of the message box, for a chat nobody writes in. */
function ReadOnlyNote() {
  return (
    <p
      data-testid="group-read-only"
      className="flex min-h-[44px] items-center justify-center gap-2 border-t border-gray-200 px-4 py-2 text-center text-sm text-gray-600 min-[721px]:pb-[max(env(safe-area-inset-bottom),0.5rem)]"
    >
      <Lock className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
      {POD_CHAT_READ_ONLY}
    </p>
  );
}

function ThreadLoading() {
  return (
    <div data-testid="group-thread-loading" aria-busy="true" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-gray-200 px-3 py-2 sm:px-4">
        <Link to="/messages" className={BACK} aria-label="Back to inbox">
          <ArrowLeft className="h-4 w-4 text-gray-500" />
        </Link>
        <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-gray-100" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="h-3 w-40 max-w-full animate-pulse rounded bg-gray-200" />
          <div className="h-3 w-16 animate-pulse rounded bg-gray-100" />
        </div>
      </div>
      <div className="flex flex-1 items-center justify-center"><Spinner /></div>
    </div>
  );
}

/** Why the group cannot be shown, and the way back (on a phone the inbox beside it is hidden). */
function ThreadProblem({ text, onRetry, busy = false }: { text: string; onRetry?: () => void; busy?: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-gray-200 px-3 py-2 lg:hidden">
        <Link to="/messages" className={BACK} aria-label="Back to inbox">
          <ArrowLeft className="h-4 w-4 text-gray-500" />
        </Link>
      </div>
      <div data-testid="group-thread-problem" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-gray-700">{text}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={busy}
              className={`${TEXT_BUTTON} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 disabled:opacity-60`}
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {busy ? TRYING_AGAIN : TRY_AGAIN}
            </button>
          )}
          <Link to="/messages" className={`${TEXT_BUTTON} text-rsn-red hover:bg-rsn-red/5`}>{BACK_TO_MESSAGES}</Link>
        </div>
      </div>
    </div>
  );
}
