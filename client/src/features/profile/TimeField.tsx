// A time a member types or picks (15 Dec 2026, Shradha: "it must let me type my options too like 18:00 ... rn i can only
// choose from the list"). The box takes any way of writing a time (18:15, 1815, 6pm) and the list under it stays for
// anyone who would rather pick. The caller gets "18:15" once it reads as a time, else the text as typed, so a save can
// say what is wrong with it.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TimeOption } from './open-times-form';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly TimeOption[];
  /** The text as a time, or null when it is not one. */
  parse: (text: string) => string | null;
  /** The time as the box shows it ("midnight" for the day's end). */
  show: (value: string) => string;
}

/** The list's height at most, and the room it wants under the box before it opens above it instead. */
const LIST_MAX_PX = 232;

export default function TimeField({ label, value, onChange, options, parse, show }: Props) {
  const id = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // What is in the box while it is being typed in; null follows the value.
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [active, setActive] = useState(-1);
  const unread = text === null && parse(value) === null;

  const openList = () => {
    if (open) return;
    const box = boxRef.current?.getBoundingClientRect();
    if (box) setAbove(window.innerHeight - box.bottom < LIST_MAX_PX && box.top > LIST_MAX_PX);
    setActive(-1);
    setOpen(true);
  };
  const close = () => { setOpen(false); setActive(-1); };

  // The list opens on the time in the box, and follows the arrow keys. It scrolls itself, never the page.
  const chosen = options.findIndex((o) => o.value === value);
  const inView = active >= 0 ? active : chosen;
  useEffect(() => {
    const list = listRef.current;
    const item = open && inView >= 0 ? (list?.children[inView] as HTMLElement | undefined) : undefined;
    if (!list || !item) return;
    if (active < 0) list.scrollTop = item.offsetTop - list.clientHeight / 2 + item.offsetHeight / 2;
    else if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
  }, [open, active, inView]);

  const pick = (option: TimeOption) => {
    onChange(option.value);
    setText(null);
    close();
  };
  const type = (next: string) => {
    setText(next);
    setActive(-1);
    onChange(parse(next) ?? next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { openList(); return; }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const from = active >= 0 ? active : chosen >= 0 ? chosen : step > 0 ? -1 : options.length;
      setActive(Math.min(options.length - 1, Math.max(0, from + step)));
    } else if (e.key === 'Enter' && open) {
      // With the list open, Enter finishes this box; the next Enter saves.
      e.preventDefault();
      if (active >= 0) pick(options[active]);
      else { setText(null); close(); }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <div ref={boxRef} className="relative min-w-0 flex-1">
      <input
        type="text"
        role="combobox"
        aria-label={label}
        aria-autocomplete="none"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        aria-invalid={unread || undefined}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        value={text ?? show(value)}
        onChange={(e) => { type(e.target.value); openList(); }}
        onFocus={(e) => { e.target.select(); openList(); }}
        onClick={openList}
        onBlur={() => { setText(null); close(); }}
        onKeyDown={onKeyDown}
        className={`min-h-[44px] w-full rounded-xl border bg-gray-50 pl-3 pr-8 text-base tabular-nums text-[#1a1a2e] focus:outline-none focus:ring-2 focus:ring-[#1a1a2e] sm:text-sm ${
          unread ? 'border-red-500' : 'border-gray-200'}`}
      />
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" aria-hidden="true" />
      {open && (
        <ul
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          aria-label={label}
          // Never a Tab stop of its own (Chromium makes any scrolling box one), and a press on it, its scrollbar
          // included, keeps the focus in the box: the box closes the list when it loses it.
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          style={{ maxHeight: LIST_MAX_PX }}
          className={`absolute left-0 z-20 w-full min-w-[8.5rem] overflow-y-auto overscroll-contain rounded-xl border border-gray-200 bg-white py-1 shadow-lg ${
            above ? 'bottom-full mb-1' : 'top-full mt-1'}`}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={o.value === value}
              onClick={() => pick(o)}
              className={`flex min-h-[44px] cursor-pointer items-center justify-between gap-2 px-3 text-sm tabular-nums ${
                o.value === value ? 'font-semibold text-rsn-red' : 'text-[#1a1a2e]'} ${i === active ? 'bg-gray-100' : 'hover:bg-gray-50'}`}
            >
              <span>{show(o.value)}</span>
              {o.note && <span className="whitespace-nowrap text-xs font-normal text-gray-500">{o.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
