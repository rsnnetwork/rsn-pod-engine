// Shradha's review of 28 Dec 2026: what a refused Register on the monthly events card leads to, who closed an account in
// words, and the front page with only the logo at the top.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerFailure } from '../../../../client/src/features/sessions/register-from-list';
import { receiveHandedReason, takeHandedReason } from '../../../../client/src/features/public/handed-reason';
import { readKeptReason } from '../../../../client/src/features/public/kept-reason';
import { statusChangeLine } from '../../../../client/src/features/admin/users/user-status';
import { loadClientModule, readClientSource } from './load-client-module';

const refused = (status: number, code?: string, message?: string) => ({ response: { status, data: { error: { code, message } } } });

describe('Register on the monthly events card', () => {
  it('already registered elsewhere reads as going, not as a failure', () => {
    expect(registerFailure(refused(409, 'SESSION_ALREADY_REGISTERED', 'x'))).toEqual({ next: 'going' });
  });
  it.each([[409, 'SESSION_FULL'], [403, 'FORBIDDEN'], [400, 'EVENT_ANSWERS_REQUIRED']])('%s %s opens the event page with the server’s sentence', (status, code) => {
    expect(registerFailure(refused(status, code, 'Said by the server.'))).toEqual({ next: 'page', message: 'Said by the server.' });
  });
  it('a lost connection, a server fault or too many presses stays here, in plain words', () => {
    const fallback = 'We could not register you just now. Please try again.';
    expect(registerFailure(new Error('Network Error'))).toEqual({ next: 'stay', message: fallback });
    expect(registerFailure(refused(500, 'X', 'stack trace'))).toEqual({ next: 'stay', message: fallback });
    expect(registerFailure(refused(429, 'RATE', 'Slow down.'))).toEqual({ next: 'stay', message: 'Slow down.' });
  });
});

describe('who changed an account', () => {
  const at = '2026-12-22T09:19:36.913Z';
  it('says the member closed it, or which admin did', () => {
    expect(statusChangeLine('deactivated', { at, bySelf: true, byName: 'David', reason: null })).toBe('Closed by the member on 22 Dec 2026');
    expect(statusChangeLine('deactivated', { at, bySelf: false, byName: 'Stefan', reason: null })).toBe('Removed by Stefan on 22 Dec 2026');
    expect(statusChangeLine('banned', { at, bySelf: false, byName: null, reason: null })).toBe('Banned by an admin on 22 Dec 2026');
  });
  it('says nothing for an active account, or when nothing is on record', () => {
    expect(statusChangeLine('active', { at, bySelf: false, byName: 'Stefan', reason: null })).toBeNull();
    expect(statusChangeLine('deactivated', null)).toBeNull();
    expect(statusChangeLine('deactivated', undefined)).toBeNull();
  });
});

describe('words handed over by rsn.network', () => {
  const store = new Map<string, string>();
  const past = { state: { key: 'a' }, replaceState: jest.fn() };
  const arrive = (hash: string) => receiveHandedReason(20, { hash, pathname: '/', search: '?utm=x' }, past);
  beforeEach(() => {
    store.clear(); past.replaceState.mockClear(); takeHandedReason();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
    };
  });
  it('are kept, leave the address at once and are acted on once', () => {
    arrive(`#meet=${encodeURIComponent('C++ & Rust, 50%')}`);
    expect(readKeptReason()).toBe('C++ & Rust, 50%');
    expect(past.replaceState).toHaveBeenCalledWith(past.state, '', '/?utm=x');
    expect(takeHandedReason()).toBe(true);
    expect(takeHandedReason()).toBe(false);
  });
  it('are cut to the longest the server takes, never through an emoji', () => {
    arrive(`#meet=${encodeURIComponent('🐑'.repeat(30))}`);
    expect(readKeptReason()).toBe('🐑'.repeat(20));
  });
  it.each(['#meet=', '#meet=%20', '#meet=%E0%A4%A'])('%s keeps nothing, opens nothing and still leaves the address', (hash) => {
    arrive(hash);
    expect(readKeptReason()).toBe('');
    expect(takeHandedReason()).toBe(false);
    expect(past.replaceState).toHaveBeenCalled();
  });
  it('any other address is left alone', () => {
    arrive('#upcoming-events');
    expect(past.replaceState).not.toHaveBeenCalled();
  });
});

describe('the public frame', () => {
  const link = ({ to, children, className: _c, ...rest }: { to: string; children?: ReactNode; className?: unknown }) => createElement('a', { href: to, ...rest }, children);
  const Layout = loadClientModule('features/public/PublicLayout.tsx', {
    'react-router-dom': { Link: link, NavLink: link, useLocation: () => ({ pathname: '/' }) },
    '@/stores/authStore': { useAuthStore: (pick: (s: unknown) => unknown) => pick({ user: null }) },
    './AccessDialog': { __esModule: true, default: () => null },
  }).default as (props: Record<string, unknown>) => JSX.Element;
  const header = (logoOnly: boolean) => {
    const html = renderToStaticMarkup(createElement(Layout, { title: 'x', logoOnly, children: () => null }));
    return { header: html.slice(html.indexOf('<header'), html.indexOf('</header>')), footer: html.slice(html.indexOf('<footer')) };
  };
  it('the front page has only the logo at the top, and Sign in and the pages at the bottom', () => {
    const home = header(true);
    expect(home.header).toContain('RSN home');
    expect(home.header).not.toMatch(/How it works|Events|About|Sign|Menu/);
    for (const word of ['Sign in', 'How it works', 'Events', 'About']) expect(home.footer).toContain(word);
  });
  it('the other pages keep their menu and buttons', () => {
    const page = header(false);
    for (const word of ['How it works', 'Events', 'About', 'Sign in', 'Sign up']) expect(page.header).toContain(word);
    expect(page.footer).not.toContain('Sign in');
  });
  it('only the front page asks for it', () => {
    expect(readClientSource('features/public/PublicHome.tsx')).toContain('logoOnly');
    for (const p of ['PublicEventsPage', 'HowItWorksPage', 'AboutPage']) expect(readClientSource(`features/public/${p}.tsx`)).not.toContain('logoOnly');
  });
});
