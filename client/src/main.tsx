import { REASON_DRAFT_MAX_LEN } from '@rsn/shared';
import { receiveHandedReason } from './features/public/handed-reason';
import { receiveEmailMark, reportEmailClick } from './features/stats/email-click';
import { noteCameFrom } from './features/stats/came-from';
import { initSentry } from './lib/sentry';
receiveHandedReason(REASON_DRAFT_MAX_LEN, window.location, window.history); // Before Sentry, so the words are never in an address it reports
const emailMark = receiveEmailMark(window.location, window.history);
noteCameFrom(window.location, document.referrer, emailMark !== null, window.history, window.localStorage);
initSentry(); // Must be first — before React renders

import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { listenForInstallOffer } from './features/home-screen/home-screen';
import api from './lib/api';
import './index.css';

listenForInstallOffer();
void reportEmailClick(emailMark, (url, body) => api.post(url, body));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <App />
        </BrowserRouter>
      </ErrorBoundary>
    </QueryClientProvider>
  </React.StrictMode>,
);
