// The front page's first answer, tidied exactly as onboarding tidies its own words box (answers-v2.schema.ts), so the
// words look the same wherever they are shown next.
import { z } from 'zod';
import { REASON_DRAFT_MAX_LEN, charCount } from '@rsn/shared';

export const reasonDraftText = z.string()
  .transform((s) => s.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim())
  .refine((s) => s.length > 0, { message: 'Tell us who you would like to meet.' })
  .refine((s) => charCount(s) <= REASON_DRAFT_MAX_LEN, { message: `Keep this under ${REASON_DRAFT_MAX_LEN} characters.` });
