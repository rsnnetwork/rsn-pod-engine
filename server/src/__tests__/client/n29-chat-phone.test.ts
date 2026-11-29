// ─── The phone conversation uses its space, and a message's actions behave the same everywhere (29 Nov 2026) ───────
//
// Stefan (27 Nov, a phone screenshot): "It's a lot of white space on mobile for chatting." The top bar's search row, a
// bordered card with a four-line header, 96px kept for a 69px bar and the message box's own safe area left about 40% of
// the screen for messages, and bubbles wrapped after three or four words because the reaction, reply and "⋯" buttons sat
// beside every bubble inside the same 75%. Shradha: "Emoji placement in inbox needs to be fixed": the emoji button
// followed one visibility rule and Reply and "⋯" another, so on a touch tablet the emoji was invisible while the others
// showed.
//
// Now: on a phone with a conversation open the search row goes, the thread runs edge to edge under a one-line header,
// the space kept at the foot is the bar's own, and a bubble may reach 85%. A screen that can hover shows emoji, Reply and
// "⋯" together beside the bubble on hover or keyboard focus; a touch screen shows none, and a long press opens a bottom
// sheet with the reactions, Reply, Copy text and (on someone else's message) Report message. Groups the same.
// The long press's rules run here; the sheet is drawn with its imports stood in; the wiring is read from source. How it
// looks and behaves in real browsers was checked locally in Chromium and WebKit at 360 to 1280px.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LONG_PRESS_MS, LONG_PRESS_SLOP_PX, createLongPress, type PressTimers,
} from '../../../../client/src/features/messages/thread/long-press';
import { DM_REACTIONS, emojiForType } from '../../../../client/src/features/messages/thread/dm-reactions';
import { iconStandIns, loadClientModule, readClientSource } from './load-client-module';

const html = (el: unknown) => renderToStaticMarkup(el as never);
// nav.ts imports a .tsx type, which this project's jest cannot compile directly: it is run through the client loader.
const { onChatThread } = loadClientModule('features/reason/shell/nav.ts', {}) as { onChatThread: (p: string) => boolean };

/** Timers the test moves by hand. */
function handTimers() {
  let now = 0;
  const due: Array<{ at: number; run: () => void; id: number }> = [];
  let next = 1;
  const timers: PressTimers = {
    set: (run, ms) => { const id = next++; due.push({ at: now + ms, run, id }); return id; },
    clear: (id) => { const i = due.findIndex((d) => d.id === id); if (i !== -1) due.splice(i, 1); },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const d of due.filter((x) => x.at <= now)) { due.splice(due.indexOf(d), 1); d.run(); }
  };
  return { timers, advance };
}

const touch = (x = 100, y = 100) => ({ pointerType: 'touch', x, y, isPrimary: true });

describe('the long press (touch screens)', () => {
  it('a finger held about 450ms opens the actions, once, and the click that follows is not a tap', () => {
    expect(LONG_PRESS_MS).toBe(450);
    const { timers, advance } = handTimers();
    let opened = 0;
    const lp = createLongPress(() => { opened += 1; }, timers);
    lp.down(touch());
    expect(lp.holding()).toBe(true);
    advance(LONG_PRESS_MS - 1);
    expect(opened).toBe(0);
    advance(1);
    expect(opened).toBe(1);
    expect(lp.holding()).toBe(false);
    lp.end();
    expect(lp.takeFired()).toBe(true);
    expect(lp.takeFired()).toBe(false);
    advance(2000);
    expect(opened).toBe(1);
  });

  it('a quick tap opens nothing, and its click stays a tap', () => {
    const { timers, advance } = handTimers();
    let opened = 0;
    const lp = createLongPress(() => { opened += 1; }, timers);
    lp.down(touch());
    advance(120);
    lp.end();
    advance(1000);
    expect(opened).toBe(0);
    expect(lp.takeFired()).toBe(false);
  });

  it('scrolling never opens it: a finger that moves past the slop, or the browser taking the touch, ends the press', () => {
    const { timers, advance } = handTimers();
    let opened = 0;
    const lp = createLongPress(() => { opened += 1; }, timers);
    lp.down(touch(100, 100));
    lp.move(touch(100, 100 - (LONG_PRESS_SLOP_PX + 1)));
    advance(1000);
    expect(opened).toBe(0);
    lp.down(touch(100, 100));
    lp.end(); // pointercancel: the list scrolled
    advance(1000);
    expect(opened).toBe(0);
  });

  it('a small drift while held still opens it', () => {
    const { timers, advance } = handTimers();
    let opened = 0;
    const lp = createLongPress(() => { opened += 1; }, timers);
    lp.down(touch(100, 100));
    lp.move(touch(106, 106));
    advance(LONG_PRESS_MS);
    expect(opened).toBe(1);
  });

  it('a mouse never opens it (it has the buttons, on hover), and a second finger cancels the first', () => {
    const { timers, advance } = handTimers();
    let opened = 0;
    const lp = createLongPress(() => { opened += 1; }, timers);
    lp.down({ pointerType: 'mouse', x: 1, y: 1 });
    advance(1000);
    expect(opened).toBe(0);
    lp.down({ pointerType: 'pen', x: 1, y: 1 });
    advance(LONG_PRESS_MS);
    expect(opened).toBe(1);
    lp.down(touch());
    lp.down({ ...touch(), isPrimary: false });
    advance(1000);
    expect(opened).toBe(1);
  });
});

