// ─── REASON on the home screen (17 Dec 2026): who is asked, how often, and what is wired ─────────────────────────────
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { iconStandIns, loadClientModule, readClientSource } from './load-client-module';

type Answer = { notNow: number; at: number; done: boolean; gone?: boolean };
const M = loadClientModule('features/home-screen/home-screen.ts', {}) as {
  phoneOf: (ua: string, standalone: boolean, touch?: number) => string | null;
  readAnswer: (s: string | null) => Answer; mayAsk: (a: Answer, now: number) => boolean; ASK_AGAIN_DAYS: number;
};
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const DAY = 86_400_000;

describe('which phone', () => {
  it('iPhone, iPad (which calls itself a Mac) and Android; never a computer', () => {
    expect(M.phoneOf(IPHONE, false, 5)).toBe('iphone');
    expect(M.phoneOf(MAC, false, 5)).toBe('iphone');
    expect(M.phoneOf(ANDROID, false, 5)).toBe('android');
    expect(M.phoneOf(MAC, false, 0)).toBeNull();
    expect(M.phoneOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36', false, 10)).toBeNull();
  });

  it('never when REASON is already opened from the home screen, or in another app\'s browser, which cannot add it', () => {
    expect(M.phoneOf(IPHONE, true, 5)).toBeNull();
    expect(M.phoneOf(ANDROID, true, 5)).toBeNull();
    expect(M.phoneOf(`${IPHONE} LinkedInApp`, false, 5)).toBeNull();
    expect(M.phoneOf(ANDROID.replace('Pixel 8)', 'Pixel 8; wv)'), false, 5)).toBeNull();
  });
});

describe('how often', () => {
  const now = 1_800_000_000_000;
  it('a first time; after Not now once more two weeks later; after a second Not now, or Done, never', () => {
    expect(M.mayAsk(M.readAnswer(null), now)).toBe(true);
    expect(M.mayAsk({ notNow: 1, at: now - (M.ASK_AGAIN_DAYS - 1) * DAY, done: false }, now)).toBe(false);
    expect(M.mayAsk({ notNow: 1, at: now - M.ASK_AGAIN_DAYS * DAY, done: false }, now)).toBe(true);
    expect(M.mayAsk({ notNow: 2, at: 0, done: false }, now)).toBe(false);
    expect(M.mayAsk({ notNow: 0, at: 0, done: true }, now)).toBe(false);
  });

  it('a damaged note reads as never asked, not as an error', () => {
    for (const s of ['', 'null', '{', '5', '{"notNow":"x"}']) expect(M.readAnswer(s)).toEqual({ notNow: 0, at: 0, done: false, gone: false });
  });
});

describe('the steps in the notifications (Shradha, 17 Dec 2026: "I pressed done and lost it just like that")', () => {
  const load = (stored: string | null, guest = false, phone = IPHONE) => {
    const kept: Record<string, string> = stored ? { 'rsn:home-screen': stored } : {};
    const g = globalThis as Record<string, unknown>;
    const before = { navigator: Object.getOwnPropertyDescriptor(g, 'navigator'), localStorage: Object.getOwnPropertyDescriptor(g, 'localStorage'), window: Object.getOwnPropertyDescriptor(g, 'window') };
    const set = (k: string, value: unknown) => Object.defineProperty(g, k, { value, configurable: true, writable: true });
    set('navigator', { userAgent: phone, maxTouchPoints: 5 });
    set('window', {});
    set('localStorage', { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; } });
    try {
      const Notice = loadClientModule('features/home-screen/HomeScreenNotice.tsx', {
        'lucide-react': iconStandIns,
        '@/stores/authStore': { useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: {} }) },
        '@/features/call/guest-routes': { isEventGuest: () => guest },
      }).default as () => JSX.Element;
      return renderToStaticMarkup(createElement(Notice));
    } finally {
      for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
    }
  };

  it('stay after Done, after Not now twice, and before any answer, until removed', () => {
    for (const s of [null, '{"notNow":0,"at":1,"done":true}', '{"notNow":2,"at":1,"done":false}']) expect(load(s)).toContain('Add REASON to your home screen');
    expect(load('{"notNow":0,"at":1,"done":true,"gone":true}')).toBe('');
  });

  it('only for members, only on a phone', () => {
    expect(load(null, true)).toBe('');
    expect(load(null, false, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Safari/537.36')).toBe('');
  });

  it('are in the bell and on the notifications page, and the sheet\'s button no longer reads as OK', () => {
    expect(readClientSource('components/ui/NotificationBell.tsx')).toContain('<HomeScreenNotice onOpen={close} />');
    expect(readClientSource('features/notifications/NotificationsPage.tsx')).toContain('<HomeScreenNotice />');
    const sheet = readClientSource('features/home-screen/HomeScreenSheet.tsx');
    expect(sheet).toContain("I've added it");
    expect(sheet).not.toContain('>Done<');
  });
});

describe('the wiring', () => {
  it('the browser\'s offer is listened for before the app draws, as it comes once and early', () => {
    const main = readClientSource('main.tsx');
    expect(main.indexOf('listenForInstallOffer();')).toBeGreaterThan(-1);
    expect(main.indexOf('listenForInstallOffer();')).toBeLessThan(main.indexOf('createRoot'));
  });

  it('it opens on For You only, never with the tour or before the server has said whether the tour is due', () => {
    const src = readClientSource('features/home-screen/HomeScreenPrompt.tsx');
    expect(src).toContain("pathname === '/' && tour.known && !sawTour.current && onboardingDue(user) === null");
    expect(readClientSource('features/reason/shell/ReasonShell.tsx')).toContain('<HomeScreenPrompt />');
    expect(readClientSource('features/settings/SettingsPage.tsx')).toContain('<HomeScreenCard />');
  });
});
