// A page only a member may open, opened signed out. Home is the public front page once anyone may join; everything else
// goes to sign in, carrying the page they were going to.
import { Suspense, lazy } from 'react';
import { Navigate } from 'react-router-dom';
import { PageLoader } from '@/components/ui/Spinner';
import { signInPathFor } from '@/features/auth/return-path';
import { useOpenSignup } from './useOpenSignup';

const PublicHome = lazy(() => import('./PublicHome'));

export default function SignedOut({ pathname, search }: { pathname: string; search: string }) {
  const { on, known } = useOpenSignup();
  if (pathname === '/' && !known) return <PageLoader />;
  if (pathname === '/' && on) return <Suspense fallback={<PageLoader />}><PublicHome /></Suspense>;
  return <Navigate to={signInPathFor(pathname, search)} replace />;
}
