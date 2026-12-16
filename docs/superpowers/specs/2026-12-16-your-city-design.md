# Your city: members in the same city (16 Dec 2026)

## Why
Shradha (11 Dec): "can we add a feature where members can find people in the same city too, for in person meeting and
all? we ask for the consent and for the ones interested they get the list." Stefan said yes on 13 Dec to exactly this:
members switch it on themselves, and only those who do see each other, by city, on the People page.

## Goals
1. A People tab, **Your city**. A member writes their city, presses one button that says what it does, and sees the
   members in that city who did the same. They can ask anyone there to meet; the request starts as an in person coffee.
2. The same city is one city however it is written: "London, UK", "United Kingdom London" and "London Area, United
   Kingdom" meet.
3. Switching off is one press, at once, for everyone.

## Non-goals
Distance or a map, nearby towns, a search of other cities, a bell when someone new joins the city. Later if asked.

## Anti-goals (privacy)
- Nobody is listed who did not press the button. The free-text location on a profile is never used to list someone.
- Nobody sees a city's list without being on it, and the server never takes a city to list from the request: it is
  always the asker's own.
- No count of a city's members is shown to someone who is not on it.
- "Show me in search and suggestions" off still wins: that member is not listed, and sees no list, until they turn it on.
- Switching off deletes the row. Nothing is kept.

## Approaches considered
- **A. The member writes and confirms a city when they switch it on; the server reads it into one key (chosen).** Clear
  consent, and the member sees which city they are in. Costs one more field.
- B. Derive the city from the profile location on every read. No field, but 31 of 118 active members have none, others
  name a country or two places, and a member would be moved to another list by editing their profile.
- C. A geocoding provider. Exact, handles any town, but a new paid integration that is sent members' whereabouts.

## Design
**Data (migration 167):** `member_cities(id, user_id UNIQUE → users CASCADE, city_key, city_name, city_label,
created_at, updated_at)`, index on `city_key`. A row is the consent.

**Reading a city (services/people/city-key.ts, pure):** the matcher's place table (want-cities.ts) reads the text. A
town the table knows takes its canonical name ("Köln" = Cologne); one it does not is taken as written. The key is
country + town, and in the US and Canada country + state + town ("Portland, Maine" is not Portland, Oregon). Refused
with a plain sentence: no town, no country for a town the table does not know, no state for such a US or Canadian town,
two places. New York City's boroughs are New York; the Bay Area with no town is San Francisco.

**API:** `GET /people/city` (mine, a suggestion from my profile, whether I am hidden), `PUT /people/city { city }`,
`DELETE /people/city`, `GET /people/city/members?cursor` (Everyone's rows and rules, narrowed to my key).

**Realtime:** `city:<key>` to everyone on that city's list when someone joins, leaves or moves (both cities), and
`user:<id>:city` to the member's own screens.

## Calls I made (Ali to check)
The tab is called "Your city"; same city only, not nearby towns; it is separate from the profile location; a request
sent from it starts as "In person coffee" and the member can change it.
