import { Pin } from 'lucide-react';
import { PINNED } from './chat-pin';

/** The small pin beside a pinned chat's time in the inbox (29 Nov 2026), read out as "Pinned". */
export function PinnedMark() {
  return (
    <span role="img" aria-label={PINNED} title={PINNED} data-testid="chat-pinned" className="inline-flex text-gray-400">
      <Pin className="h-3 w-3 rotate-45" aria-hidden="true" />
    </span>
  );
}
