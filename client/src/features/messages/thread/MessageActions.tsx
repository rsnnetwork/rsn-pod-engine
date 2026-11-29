// client/src/features/messages/thread/MessageActions.tsx
// What can be done with one message, by one rule in the one-to-one and the group thread (29 Nov 2026). Shradha: "Emoji
// placement in inbox needs to be fixed"; Stefan: the bubbles wrapped after three or four words on a phone.
//   - A screen that can hover (a mouse): MessageActionBar, emoji, Reply and "⋯" together beside the bubble, outside its
//     width, shown on hover or on keyboard focus. The reaction picker opens above the message, or below it when the
//     message is at the top of the list.
//   - A touch screen: nothing beside the bubble, so it has the width. A long press (thread/long-press.ts) opens
//     MessageActionSheet, a bottom sheet with the reactions, Reply, Copy text and, on someone else's message, Report
//     message. It is the shared Sheet: portalled to <body>, closed by its backdrop or Escape, clear of the safe area.
import { useCallback, useEffect, useMemo, useRef, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Copy, CornerUpLeft, ShieldAlert, SmilePlus } from 'lucide-react';
import Sheet from '@/features/reason/ui/Sheet';
import { REPORT_MESSAGE } from '@/components/safety/safety-words';
import { cn } from '@/lib/utils';
import { DM_REACTIONS } from './dm-reactions';
import { createLongPress } from './long-press';

/** A button in the bar: round, white, one size for all three. */
export const ACTION_BUTTON = 'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-500 shadow-sm transition-colors hover:text-gray-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400';

/**
 * A message's bubble on a touch screen belongs to the press: no text selection and no system callout fighting the long
 * press (Copy text in the sheet stands in for selecting).
 */
export const PRESS_TARGET = '[@media(hover:none)]:select-none [@media(hover:none)]:[-webkit-touch-callout:none]';

/**
 * How wide a message may be: 85% of the thread on a phone, 60% from 721px, and where there is a mouse never so wide
 * that the bar beside it (about 104px with the avatar's 40px on their side) would push the thread sideways.
 */
export const BUBBLE_COLUMN = 'max-w-[85%] min-[721px]:max-w-[60%] [@media(hover:hover)]:max-w-[min(60%,calc(100%-9.5rem))]';

/** The bar beside a bubble (hover screens only): on its right for their message, its left for mine. */
export function MessageActionBar({ mine, active = false, children }: { mine: boolean; active?: boolean; children: ReactNode }) {
  return (
    <div
      data-testid="message-actions"
      className={cn(
        'absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 transition-opacity [@media(hover:none)]:hidden',
        // Padding, not a margin, so the bar touches the bubble and the pointer can travel onto it without losing it.
        mine ? 'right-full pr-1 flex-row-reverse' : 'left-full pl-1',
        active
          ? 'opacity-100'
          : 'pointer-events-none opacity-0 group-hover/bubble:pointer-events-auto group-hover/bubble:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100',
      )}
    >
      {children}
    </div>
  );
}

