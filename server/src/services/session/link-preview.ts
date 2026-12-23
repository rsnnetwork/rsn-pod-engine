// The card a chat app draws for a shared event link (WhatsApp, LinkedIn, Slack …). Those apps read the page's head and
// run no script, so the app's own page always read "REASON". vercel.json sends their readers, and only them, to
// GET /api/call-links/:code/preview, which answers this page.
import { formatEventTime, type CallLanding } from '@rsn/shared';

const escapeHtml = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

type PreviewedEvent = Pick<CallLanding, 'title' | 'description' | 'scheduledAt' | 'timezone' | 'durationMinutes' | 'lifecycle' | 'imageUrl'>;

/** Chat apps cut a long card themselves, some in the middle of a word. */
const ABOUT_MAX = 200;

function about(description: string | null): string {
  const text = (description ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= ABOUT_MAX) return text;
  return `${text.slice(0, ABOUT_MAX).replace(/\s+\S*$/, '')}…`;
}

function describe(event: PreviewedEvent): string {
  if (event.lifecycle === 'cancelled') return 'This event was cancelled.';
  if (event.lifecycle === 'completed') return 'This event has ended.';
  if (!event.scheduledAt) return 'Open the link to see the event and join.';
  return `${formatEventTime(event.scheduledAt, event.timezone, 'long')}. ${about(event.description) || `${event.durationMinutes} minutes online. Open the link to join.`}`;
}

/** `event` null: the link leads nowhere, and the card says no more than the page would. `url` is the shared address. */
export function linkPreviewHtml(event: PreviewedEvent | null, url: string, siteUrl: string): string {
  const title = escapeHtml(event?.title ?? 'RSN events');
  const description = escapeHtml(event ? describe(event) : 'Open the link to see the events.');
  const image = escapeHtml(event?.imageUrl ?? `${siteUrl}/og-image.png`);
  const address = escapeHtml(url);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<meta name="robots" content="noindex" />
<meta name="description" content="${description}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="RSN" />
<meta property="og:url" content="${address}" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${description}" />
<meta property="og:image" content="${image}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${title}" />
<meta name="twitter:description" content="${description}" />
<meta name="twitter:image" content="${image}" />
</head>
<body><h1>${title}</h1><p>${description}</p><p><a href="${address}">Open the event</a></p></body>
</html>
`;
}
