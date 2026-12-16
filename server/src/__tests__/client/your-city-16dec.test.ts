// ─── "Your city" (16 Dec 2026): the page's words, rules and wiring ───────────────────────────────────────────────────
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ZodType } from 'zod';
import { CITY_MAX as SERVER_MAX } from '../../services/people/city-key';
import { E as ServerE } from '../../realtime/entities';
import { loadClientModule, readClientSource } from './load-client-module';

const DIR = 'features/reason/people/city';
const { citySchema, CITY_MAX, CITY_EMPTY } = loadClientModule(`${DIR}/city-form.ts`, {}) as {
  citySchema: ZodType<{ city: string }>; CITY_MAX: number; CITY_EMPTY: string;
};

type Answer = { city: { key: string; name: string; label: string } | null; suggestion: string | null; hidden: boolean };
const London = { key: 'united-kingdom.london', name: 'London', label: 'London, United Kingdom' };
const draw = (mine: Record<string, unknown>) => {
  const Page = loadClientModule(`${DIR}/CityPage.tsx`, {
    'react-router-dom': { Link: ({ to, children }: { to: string; children?: unknown }) => createElement('a', { href: to }, children as never) },
    '../../ui/PageHead': { __esModule: true, default: ({ title }: { title: string }) => createElement('h1', null, title) },
    './useMyCity': { __esModule: true, default: () => ({ mine, save: { isPending: false }, leave: () => undefined, isLeaving: false }) },
    './CityForm': { __esModule: true, default: ({ start, button }: { start: string; button: string }) => createElement('form', null, `[${start}] ${button}`) },
    './CityMembers': { __esModule: true, default: ({ city }: { city: { name: string } }) => createElement('section', null, `members of ${city.name}`) },
  }).default as () => JSX.Element;
  return renderToStaticMarkup(createElement(Page));
};
const answer = (over: Partial<Answer>) => ({ data: { city: null, suggestion: null, hidden: false, ...over }, isError: false, fetchStatus: 'idle' });

describe('the page', () => {
  it('off: says who will see whom before the button, starts with the profile\'s city, and lists nobody', () => {
    const html = draw(answer({ suggestion: 'London, United Kingdom' }));
    expect(html).toContain('[London, United Kingdom] List me in my city');
    expect(html).toContain('they will see');
    expect(html).toContain('leave the list at any time');
    expect(html).not.toContain('members of');
  });

  it('on: names the city, lists its members, and offers to change it or leave', () => {
    const html = draw(answer({ city: London }));
    expect(html).toContain('You are listed in <strong>London, United Kingdom</strong>');
    expect(html).toContain('members of London');
    expect(html).toContain('Change city');
    expect(html).toContain('Leave the list');
  });

  it('hidden from search: says why there is no list, links to Settings, and never claims they are listed', () => {
    const html = draw(answer({ city: London, hidden: true }));
    expect(html).toContain('You are hidden from search');
    expect(html).toContain('href="/settings"');
    expect(html).not.toContain('You are listed in');
    expect(html).not.toContain('members of');
  });

  it('loading and failing are drawn, never blank', () => {
    expect(draw({ data: undefined, isError: false, fetchStatus: 'fetching' })).toContain('Loading your city');
    expect(draw({ data: undefined, isError: true, fetchStatus: 'idle' })).toContain('Try again');
    expect(draw({ data: undefined, isError: false, fetchStatus: 'paused' })).toContain('Try again');
  });
});

describe('the field', () => {
  it('asks for something, tidies it, and has the server\'s length', () => {
    expect(citySchema.safeParse({ city: '  ' }).error?.issues[0].message).toBe(CITY_EMPTY);
    expect(citySchema.parse({ city: ' London, UK ' })).toEqual({ city: 'London, UK' });
    expect(CITY_MAX).toBe(SERVER_MAX);
  });

  it('is 16px on a phone, 44px tall, and shows the server\'s sentence beside it', () => {
    const form = readClientSource(`${DIR}/CityForm.tsx`);
    expect(form).toMatch(/min-h-\[44px\][^']*text-base/);
    expect(form).toContain("setError('city'");
    expect(form).toContain('role="alert"');
  });
});

describe('the wiring', () => {
  it('the list and the answer listen for the tags the server sends', () => {
    const { E } = loadClientModule('realtime/entities.ts', {}) as { E: typeof ServerE };
    expect(E.city('x.y')).toBe(ServerE.city('x.y'));
    expect(E.userCity('u')).toBe(ServerE.userCity('u'));
    expect(readClientSource(`${DIR}/CityMembers.tsx`)).toContain('E.city(city.key), E.userInvites(userId), E.userDms(userId), E.userBlocks(userId)');
    expect(readClientSource(`${DIR}/useMyCity.ts`)).toContain('E.user(userId), E.userCity(userId)');
  });

  it('the note asks for a coffee in their city; the member\'s own saved note still comes first', () => {
    const { startingMeetNote } = loadClientModule('features/reason/human/meet-note.ts', {}) as { startingMeetNote: (...a: unknown[]) => string };
    expect(startingMeetNote(null, 'Ben Price', 'London')).toBe('Hi Ben, I am in London too. Would you be up for a coffee to compare notes?');
    expect(startingMeetNote('Hi {first}, my words.', 'Ben Price', 'London')).toBe('Hi Ben, my words.');
    expect(startingMeetNote(null, 'Ben Price')).toContain('short call');
  });

  it('a request from the list starts as an in person coffee, and no call names a city to list', () => {
    expect(readClientSource(`${DIR}/CityMembers.tsx`)).toContain('city={city.name}');
    expect(readClientSource('features/reason/human/MeetSheet.tsx')).toContain("formatDraft ?? (city ? 'coffee' : saved?.format) ?? DEFAULT_FORMAT");
    expect(readClientSource('features/reason/api.ts')).toContain("api.get('/people/city/members', { params: cursor ? { cursor } : {} })");
  });

  it('App routes it inside the shell, beside Everyone', () => {
    const app = readClientSource('App.tsx');
    const shellRoutes = app.slice(app.indexOf('<ReasonShell />'), app.indexOf('{/* Protected without layout'));
    expect(shellRoutes).toContain('<Route path="/people/city" element={<CityPage />} />');
  });
});