export function ReactButton({ open, onToggle }: { open: boolean; onToggle: (below: boolean) => void }) {
  return (
    <button
      type="button"
      data-reaction-toggle
      onClick={(e) => onToggle(pickerBelow(e.currentTarget))}
      aria-label="Add reaction"
      aria-expanded={open}
      title="Add reaction"
      className={ACTION_BUTTON}
    >
      <SmilePlus className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

export function ReplyActionButton({ onReply }: { onReply: () => void }) {
  return (
    <button type="button" onClick={onReply} aria-label="Reply" title="Reply" data-testid="reply-button" className={ACTION_BUTTON}>
      <CornerUpLeft className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** The room the picker needs above its message; with less (the topmost message in view) it opens below instead. */
const PICKER_ROOM_PX = 52;

/** Whether the picker for the message holding `el` should open below it: the list clips anything above its top. */
export function pickerBelow(el: Element): boolean {
  const row = el.closest('[data-press-id]') ?? el;
  const list = row.closest('.overflow-y-auto');
  return row.getBoundingClientRect().top - (list?.getBoundingClientRect().top ?? 0) < PICKER_ROOM_PX;
}

/** The six reactions over (or under) a message. Escape or a press elsewhere closes it; its own button toggles it. */
export function ReactionPicker({ mine, below, chosen, onPick, onClose }: {
  mine: boolean;
  below: boolean;
  /** The types I have already given this message: picking one again takes it back. */
  chosen: readonly string[];
  onPick: (type: string, alreadyMine: boolean) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const onPointer = (e: globalThis.PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (t && (box.current?.contains(t) || t.closest('[data-reaction-toggle]'))) return;
      closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeRef.current(); };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Reaction picker"
      className={cn(
        'absolute z-20 flex items-center gap-1 rounded-full border border-gray-200 bg-white px-1.5 py-1 shadow-lg',
        mine ? 'right-0' : 'left-0',
        below ? 'top-full mt-1' : 'bottom-full mb-1',
      )}
    >
      {DM_REACTIONS.map(({ type, emoji, label }) => {
        const already = chosen.includes(type);
        return (
          <button
            key={type}
            type="button"
            onClick={() => onPick(type, already)}
            title={label}
            aria-label={label}
            aria-pressed={already}
            className={cn('rounded-full p-1 text-base transition-transform hover:scale-125 active:scale-110', already && 'bg-rsn-red/10')}
          >
            {emoji}
          </button>
        );
      })}
    </div>
  );
}

/** How soon after a held press's finger lifts its click arrives; a click later than this is a new tap. */
const CLICK_AFTER_PRESS_MS = 600;

/**
 * The long press for a whole thread: one set of handlers on the list, so each message needs no hook of its own. A
 * message takes part by carrying `data-press-id`; holding it opens `onOpen(id)`. The click a held press ends with is
 * not a tap (an image would open), and a touch's context menu (Android) is held back while a bubble is pressed.
 */
export function useMessageLongPress(onOpen: (id: string) => void) {
  const openRef = useRef(onOpen);
  useEffect(() => { openRef.current = onOpen; }, [onOpen]);
  const pressed = useRef<string | null>(null);
  const lastPointer = useRef('');
  const press = useMemo(() => createLongPress(() => { if (pressed.current) openRef.current(pressed.current); }), []);
  useEffect(() => () => press.end(), [press]);

  // Until when a click is the tail of a held press rather than a tap: set as a held press's finger lifts.
  const swallowUntil = useRef(0);

  const point = (e: PointerEvent) => ({ pointerType: e.pointerType, x: e.clientX, y: e.clientY, isPrimary: e.isPrimary });
  const onPointerDown = useCallback((e: PointerEvent) => {
    lastPointer.current = e.pointerType;
    swallowUntil.current = 0;
    const target = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-press-id]') : null;
    pressed.current = target?.dataset.pressId ?? null;
    if (!pressed.current) { press.end(); return; }
    press.down(point(e));
  }, [press]);
  const onPointerMove = useCallback((e: PointerEvent) => press.move(point(e)), [press]);
  const end = useCallback(() => {
    press.end();
    if (press.takeFired()) swallowUntil.current = Date.now() + CLICK_AFTER_PRESS_MS;
  }, [press]);
  const onContextMenu = useCallback((e: MouseEvent) => {
    if (lastPointer.current === 'mouse') return;
    if (e.target instanceof Element && e.target.closest('[data-press-id]')) e.preventDefault();
  }, []);
  const onClickCapture = useCallback((e: MouseEvent) => {
    // A keyboard's click (detail 0) is always meant.
    if (e.detail === 0 || Date.now() > swallowUntil.current) return;
    swallowUntil.current = 0;
    e.preventDefault();
    e.stopPropagation();
  }, []);
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end, onContextMenu, onClickCapture };
}

const SHEET_ITEM = 'flex min-h-[44px] w-full items-center gap-3 rounded-xl px-2 py-3 text-left text-[15px] font-medium text-gray-800 hover:bg-gray-50';

export interface SheetReactions {
  /** The types I have already given this message. */
  mine: readonly string[];
  onPick: (type: string, alreadyMine: boolean) => void;
}

/** The touch sheet. Each action that is not offered (a read-only thread, my own message) is simply not drawn. */
export function MessageActionSheet({ open, onClose, title, excerpt, reactions, onReply, onCopy, onReport }: {
  open: boolean;
  onClose: () => void;
  /** "Your message", or "Bo's message". */
  title: string;
  /** What the message says, on one or two lines, so it is clear which message this is. */
  excerpt: string;
  reactions?: SheetReactions;
  onReply?: () => void;
  onCopy?: () => void;
  onReport?: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <SheetActions excerpt={excerpt} onClose={onClose} reactions={reactions} onReply={onReply} onCopy={onCopy} onReport={onReport} />
    </Sheet>
  );
}

function SheetActions({ excerpt, onClose, reactions, onReply, onCopy, onReport }: {
  excerpt: string;
  onClose: () => void;
  reactions?: SheetReactions;
  onReply?: () => void;
  onCopy?: () => void;
  onReport?: () => void;
}) {
  // The finger that opened the sheet lifts over it: that release is not a choice. Only a press that began inside the
  // sheet chooses (or a keyboard's Enter, whose click has no press: detail 0).
  const pressedInside = useRef(false);
  const choose = (run: () => void) => () => { onClose(); run(); };
  return (
    <div
      className="pb-1"
      onPointerDownCapture={() => { pressedInside.current = true; }}
      onClickCapture={(e) => {
        if (!pressedInside.current && e.detail !== 0) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      {excerpt && <p className="mb-3 mt-1 line-clamp-2 text-sm text-gray-500 [overflow-wrap:anywhere]">{excerpt}</p>}
      {reactions && (
        <div role="group" aria-label="React" className="mb-2 grid grid-cols-6 gap-1">
          {DM_REACTIONS.map(({ type, emoji, label }) => {
            const already = reactions.mine.includes(type);
            return (
              <button
                key={type}
                type="button"
                data-testid="sheet-reaction"
                aria-label={label}
                aria-pressed={already}
                onClick={choose(() => reactions.onPick(type, already))}
                className={cn('flex min-h-[48px] items-center justify-center rounded-xl text-2xl transition-colors hover:bg-gray-100', already && 'bg-rsn-red/10')}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex flex-col">
        {onReply && (
          <button type="button" onClick={choose(onReply)} className={SHEET_ITEM}>
            <CornerUpLeft className="h-5 w-5 text-gray-500" aria-hidden="true" /> Reply
          </button>
        )}
        {onCopy && (
          <button type="button" onClick={choose(onCopy)} className={SHEET_ITEM}>
            <Copy className="h-5 w-5 text-gray-500" aria-hidden="true" /> Copy text
          </button>
        )}
        {onReport && (
          <button type="button" onClick={choose(onReport)} className={cn(SHEET_ITEM, 'text-red-600 hover:bg-red-50')}>
            <ShieldAlert className="h-5 w-5" aria-hidden="true" /> {REPORT_MESSAGE}
          </button>
        )}
      </div>
    </div>
  );
}

/** A sheet's title: "Your message", or the writer's first name's. */
export function messageSheetTitle(mine: boolean, writerName: string | null | undefined): string {
  if (mine) return 'Your message';
  const first = writerName?.trim().split(/\s+/)[0];
  return first ? `${first}'s message` : 'Their message';
}

/** Copy text: the words to the clipboard, and a word back either way. */
export function copyMessageText(text: string, say: (message: string, kind: 'success' | 'error') => void): void {
  const copying = navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
  copying.then(() => say('Message copied.', 'success'), () => say('That message could not be copied.', 'error'));
}
