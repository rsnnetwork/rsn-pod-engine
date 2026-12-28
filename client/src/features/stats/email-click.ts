// Links in our emails carry a mark (?em=<id>, services/stats/stats-records on the server), so the stats can say how many
// emails were opened from (28 Dec 2026). It is taken out of the address before anything else runs, so it is not in a
// copied link or a reload, and the server is told once.
const NAME = 'em';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Where { search: string; pathname: string; hash: string }
interface Past { state: unknown; replaceState(state: unknown, unused: string, url: string): void }

/** The mark this page was opened with, or null. Every other part of the address is kept exactly as it was. */
export function receiveEmailMark(where: Where, past: Past): string | null {
  const parts = where.search.replace(/^\?/, '').split('&').filter(Boolean);
  const mine = parts.filter((p) => p.startsWith(`${NAME}=`));
  if (!mine.length) return null;
  const rest = parts.filter((p) => !p.startsWith(`${NAME}=`)).join('&');
  past.replaceState(past.state, '', where.pathname + (rest ? `?${rest}` : '') + where.hash);
  const id = mine[0].slice(NAME.length + 1);
  return ID.test(id) ? id : null;
}

/** Tells the server. A failure only leaves one opening uncounted, so nobody is shown anything. */
export async function reportEmailClick(id: string | null, send: (url: string, body: { id: string }) => Promise<unknown>): Promise<void> {
  if (!id) return;
  try { await send('/email-clicks', { id }); } catch { /* one opening uncounted */ }
}
