// The stats of 28 Dec 2026: the mark on an email's links, its way back through the client, and the words beside the numbers.
const mockQuery = jest.fn();
const mockFanout = jest.fn().mockResolvedValue(undefined);
jest.mock('../../db', () => ({ __esModule: true, query: (...a: unknown[]) => mockQuery(...a), transaction: jest.fn() }));
jest.mock('../../config', () => ({ __esModule: true, default: { clientUrl: 'https://app.rsn.network' } }));
jest.mock('../../config/logger', () => ({ __esModule: true, default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('../../realtime/fanout', () => ({ fanoutAdminEntities: (...a: unknown[]) => mockFanout(...a) }));

import { markLinks, recordEmailClick, recordEmailSent, recordSignIn } from '../../services/stats/stats-records';
import { receiveEmailMark, reportEmailClick } from '../../../../client/src/features/stats/email-click';
import { noteCameFrom, sourceOf, tellCameFrom } from '../../../../client/src/features/stats/came-from';
import { leftLine, changeLine, rate, sinceLine } from '../../../../client/src/features/admin/analytics/platform-stats';

const ID = '3f2b8c1e-1111-4222-8333-444455556666';
beforeEach(() => { mockQuery.mockReset().mockResolvedValue({ rows: [], rowCount: 1 }); mockFanout.mockClear(); });

describe('markLinks', () => {
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  it('marks every link to the app, before any #, and leaves the rest of the address alone', () => {
    const { html, id } = markLinks('<a href="https://app.rsn.network">a</a><a href="https://app.rsn.network/auth/verify?token=x&amp;redirect=%2Fp">b</a><a href="https://app.rsn.network/people#new">c</a>');
    expect(hrefs(html)).toEqual([
      `https://app.rsn.network?em=${id}`, `https://app.rsn.network/auth/verify?token=x&amp;redirect=%2Fp&amp;em=${id}`, `https://app.rsn.network/people?em=${id}#new`]);
  });
  it('leaves other sites, look-alikes, images and mail links as they are', () => {
    const html = '<img src="https://app.rsn.network/logo.png"><a href="https://calendar.google.com/x">a</a><a href="https://app.rsn.network.evil.com/">b</a><a href="mailto:a@b.c">c</a><a href="https://api.example/unsubscribe?t=1">d</a>';
    expect(markLinks(html).html).toBe(html);
  });
});

describe('what is recorded', () => {
  it('a failure never reaches the sign-in or the email', async () => {
    mockQuery.mockRejectedValue(new Error('down'));
    await expect(recordSignIn('u')).resolves.toBeUndefined();
    await expect(recordEmailSent(ID, 'event')).resolves.toBeUndefined();
    expect(mockFanout).not.toHaveBeenCalled();
  });
  it('tells the admins on a first opening only', async () => {
    await recordEmailClick(ID);
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    await recordEmailClick(ID);
    expect(mockFanout.mock.calls).toEqual([['analytics']]);
  });
});

describe('the mark in the client', () => {
  const past = { state: 1, replaceState: jest.fn() };
  const open = (search: string, hash = '') => receiveEmailMark({ search, pathname: '/auth/verify', hash }, past);
  beforeEach(() => past.replaceState.mockClear());
  it('is taken out, and the rest of the address is kept byte for byte', () => {
    expect(open(`?token=a%2Bb+c&em=${ID}&redirect=%2Fsessions`, '#x')).toBe(ID);
    expect(past.replaceState).toHaveBeenCalledWith(1, '', '/auth/verify?token=a%2Bb+c&redirect=%2Fsessions#x');
    expect(open(`?em=${ID}`)).toBe(ID);
    expect(past.replaceState).toHaveBeenLastCalledWith(1, '', '/auth/verify');
  });
  it('that is not one of ours is taken out and not reported; an address without one is untouched', async () => {
    expect(open('?em=<script>')).toBeNull();
    past.replaceState.mockClear();
    expect(open('?item=1&token=x')).toBeNull();
    expect(past.replaceState).not.toHaveBeenCalled();
    const send = jest.fn().mockRejectedValue(new Error('offline'));
    await reportEmailClick(null, send);
    expect(send).not.toHaveBeenCalled();
    await expect(reportEmailClick(ID, send)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith('/email-clicks', { id: ID });
  });
});

describe('where someone came from', () => {
  const at = (path: string) => { const u = new URL(path, 'https://app.rsn.network'); return { search: u.search, pathname: u.pathname, hash: u.hash, hostname: u.hostname }; };
  it.each([
    ['/events?src=whatsapp', '', false, 'whatsapp'], ['/events?utm_source=LinkedIn', '', false, 'linkedin'], ['/?utm_source=partner', '', false, 'other'],
    ['/events', 'https://luma.com/x', false, 'luma'], ['/events', 'https://lu.ma/', false, 'luma'], ['/', 'https://www.linkedin.com/', false, 'linkedin'],
    ['/', 'https://lnkd.in/abc', false, 'linkedin'], ['/', 'android-app://com.linkedin.android/', false, 'linkedin'], ['/', 'https://web.whatsapp.com/', false, 'whatsapp'],
    ['/', 'https://www.google.co.uk/', false, 'search'], ['/', 'https://rsn.network/', false, 'website'], ['/', 'https://notluma.com/', false, 'other'],
    ['/invite/ABC', 'https://www.linkedin.com/', false, 'invite'], ['/sessions/1', '', true, 'email'], ['/', '', false, 'direct'],
    ['/auth/verify?token=x', '', true, null], ['/', 'https://accounts.google.com/', false, null], ['/', 'https://app.rsn.network/x', false, null],
  ])('%s from %p', (path, referrer, email, source) => { expect(sourceOf(at(path), referrer, email)).toBe(source); });

  const kept = new Map<string, string>();
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
  const past = { state: null, replaceState: jest.fn() };
  const visit = (path: string, referrer = '') => noteCameFrom(at(path), referrer, false, past, store);
  it('the first answer stays, unless it was only "direct"; ?src= leaves the address and the rest stays', () => {
    kept.clear(); visit('/'); visit('/events', 'https://luma.com/x'); visit('/', 'https://www.linkedin.com/');
    expect([...kept.values()]).toEqual(['luma']);
    expect(past.replaceState).not.toHaveBeenCalled();
    visit('/events?src=whatsapp&a=b%20c#x');
    expect(past.replaceState).toHaveBeenCalledWith(null, '', '/events?a=b%20c#x');
  });
  it('is told once, and again next time when it did not arrive', async () => {
    kept.clear(); visit('/events', 'https://luma.com/x');
    const send = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    await tellCameFrom(store, send); await tellCameFrom(store, send); await tellCameFrom(store, send);
    expect(send.mock.calls).toEqual([['/users/me/came-from', { source: 'luma' }], ['/users/me/came-from', { source: 'luma' }]]);
  });
  it('a browser that keeps nothing stops nothing', async () => {
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => undefined, removeItem: () => undefined };
    expect(() => noteCameFrom(at('/'), '', false, past, broken)).not.toThrow();
    await expect(tellCameFrom(broken, jest.fn())).resolves.toBeUndefined();
  });
});

it('says who removed an account, or that they closed it themselves', () => {
  const p = { id: 'x', name: 'X', at: '2026-12-22T10:00:00.000Z', reason: null };
  expect(leftLine({ ...p, how: 'closed', byName: null })).toBe('Closed their own account, 22 Dec 2026');
  expect(leftLine({ ...p, how: 'removed', byName: 'Stefan' })).toBe('Removed by Stefan, 22 Dec 2026');
  expect(leftLine({ ...p, how: 'suspended', byName: null })).toBe('Suspended or banned, 22 Dec 2026');
});

it('the words beside the numbers', () => {
  expect([rate(2, 5), rate(0, 5), rate(0, 0)]).toEqual([' (40%)', ' (0%)', '']);
  expect(changeLine({ count: 3, before: 7 }, '30')).toBe('7 in the 30 days before');
  expect(changeLine({ count: 3, before: null }, 'all')).toBe('Since the start');
  expect(sinceLine(null)).toBe('Counting starts with the next one.');
  expect(sinceLine('2026-12-28T20:00:00Z')).toMatch(/^Counted since 2[89] Dec 2026\.$/);
});
