import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { readInstanceSettings, resolveSettings } from '../lib/instanceSettings.js';
import { slotsBetween } from '../lib/postingSchedule.js';

const router = Router();

const MAX_RANGE_DAYS = 62;

const querySchema = z
  .object({
    from: z.string().datetime(),
    to: z.string().datetime(),
    social_account_id: z.coerce.number().int().positive().optional(),
  })
  .refine((q) => new Date(q.to) > new Date(q.from), { message: 'to must be after from' })
  .refine((q) => new Date(q.to) - new Date(q.from) <= MAX_RANGE_DAYS * 24 * 60 * 60 * 1000, {
    message: `the range can be at most ${MAX_RANGE_DAYS} days`,
  });

// The posting-schedule slots that fall in a date range, per channel, each marked taken when a
// scheduled post already sits at that moment. The calendar draws the free ones as open slots and
// the composer reads the next free one. Times are computed here, in the team timezone, so
// daylight saving is handled in one place.
router.get(
  '/',
  validate(querySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { from, to, social_account_id } = res.locals.query;
    const fromMs = new Date(from).getTime();
    const toMs = new Date(to).getTime();
    const { timezone } = resolveSettings(await readInstanceSettings());

    const params = [];
    let where = 'jsonb_array_length(posting_schedule) > 0';
    if (social_account_id) {
      params.push(social_account_id);
      where += ` AND id = $${params.length}`;
    }
    const accounts = await pool.query(`SELECT id, posting_schedule FROM social_accounts WHERE ${where} ORDER BY id`, params);
    if (accounts.rows.length === 0) return res.json({ timezone, slots: [] });

    const posts = await pool.query(
      `SELECT social_account_id, scheduled_for FROM posts
       WHERE social_account_id = ANY($1) AND status IN ('scheduled', 'posting')
         AND scheduled_for >= $2 AND scheduled_for < $3`,
      [accounts.rows.map((a) => a.id), from, to]
    );
    const taken = new Set(posts.rows.map((p) => `${p.social_account_id}:${new Date(p.scheduled_for).getTime()}`));

    const slots = [];
    for (const account of accounts.rows) {
      for (const at of slotsBetween(account.posting_schedule, timezone, fromMs, toMs)) {
        slots.push({ social_account_id: account.id, at: new Date(at).toISOString(), taken: taken.has(`${account.id}:${at}`) });
      }
    }
    slots.sort((a, b) => a.at.localeCompare(b.at) || String(a.social_account_id).localeCompare(String(b.social_account_id)));
    res.json({ timezone, slots });
  })
);

export default router;
