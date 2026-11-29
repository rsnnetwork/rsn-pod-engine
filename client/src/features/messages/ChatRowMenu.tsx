import { useCallback, useRef, useState } from 'react';
import { MoreHorizontal, Pin, PinOff } from 'lucide-react';
import { MENU_ITEM, useDismiss } from './thread/ThreadSafety';
import { PIN_CHAT, UNPIN_CHAT, rowMenuLabel, type ChatTarget } from './chat-pin';

// ─── The "⋯" on an inbox row (29 Nov 2026, pinned chats) ───
// One button beside each conversation and group row (never inside its link), whose menu holds Pin chat or Unpin chat.
// A 44px target at every width. With a mouse it shows on the row's hover or its own focus; on a touch screen it is
// always there, since a long-press would fight the list's scrolling. The menu opens below the button, or above it when
// the row is near the bottom of the list (the list scrolls inside a clipped panel).

/** The room the menu needs below its button; with less, it opens above instead. */
const MENU_ROOM_PX = 64;

interface Props {
  target: ChatTarget;
  /** The chat's name, for the button's label ("More actions for Ana Lopez"). */
  chatName: string;
  pinned: boolean;
  onTogglePin: (target: ChatTarget, pinned: boolean) => void;
}

export default function ChatRowMenu({ target, chatName, pinned, onTogglePin }: Props) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, box, close);
  const toggle = () => {
    if (!open) {
      const bottom = box.current?.getBoundingClientRect().bottom ?? 0;
      const panel = box.current?.closest('.overflow-y-auto')?.getBoundingClientRect().bottom ?? window.innerHeight;
      setAbove(panel - bottom < MENU_ROOM_PX);
    }
    setOpen((o) => !o);
  };
  return (
    <div ref={box} className="relative shrink-0 pr-1">
      <button
        type="button"
        onClick={toggle}
        aria-label={rowMenuLabel(chatName)}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="chat-row-more"
        className={`flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 transition-opacity hover:bg-gray-100 hover:text-gray-600 focus-visible:opacity-100 ${
          open ? 'opacity-100' : '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100'
        }`}
      >
        <MoreHorizontal className="h-5 w-5" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          data-placement={above ? 'above' : 'below'}
          className={`absolute right-1 z-30 w-48 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-lg ${above ? 'bottom-full mb-1' : 'top-full mt-1'}`}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="chat-row-pin"
            onClick={() => { close(); onTogglePin(target, pinned); }}
            className={MENU_ITEM}
          >
            {pinned
              ? <><PinOff className="h-4 w-4 text-gray-400" aria-hidden="true" /> {UNPIN_CHAT}</>
              : <><Pin className="h-4 w-4 text-gray-400" aria-hidden="true" /> {PIN_CHAT}</>}
          </button>
        </div>
      )}
    </div>
  );
}
