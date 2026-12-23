// The card a chat app draws for a shared event link (Shradha, 23 Dec 2026), its route, and who vercel.json sends to it.
const mockLanding = jest.fn();
jest.mock('../../../services/session/call-link.service', () => ({
  ...jest.requireActual('../../../services/session/call-link.service'),
  getCallLanding: (...a: unknown[]) => mockLanding(...a),
}));

import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import callLinkRoutes from '../../../routes/call-links';
import { NotFoundError } from '../../../middleware/errors';
import { linkPreviewHtml } from '../../../services/session/link-preview';

const SITE = 'https://app.rsn.network';
const event = {
  code: 'rsn-18', title: 'Raw Speed Networking - EUROPE', scheduledAt: '2027-01-07T13:00:00.000Z', timezone: 'Europe/London',
  description: null, durationMinutes: 53, lifecycle: 'published' as const, imageUrl: null, link: { slug: 'rsn-18', path: '/events/rsn-18' },
};
const app = express().use('/api/call-links', callLinkRoutes);

describe('the card', () => {
  it('names the event, its time and its link', () => {
    const html = linkPreviewHtml(event, `${SITE}/events/rsn-18`, SITE);
    expect(html).toContain('<meta property="og:title" content="Raw Speed Networking - EUROPE" />');
    expect(html).toContain('Thursday 7 January, 13:00 (GMT). 53 minutes online. Open the link to join.');
    expect(html).toContain(`<meta property="og:url" content="${SITE}/events/rsn-18" />`);
    expect(html).toContain(`${SITE}/og-image.png`);
  });

  it('says what the event is in its own words, cut between words', () => {
    const say = (description: string) => linkPreviewHtml({ ...event, description }, SITE, SITE);
    expect(say('Five focused\n8 minute talks.')).toContain('13:00 (GMT). Five focused 8 minute talks."');
    expect(say('word '.repeat(80))).toMatch(/word word…"/);
  });

  it('shows a title as text, never as markup', () => {
    const html = linkPreviewHtml({ ...event, title: '"><script>alert(1)</script>' }, SITE, SITE);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('says when the event was cancelled, has ended or has no date', () => {
    expect(linkPreviewHtml({ ...event, lifecycle: 'cancelled' }, SITE, SITE)).toContain('This event was cancelled.');
    expect(linkPreviewHtml({ ...event, lifecycle: 'completed' }, SITE, SITE)).toContain('This event has ended.');
    expect(linkPreviewHtml({ ...event, scheduledAt: null }, SITE, SITE)).toContain('Open the link to see the event and join.');
  });
});

describe('GET /api/call-links/:code/preview', () => {
  it('answers a page, read as a signed-out visitor', async () => {
    mockLanding.mockResolvedValue(event);
    const r = await request(app).get('/api/call-links/rsn-18/preview');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.text).toContain('Raw Speed Networking - EUROPE');
    expect(mockLanding).toHaveBeenCalledWith('rsn-18', null);
  });

  it('a link that leads nowhere is a 404 that says nothing about any event', async () => {
    mockLanding.mockRejectedValue(new NotFoundError('Event', 'nope'));
    const r = await request(app).get('/api/call-links/nope-1/preview');
    expect(r.status).toBe(404);
    expect(r.text).toContain('<title>RSN events</title>');
  });
});

describe('vercel.json', () => {
  const root = path.join(__dirname, '..', '..', '..', '..', '..');
  type Rule = { source: string; destination: string; has?: { key: string; value: string }[] };
  it.each(['vercel.json', 'client/vercel.json'])('%s sends the chat apps, and no browser, to the cards', (file) => {
    const rules: Rule[] = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).rewrites;
    const cards = rules.filter((r) => r.has);
    expect(cards.map((r) => r.source)).toEqual(['/events', '/events/:code', '/call/:code']);
    expect(rules[rules.length - 1]).toEqual({ source: '/(.*)', destination: '/index.html' });
    for (const r of cards) {
      const matches = (ua: string) => new RegExp(`^${r.has![0].value}$`).test(ua);
      expect(['WhatsApp/2.24.1 A', 'facebookexternalhit/1.1', 'LinkedInBot/1.0 (compatible)', 'Slackbot-LinkExpanding 1.0'].every(matches)).toBe(true);
      expect([
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
        'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 [LinkedInApp]/9.1',
        'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 [FBAN/FBIOS;FBAV/400.0]',
      ].some(matches)).toBe(false);
    }
    expect(fs.existsSync(path.join(root, 'client/public/previews/events.html'))).toBe(true);
  });
});
