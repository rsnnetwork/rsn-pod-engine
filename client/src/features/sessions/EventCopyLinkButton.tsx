// "Copy link" among the event's actions (Shradha, 23 Dec 2026): the one link to share, without scrolling to the Event
// link card. She pressed "Copy", which duplicated the event; that button now says Duplicate and asks first.
import { useState } from 'react';
import { Check, Link2 } from 'lucide-react';
import { copyText } from '@/lib/copy-text';
import { useToastStore } from '@/stores/toastStore';
import { CALL_LINK_COPY } from './CallLinkCard';
import { eventLinkAddress, useCallLink } from './call-link';
import { notForThisViewer } from './organiser-errors';

export default function EventCopyLinkButton({ sessionId }: { sessionId: string }) {
  const addToast = useToastStore((s) => s.addToast);
  const link = useCallLink(sessionId, true);
  const [copied, setCopied] = useState(false);
  if (link.isError && notForThisViewer(link.error)) return null;

  const copy = async () => {
    const found = link.data ?? (await link.refetch()).data;
    if (!found) {
      addToast(CALL_LINK_COPY.error, 'error');
      return;
    }
    if (!(await copyText(eventLinkAddress(found, window.location.origin)))) {
      addToast('The link could not be copied. Copy it from Event link, further down this page.', 'error');
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      type="button"
      data-testid="event-copy-link"
      onClick={() => void copy()}
      disabled={link.isLoading}
      className="min-h-[44px] px-4 rounded-xl border border-gray-300 bg-white hover:bg-gray-50 flex items-center gap-2 text-sm font-semibold text-[#1a1a2e] transition-colors disabled:opacity-60"
    >
      {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Link2 className="h-4 w-4" aria-hidden="true" />}
      <span aria-live="polite">{copied ? CALL_LINK_COPY.copied : CALL_LINK_COPY.copy}</span>
    </button>
  );
}
