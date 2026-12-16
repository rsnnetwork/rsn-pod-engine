// ─── "Your city" (16 Dec 2026): one key for a city however it is written ─────────────────────────────────────────────
// The left column is how real members write where they are (production's shapes, 16 Dec 2026), plus the namesakes.

import { CITY_PROBLEMS, readCity } from '../../../services/people/city-key';

const key = (text: string) => { const r = readCity(text); return r.ok ? r.city.key : r.problem; };
const label = (text: string) => { const r = readCity(text); return r.ok ? r.city.label : r.problem; };

describe('one city, however it is written', () => {
  it.each([
    ['united-kingdom.london', ['London, UK', 'United Kingdom London', 'London Area, United Kingdom', 'London, England, United Kingdom', 'london']],
    ['united-states.new-york.new-york', ['New York, US', 'New York City Metropolitan Area', 'NYC', 'Brooklyn, NY', 'Queens, New York']],
    ['nepal.kathmandu', ['Kathmandu', 'Kathmandu, Bāgmatī, Nepal']],
    ['sweden.malmo', ['Malmö Sweden', 'Malmö, Sweden (based on RocketReach data)', 'Malmo, SE']],
    ['germany.cologne', ['Köln', 'Koeln, Germany', 'Cologne, DE']],
    ['denmark.copenhagen', ['Copenhagen, DK', 'Copenhagen, Capital Region of Denmark, Denmark']],
    ['united-kingdom.manchester', ['Manchester, UK', 'Greater Manchester, UK', 'Manchester, Greater Manchester, UK']],
    ['united-states.washington-dc', ['Washington DC, US', 'Washington, DC']],
    ['united-states.california.san-francisco', ['San Francisco, US', 'San Francisco Bay Area']],
    ['united-arab-emirates.dubai', ['Dubai, AE', 'Dubai, United Arab Emirates']],
    ['singapore.singapore', ['Singapore', 'Singapore, SG']],
  ])('%s', (expected, texts) => {
    for (const text of texts) expect([text, key(text)]).toEqual([text, expected]);
  });

  it('a town the table does not know is taken as written, with its country', () => {
    expect(key('Nantwich, UK')).toBe('united-kingdom.nantwich');
    expect(key('Haslemere United Kingdom')).toBe('united-kingdom.haslemere');
    expect(label('zistersdorf, austria')).toBe('Zistersdorf, Austria');
    expect(label('Aix-en-Provence, France')).toBe('Aix-en-Provence, France');
  });

  it('the member\'s own spelling is what is shown', () => {
    expect(label('Köln')).toBe('Köln, Germany');
    expect(label('Malmö Sweden')).toBe('Malmö, Sweden');
    expect(label('new york')).toBe('New York, United States');
  });
});

describe('towns that share a name are different cities', () => {
  it.each([
    ['Portland, ME', 'Portland, Oregon'],
    ['Cambridge, UK', 'Cambridge, MA'],
    ['London, UK', 'London, Ontario'],
    ['Birmingham, UK', 'Birmingham, Alabama, US'],
    ['Paris, FR', 'Paris, Texas'],
    ['Oakland, Bay Area', 'San Francisco Bay Area'],
    ['Panama City, Panama', 'Panama City, Florida'],
    ['Rochester, New York', 'New York, US'],
  ])('%s and %s', (a, b) => {
    const [x, y] = [readCity(a), readCity(b)];
    expect(x.ok && y.ok).toBe(true);
    expect(key(a)).not.toBe(key(b));
  });
});

describe('what cannot be one city says what to write', () => {
  it.each([
    ['', CITY_PROBLEMS.empty], ['   ', CITY_PROBLEMS.empty], ['Europe', CITY_PROBLEMS.empty],
    ['United Kingdom', CITY_PROBLEMS.noTown], ['Pakistan', CITY_PROBLEMS.noTown], ['New Jersey, USA', CITY_PROBLEMS.noTown],
    ['chichester', CITY_PROBLEMS.noCountry], ['Cambridge', CITY_PROBLEMS.noCountry], ['Nowhere, Narnia', CITY_PROBLEMS.noCountry],
    ['Keller, US', CITY_PROBLEMS.noState], ['Springfield, US', CITY_PROBLEMS.noState],
    ['Spain/US', CITY_PROBLEMS.several], ['Uk, Barbados', CITY_PROBLEMS.several], ['London and Paris', CITY_PROBLEMS.several],
    ['Colombia (currently); originally Denver, Colorado', CITY_PROBLEMS.several],
    ['東京', CITY_PROBLEMS.letters],
  ])('%s', (text, problem) => {
    expect(readCity(text)).toEqual({ ok: false, problem });
  });

  it('a key is only letters, numbers, dashes and dots, whatever is typed, and fits its column', () => {
    for (const text of ['<b>Leeds</b>, UK', "Leeds'; DROP TABLE users;--, UK", `${'ab '.repeat(60)}, UK`, 'a:b:c, France']) {
      const r = readCity(text);
      if (r.ok) {
        expect(r.city.key).toMatch(/^[a-z0-9.-]{1,200}$/);
        expect(r.city.label.length).toBeLessThanOrEqual(200);
        expect(r.city.name.length).toBeLessThanOrEqual(120);
      }
    }
  });
});
