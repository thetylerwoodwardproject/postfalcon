import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logProductEvent } from '../lib/activityLog.js';
import { createFeed, discoverFeed, faviconUrl, FeedError, refreshFeed, removeFeedFiles } from '../lib/feeds.js';

// Feeds the team follows (lib/feeds.js). Feeds, items and rules are the team's, not per user.
// Mounted at /api/v1/feeds (app.js), so API tokens, OAuth connectors and the MCP tools reach it as well as the
// web app: reads for everyone, adding/changing/removing feeds and refreshing needs an editor
// (writesNeed('editor')), and auto-share rules need a manager, since they publish on their own.
const router = Router();

const INTERVALS = [15, 30, 60, 180, 360, 720, 1440];

const tagList = z
  .array(z.string().trim().min(1).max(40))
  .max(20)
  .transform((tags) => [...new Set(tags.map((t) => t.toLowerCase()))]);
const wordList = z
  .array(z.string().trim().min(1).max(80))
  .max(50)
  .transform((words) => [...new Set(words)]);

const createSchema = z.object({
  url: z.string().trim().min(3).max(2000),
  tags: tagList.optional(),
  check_every_minutes: z.number().int().refine((n) => INTERVALS.includes(n), 'unsupported interval').optional(),
});

const updateSchema = z
  .object({
    name: z.string().trim().max(120).nullable().optional(),
    tags: tagList.optional(),
    active: z.boolean().optional(),
    check_every_minutes: z.number().int().refine((n) => INTERVALS.includes(n), 'unsupported interval').optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'no fields to update' });

const itemsQuery = z.object({
  feed: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(40).optional(),
  shared: z.enum(['yes', 'no']).optional(),
  // Polling: only articles that arrived after this one (oldest first, so a caller can walk forward
  // and remember the last id), or published since a time.
  after_id: z.coerce.number().int().min(0).optional(),
  since: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});

const ruleSchema = z.object({
  name: z.string().trim().max(120).default(''),
  keywords: wordList.default([]),
  exclude_keywords: wordList.default([]),
  social_account_ids: z.array(z.coerce.number().int().positive()).min(1).max(30),
  action: z.enum(['draft', 'queue', 'now']).default('draft'),
  template: z.string().trim().min(1).max(1000).default('{title}\n\n{url}'),
  active: z.boolean().default(true),
});
const ruleUpdateSchema = ruleSchema.partial().refine((d) => Object.keys(d).length > 0, { message: 'no fields to update' });

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const present = (row) => ({
  id: Number(row.id),
  url: row.url,
  site_url: row.site_url,
  title: row.title,
  name: row.name,
  display_name: row.name || row.title,
  description: row.description,
  favicon_url: faviconUrl(row.favicon),
  tags: row.tags,
  active: row.active,
  check_every_minutes: row.check_every_minutes,
  last_checked_at: row.last_checked_at,
  last_success_at: row.last_success_at,
  last_error: row.last_error,
  error_count: row.error_count,
  created_at: row.created_at,
  ...(row.item_count !== undefined && { item_count: Number(row.item_count), shared_count: Number(row.shared_count), rule_count: Number(row.rule_count), latest_item_at: row.latest_item_at }),
});

const FEED_LIST_SQL = `
  SELECT f.*,
    (SELECT count(*) FROM feed_items i WHERE i.feed_id = f.id) AS item_count,
    (SELECT count(DISTINCT i.id) FROM feed_items i JOIN posts p ON p.feed_item_id = i.id WHERE i.feed_id = f.id) AS shared_count,
    (SELECT count(*) FROM feed_rules r WHERE r.feed_id = f.id AND r.active) AS rule_count,
    (SELECT max(i.published_at) FROM feed_items i WHERE i.feed_id = f.id) AS latest_item_at
  FROM feeds f`;

async function loadFeed(id) {
  const { rows } = await pool.query(`${FEED_LIST_SQL} WHERE f.id = $1`, [id]);
  return rows[0] ?? null;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows } = await pool.query(`${FEED_LIST_SQL} ORDER BY lower(coalesce(f.name, f.title)), f.id`);
    res.json(rows.map(present));
  })
);

router.post(
  '/',
  validate(createSchema),
  asyncHandler(async (req, res) => {
    let found;
    try {
      found = await discoverFeed(req.body.url);
    } catch (err) {
      if (err instanceof FeedError) return res.status(400).json({ error: err.code, message: err.message });
      throw err;
    }
    const existing = await pool.query('SELECT id FROM feeds WHERE url = $1', [found.feedUrl]);
    if (existing.rows[0]) {
      return res.status(409).json({ error: 'already_following', message: 'The team already follows that feed.', feed_id: Number(existing.rows[0].id) });
    }
    const feed = await createFeed({
      userId: req.user.id,
      feedUrl: found.feedUrl,
      feed: found.feed,
      headers: found.headers,
      tags: req.body.tags ?? [],
      checkEveryMinutes: req.body.check_every_minutes ?? 60,
    });
    await logProductEvent(req.user.id, 'feed_added', { feedId: feed.id }).catch((err) => req.log.error({ err }, 'failed to record product event'));
    res.status(201).json(present(await loadFeed(feed.id)));
  })
);

