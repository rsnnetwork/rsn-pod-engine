// ─── A pod's chat on the screens (decision 18, 29 Nov 2026) ──────────────────────────────────────────────────────────
//
// Stefan, 29 Nov: a pod gets its own group chat for its members. The pod's page offers its active members "Pod chat",
// which opens the chat in Messages (made on the first open). In Messages it is a group row named after the pod, with
// the pod's first letter for a mark and "Pod chat · {n} people" (a pod chat holds its whole pod: no "of 50"). Its
// members sheet has no Leave, Remove or Add (who is in it follows the pod) and leads to the pod instead; an archived
// pod's chat shows a read-only line in place of the message box; an empty one says "Say hello to the pod". The pure
// parts run here, the inbox row is drawn here, and the wiring is pinned by its source.

import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DmGroupSummary } from '@rsn/shared';
import {
  GROUP_EMPTY, POD_CHAT, POD_CHAT_EMPTY, POD_CHAT_READ_ONLY, chatKindLabel, emptyThreadText, headerCount,
  membersFollowPod, podChatHint, podInitial,
} from '../../../../client/src/features/messages/group-chat-text';
import { iconStandIns, loadClientModule, readClientSource } from './load-client-module';

function group(over: Partial<DmGroupSummary> = {}): DmGroupSummary {
  return {
    id: 'g-pod', name: 'Founders', type: 'pod', podId: 'p-1', sessionId: null, createdBy: 'u-dir',
    createdAt: new Date(Date.UTC(2026, 10, 29)).toISOString(), lastMessageAt: null, memberCount: 4, unreadCount: 0,
    lastMessage: null, myRole: 'member', pinnedAt: null, readOnly: false, ...over,
  };
}

describe('what a pod chat says', () => {
  it('is a "Pod chat", never a group, and speaks to the pod', () => {
    expect(POD_CHAT).toBe('Pod chat');
    expect(chatKindLabel('pod')).toBe('Pod chat');
    expect(podChatHint('Founders')).toBe('Chat with the members of Founders');
    expect(emptyThreadText('pod')).toBe('No messages yet. Say hello to the pod.');
    expect(POD_CHAT_EMPTY).not.toMatch(/group/i);
    expect(emptyThreadText('event')).toBe(GROUP_EMPTY);
    expect(POD_CHAT_READ_ONLY).toBe('This pod is archived, so its chat is read-only.');
  });

  it('counts its whole pod, with no cap; an event chat keeps "of 50"', () => {
    expect(headerCount({ type: 'pod', memberCount: 73 })).toBe('73 people');
    expect(headerCount({ type: 'pod', memberCount: 1 })).toBe('1 person');
    expect(headerCount({ type: 'event', memberCount: 12 })).toBe('12 of 50');
  });

  it('follows the pod for who is in it; other chats do not', () => {
    expect(membersFollowPod({ type: 'pod' })).toBe(true);
    expect(membersFollowPod({ type: 'event' })).toBe(false);
    expect(membersFollowPod({ type: 'custom' })).toBe(false);
  });

  it("marks a pod chat with its pod's first letter, a whole character, upper case", () => {
    expect(podInitial('founders')).toBe('F');
    expect(podInitial('  émigrés ')).toBe('É');
    expect(podInitial('🐑 Sheep')).toBe('🐑');
    expect(podInitial('   ')).toBe('P');
  });
});

describe('the inbox row of a pod chat', () => {
  const row = () => loadClientModule('features/messages/GroupInboxRow.tsx', {
    'react-router-dom': {
      Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => createElement('a', { href: to, ...rest }, children),
    },
    'lucide-react': iconStandIns,
  }).default as (props: { group: DmGroupSummary; active: boolean; myUserId: string }) => JSX.Element;
  const draw = (over: Partial<DmGroupSummary> = {}) => renderToStaticMarkup(createElement(row(), { group: group(over), active: false, myUserId: 'me' }));

  it("opens the chat, names the pod, says Pod chat and how many are in it, and shows the pod's letter", () => {
    const html = draw();
    expect(html).toContain('href="/messages/g/g-pod"');
    expect(html).toContain('Founders');
    expect(html).toContain('Pod chat · 4 people');
    expect(html).toMatch(/data-testid="pod-chat-mark"[^>]*>F</);
  });

  it('an event chat keeps the people icon', () => {
    expect(draw({ type: 'event', name: 'Friday mixer' })).not.toContain('pod-chat-mark');
  });
});

describe('the wiring', () => {
  const page = readClientSource('features/pods/PodDetailPage.tsx');
  const button = readClientSource('features/pods/PodChatButton.tsx');
  const thread = readClientSource('features/messages/GroupThread.tsx');
  const sheet = readClientSource('features/messages/GroupMembersSheet.tsx');
  const hooks = readClientSource('features/messages/useGroups.ts');

  it("the pod's page offers Pod chat to its active members, an archived pod's included", () => {
    expect(page.match(/\{isMember && podId && <PodChatButton podId=\{podId\} podName=\{pod\.name\} \/>\}/g)).toHaveLength(2);
  });

  it('Pod chat opens the chat through the server and goes to its thread in Messages, saying why when it cannot', () => {
    expect(hooks).toMatch(/api\.post\(`\/groups\/for-pod\/\$\{encodeURIComponent\(podId\)\}`\)/);
    expect(button).toMatch(/onSuccess: \(chat\) => navigate\(`\/messages\/g\/\$\{chat\.id\}`\)/);
    expect(button).toMatch(/onError: \(err\) => addToast\(groupErrorSentence\(err, POD_CHAT_OPEN_FAILED\), 'error'\)/);
    expect(button).toMatch(/isLoading=\{open\.isPending\}/);
  });

  it('a read-only chat shows its line in place of the message box', () => {
    expect(thread).toMatch(/\{group\.readOnly\s+\? <ReadOnlyNote \/>\s+: <GroupComposer/);
    expect(thread).toMatch(/emptyThreadText\(group\.type\)/);
    expect(thread).toMatch(/headerCount\(group\)/);
    expect(thread).toMatch(/to=\{`\/pods\/\$\{group\.podId\}`\}/);
  });

  it("the members sheet of a pod chat has no Leave, Remove or Add, and leads to the pod", () => {
    expect(sheet).toMatch(/const isAdmin = group\.myRole === 'admin' && !followsPod;/);
    expect(sheet).toMatch(/const footer = followsPod \?/);
    expect(sheet).toMatch(/followsPod \? POD_CHAT_FOLLOWS_POD : GROUP_LIMIT/);
  });
});
