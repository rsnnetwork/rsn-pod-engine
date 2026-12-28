// What a refused Register on a list of events leads to. No imports, so the server's test suite runs it.
export type RegisterFailure = { next: 'going' } | { next: 'page' | 'stay'; message: string };

const FALLBACK = 'We could not register you just now. Please try again.';
/** Refusals about the member's session or their pace, which the event's page would only repeat. */
const NOT_ABOUT_THE_EVENT = new Set([401, 408, 429]);

export function registerFailure(err: unknown): RegisterFailure {
  const response = (err as { response?: { status?: number; data?: { error?: { code?: string; message?: string } } } } | null)?.response;
  const status = response?.status ?? 0;
  if (response?.data?.error?.code === 'SESSION_ALREADY_REGISTERED') return { next: 'going' };
  const aboutTheEvent = status >= 400 && status < 500 && !NOT_ABOUT_THE_EVENT.has(status);
  const said = status >= 400 && status < 500 ? response?.data?.error?.message : undefined;
  return { next: aboutTheEvent ? 'page' : 'stay', message: said || FALLBACK };
}
