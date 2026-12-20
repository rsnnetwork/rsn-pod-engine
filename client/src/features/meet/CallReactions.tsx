// client/src/features/meet/CallReactions.tsx
// Emoji reactions in the 1:1 meeting room: the React button, its picker, and the reaction shown on the tile of whoever
// sent it. The rule and the sending are in call-reactions.ts. Everything here sits inside the meeting's <LiveKitRoom>.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useConnectionState, useRoomContext } from '@livekit/components-react';
import { ConnectionState } from 'livekit-client';
import { Smile } from 'lucide-react';
import { REACTIONS, type Reaction } from '@/lib/reactions';
import { useToastStore } from '@/stores/toastStore';
import { REACTION_SHOW_MS, sendReaction, watchReactions } from './call-reactions';

/** A reaction on show. `key` is new for each one, so the same emoji sent twice plays twice. */
interface Shown { key: number; name: string; reaction: Reaction }

interface CallReactionsValue {
  /** By participant identity. */
  shown: Record<string, Shown>;
  react: (reaction: Reaction) => void;
}

const CallReactionsContext = createContext<CallReactionsValue>({ shown: {}, react: () => undefined });

export function CallReactionsProvider({ children }: { children: ReactNode }) {
  const room = useRoomContext();
  const addToast = useToastStore((s) => s.addToast);
  const [shown, setShown] = useState<Record<string, Shown>>({});
  const nextKey = useRef(0);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const show = useCallback((identity: string, name: string, reaction: Reaction) => {
    const key = ++nextKey.current;
    setShown((all) => ({ ...all, [identity]: { key, name, reaction } }));
    // A newer reaction replaces the one on show and gets its own full time.
    clearTimeout(timers.current.get(identity));
    timers.current.set(identity, setTimeout(() => {
      timers.current.delete(identity);
      setShown(({ [identity]: _over, ...rest }) => rest);
    }, REACTION_SHOW_MS));
  }, []);

  useEffect(() => watchReactions(room, show), [room, show]);
  useEffect(() => {
    const waiting = timers.current;
    return () => {
      waiting.forEach((t) => clearTimeout(t));
      waiting.clear();
    };
  }, []);

  const react = useCallback((reaction: Reaction) => {
    show(room.localParticipant.identity, 'You', reaction);
    sendReaction(room, reaction.type).catch(() => addToast('Your reaction was not sent. Try again in a moment.', 'error'));
  }, [room, show, addToast]);

  const value = useMemo(() => ({ shown, react }), [shown, react]);
  return (
    <CallReactionsContext.Provider value={value}>
      {children}
      <div className="sr-only" role="status" aria-live="polite">
        {Object.values(shown).map((s) => <p key={s.key}>{`${s.name || 'The other person'}: ${s.reaction.label}`}</p>)}
      </div>
    </CallReactionsContext.Provider>
  );
}

/** The reaction on a person's camera tile. The tile's wrapper is the positioned parent. */
export function TileReaction({ identity, small }: { identity: string | undefined; small?: boolean }) {
  const { shown } = useContext(CallReactionsContext);
  const s = identity ? shown[identity] : undefined;
  if (!s) return null;
  return (
    <span
      key={s.key}
      aria-hidden="true"
      data-testid="call-reaction"
      className={`pointer-events-none absolute left-2 top-2 z-10 flex animate-fade-in-up items-center justify-center rounded-full bg-black/60 leading-none [animation-duration:250ms] motion-reduce:animate-none ${small ? 'h-10 w-10 text-xl' : 'h-16 w-16 text-4xl'}`}
    >
      {s.reaction.emoji}
    </span>
  );
}

export function ReactButton({ className }: { className: string }) {
  const { react } = useContext(CallReactionsContext);
  const connected = useConnectionState() === ConnectionState.Connected;
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPress = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPress);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPress);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={!connected}
        aria-expanded={open}
        aria-label="Send a reaction"
        title="Send a reaction"
        data-testid="call-react"
        className={`${className} ${open ? 'bg-white/20 text-white' : ''}`}
      >
        <Smile className="h-5 w-5" aria-hidden="true" />
        <span className="hidden md:inline">React</span>
      </button>
      {open && (
        <div
          role="group"
          aria-label="Reactions"
          data-testid="call-react-picker"
          className="absolute -right-12 top-full z-30 mt-2 grid w-max grid-cols-5 gap-0.5 rounded-2xl border border-white/15 bg-[#14141f] p-1.5 shadow-xl sm:right-0"
        >
          {REACTIONS.map((r) => (
            <button
              key={r.type}
              type="button"
              onClick={() => { react(r); setOpen(false); }}
              aria-label={r.label}
              title={r.label}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-2xl leading-none hover:bg-white/10 active:scale-90"
            >
              {r.emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
