// After Google, the tab hands over the answer it kept (services/reason-draft on the server). Tried once: a failure keeps
// the text in the tab, and never stands between someone and their account.
import api from '@/lib/api';
import { forgetReason, readKeptReason } from './kept-reason';

/** True when there was an answer and the server took it. */
export async function giveKeptReason(): Promise<boolean> {
  const text = readKeptReason().trim();
  if (!text) return false;
  try {
    await api.post('/reason-drafts', { text });
    forgetReason();
    return true;
  } catch {
    return false;
  }
}
