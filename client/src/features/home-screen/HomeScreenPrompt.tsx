// The sheet, wherever it is opened from, and the pop-up that opens it by itself. The pop-up is on For You only: never over a conversation, a meeting or a form. Not during onboarding, and not
// on the visit that shows the tour, which is enough for one visit.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { onboardingDue } from '@/components/layout/onboarding-gate';
import { useTourState } from '@/features/onboarding/useTourState';
import HomeScreenSheet from './HomeScreenSheet';
import {
  closeHomeScreenSheet, hasOffer, isSheetOpen, mayAskHere, openHomeScreenSheet, subscribeToOffer, subscribeToSheet, thisPhone,
} from './home-screen';

export default function HomeScreenPrompt() {
  const { pathname } = useLocation();
  const user = useAuthStore((s) => s.user);
  const tour = useTourState();
  const offered = useSyncExternalStore(subscribeToOffer, hasOffer);
  const [phone] = useState(thisPhone);
  const open = useSyncExternalStore(subscribeToSheet, isSheetOpen);
  const sawTour = useRef(false);
  if (tour.pending) sawTour.current = true;

  const ready = pathname === '/' && tour.known && !sawTour.current && onboardingDue(user) === null
    && (phone === 'iphone' || (phone === 'android' && offered));
  useEffect(() => {
    if (ready && mayAskHere()) openHomeScreenSheet();
  }, [ready]);

  // Left open when the shell goes (Back, to a page outside it), it would greet the member on their return.
  useEffect(() => closeHomeScreenSheet, []);

  return phone ? <HomeScreenSheet phone={phone} open={open} onClose={closeHomeScreenSheet} /> : null;
}
