// How it works, Events and About, open to anyone once open sign-up is on. Off, or unreadable: Home, as for any address
// the app does not know signed out.
import { Suspense, lazy } from 'react';
import { Navigate } from 'react-router-dom';
import { PageLoader } from '@/components/ui/Spinner';
import { useOpenSignup } from './useOpenSignup';

const PAGES = {
  how: lazy(() => import('./HowItWorksPage')),
  events: lazy(() => import('./PublicEventsPage')),
  about: lazy(() => import('./AboutPage')),
} as const;

export default function PublicPage({ page }: { page: keyof typeof PAGES }) {
  const { on, known } = useOpenSignup();
  if (!known) return <PageLoader />;
  if (!on) return <Navigate to="/" replace />;
  const Page = PAGES[page];
  return <Suspense fallback={<PageLoader />}><Page /></Suspense>;
}