describe('the reactions are one list, for the picker and the sheet', () => {
  it('six reactions, each with a glyph and a name', () => {
    expect(DM_REACTIONS.map((r) => r.type)).toEqual(['heart', 'clap', 'thumbs_up', 'laugh', 'fire', 'wow']);
    expect(emojiForType('fire')).toBe('🔥');
    expect(emojiForType('unknown')).toBe('unknown');
    const page = readClientSource('features/messages/MessagesPage.tsx');
    expect(page).toMatch(/import \{ DM_REACTIONS, emojiForType \} from '\.\/thread\/dm-reactions';/);
    expect(page).not.toMatch(/const DM_REACTIONS/);
  });
});

describe('the action sheet (touch)', () => {
  const sheetStand = {
    __esModule: true,
    default: ({ open, title, children }: { open: boolean; title: string; children: unknown }) =>
      (open ? createElement('div', { role: 'dialog', 'aria-label': title }, children as never) : null),
  };
  const load = () => loadClientModule('features/messages/thread/MessageActions.tsx', {
    'lucide-react': iconStandIns,
    '@/features/reason/ui/Sheet': sheetStand,
  });
  const noop = () => undefined;

  it("someone else's message: six reactions of 44px or more (mine marked), Reply, Copy text and Report message", () => {
    const { MessageActionSheet } = load() as { MessageActionSheet: (p: object) => unknown };
    const out = html(createElement(MessageActionSheet as never, {
      open: true, onClose: noop, title: "Bo's message", excerpt: 'Shall we meet?',
      reactions: { mine: ['fire'], onPick: noop }, onReply: noop, onCopy: noop, onReport: noop,
    }));
    expect(out).toContain('aria-label="Bo&#x27;s message"');
    expect(out.match(/data-testid="sheet-reaction"/g)).toHaveLength(6);
    expect(out).toMatch(/aria-pressed="true"[^>]*aria-label="Fire"|aria-label="Fire"[^>]*aria-pressed="true"/);
    for (const word of ['Reply', 'Copy text', 'Report message']) expect(out).toContain(`${word}</button>`);
    expect(out).toMatch(/min-h-\[48px\]/);
    expect(out).toMatch(/min-h-\[44px\]/);
  });

  it('my own message: no Report; a read-only thread: no reactions and no Reply', () => {
    const { MessageActionSheet } = load() as { MessageActionSheet: (p: object) => unknown };
    const own = html(createElement(MessageActionSheet as never, {
      open: true, onClose: noop, title: 'Your message', excerpt: 'Hi', reactions: { mine: [], onPick: noop }, onReply: noop, onCopy: noop,
    }));
    expect(own).not.toContain('Report message');
    const readOnly = html(createElement(MessageActionSheet as never, {
      open: true, onClose: noop, title: "Bo's message", excerpt: 'Hi', onCopy: noop, onReport: noop,
    }));
    expect(readOnly).not.toContain('sheet-reaction');
    expect(readOnly).not.toContain('Reply</button>');
    expect(readOnly).toContain('Report message</button>');
  });

  it('the sheet is the shared Sheet: portalled to <body>, closed by its backdrop or Escape, clear of the safe area', () => {
    const src = readClientSource('features/messages/thread/MessageActions.tsx');
    expect(src).toMatch(/import Sheet from '@\/features\/reason\/ui\/Sheet';/);
    const sheet = readClientSource('features/reason/ui/Sheet.tsx');
    expect(sheet).toMatch(/createPortal\([\s\S]*document\.body,\s*\)/);
    expect(sheet).toMatch(/if \(e\.key === 'Escape'\) \{ closeRef\.current\(\); return; \}/);
    expect(sheet).toMatch(/env\(safe-area-inset-bottom\)/);
    // The finger that opened it lifts over the sheet: that release chooses nothing (a keyboard's click still counts).
    expect(src).toMatch(/if \(!pressedInside\.current && e\.detail !== 0\)/);
  });
});

