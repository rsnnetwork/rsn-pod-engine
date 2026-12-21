// The front page's answer, kept in this tab while someone signs in (Stefan's brief, page 3: "keep the text on switch,
// cancel, retry and reload"). Never put in an address. The sign-in email carries its own copy on the server, so this one
// is only needed by Google, which comes back to the same tab. Forgotten after half an hour, or once it is handed over.
const KEY = 'rsn.first-answer';
const KEEP_MS = 30 * 60 * 1000;

interface KeyValueStore { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
/** This tab's storage, reached so the server's test suite can run the file too. Undefined where there is none. */
const storage = () => (globalThis as { sessionStorage?: KeyValueStore }).sessionStorage;

export function readKeptReason(now: number = Date.now()): string {
  try {
    const raw = storage()?.getItem(KEY);
    const kept: unknown = raw ? JSON.parse(raw) : null;
    if (!kept || typeof kept !== 'object') return '';
    const { text, at } = kept as { text?: unknown; at?: unknown };
    if (typeof text === 'string' && typeof at === 'number' && now - at < KEEP_MS) return text;
    storage()?.removeItem(KEY);
  } catch {
    // Storage switched off, or holding something else: the page simply starts empty.
  }
  return '';
}

export function keepReason(text: string, now: number = Date.now()): void {
  try {
    if (text.trim()) storage()?.setItem(KEY, JSON.stringify({ text, at: now }));
    else storage()?.removeItem(KEY);
  } catch {
    // As above: the text is still on screen, and the sign-in email still carries it.
  }
}

export const forgetReason = (): void => keepReason('');
