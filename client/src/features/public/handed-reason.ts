// The words typed on rsn.network's front page (28 Dec 2026). That site is another address, so it hands them over after the
// "#", which no browser sends to a server: https://app.rsn.network/#meet=<words>. They are kept in the tab and taken out
// of the address before anything else runs (main.tsx), so they are not in an error report, a copied link or a reload.
import { keepReason } from './kept-reason';

const NAME = 'meet';
let waiting = false;

interface Where { hash: string; pathname: string; search: string }
interface Past { state: unknown; replaceState(state: unknown, unused: string, url: string): void }

export function receiveHandedReason(maxLength: number, where: Where, past: Past): void {
  if (!where.hash.startsWith(`#${NAME}=`)) return;
  // Not URLSearchParams: it reads "+" as a space, and people write "C++".
  let words = '';
  try { words = decodeURIComponent(where.hash.slice(NAME.length + 2)); } catch { /* cut short on the way: start empty */ }
  words = Array.from(words.trim()).slice(0, maxLength).join('');
  past.replaceState(past.state, '', where.pathname + where.search);
  if (!words) return;
  keepReason(words);
  waiting = true;
}

/** True once, when words have just come from rsn.network and nobody has acted on them yet. */
export function takeHandedReason(): boolean {
  const was = waiting;
  waiting = false;
  return was;
}
