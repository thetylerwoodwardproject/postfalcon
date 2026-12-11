import { Router } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { uploadMedia } from '../middleware/upload.js';
import { deleteMedia } from '../lib/storage.js';
import { discardStagedFiles } from '../lib/remoteMedia.js';
import { addUploadsToLibrary } from '../lib/mediaLibrary.js';

// The team's media library: photos and videos already used in posts (kept automatically, see
// lib/mediaLibrary.js) plus anything uploaded straight here. Everyone reads; editors add, rename
// and delete. Attaching an item to a post is `library_media_ids` on POST /api/v1/posts.
const router = Router();

const MAX_UPLOADS_AT_ONCE = 20;
const COLUMNS = 'id, url, media_type, name, alt_text, size_bytes, created_at';

const listSchema = z.object({
  type: z.enum(['image', 'video']).optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(48),
  offset: z.coerce.number().int().min(0).default(0),
});

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    alt_text: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'no fields to update' });

router.get(
  '/',
  validate(listSchema, 'query'),
  asyncHandler(async (req, res) => {
    const { type, q, limit, offset } = res.locals.query;
    const where = [];
    const params = [];
    if (type) {
      params.push(type);
      where.push(`media_type = $${params.length}`);
    }
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(name ILIKE $${params.length} OR alt_text ILIKE $${params.length})`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await pool.query(`SELECT count(*)::int AS n FROM media_library ${clause}`, params);
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM media_library ${clause}
       ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );
    res.json({ items: rows, total: total.rows[0].n });
  })
);

router.post(
  '/',
  uploadMedia.array('media', MAX_UPLOADS_AT_ONCE),
  asyncHandler(async (req, res) => {
    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ error: 'Attach one or more photos or videos as `media`.' });
    }
    try {
      res.status(201).json({ items: await addUploadsToLibrary(req.user.id, files) });
    } catch (err) {
      await discardStagedFiles(files);
      throw err;
    }
  })
);

router.patch(
  '/:id',
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    const fields = [];
    const values = [];
    if (req.body.name !== undefined) {
      values.push(req.body.name);
      fields.push(`name = $${values.length}`);
    }
    if (req.body.alt_text !== undefined) {
      values.push(req.body.alt_text || null);
      fields.push(`alt_text = $${values.length}`);
    }
    values.push(id);
    const { rows } = await pool.query(
      `UPDATE media_library SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING ${COLUMNS}`,
      values
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not found' });
    res.json(rows[0]);
  })
);

// Posts that used the item hold their own copies, so removing it never touches them.
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
    const { rows } = await pool.query('DELETE FROM media_library WHERE id = $1 RETURNING url', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'not found' });
    await deleteMedia(path.basename(rows[0].url));
    res.status(204).end();
  })
);

export default router;
