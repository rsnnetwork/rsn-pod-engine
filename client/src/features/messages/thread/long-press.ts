// client/src/features/messages/thread/long-press.ts
// A message's actions on a touch screen (29 Nov 2026, Shradha: "emoji placement in inbox needs to be fixed"; Stefan:
// the bubbles wrapped after three or four words). A touch screen shows no buttons beside a bubble: holding a finger on
// it opens the actions instead, as WhatsApp and iMessage do. Pure on purpose (no React, no DOM), so a test can run it:
// server/src/__tests__/client/n29-chat-phone.test.ts.
//
// The rules: a finger (or a pen) held LONG_PRESS_MS without moving more than LONG_PRESS_SLOP_PX opens it. A mouse never
// does (it has the buttons, shown on hover). Moving further is a scroll, and the browser taking the touch over for a
// scroll (pointercancel) ends the press too, so scrolling the list never opens anything. A second finger is a pinch.

/** How long a finger is held on a message before its actions open. */
export const LONG_PRESS_MS = 450;
/** How far a finger may drift while held: further is a scroll, not a press. */
export const LONG_PRESS_SLOP_PX = 10;

export interface PressPoint {
  pointerType: string;
  x: number;
  y: number;
  /** false for a second finger. */
  isPrimary?: boolean;
}

export interface PressTimers {
  set: (run: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
}

export interface LongPress {
  down: (p: PressPoint) => void;
  move: (p: PressPoint) => void;
  /** The finger lifted, or the browser took the touch for a scroll: the press ends without opening anything. */
  end: () => void;
  /** Whether a touch is held right now. */
  holding: () => boolean;
  /** Whether the press that just ended opened the actions (its click is then not a tap); asking clears it. */
  takeFired: () => boolean;
}

const browserTimers: PressTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export function createLongPress(onFire: () => void, timers: PressTimers = browserTimers): LongPress {
  let timer: unknown = null;
  let start: { x: number; y: number } | null = null;
  let fired = false;

  const stop = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    start = null;
  };

  return {
    down(p) {
      stop();
      fired = false;
      if (p.pointerType === 'mouse' || p.isPrimary === false) return;
      start = { x: p.x, y: p.y };
      timer = timers.set(() => {
        timer = null;
        start = null;
        fired = true;
        onFire();
      }, LONG_PRESS_MS);
    },
    move(p) {
      if (!start) return;
      if (Math.hypot(p.x - start.x, p.y - start.y) > LONG_PRESS_SLOP_PX) stop();
    },
    end: stop,
    holding: () => start !== null,
    takeFired() {
      const was = fired;
      fired = false;
      return was;
    },
  };
}
