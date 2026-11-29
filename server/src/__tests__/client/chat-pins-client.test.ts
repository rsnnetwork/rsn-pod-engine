// ─── Pinned chats in Messages: the client (29 Nov 2026) ──────────────────────────────────────────────────────────────
//
// Shradha: "Pin the chat option." A member pins up to 3 chats (conversations and group chats together) to the top of
// Messages. The inbox lists pinned chats first, the most recently pinned first, then the rest as before; a pinned row
// carries a small pin with a label; each row has a "⋯" menu with Pin chat / Unpin chat, and so do the thread headers'
// menus. Pinning moves the row at once (an optimistic change of the two inbox lists) and the lists are then read again
// from the server, the source of truth; a 4th pin is said in the server's words. The pure parts are run here, the group
// row is drawn here, and the wiring is pinned by its source.

import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DmGroupSummary } from '@rsn/shared';
import { CHAT_PINS_FULL_MESSAGE, CHAT_PINS_MAX } from '@rsn/shared';
import { mergeInbox } from '../../../../client/src/features/messages/group-chat-text';
import {
  PIN_CHAT, PINNED, UNPIN_CHAT, pinFailedSentence, pinPath, pinnedCount, rowMenuLabel, withConversationPin, withGroupPin,
} from '../../../../client/src/features/messages/chat-pin';
import { iconStandIns, loadClientModule, readClientSource } from './load-client-module';

const ME = 'me-1';
const at = (min: number) => new Date(Date.UTC(2026, 10, 29, 10, min)).toISOString();

function group(over: Partial<DmGroupSummary> & { id: string }): DmGroupSummary {
  return {
    name: 'Founders night', type: 'event', podId: null, sessionId: 's-1', createdBy: ME, createdAt: at(0),
    lastMessageAt: null, memberCount: 3, unreadCount: 0, lastMessage: null, myRole: 'member', pinnedAt: null, readOnly: false, ...over,
  };
}
const dm = (conversationId: string, lastMessageAt: string | null, pinnedAt: string | null = null) => ({ conversationId, lastMessageAt, pinnedAt });

describe('the inbox lists pinned chats first, the most recently pinned first, then the rest as before', () => {
  it('pinned conversations and groups lead, by when they were pinned; the rest keep the latest activity first', () => {
    const rows = mergeInbox(
      [dm('c-new', at(50)), dm('c-pinned-old-chat', at(1), at(20)), dm('c-mid', at(30))],
      [group({ id: 'g-pinned-later', lastMessageAt: at(2), pinnedAt: at(25) }), group({ id: 'g-busy', lastMessageAt: at(40) })],
    );
    expect(rows.map((r) => r.key)).toEqual(['g:g-pinned-later', 'c:c-pinned-old-chat', 'c:c-new', 'g:g-busy', 'c:c-mid']);
  });

  it('a pinned chat that gets a new message stays where its pin puts it', () => {
    const before = mergeInbox([dm('c-a', at(1), at(10)), dm('c-b', at(2), at(20)), dm('c-c', at(30))], []);
    expect(before.map((r) => r.key)).toEqual(['c:c-b', 'c:c-a', 'c:c-c']);
    const after = mergeInbox([dm('c-a', at(99), at(10)), dm('c-b', at(2), at(20)), dm('c-c', at(30))], []);
    expect(after.map((r) => r.key)).toEqual(['c:c-b', 'c:c-a', 'c:c-c']);
  });

  it('with nothing pinned the order is exactly the one before pins (a conversation from an older server reads unpinned)', () => {
    const rows = mergeInbox([{ conversationId: 'c-1', lastMessageAt: at(4) }, dm('c-2', at(9))], [group({ id: 'g-1', lastMessageAt: at(5) })]);
    expect(rows.map((r) => r.key)).toEqual(['c:c-2', 'g:g-1', 'c:c-1']);
  });
});

