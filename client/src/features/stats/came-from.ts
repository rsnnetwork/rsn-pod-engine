// Where someone came from the first time they opened REASON in this browser (Shradha's review of 28 Dec 2026): Luma,
// LinkedIn, WhatsApp, an email, a member's invite. Kept until they have an account, then told to the server once.
// A link can say it itself (?src=whatsapp, or utm_source), which matters for the apps that hide it, WhatsApp first.
import type { SignupSource } from '@rsn/shared';

const KEY = 'rsn.came-from';
interface Where { search: string; pathname: string; hash: string; hostname: string }
interface Past { state: unknown; replaceState(state: unknown, unused: string, url: string): void }
interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const NAMED: Array<[SignupSource, RegExp]> = [
  ['luma', /^(luma|lu\.ma)$/], ['linkedin', /^(linkedin|lnkd)/], ['whatsapp', /^(whatsapp|wa)$/],
  ['email', /^(email|e-mail|newsletter)$/], ['invite', /^invite$/], ['website', /^(website|rsn\.network)$/], ['search', /^(google|bing|duckduckgo)$/],
];
const SITES: Array<[SignupSource, RegExp]> = [
  ['luma', /(^|\.)(luma\.com|lu\.ma)$/], ['linkedin', /(^|\.)(linkedin\.com|lnkd\.in)$|^com\.linkedin\.android$/],
  ['whatsapp', /(^|\.)(whatsapp\.com|wa\.me)$|^com\.whatsapp$/], ['email', /^(mail\.google\.com|outlook\.(live|office)\.com|mail\.yahoo\.com)$|^com\.google\.android\.gm$/],
  ['website', /^(www\.)?rsn\.network$/], ['search', /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com)$/],
];
/** Pages opened in the middle of signing in: they say nothing about how the person found us. */
const SIGNING_IN = /^\/auth\//;
const SIGN_IN_SITES = /^accounts\.google\./;

function siteOf(referrer: string): string {
  // Android apps give android-app://<package>/, which URL does not read as a host everywhere.
  return /^(?:https?|android-app):\/\/([^/?#:]+)/i.exec(referrer)?.[1].toLowerCase() ?? '';
}

export function sourceOf(where: Where, referrer: string, fromEmail: boolean): SignupSource | null {
  if (SIGNING_IN.test(where.pathname)) return null;
  const params = new URLSearchParams(where.search);
  const said = (params.get('src') ?? params.get('utm_source') ?? '').trim().toLowerCase();
  if (said) return NAMED.find(([, name]) => name.test(said))?.[0] ?? 'other';
  if (where.pathname.startsWith('/invite/')) return 'invite';
  if (fromEmail) return 'email';
  const site = siteOf(referrer);
  if (!site) return 'direct';
  if (site === where.hostname || SIGN_IN_SITES.test(site)) return null;
  return SITES.find(([, pattern]) => pattern.test(site))?.[0] ?? 'other';
}

/** Keeps the first answer. "direct" says the least, so a later visit that says more replaces it. Takes ?src= away. */
export function noteCameFrom(where: Where, referrer: string, fromEmail: boolean, past: Past, store: Store): void {
  try {
    const now = sourceOf(where, referrer, fromEmail);
    const kept = store.getItem(KEY);
    if (now && (!kept || (kept === 'direct' && now !== 'direct'))) store.setItem(KEY, now);
  } catch { /* storage is off: not known */ }
  const parts = where.search.replace(/^\?/, '').split('&').filter(Boolean);
  const rest = parts.filter((p) => !p.startsWith('src='));
  if (rest.length !== parts.length) past.replaceState(past.state, '', where.pathname + (rest.length ? `?${rest.join('&')}` : '') + where.hash);
}

/** Told once, whoever signs in: the server keeps it only for an account just made that has none. */
export async function tellCameFrom(store: Store, send: (url: string, body: { source: string }) => Promise<unknown>): Promise<void> {
  try {
    const source = store.getItem(KEY);
    if (!source || source === 'told') return;
    await send('/users/me/came-from', { source });
    store.setItem(KEY, 'told');
  } catch { /* asked again the next time the app opens */ }
}
