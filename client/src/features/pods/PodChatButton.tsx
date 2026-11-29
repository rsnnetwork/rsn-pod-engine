import { useNavigate } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useToastStore } from '@/stores/toastStore';
import { useOpenPodChat } from '@/features/messages/useGroups';
import { POD_CHAT, POD_CHAT_OPEN_FAILED, groupErrorSentence, podChatHint } from '@/features/messages/group-chat-text';

// ─── "Pod chat" on a pod's page (decision 18, 29 Nov 2026) ───
// For the pod's active members: it opens the pod's chat in Messages (on a phone, the full-screen thread), making it the
// first time anyone opens it. A refusal (no longer a member, an archived pod with no chat yet) says why in a toast.

export default function PodChatButton({ podId, podName }: { podId: string; podName: string }) {
  const navigate = useNavigate();
  const addToast = useToastStore((s) => s.addToast);
  const open = useOpenPodChat(podId);
  const go = () => {
    if (open.isPending) return;
    open.mutate(undefined, {
      onSuccess: (chat) => navigate(`/messages/g/${chat.id}`),
      onError: (err) => addToast(groupErrorSentence(err, POD_CHAT_OPEN_FAILED), 'error'),
    });
  };
  return (
    <Button
      variant="secondary"
      onClick={go}
      isLoading={open.isPending}
      title={podChatHint(podName)}
      aria-label={`${POD_CHAT}: ${podChatHint(podName)}`}
      data-testid="pod-chat-open"
    >
      <MessageCircle className="h-4 w-4 mr-2" aria-hidden="true" /> {POD_CHAT}
    </Button>
  );
}