describe('one rule for the actions beside a bubble', () => {
  const actions = readClientSource('features/messages/thread/MessageActions.tsx');

  it('a screen that can hover shows them together, on hover or keyboard focus; a touch screen never draws them', () => {
    expect(actions).toMatch(/group-hover\/bubble:opacity-100/);
    expect(actions).toMatch(/focus-within:opacity-100/);
    expect(actions).toMatch(/\[@media\(hover:none\)\]:hidden/);
    // Beside the bubble, not inside its width, and touching it so the pointer can travel onto them.
    expect(actions).toMatch(/mine \? 'right-full pr-1/);
    expect(actions).toMatch(/: 'left-full pl-1/);
  });

  it.each([
    ['the one-to-one thread', 'features/messages/MessagesPage.tsx'],
    ['the group thread', 'features/messages/GroupThread.tsx'],
  ])('%s: the bar, the long press, and no per-button visibility rule of its own', (_what, file) => {
    const src = readClientSource(file);
    expect(src).toMatch(/<MessageActionBar /);
    expect(src).toMatch(/useMessageLongPress\(/);
    expect(src).toMatch(/<MessageActionSheet/);
    expect(src).not.toMatch(/opacity-50 sm:opacity-0/);
    expect(src).not.toMatch(/<ReplyButton /);
    // The width rule and the touch press target are the shared ones.
    expect(src).toMatch(/flex min-w-0 flex-col[^\n]*BUBBLE_COLUMN/);
    expect(src).toMatch(/data-press-id=\{m\.id\}/);
    expect(src).toMatch(/PRESS_TARGET/);
    // A long word or address wraps inside the bubble instead of pushing the thread sideways.
    expect(src).toMatch(/\[overflow-wrap:anywhere\]/);
  });

  it('85% on a phone, 60% from 721px, and room for the bar beside it where there is a mouse; no text selection fighting a press', () => {
    expect(actions).toContain("export const BUBBLE_COLUMN = 'max-w-[85%] min-[721px]:max-w-[60%] [@media(hover:hover)]:max-w-[min(60%,calc(100%-9.5rem))]';");
    expect(actions).toContain("export const PRESS_TARGET = '[@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]';");
  });

  it('a message I wrote has no Report; a read-only thread offers no reaction and no Reply', () => {
    const page = readClientSource('features/messages/MessagesPage.tsx');
    expect(page).toMatch(/onReport=\{fromMe \? undefined : /);
    expect(page).toMatch(/onReply=\{readOnly \? undefined : /);
    expect(page).toMatch(/reactions=\{readOnly \? undefined : /);
    const group = readClientSource('features/messages/GroupThread.tsx');
    expect(group).toMatch(/onReport=\{mine \? undefined : /);
  });

  it('reaction pills sit in the flow under the bubble and wrap, so they never cover the next message', () => {
    const page = readClientSource('features/messages/MessagesPage.tsx');
    expect(page).not.toMatch(/absolute -bottom-3/);
    expect(page).toMatch(/data-testid="reaction-pills" className=\{`mt-1 flex max-w-full flex-wrap gap-1/);
  });

  // Shradha (29 Nov, 21:33, a screenshot of a heart on the corner of "Everyone!"): the pills were pulled 8px up onto the
  // bubble and covered its edge. They now start below it, and each keeps a 44px tap area without taking that much room.
  it('reaction pills never overlap the bubble, and each has a 44px tap area', () => {
    const page = readClientSource('features/messages/MessagesPage.tsx');
    const pills = page.slice(page.indexOf('data-testid="reaction-pills"'), page.indexOf('data-testid="reaction-pills"') + 1500);
    expect(pills).not.toMatch(/-mt-\d/);
    expect(pills).toMatch(/before:-inset-y-3/);
    expect(pills).toMatch(/before:-inset-x-1/);
  });

  it('the picker opens below the message when the message is at the top of the list, so it is never cut off', () => {
    const actionsSrc = readClientSource('features/messages/thread/MessageActions.tsx');
    expect(actionsSrc).toMatch(/below \? 'top-full mt-1' : 'bottom-full mb-1'/);
  });
});

describe('the phone frame with a conversation open (below 721px)', () => {
  const shell = readClientSource('features/reason/shell/ReasonShell.tsx');
  const topbar = readClientSource('features/reason/shell/ShellTopbar.tsx');
  const nav = readClientSource('features/reason/shell/MobileNav.tsx');

  it('a conversation, a new message or a group chat is a chat thread; the inbox is not', () => {
    for (const p of ['/messages/c1', '/messages/new/u1', '/messages/g/g1']) expect(onChatThread(p)).toBe(true);
    for (const p of ['/messages', '/messages/', '/', '/meet/c1', '/people/u1']) expect(onChatThread(p)).toBe(false);
  });

  it('the top bar drops its search row there, keeping the logo, the bell and the account', () => {
    expect(topbar).toMatch(/const chat = onChatThread\(pathname\);/);
    expect(topbar).toMatch(/chat \? 'grid-rows-\[44px\]' : 'grid-rows-\[44px_44px\]'/);
    expect(topbar).toMatch(/chat && 'max-\[720px\]:hidden'/);
  });

  it('<main> keeps exactly the bar and the safe area at its foot there, and drops its side and top padding', () => {
    expect(shell).toMatch(/data-chat-thread=\{chatThread \|\| undefined\}/);
    const bar = nav.match(/const TAB = '[^']*\bmin-h-\[(\d+)px\]/)?.[1];
    expect(bar).toBe('56');
    // 56px tab + 6px top padding + 6px bottom padding + 1px border = the bar's 69px.
    expect(shell).toContain('max-[720px]:data-[chat-thread]:pb-[calc(69px+env(safe-area-inset-bottom))]');
    expect(shell).toContain('max-[720px]:data-[chat-thread]:pt-0');
    expect(shell).toContain('max-[720px]:data-[chat-thread]:pl-[env(safe-area-inset-left)]');
    expect(shell).toContain('max-[720px]:data-[chat-thread]:pr-[env(safe-area-inset-right)]');
  });

  it('the thread runs edge to edge under a one-line header with no bio, and the name still opens the profile', () => {
    const page = readClientSource('features/messages/MessagesPage.tsx');
    expect(page).toMatch(/flex-1 bg-white rounded-xl border border-gray-200 overflow-hidden max-\[720px\]:rounded-none max-\[720px\]:border-0 \$\{threadShown \? 'flex' : 'hidden lg:flex'\}/);
    expect(page).toMatch(/<p className="mt-0\.5 line-clamp-2 text-xs text-gray-400 max-\[720px\]:hidden">\{headerContext\.otherBio\}<\/p>/);
    expect(page).toMatch(/max-\[720px\]:hidden">View profile ›<\/span>/);
  });

  it('the message box keeps the safe area only where no bar sits under it (from 721px)', () => {
    for (const file of ['features/messages/DmComposer.tsx', 'features/messages/GroupThread.tsx']) {
      const src = readClientSource(file);
      expect(src).toContain('pb-2 min-[721px]:pb-[max(env(safe-area-inset-bottom),0.5rem)]');
      expect(src).not.toContain("paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 0.5rem)'");
    }
  });
});
