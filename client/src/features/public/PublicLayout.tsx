// The frame of the four public pages (Stefan's preview, RSN_Preview_v2.html): RSN's sheep, How it works, Events, About,
// Sign in and Sign up, and a small footer. Both sign-in buttons open the same sheet over whichever page is open, so an
// answer half written on the front page is still there when it closes.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import AccessDialog, { type AccessMode } from './AccessDialog';

const PAGES = [
  { to: '/how-it-works', label: 'How it works' },
  { to: '/events', label: 'Events' },
  { to: '/about', label: 'About' },
] as const;

const SIDES = 'pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] md:px-[4vw]';
const CTA = 'inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-md bg-rsn-red px-3 text-[15px] font-semibold text-white hover:bg-rsn-red-hover md:px-5';
const RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#101010]';

interface Props {
  /** The browser tab's title. */
  title: string;
  /** The front page (Shradha, 28 Dec 2026): only the logo at the top. Sign in and the other pages are in the footer. */
  logoOnly?: boolean;
  children: (open: (mode: AccessMode) => void) => ReactNode;
}

export default function PublicLayout({ title, logoOnly = false, children }: Props) {
  const signedIn = useAuthStore((s) => !!s.user);
  const { pathname } = useLocation();
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<AccessMode | null>(null);
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    document.title = `RSN | ${title}`;
    return () => { document.title = 'REASON'; };
  }, [title]);
  useEffect(() => { setMenu(false); window.scrollTo(0, 0); }, [pathname]);

  // The phone menu closes on Escape and on a press anywhere else.
  useEffect(() => {
    if (!menu) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    const onPress = (e: PointerEvent) => { if (!header.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
    };
  }, [menu]);

  const open = (next: AccessMode) => { setMenu(false); setMode(next); };

  return (
    <div className='flex min-h-[100svh] flex-col bg-white font-["Helvetica_Neue",Helvetica,Arial,sans-serif] text-[#101010] antialiased'>
      <header ref={header} className="relative z-10 border-b border-[#ecebe9] bg-white pt-[env(safe-area-inset-top)]">
        <div className={cn('mx-auto flex h-[70px] max-w-[1490px] items-center gap-2 md:h-[84px]', SIDES)}>
          <Link to="/" aria-label="RSN home" className={cn('flex min-h-[44px] items-center gap-1.5 text-[21px] font-medium md:gap-3 md:text-[27px]', RING)}>
            <span className="relative grid h-[34px] w-[40px] place-items-center md:h-[38px] md:w-[48px]" aria-hidden="true">
              <span className="absolute left-0 top-0 h-3 w-3 border-l-2 border-t-2 border-current" />
              <span className="absolute bottom-0 right-0 h-3 w-3 border-b-2 border-r-2 border-current" />
              {/* The file is 1920 wide: its size is on the tag too, so it never shows full size before the styles arrive. */}
              <img src="/rsn-sheep.png" alt="" width={30} height={24} className="h-6 w-[30px] object-contain" />
            </span>
            RSN
          </Link>

          {!logoOnly && <><nav
            id="public-nav"
            aria-label="Main"
            className={cn(
              'absolute inset-x-0 top-full border-b border-[#ecebe9] bg-white px-5 py-2 md:static md:mx-auto md:flex md:gap-[clamp(26px,3.2vw,54px)] md:border-0 md:p-0',
              menu ? 'grid' : 'hidden',
            )}
          >
            {PAGES.map((p) => (
              <NavLink
                key={p.to}
                to={p.to}
                className={({ isActive }) => cn('flex min-h-[48px] items-center text-[16px] hover:text-rsn-red md:min-h-[44px] md:text-[15px]', RING,
                  isActive && 'underline decoration-rsn-red decoration-2 underline-offset-8')}
              >
                {p.label}
              </NavLink>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-1 md:ml-0 md:gap-5">
            {signedIn ? (
              <Link to="/" className={cn(CTA, RING)}>Open REASON</Link>
            ) : (
              <>
                <button type="button" onClick={() => open('in')} className={cn('min-h-[44px] whitespace-nowrap px-2 text-[15px] font-semibold hover:text-rsn-red', RING)}>Sign in</button>
                <button type="button" onClick={() => open('up')} className={cn(CTA, RING)}>Sign up</button>
              </>
            )}
            <button
              type="button"
              aria-label="Menu"
              aria-expanded={menu}
              aria-controls="public-nav"
              onClick={() => setMenu((m) => !m)}
              className={cn('grid h-11 w-11 place-items-center md:hidden', RING)}
            >
              {menu ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
            </button>
          </div></>}
        </div>
      </header>

      <main className="flex flex-1 flex-col">{children(open)}</main>

      <footer className="border-t border-[#ecebe9] pb-[env(safe-area-inset-bottom)] text-[14px] text-[#555]">
        <div className={cn('mx-auto flex max-w-[1490px] flex-col-reverse items-center gap-1 py-3 md:flex-row md:justify-between', SIDES)}>
          <p>© {new Date().getFullYear()} RSN</p>
          <p className="flex flex-wrap items-center justify-center gap-x-6">
            {logoOnly && !signedIn && <button type="button" onClick={() => open('in')} className={cn('min-h-[44px] font-semibold text-[#101010] hover:text-rsn-red', RING)}>Sign in</button>}
            {PAGES.map((p) => <Link key={p.to} to={p.to} className={cn('inline-flex min-h-[44px] items-center hover:text-rsn-red', RING)}>{p.label}</Link>)}
          </p>
        </div>
      </footer>

      {!signedIn && mode && <AccessDialog mode={mode} onMode={setMode} onClose={() => setMode(null)} />}
    </div>
  );
}
