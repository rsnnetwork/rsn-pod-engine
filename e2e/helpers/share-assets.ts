// The site's built files (/assets/…, their names change with their contents), downloaded once a run and given to every
// window after that: on a slow line each new window otherwise fetches the whole app again. The bytes are the site's own.
import type { BrowserContext } from '@playwright/test';

interface Kept { status: number; headers: Record<string, string>; body: Buffer }
const kept = new Map<string, Promise<Kept>>();

export async function shareAssets(ctx: BrowserContext): Promise<void> {
  await ctx.route(/\/assets\/[^?]+\.(js|css|woff2?)$/, async (route) => {
    const url = route.request().url();
    if (!kept.has(url)) {
      const got = route.fetch({ timeout: 150_000, maxRetries: 3 }).then(async (r) => {
        if (!r.ok()) throw new Error(`${r.status()} ${url}`);
        const { 'content-encoding': _e, 'content-length': _l, ...headers } = r.headers();
        return { status: r.status(), headers, body: await r.body() };
      });
      kept.set(url, got);
      got.catch(() => kept.delete(url));
    }
    try { await route.fulfill(await kept.get(url)!); } catch { await route.abort().catch(() => undefined); }
  });
}
