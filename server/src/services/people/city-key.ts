// ─── A city, however it is written, as one key (16 Dec 2026, "Your city") ────────────────────────────────────────────
//
// "London, UK", "United Kingdom London" and "London Area, United Kingdom" are one city, and "Portland, ME" is not
// "Portland, Oregon". The matcher's place table reads the text (want-cities.ts, through readLocation): a town it knows
// takes its canonical name ("Köln" is Cologne), and one it does not know is taken as the member wrote it.
//
//   key    country + town, and country + state + town in the United States and Canada, where one name is many towns
//   name   the town as they wrote it when that is its name ("Köln"), else the table's
//   label  name, state (US and Canada), country
//
// What cannot be one town is refused with a sentence that says what to write. Pure: city.service.ts stores it.

import { fold, type MemberCity } from '@rsn/shared';
import { CODES_OF_COUNTRIES, PLACE_BY_CANON, REGION_CODES, STATE_OF_CITY } from '../matching/want-cities';
import { readLocation } from '../matching/want-constraints';
import { placeLabel } from '../matching/want-regions';

export const CITY_MAX = 100;

export const CITY_PROBLEMS = {
  empty: 'Write your city and country, for example London, UK.',
  noTown: 'Write your city too, for example London, UK.',
  noCountry: 'Add the country too, for example Porto, Portugal.',
  noState: 'Add the state or province too, for example Keller, Texas, US.',
  several: 'Write one city and its country, for example London, UK.',
  letters: 'Write the city in Latin letters, for example Tokyo, Japan.',
} as const;

export type CityReading = { ok: true; city: MemberCity } | { ok: false; problem: string };

/** Countries where one town name is many towns, so the state is part of the key. */
const BY_STATE: ReadonlySet<string> = new Set(['united states', 'canada']);

/** Parts of New York that people write as their city. */
const PART_OF: Readonly<Record<string, string>> = {
  brooklyn: 'new york', manhattan: 'new york', queens: 'new york', bronx: 'new york', 'the bronx': 'new york', 'staten island': 'new york',
};

/** Cities the place table reads as a country or as another name for one, with the country they are in. */
const CITY_COUNTRIES: ReadonlyMap<string, string> = new Map([
  ['singapore', 'singapore'], ['hong kong', 'hong kong'], ['dubai', 'united arab emirates'], ['abu dhabi', 'united arab emirates'],
  ['luxembourg', 'luxembourg'], ['monaco', 'monaco'], ['macao', 'macao'], ['macau', 'macao'], ['gibraltar', 'gibraltar'],
  ['kuwait city', 'kuwait'], ['panama city', 'panama'], ['guatemala city', 'guatemala'],
]);

/** Words around a town that are not its name: LinkedIn's "Greater Leeds Area", "New York City Metropolitan Area". */
const AROUND_A_TOWN = /\b(?:greater|metropolitan|metro|area|region|currently|based|in|near)\b/g;

const slug = (s: string) => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const only = <T>(items: T[]): T | undefined => (items.length === 1 ? items[0] : undefined);
const capitalised = (s: string) => s.replace(/(^|[\s-])(\p{Ll})/gu, (_, before: string, first: string) => before + first.toUpperCase());

/** The town as the member wrote it ("Malmö", "Köln"), when its name stands in their text. */
function asWritten(text: string, names: readonly string[]): string | null {
  const words = text.split(/[\s,;/()|]+/).filter(Boolean);
  for (const name of names) {
    // From one word up: "Aix-en-Provence" is one word here and three in the table.
    for (let size = 1; size <= name.split(' ').length; size += 1) {
      for (let at = 0; at + size <= words.length; at += 1) {
        const said = words.slice(at, at + size).join(' ');
        if (fold(said) === name) return said === said.toLowerCase() ? capitalised(said) : said;
      }
    }
  }
  return null;
}

/** A city that is also a country ("Singapore, SG"), or that the table reads as one ("Dubai, AE"), when nothing else is named. */
function cityCountry(text: string): MemberCity | null {
  const parts = text.split(/[,;/()|]+/).map(fold).filter(Boolean);
  const town = parts.find((p) => CITY_COUNTRIES.has(p));
  const country = town && CITY_COUNTRIES.get(town);
  if (!town || !country || parts.some((p) => p.length > 3 && p !== town && p !== country && p !== 'emirates')) return null;
  const canon = town === 'macau' ? 'macao' : town;
  const name = asWritten(text, [town]) ?? placeLabel(canon);
  return { key: `${slug(country)}.${slug(canon)}`, name, label: canon === country ? name : `${name}, ${placeLabel(country)}` };
}

