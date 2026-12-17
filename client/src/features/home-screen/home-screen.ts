// ─── REASON on the home screen (agreed with Claus, 17 Dec 2026) ────────────────────────────────────────────────────
// When the pop-up that helps a member put REASON on their phone's home screen opens, and what it remembers.
//
//   android   the browser says itself that REASON can be added (beforeinstallprompt) and adds it in one tap. It never
//             says so when REASON is already there, so without that offer the pop-up stays shut; Settings shows the steps.
//   iphone    (iPad too) no browser can add it or tell whether it is there, so the pop-up shows the three steps.
//   null      a computer, REASON opened from the home screen already, or another app's own browser, which cannot add it.
//
// What was answered is kept on the device, not on the account: it is about this phone. "Not now" is asked once more
// after ASK_AGAIN_DAYS and then never again; Done, or adding it, is never asked again.

import { appleMobile, blockedBrowser } from '@/features/calendar/calendar-words';

export type Phone = 'android' | 'iphone';

export function phoneOf(userAgent: string, standalone: boolean, maxTouchPoints = 0): Phone | null {
  if (standalone || blockedBrowser(userAgent, standalone, maxTouchPoints)) return null;
  if (appleMobile(userAgent, maxTouchPoints)) return 'iphone';
  return /Android/.test(userAgent) ? 'android' : null;
}

export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
}

export const thisPhone = (): Phone | null => phoneOf(navigator.userAgent, isStandalone(), navigator.maxTouchPoints);

// ── What was answered ──

export const ASK_AGAIN_DAYS = 14;
const ANSWER_KEY = 'rsn:home-screen';
interface Answer { notNow: number; at: number; done: boolean }
const NEVER_ASKED: Answer = { notNow: 0, at: 0, done: false };

export function readAnswer(stored: string | null): Answer {
  try {
    const a = JSON.parse(stored ?? '') as Partial<Answer> | null;
    return { notNow: Number(a?.notNow) || 0, at: Number(a?.at) || 0, done: a?.done === true };
  } catch {
    return NEVER_ASKED;
  }
}

export function mayAsk(a: Answer, now: number): boolean {
  if (a.done || a.notNow >= 2) return false;
  return a.notNow === 0 || now - a.at >= ASK_AGAIN_DAYS * 86_400_000;
}

// A browser that keeps nothing (storage blocked) is not asked: it would be asked on every visit.
export function mayAskHere(): boolean {
  try {
    return mayAsk(readAnswer(localStorage.getItem(ANSWER_KEY)), Date.now());
  } catch {
    return false;
  }
}

export function rememberAnswer(answer: 'not-now' | 'done'): void {
  try {
    const before = readAnswer(localStorage.getItem(ANSWER_KEY));
    localStorage.setItem(ANSWER_KEY, JSON.stringify({
      notNow: before.notNow + (answer === 'not-now' ? 1 : 0), at: Date.now(), done: before.done || answer === 'done',
    }));
  } catch { /* storage blocked: mayAskHere never opens the pop-up there, so there is nothing to remember */ }
}

// ── Android's own offer ──

interface InstallOffer extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallOffer | null = null;
const listeners = new Set<() => void>();
const setOffer = (next: InstallOffer | null) => { offer = next; listeners.forEach((l) => l()); };

/** Called once, before the app draws (main.tsx): the browser makes its offer early and only once. */
export function listenForInstallOffer(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    if (phoneOf(navigator.userAgent, isStandalone(), navigator.maxTouchPoints) !== 'android') return;
    e.preventDefault(); // REASON asks in its own words, instead of the browser's bar.
    setOffer(e as InstallOffer);
  });
  window.addEventListener('appinstalled', () => { rememberAnswer('done'); setOffer(null); });
}

export const subscribeToOffer = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const hasOffer = () => offer !== null;

/** Opens the browser's own question. An offer works once, so it is used up either way. */
export async function acceptOffer(): Promise<boolean> {
  const using = offer;
  if (!using) return false;
  setOffer(null);
  await using.prompt();
  return (await using.userChoice).outcome === 'accepted';
}
