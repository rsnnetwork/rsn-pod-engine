// ─── Your city (16 Dec 2026) ─────────────────────────────────────────────────────────────────────────────────────────
// Shradha, 11 Dec: "members can find people in the same city too, for in person meeting ... we ask for the consent and
// for the ones interested they get the list." A member_cities row (migration 167) is that consent: the members who
// have one for the same city see each other, and nobody else does.
//
// The list is Everyone's (everyone.service.ts: active, finished onboarding, "Show me in search and suggestions" on,
// never across a block), narrowed to the ASKER'S OWN city. No route takes a city to list, so nobody reads a city they
// are not listed in. A member hidden from search is not listed, and so sees no list either.
//
// Switching off deletes the row: nothing about where they are is kept.

import { ErrorCodes, type EveryonePage, type MemberCity, type MyCity } from '@rsn/shared';
import { query } from '../../db';
import logger from '../../config/logger';
import { AppError } from '../../middleware/errors';
import { listEveryone } from './everyone.service';
import { readCity } from './city-key';

/** The most members of one city told at once that its list changed; a member past it reads the new list on focus. */
const CITY_FANOUT_MAX = 2000;

interface CityRow { city_key: string | null; city_name: string | null; city_label: string | null }
const toCity = (r: CityRow | undefined): MemberCity | null =>
  (r?.city_key ? { key: r.city_key, name: r.city_name ?? '', label: r.city_label ?? '' } : null);

export async function getMyCity(userId: string): Promise<MyCity> {
  const r = await query<CityRow & { location: string | null; profile_visible: boolean }>(
    `SELECT u.location, u.profile_visible, mc.city_key, mc.city_name, mc.city_label
       FROM users u LEFT JOIN member_cities mc ON mc.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = r.rows[0];
  const city = toCity(row);
  // The field starts with the profile's city when it names one; a country or two places would only be refused.
  const guess = !city && row?.location ? readCity(row.location) : null;
  return { city, suggestion: guess?.ok ? guess.city.label : null, hidden: row?.profile_visible === false };
}

/** Switch it on, or move to another city: from now on they and the members listed there see each other. */
export async function saveMyCity(userId: string, written: string): Promise<MyCity> {
  const read = readCity(written);
  if (!read.ok) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, read.problem);
  const { key, name, label } = read.city;
  const r = await query<{ old_key: string | null }>(
    `WITH old AS (SELECT city_key FROM member_cities WHERE user_id = $1),
          saved AS (
            INSERT INTO member_cities (user_id, city_key, city_name, city_label) VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id) DO UPDATE
               SET city_key = EXCLUDED.city_key, city_name = EXCLUDED.city_name, city_label = EXCLUDED.city_label, updated_at = NOW()
            RETURNING id)
     SELECT (SELECT city_key FROM old) AS old_key FROM saved`,
    [userId, key, name, label],
  );
  await emitCityChanged(userId, [r.rows[0]?.old_key, key]);
  return getMyCity(userId);
}

/** Switch it off: they leave the list at once, and no longer see it. Nothing to do when it was off. */
export async function leaveMyCity(userId: string): Promise<MyCity> {
  const r = await query<{ city_key: string }>(`DELETE FROM member_cities WHERE user_id = $1 RETURNING city_key`, [userId]);
  if (r.rows[0]) await emitCityChanged(userId, [r.rows[0].city_key]);
  return getMyCity(userId);
}

/** A page of the members listed in the asker's own city, A to Z; nobody when they are not listed themselves. */
export async function listMyCity(userId: string, opts: { cursor?: string | null; limit?: number } = {}): Promise<EveryonePage> {
  const { city, hidden } = await getMyCity(userId);
  if (!city || hidden) return { people: [], nextCursor: null };
  return listEveryone(userId, { ...opts, cityKey: city.key });
}

/** They were hidden from search, or are shown again: their city's list gains or loses them. */
export async function cityVisibilityChanged(userId: string): Promise<void> {
  try {
    const r = await query<{ city_key: string }>(`SELECT city_key FROM member_cities WHERE user_id = $1`, [userId]);
    if (r.rows[0]) await emitCityChanged(userId, [r.rows[0].city_key]);
  } catch (err) {
    logger.warn({ err, userId }, 'city visibility emit failed (non-fatal)');
  }
}

/** Everyone listed in these cities reads the list again (city:<key>), and the member's own screens their answer. Best-effort. */
async function emitCityChanged(userId: string, keys: Array<string | null | undefined>): Promise<void> {
  try {
    const cities = [...new Set(keys.filter((k): k is string => !!k))];
    const r = await query<{ user_id: string; city_key: string }>(
      `SELECT mc.user_id, mc.city_key FROM member_cities mc JOIN users u ON u.id = mc.user_id
        WHERE mc.city_key = ANY($1::text[]) AND u.status = 'active'
        LIMIT ${CITY_FANOUT_MAX}`,
      [cities],
    );
    const { io } = await import('../../index');
    const { emitEntities } = await import('../../realtime/emit');
    const { E } = await import('../../realtime/entities');
    await emitEntities(io, [userId], [E.userCity(userId)]);
    for (const key of cities) {
      const there = r.rows.filter((row) => row.city_key === key).map((row) => row.user_id);
      if (there.length) await emitEntities(io, there, [E.city(key)]);
    }
  } catch (err) {
    logger.warn({ err, userId }, 'city entity emit failed (non-fatal)');
  }
}