/** The two letters after the last comma: a state's or province's code, or a country's. Undefined when they could be either. */
function lastCode(text: string): { country: string; state?: string } | undefined {
  const code = /,\s*([A-Za-z]{2})\.?\s*$/.exec(text)?.[1].toLowerCase();
  if (!code) return undefined;
  const region = REGION_CODES.get(code);
  const country = CODES_OF_COUNTRIES.get(code);
  if (region && country) return undefined;
  if (region) return { country: region.country, state: region.place };
  return country ? { country } : undefined;
}

export function readCity(written: string): CityReading {
  const text = written.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, CITY_MAX);
  if (!text) return { ok: false, problem: CITY_PROBLEMS.empty };
  if (!/[a-z]/.test(fold(text))) return { ok: false, problem: CITY_PROBLEMS.letters };

  const itself = cityCountry(text);
  if (itself) return { ok: true, city: itself };

  const read = readLocation(text);
  const code = lastCode(text);
  if (read.countries.length > 1) return { ok: false, problem: CITY_PROBLEMS.several };
  const country = only(read.countries) ?? code?.country;

  // "San Francisco Bay Area" is San Francisco, "Oakland, Bay Area" Oakland, and the Bay Area alone San Francisco.
  const around = read.towns.filter((t) => t !== 'bay area');
  const towns = [...new Set((around.length || !read.towns.length ? around : ['san francisco']).map((t) => PART_OF[t] ?? t))];
  if (towns.length > 1) return { ok: false, problem: CITY_PROBLEMS.several };
  // "Colombia (currently); originally Denver, Colorado": the state is another country's, so the town is too.
  const statesElsewhere = read.states.some((s) => { const its = PLACE_BY_CANON.get(s)?.country; return !!its && !!country && its !== country; });
  if (statesElsewhere) return { ok: false, problem: CITY_PROBLEMS.several };

  const left = read.left
    .map((chunk) => chunk.replace(AROUND_A_TOWN, ' ').replace(/\s+/g, ' ').trim())
    .filter((chunk) => /[a-z]{2}/.test(chunk) && chunk !== 'us' && chunk !== 'usa' && !(code && chunk.length === 2));
  let states = read.states.filter((s) => PLACE_BY_CANON.get(s)?.country === country);

  let town: string | undefined = towns[0];
  // "New York, US" is the city; "Rochester, New York" is Rochester. "city" is what is left of "New York City".
  if (!town && states.includes('new york') && !left.some((chunk) => chunk !== 'city')) town = 'new york';
  // "Greater Manchester, England": a county named after its city.
  if (!town && !left.length) town = states.find((s) => s.startsWith('greater '))?.slice('greater '.length);
  const known = town !== undefined;
  if (!town && left.length) town = PART_OF[left[0]] ?? left[0];
  if (!town) return { ok: false, problem: country || read.states.length ? CITY_PROBLEMS.noTown : CITY_PROBLEMS.empty };
  if (!country) return { ok: false, problem: CITY_PROBLEMS.noCountry };

  let state: string | undefined;
  if (BY_STATE.has(country) && town !== 'washington dc') {
    if (town === 'new york') states = ['new york'];
    state = only(states) ?? code?.state ?? STATE_OF_CITY.get(town) ?? states[0];
    if (!state && !known) return { ok: false, problem: CITY_PROBLEMS.noState };
  }

  const names = known ? PLACE_BY_CANON.get(town)?.names ?? [town] : [town];
  // "Brooklyn" and "NYC" are listed as New York.
  const name = town === 'new york' ? 'New York' : asWritten(text, names) ?? placeLabel(town);
  return {
    ok: true,
    city: {
      key: [country, state, town].filter((p): p is string => !!p).map(slug).join('.'),
      name,
      label: [name, state && state !== town ? placeLabel(state) : null, placeLabel(country)].filter(Boolean).join(', '),
    },
  };
}
