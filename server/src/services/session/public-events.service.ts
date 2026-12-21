// ─── The public Events page (Stefan's brief, 20 Dec 2026, page 2) ────────────────────────────────────────────────────
//
// Upcoming events anyone may see before joining: what publicEventsSql already lists to nobody in particular, minus any
// event whose link needs a secret tail (invitation-only, or not public). Nothing here names a person or counts one:
// places are said in words, and the link leads to the event's own page, which decides who gets in.

import {
  eventDurationMinutes, eventLinkPath, eventLinkSlug, eventZone, resolveEventFormat, type PublicEvent, type PublicEventPlaces,
} from '@rsn/shared';
import { query } from '../../db';
import { capacityTakenSql, eventCapacitySql, publicEventsSql } from './event-access';
import { eventImageColumns, eventImageUrlOf } from './event-image-url';
import { eventLinkNeedsTailSql } from './event-link.service';

const LISTED_MAX = 50;
/** This many places left or fewer reads as "few". */
const FEW_LEFT = 5;

interface Row {
  id: string;
  title: string;
  scheduled_at: Date;
  timezone: string | null;
  config: object | null;
  event_format: string | null;
  visibility: string | null;
  registration_opens_at: Date | null;
  link_name: string;
  link_number: number;
  capacity: number | null;
  taken: number;
  waiting: number;
  has_image: boolean;
  image_updated_at: Date | null;
}

export function placesOf(capacity: number | null, taken: number, waiting: number): PublicEventPlaces {
  if (capacity === null) return 'open';
  const left = capacity - taken - waiting;
  if (left <= 0) return 'full';
  return left <= FEW_LEFT ? 'few' : 'open';
}

export async function listPublicEvents(): Promise<PublicEvent[]> {
  const r = await query<Row>(
    `SELECT s.id, s.title, s.scheduled_at, s.timezone, s.config, s.event_format, s.visibility, s.registration_opens_at,
            s.link_name, s.link_number, ${eventCapacitySql('s')} AS capacity, ${capacityTakenSql('s')} AS taken,
            (SELECT COUNT(*)::int FROM event_waitlist w WHERE w.session_id = s.id AND w.status = 'waiting') AS waiting,
            ${eventImageColumns('s')}
       FROM sessions s
      WHERE ${publicEventsSql('s')}
        AND NOT ${eventLinkNeedsTailSql('s')}
        AND s.link_name IS NOT NULL AND s.link_number IS NOT NULL
        AND s.status IN ('scheduled', 'lobby_open') AND s.cancelled_at IS NULL AND s.ended_at IS NULL
        AND s.scheduled_at > NOW()
      ORDER BY s.scheduled_at ASC, s.id
      LIMIT ${LISTED_MAX}`,
  );
  return r.rows.map((row) => {
    const format = resolveEventFormat({ format: row.event_format, config: row.config });
    const opensAt = row.registration_opens_at ? new Date(row.registration_opens_at) : null;
    return {
      title: row.title,
      startsAt: new Date(row.scheduled_at).toISOString(),
      timezone: eventZone(row.timezone),
      durationMinutes: eventDurationMinutes(format, row.config) || null,
      format,
      places: placesOf(row.capacity, row.taken, row.waiting),
      approval: row.visibility === 'public_with_approval',
      opensAt: opensAt && opensAt.getTime() > Date.now() ? opensAt.toISOString() : null,
      imageUrl: eventImageUrlOf(row.id, row),
      path: eventLinkPath(eventLinkSlug({ name: row.link_name, number: row.link_number, tail: null })),
    };
  });
}