// Articles across every feed (or one, with ?feed=), newest first.
router.get(
  '/items',
  validate(itemsQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { feed, q, tag, shared, after_id, since, limit, offset } = res.locals.query;
    const where = [];
    const params = [];
    if (feed) {
      params.push(feed);
      where.push(`i.feed_id = $${params.length}`);
    }
    if (q) {
      params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`);
      where.push(`(i.title ILIKE $${params.length} OR i.summary ILIKE $${params.length})`);
    }
    if (tag) {
      params.push(tag.toLowerCase());
      where.push(`($${params.length} = ANY(f.tags) OR EXISTS (SELECT 1 FROM unnest(i.categories) c WHERE lower(c) = $${params.length}))`);
    }
    if (after_id !== undefined) {
      params.push(after_id);
      where.push(`i.id > $${params.length}`);
    }
    if (since) {
      params.push(since);
      where.push(`i.published_at >= $${params.length}`);
    }
    if (shared === 'yes') where.push('EXISTS (SELECT 1 FROM posts p WHERE p.feed_item_id = i.id)');
    if (shared === 'no') where.push('NOT EXISTS (SELECT 1 FROM posts p WHERE p.feed_item_id = i.id)');
    params.push(limit + 1, offset);
    const { rows } = await pool.query(
      `SELECT i.*, f.title AS feed_title, f.name AS feed_name, f.favicon AS feed_favicon,
         (SELECT count(*) FROM posts p WHERE p.feed_item_id = i.id) AS post_count
       FROM feed_items i JOIN feeds f ON f.id = i.feed_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY ${after_id !== undefined ? 'i.id ASC' : 'i.published_at DESC, i.id DESC'}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({
      items: rows.slice(0, limit).map((r) => ({
        id: Number(r.id),
        feed_id: Number(r.feed_id),
        feed_name: r.feed_name || r.feed_title,
        feed_favicon_url: faviconUrl(r.feed_favicon),
        url: r.url,
        title: r.title,
        summary: r.summary,
        image_url: r.image_url,
        author: r.author,
        categories: r.categories,
        audio_url: r.audio_url,
        published_at: r.published_at,
        post_count: Number(r.post_count),
      })),
      has_more: rows.length > limit,
      // The cursor for the next poll: pass it back as after_id (null when nothing came back).
      last_id: rows.length ? Number(rows[Math.min(rows.length, limit) - 1].id) : null,
    });
  })
);

// ---- auto-share rules (managers). Registered before /:id so "rules" isn't read as an id. ----

async function ownAccountIds(ids) {
  const { rows } = await pool.query('SELECT id FROM social_accounts WHERE id = ANY($1)', [ids]);
  return rows.map((r) => r.id);
}

const presentRule = (r) => ({
  id: Number(r.id),
  feed_id: Number(r.feed_id),
  name: r.name,
  keywords: r.keywords,
  exclude_keywords: r.exclude_keywords,
  social_account_ids: r.social_account_ids.map(Number),
  action: r.action,
  template: r.template,
  active: r.active,
  last_fired_at: r.last_fired_at,
  fired_count: r.fired_count,
  created_at: r.created_at,
});

router.patch(
  '/rules/:ruleId',
  requireRole('manager'),
  validate(ruleUpdateSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.ruleId);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const body = { ...req.body };
    if (body.social_account_ids) {
      body.social_account_ids = await ownAccountIds(body.social_account_ids);
      if (body.social_account_ids.length === 0) return res.status(400).json({ error: 'invalid_accounts', message: 'Pick at least one connected account.' });
    }
    const sets = [];
    const params = [id];
    for (const [key, value] of Object.entries(body)) {
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    const { rows } = await pool.query(`UPDATE feed_rules SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    res.json(presentRule(rows[0]));
  })
);

router.delete(
  '/rules/:ruleId',
  requireRole('manager'),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.ruleId);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const { rowCount } = await pool.query('DELETE FROM feed_rules WHERE id = $1', [id]);
    if (!rowCount) return res.status(404).json({ error: 'not found' });
    res.status(204).end();
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const feed = await loadFeed(id);
    if (!feed) return res.status(404).json({ error: 'not found' });
    res.json(present(feed));
  })
);

router.patch(
  '/:id',
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const body = { ...req.body };
    if ('name' in body && !body.name) body.name = null;
    const sets = [];
    const params = [id];
    for (const [key, value] of Object.entries(body)) {
      params.push(value);
      sets.push(`${key} = $${params.length}`);
    }
    // Turning a feed back on, or checking it more often, clears the error back-off.
    if (body.active === true) sets.push('error_count = 0');
    const { rowCount } = await pool.query(`UPDATE feeds SET ${sets.join(', ')} WHERE id = $1`, params);
    if (!rowCount) return res.status(404).json({ error: 'not found' });
    res.json(present(await loadFeed(id)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const { rows } = await pool.query('DELETE FROM feeds WHERE id = $1 RETURNING favicon', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    await removeFeedFiles(rows[0]);
    res.status(204).end();
  })
);

router.post(
  '/:id/refresh',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const { rows } = await pool.query('SELECT * FROM feeds WHERE id = $1', [id]);
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    const result = await refreshFeed(rows[0]);
    res.json({ ...result, feed: present(await loadFeed(id)) });
  })
);

router.get(
  '/:id/rules',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const { rows } = await pool.query('SELECT * FROM feed_rules WHERE feed_id = $1 ORDER BY id', [id]);
    res.json(rows.map(presentRule));
  })
);

router.post(
  '/:id/rules',
  requireRole('manager'),
  validate(ruleSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const feed = await pool.query('SELECT id FROM feeds WHERE id = $1', [id]);
    if (!feed.rows[0]) return res.status(404).json({ error: 'not found' });
    const accountIds = await ownAccountIds(req.body.social_account_ids);
    if (accountIds.length === 0) return res.status(400).json({ error: 'invalid_accounts', message: 'Pick at least one connected account.' });
    const b = req.body;
    const { rows } = await pool.query(
      `INSERT INTO feed_rules (feed_id, created_by, name, keywords, exclude_keywords, social_account_ids, action, template, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [id, req.user.id, b.name, b.keywords, b.exclude_keywords, accountIds, b.action, b.template, b.active]
    );
    res.status(201).json(presentRule(rows[0]));
  })
);

export default router;
