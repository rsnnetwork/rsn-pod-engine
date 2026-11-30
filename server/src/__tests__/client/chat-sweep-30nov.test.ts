// ─── Two things the 30 Nov 2026 production sweep found in the chat ───────────────────────────────────────────────────
//
// 1. A message that arrived in a 1:1 conversation the member already had open stayed unread: the thread was marked read
//    only when it opened, so "Messages, 8 unread" and the inbox row's 8 stayed while the member was reading them, and the
//    writer never saw "seen". The pod chat already marked newer messages read on arrival. Now the 1:1 thread does too, for
//    the Messages page and the call room's chat panel alike, and never from a tab in the background.
// 2. Reaction pills that wrap onto a second line took each other's taps: each pill's invisible 44px tap area reaches 12px
//    above and below it, and the lines were 4px apart, so the lower pill owned the bottom 8px of the pill above it. Now every
//    pill's visible part is drawn above every tap area, so a tap on a pill is always that pill's; the lines stay 4px
//    apart (24px apart made a second line look like it belonged to the next message).
// The rule runs here; the wiring is read from source. Real browsers: the sweep's spec, run again after the fix.

import { newestUnreadFromOther } from '../../../../client/src/features/messages/thread/read-on-arrival';
import type { DmMessage } from '../../../../client/src/features/messages/thread/dm-message';
import { readClientSource } from './load-client-module';

const ME = 'u-me';
const THEM = 'u-them';
const msg = (id: string, from: string, readAt: string | null): DmMessage => ({
  id, conversationId: 'c1', fromUserId: from, content: id, readAt, createdAt: '2026-11-30T10:00:00Z',
});

describe('which message the open thread still has to mark read', () => {
  it('the newest unread message from the other person (the list is newest first)', () => {
    expect(newestUnreadFromOther([msg('m3', THEM, null), msg('m2', THEM, null), msg('m1', ME, null)], ME)).toBe('m3');
  });

  it('skips the member\'s own messages', () => {
    expect(newestUnreadFromOther([msg('m3', ME, null), msg('m2', THEM, null)], ME)).toBe('m2');
  });

  it('nothing when everything from the other person is read', () => {
    expect(newestUnreadFromOther([msg('m2', THEM, '2026-11-30T10:01:00Z'), msg('m1', ME, null)], ME)).toBeNull();
  });

  it('nothing before the thread or the member is known', () => {
    expect(newestUnreadFromOther(undefined, ME)).toBeNull();
    expect(newestUnreadFromOther([msg('m1', THEM, null)], undefined)).toBeNull();
    expect(newestUnreadFromOther([], ME)).toBeNull();
  });
});

describe('the open 1:1 thread marks a newly arrived message read', () => {
  const hook = () => readClientSource('features/messages/thread/useThreadMessages.ts');

  it('marks again whenever a newer unread message from the other person is shown, only while the page is in front', () => {
    const src = hook();
    expect(src).toMatch(/const pageSeen = usePageSeen\(\);/);
    expect(src).toMatch(/newestUnreadFromOther\(thread\.data, me\)/);
    expect(src).toMatch(/if \(!conversationId \|\| !markRead \|\| !pageSeen \|\| !unreadId\) return;/);
    expect(src).toMatch(/\}, \[conversationId, markRead, pageSeen, unreadId\]\);/);
  });

  it('still marks on opening the conversation', () => {
    expect(hook()).toMatch(/if \(!conversationId \|\| !markRead\) return;\s*markThreadRead\(conversationId\);/);
  });

  it('the call room\'s panel relies on the hook instead of its own copy', () => {
    const panel = readClientSource('features/meet/CallChatPanel.tsx');
    expect(panel).toMatch(/useThreadMessages\(conversationId, \{ markRead: open \}\)/);
    expect(panel).not.toMatch(/markThreadRead/);
  });

  it('the pod chat and the 1:1 thread share one rule for "the page is in front"', () => {
    expect(readClientSource('features/messages/GroupThread.tsx')).toMatch(/import \{ usePageSeen \} from '\.\/usePageSeen';/);
    expect(hook()).toMatch(/import \{ usePageSeen \} from '\.\.\/usePageSeen';/);
  });
});

describe('wrapped reaction pills never take each other\'s taps', () => {
  const pills = () => {
    const page = readClientSource('features/messages/MessagesPage.tsx');
    return page.slice(page.indexOf('data-testid="reaction-pills"'), page.indexOf('data-testid="reaction-pills"') + 1800);
  };

  it('the tap area is the button\'s, drawn below every pill: it has no z-index of its own', () => {
    const p = pills();
    expect(p).toMatch(/className="relative flex rounded-full before:absolute before:-inset-x-1 before:-inset-y-3 before:content-\[''\]"/);
    expect(p).not.toMatch(/before:z-/);
  });

  it('the visible pill is drawn above every tap area (z-[1]) and carries the look', () => {
    expect(pills()).toMatch(/<span className=\{`relative z-\[1\] flex items-center gap-0\.5 px-1\.5 py-0\.5 rounded-full text-\[11px\] border/);
  });

  it('the lines stay close together (the fix is the drawing order, not more space)', () => {
    expect(pills()).toMatch(/flex-wrap gap-1 px-1/);
  });
});

// 3. The pod chat sent a message twice on a fast double click (30 Nov 2026, the production rerun): the second press came
//    before the button redrew as busy, so `send.isPending` was still false for it. A ref now holds the send from the
//    moment it starts until it settles.
describe('a double click in the pod chat sends once', () => {
  it('the send is held by a ref from its start until it settles, not by the redrawn busy state', () => {
    const group = readClientSource('features/messages/GroupThread.tsx');
    const submit = group.slice(group.indexOf('const submit = handleSubmit('), group.indexOf('const submit = handleSubmit(') + 700);
    expect(group).toMatch(/const sending = useRef\(false\);/);
    expect(submit).toMatch(/if \(sending\.current\) return;\s*sending\.current = true;/);
    expect(submit).toMatch(/onSettled: \(\) => \{ sending\.current = false; \}/);
    expect(submit).not.toMatch(/if \(send\.isPending\) return;/);
  });
});

describe('a double click on "message everyone" after an event sends once', () => {
  it('the same ref guard as the pod chat', () => {
    const panel = readClientSource('features/sessions/MessageParticipantsPanel.tsx');
    const submit = panel.slice(panel.indexOf('const submit = handleSubmit('), panel.indexOf('const submit = handleSubmit(') + 500);
    expect(panel).toMatch(/const sending = useRef\(false\);/);
    expect(submit).toMatch(/if \(sending\.current\) return;\s*sending\.current = true;/);
    expect(submit).toMatch(/onSettled: \(\) => \{ sending\.current = false; \}/);
  });
});
