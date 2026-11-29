import { Users } from 'lucide-react';
import type { DmGroupSummary } from '@rsn/shared';
import { podInitial } from './group-chat-text';

// ─── A group chat's round mark, in the inbox row and the thread's header ───
// A pod's chat (decision 18, 29 Nov 2026) shows its pod's first letter, so two pods tell apart at a glance; every other
// chat shows the people icon, as before. Pods have no picture of their own to show.

export default function GroupChatMark({ group }: { group: Pick<DmGroupSummary, 'type' | 'name'> }) {
  if (group.type === 'pod') {
    return (
      <span
        data-testid="pod-chat-mark"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rsn-red/10 text-sm font-bold text-rsn-red"
        aria-hidden="true"
      >
        {podInitial(group.name)}
      </span>
    );
  }
  return (
    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-600" aria-hidden="true">
      <Users className="h-5 w-5" />
    </span>
  );
}
