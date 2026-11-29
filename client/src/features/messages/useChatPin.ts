// client/src/features/messages/useChatPin.ts
// Pin a chat to the top of Messages, or unpin it (29 Nov 2026, Shradha: "Pin the chat option").
//
// The row moves at once: the two inbox lists (conversations and group chats) are changed in the cache before the
// request goes, then both are read again from the server whatever the answer, so the server stays the source of truth
// (CLAUDE.md allows an optimistic change only paired with that). A refusal puts the lists back as they were and says why
// in the server's words; a 4th pin is caught here first from what is shown, and the server holds the same line. Every
// other tab and device of the member follows through user:<id>:dms, which the pin routes send to the member alone.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CHAT_PINS_MAX, type DmGroupSummary } from '@rsn/shared';
import api from '@/lib/api';
import { useToastStore } from '@/stores/toastStore';
import { groupKeys } from './useGroups';
import {
  CHAT_PINS_FULL_MESSAGE, PINNED_TOAST, UNPINNED_TOAST, pinFailedSentence, pinPath, pinnedCount, withConversationPin, withGroupPin,
  type ChatTarget,
} from './chat-pin';

/** The conversations list's cache key: the same one every reader of GET /dm/conversations uses. */
export const DM_INBOX_KEY = ['dm-conversations'] as const;

type PinnableConversation = { conversationId: string; pinnedAt?: string | null };

interface PinRequest { target: ChatTarget; pin: boolean }
interface Before { conversations: PinnableConversation[] | undefined; groups: DmGroupSummary[] | undefined }

export function useChatPin() {
  const qc = useQueryClient();
  const addToast = useToastStore((s) => s.addToast);

  const mutation = useMutation({
    mutationFn: ({ target, pin }: PinRequest) => (pin ? api.put(pinPath(target)) : api.delete(pinPath(target))),
    onMutate: async ({ target, pin }): Promise<Before> => {
      await Promise.all([qc.cancelQueries({ queryKey: DM_INBOX_KEY }), qc.cancelQueries({ queryKey: groupKeys.list })]);
      const before: Before = {
        conversations: qc.getQueryData<PinnableConversation[]>(DM_INBOX_KEY),
        groups: qc.getQueryData<DmGroupSummary[]>(groupKeys.list),
      };
      const pinnedAt = pin ? new Date().toISOString() : null;
      if (target.kind === 'dm') {
        qc.setQueryData<PinnableConversation[]>(DM_INBOX_KEY, (list) => withConversationPin(list, target.id, pinnedAt));
      } else {
        qc.setQueryData<DmGroupSummary[]>(groupKeys.list, (list) => withGroupPin(list, target.id, pinnedAt));
      }
      return before;
    },
    onSuccess: (_res, { pin }) => {
      addToast(pin ? PINNED_TOAST : UNPINNED_TOAST, 'success');
    },
    onError: (err, { pin }, before) => {
      if (before) {
        qc.setQueryData(DM_INBOX_KEY, before.conversations);
        qc.setQueryData(groupKeys.list, before.groups);
      }
      addToast(pinFailedSentence(err, pin), 'error');
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: DM_INBOX_KEY });
      void qc.invalidateQueries({ queryKey: groupKeys.list });
    },
  });

  /** Pins the chat when it is not pinned, unpins it when it is. */
  const togglePin = (target: ChatTarget, pinned: boolean) => {
    if (!pinned) {
      const shown = pinnedCount(qc.getQueryData<PinnableConversation[]>(DM_INBOX_KEY), qc.getQueryData<DmGroupSummary[]>(groupKeys.list));
      if (shown >= CHAT_PINS_MAX) {
        addToast(CHAT_PINS_FULL_MESSAGE, 'error');
        return;
      }
    }
    mutation.mutate({ target, pin: !pinned });
  };

  return { togglePin, pending: mutation.isPending };
}