describe('the pure parts', () => {
  it('counts the pins of both lists, and knows the cap', () => {
    expect(CHAT_PINS_MAX).toBe(3);
    expect(pinnedCount([dm('a', null, at(1)), dm('b', null)], [group({ id: 'g', pinnedAt: at(2) })])).toBe(2);
    expect(pinnedCount(undefined, undefined)).toBe(0);
  });

  it('changes one chat\'s pin in a list and leaves the list it was given as it was', () => {
    const list = [dm('a', at(1)), dm('b', at(2))];
    const next = withConversationPin(list, 'b', at(9));
    expect(next).toEqual([dm('a', at(1)), dm('b', at(2), at(9))]);
    expect(list[1].pinnedAt).toBeNull();
    expect(withConversationPin(undefined, 'b', at(9))).toBeUndefined();
    const groups = [group({ id: 'g-1', pinnedAt: at(3) })];
    expect(withGroupPin(groups, 'g-1', null)[0].pinnedAt).toBeNull();
    expect(groups[0].pinnedAt).toBe(at(3));
  });

  it('names the routes, the menu and its items', () => {
    expect(pinPath({ kind: 'dm', id: 'c-1' })).toBe('/dm/conversations/c-1/pin');
    expect(pinPath({ kind: 'group', id: 'g-1' })).toBe('/groups/g-1/pin');
    expect([PIN_CHAT, UNPIN_CHAT, PINNED]).toEqual(['Pin chat', 'Unpin chat', 'Pinned']);
    expect(rowMenuLabel('Ana Lopez')).toBe('More actions for Ana Lopez');
  });

  it('a 4th pin is said in the server\'s words; a failure with no answer says the connection; else a plain sentence', () => {
    const refused = { response: { status: 409, data: { error: { code: 'CHAT_PINS_FULL', message: CHAT_PINS_FULL_MESSAGE } } } };
    expect(pinFailedSentence(refused, true)).toBe('You can pin up to 3 chats. Unpin one first.');
    expect(pinFailedSentence({ response: { status: 500, data: {} } }, true)).toBe('The chat could not be pinned. Try again.');
    expect(pinFailedSentence({ response: { status: 500, data: {} } }, false)).toBe('The chat could not be unpinned. Try again.');
    expect(pinFailedSentence({ request: {}, message: 'Network Error' }, true)).not.toMatch(/Network Error|Axios/);
  });
});

describe('a group row shows its pin and carries its menu', () => {
  const row = () => loadClientModule('features/messages/GroupInboxRow.tsx', {
    'react-router-dom': {
      Link: ({ to, children, ...rest }: { to: string; children?: ReactNode }) => createElement('a', { href: to, ...rest }, children),
    },
    'lucide-react': iconStandIns,
  }).default as (props: { group: DmGroupSummary; active: boolean; myUserId: string; actions?: ReactNode }) => JSX.Element;
  const draw = (over: Partial<DmGroupSummary>, actions?: ReactNode) =>
    renderToStaticMarkup(createElement(row(), { group: group({ id: 'g-7', ...over }), active: false, myUserId: ME, actions }));

  it('a pinned group says so with a labelled pin; an unpinned one has none', () => {
    expect(draw({ pinnedAt: at(1) })).toMatch(/data-testid="chat-pinned"[^>]*aria-label="Pinned"|aria-label="Pinned"[^>]*data-testid="chat-pinned"/);
    expect(draw({ pinnedAt: null })).not.toContain('data-testid="chat-pinned"');
  });

  it('draws the menu it is given beside the link, never inside it', () => {
    const html = draw({}, createElement('button', { 'data-testid': 'the-menu' }, 'more'));
    expect(html).toContain('data-testid="the-menu"');
    const link = html.slice(html.indexOf('<a '), html.indexOf('</a>'));
    expect(link).not.toContain('the-menu');
  });
});

describe('the wiring', () => {
  const page = readClientSource('features/messages/MessagesPage.tsx');
  const hook = readClientSource('features/messages/useChatPin.ts');
  const groupThread = readClientSource('features/messages/GroupThread.tsx');

  it('the optimistic change is always paired with reading both lists again, and undone on a failure', () => {
    expect(hook).toMatch(/onMutate/);
    expect(hook).toMatch(/setQueryData/);
    expect(hook).toMatch(/onError[\s\S]*setQueryData/);
    expect(hook).toMatch(/onSettled[\s\S]*invalidateQueries\(\{ queryKey: DM_INBOX_KEY \}\)[\s\S]*invalidateQueries\(\{ queryKey: groupKeys\.list \}\)/);
  });

  it('each conversation row and each group row has the menu, and the thread headers\' menus offer Pin / Unpin', () => {
    expect(page).toMatch(/<ChatRowMenu[\s\S]*target=\{\{ kind: 'dm', id: c\.conversationId \}\}/);
    expect(page).toMatch(/<GroupInboxRow[\s\S]*actions=\{<ChatRowMenu[\s\S]*kind: 'group'/);
    expect(page).toMatch(/<ThreadMoreMenu[\s\S]*data-testid="thread-pin"[\s\S]*<\/ThreadMoreMenu>/);
    expect(groupThread).toMatch(/<ThreadMoreMenu[\s\S]*data-testid="thread-pin"/);
  });

  it('the inbox still merges the two lists in one place', () => {
    expect(page).toMatch(/mergeInbox\(inboxData, groups\.data \?\? \[\]\)/);
  });
});
