import { Router } from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { uploadMedia } from '../middleware/upload.js';
import { storeUploadedFiles, copyMedia, deleteMedia, mediaUrl } from '../lib/storage.js';
import { downloadAllMedia, discardStagedFiles } from '../lib/remoteMedia.js';
import { logProductEvent } from '../lib/activityLog.js';
import { cloneMedia } from '../lib/postMedia.js';
import { addFilesToLibrary, copyLibraryItems } from '../lib/mediaLibrary.js';
import { readInstanceSettings, resolveSettings } from '../lib/instanceSettings.js';
import { nextFreeSlot, takenSlots } from '../lib/postingSchedule.js';

const router = Router();

const STATUSES = ['draft', 'scheduled', 'posting', 'posted', 'failed', 'canceled'];
const REPEAT_INTERVALS = ['daily', 'weekly', 'monthly'];
const MAX_MEDIA_PER_POST = 10;
// Media can be added to, removed from, or relabelled on a post until the scheduler picks it up.
const MEDIA_LOCKED_STATUSES = ['posting', 'posted'];

const futureDateRefinement = (val) => !val || new Date(val).getTime() > Date.now();
const futureDateMessage = { message: 'must be in the future' };

// "Post now": queued as scheduled for this moment, so the per-minute scheduler publishes it on
// its next run (within a minute). Deliberately not published inline from the request: the
// scheduler doesn't lock rows, so publishing from two places could send a post twice. Arrives
// as a boolean in JSON bodies, or "true"/"false" in multipart creates.
const publishNow = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]).optional();
const notBothNowAndLater = [
  (d) => !(d.publish_now && d.scheduled_for),
  { message: "publish_now can't be combined with scheduled_for" },
];

// social_account_ids accepts a JSON array, a repeated multipart field, or a single value.
const accountIds = z
  .union([
    z.array(z.coerce.number().int().positive()).min(1).max(30),
    z.coerce.number().int().positive().transform((n) => [n]),
  ])
  .optional();

// media_urls: images/videos for the server to download and attach (lib/remoteMedia.js), for
// callers that can't send a multipart upload (MCP connectors, scripts). A JSON array, a
// repeated multipart field, or a single URL. They're attached after any uploaded files.
const mediaUrls = z
  .preprocess((v) => {
    if (typeof v !== 'string') return v;
    if (v.trim().startsWith('[')) {
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }
    return [v];
  }, z.array(z.string().url().max(2000)).max(MAX_MEDIA_PER_POST))
  .optional();

// library_media_ids: items from the media library (lib/mediaLibrary.js) to attach, each as its own
// copy. A JSON array, a repeated multipart field, or a single id. Attached after files and links.
const libraryMediaIds = z
  .preprocess((v) => {
    if (typeof v !== 'string') return v;
    if (v.trim().startsWith('[')) {
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }
    return [v];
  }, z.array(z.coerce.number().int().positive()).max(MAX_MEDIA_PER_POST))
  .optional();

// Per-platform post settings arrive as a JSON string in multipart creates, or as an object
// in JSON bodies.
function jsonOptions(schema) {
  return z
    .preprocess((v) => {
      if (typeof v !== 'string') return v;
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }, schema)
    .optional();
}

const TIKTOK_PRIVACY_LEVELS = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

// TikTok's Content Sharing Guidelines make these the user's explicit choice per post (see
// lib/platforms/tiktok.js resolvePostInfo).
const tiktokOptions = jsonOptions(
  z
    .object({
      privacy_level: z.enum(TIKTOK_PRIVACY_LEVELS).optional(),
      allow_comment: z.boolean().default(false),
      allow_duet: z.boolean().default(false),
      allow_stitch: z.boolean().default(false),
      brand_organic: z.boolean().default(false),
      brand_content: z.boolean().default(false),
    })
    .refine((o) => !(o.brand_content && o.privacy_level === 'SELF_ONLY'), {
      message: 'branded content cannot be private',
    })
);

// YouTube's upload settings, chosen per post in the composer (see lib/platforms/youtube.js).
const youtubeOptions = jsonOptions(
  z.object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((t) => !/[<>]/.test(t), { message: "can't contain < or >" })
      .optional(),
    privacy_status: z.enum(['public', 'unlisted', 'private']).optional(),
    made_for_kids: z.boolean().default(false),
  })
);

// Lemmy posts need a title (else the first line of the text is used) and can carry a link.
const lemmyOptions = jsonOptions(
  z.object({
    title: z.string().trim().min(1).max(200).optional(),
    url: z.string().url().max(2000).optional(),
    nsfw: z.boolean().default(false),
  })
);

// Which request field carries each platform's per-post settings. A cross-post stores each
// platform's settings only on that platform's posts.
const PLATFORM_OPTION_FIELDS = { tiktok: 'tiktok_options', youtube: 'youtube_options', lemmy: 'lemmy_options' };

function platformOptionsFor(platform, body) {
  const field = PLATFORM_OPTION_FIELDS[platform];
  return field && body[field] ? { [platform]: body[field] } : {};
}

const createPostSchema = z
  .object({
    social_account_id: z.coerce.number().int().positive().optional(),
    social_account_ids: accountIds,
    content: z.string().trim().min(1).max(10000),
    scheduled_for: z.string().datetime().optional().refine(futureDateRefinement, futureDateMessage),
    repeat_interval: z.enum(REPEAT_INTERVALS).optional(),
    repeat_until: z.string().datetime().optional().refine(futureDateRefinement, futureDateMessage),
    alt_texts: z.string().optional(),
    media_urls: mediaUrls,
    library_media_ids: libraryMediaIds,
    publish_now: publishNow,
    // true = take each channel's next free posting-schedule slot (Settings -> Accounts -> posting schedule)
    queue: publishNow,
    tiktok_options: tiktokOptions,
    youtube_options: youtubeOptions,
    lemmy_options: lemmyOptions,
    // The feed article this post shares (Feeds page -> Share); only recorded, never required.
    feed_item_id: z.coerce.number().int().positive().optional(),
  })
  .refine((d) => d.social_account_id || (d.social_account_ids && d.social_account_ids.length), {
    message: 'social_account_id or social_account_ids is required',
  })
  .refine(...notBothNowAndLater)
  .refine((d) => !(d.queue && (d.scheduled_for || d.publish_now)), {
    message: "queue can't be combined with scheduled_for or publish_now",
  })
  .refine((d) => !d.repeat_interval || d.scheduled_for || d.publish_now || d.queue, {
    message: 'repeat_interval needs a scheduled_for',
  })
  .transform(({ publish_now, ...d }) => (publish_now ? { ...d, scheduled_for: new Date().toISOString() } : d));

const updatePostSchema = z
  .object({
    content: z.string().trim().min(1).max(10000).optional(),
    scheduled_for: z.string().datetime().nullable().optional().refine(futureDateRefinement, futureDateMessage),
    status: z.enum(STATUSES).optional(),
    repeat_interval: z.enum(REPEAT_INTERVALS).nullable().optional(),
    repeat_until: z.string().datetime().nullable().optional().refine(futureDateRefinement, futureDateMessage),
    publish_now: publishNow,
    tiktok_options: tiktokOptions,
    youtube_options: youtubeOptions,
    lemmy_options: lemmyOptions,
  })
  .refine((data) => Object.keys(data).some((k) => k !== 'publish_now' || data.publish_now), {
    message: 'no fields to update',
  })
  .refine(...notBothNowAndLater)
  .refine((d) => !(d.publish_now && d.status && d.status !== 'scheduled'), {
    message: "publish_now can't be combined with that status",
  })
  .transform(({ publish_now, ...d }) =>
    publish_now ? { ...d, status: 'scheduled', scheduled_for: new Date().toISOString() } : d
  );

const addMediaSchema = z.object({
  alt_texts: z.string().optional(),
  media_urls: mediaUrls,
  library_media_ids: libraryMediaIds,
});

// Where a duplicate goes: the same channel when none are named, else a draft on each one named.
const duplicatePostSchema = z.object({
  social_account_ids: accountIds,
});

const updateMediaSchema = z.object({
  alt_text: z.string().trim().max(1000).nullable(),
});

const reorderMediaSchema = z.object({
  media_ids: z.array(z.coerce.number().int().positive()).max(MAX_MEDIA_PER_POST),
});

// alt_texts is a JSON array of strings, matched by index to the uploaded files followed by the
// media_urls. A malformed payload is ignored rather than failing the post.
function parseAltTexts(altTexts) {
  if (!altTexts) return [];
  try {
    const parsed = JSON.parse(altTexts);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function cleanAltText(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 1000) : null;
}

function mediaTypeOf(file) {
  return file.mimetype.startsWith('video/') ? 'video' : 'image';
}

async function copyMediaFile(url) {
  return mediaUrl(await copyMedia(path.basename(url)));
}

function parseId(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'invalid id' });
    return null;
  }
  return id;
}

async function attachMedia(posts) {
  if (posts.length === 0) return posts;
  const mediaResult = await pool.query('SELECT * FROM post_media WHERE post_id = ANY($1) ORDER BY position', [
    posts.map((p) => p.id),
  ]);
  const byPost = new Map();
  for (const row of mediaResult.rows) {
    if (!byPost.has(row.post_id)) byPost.set(row.post_id, []);
    byPost.get(row.post_id).push(row);
  }
  for (const post of posts) {
    post.media = byPost.get(post.id) || [];
  }
  return posts;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { status, social_account_id } = req.query;
    // The team's posts: everyone on the server works on the same calendar (lib/roles.js).
    const params = [];
    let query = `
      SELECT posts.*, social_accounts.platform, social_accounts.display_name AS account_display_name
      FROM posts
      JOIN social_accounts ON social_accounts.id = posts.social_account_id
      WHERE TRUE
    `;
    if (status) {
      const statuses = String(status)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (statuses.length === 1) {
        params.push(statuses[0]);
        query += ` AND posts.status = $${params.length}`;
      } else if (statuses.length > 1) {
        params.push(statuses);
        query += ` AND posts.status = ANY($${params.length})`;
      }
    }
    if (social_account_id) {
      params.push(social_account_id);
      query += ` AND posts.social_account_id = $${params.length}`;
    }
    query += ' ORDER BY posts.scheduled_for NULLS LAST, posts.created_at DESC';
    const result = await pool.query(query, params);
    res.json(await attachMedia(result.rows));
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const result = await pool.query('SELECT * FROM posts WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const [post] = await attachMedia(result.rows);
    res.json(post);
  })
);

// Duplicate a post (any status) as a new draft: same text, platform options and its own copies of
// the media. By default it lands on the same channel; `social_account_ids` puts a draft on each of
// those channels instead (any platform, not just the original's). Schedule, repeat settings, status
// history and metrics are not carried over; a cross-posted post duplicates only this channel's post.
router.post(
  '/:id/duplicate',
  validate(duplicatePostSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const { rows } = await pool.query(
      'SELECT social_account_id, content, platform_options FROM posts WHERE id = $1',
      [id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not found' });
    const src = rows[0];

    const requested = [...new Set(req.body.social_account_ids ?? [src.social_account_id])];
    const { rows: targets } = await pool.query('SELECT id, platform FROM social_accounts WHERE id = ANY($1)', [requested]);
    const known = new Map(targets.map((t) => [Number(t.id), t.platform]));
    const targetIds = requested.filter((t) => known.has(Number(t)));
    if (targetIds.length === 0 || (req.body.social_account_ids && targetIds.length !== requested.length)) {
      return res.status(400).json({ error: 'invalid social_account_ids' });
    }

    const groupId = targetIds.length > 1 ? crypto.randomUUID() : null;
    const created = [];
    for (const accId of targetIds) {
      // The same channel keeps every setting. Another channel gets only its own platform's, since
      // they're stored per platform.
      const platform = known.get(Number(accId));
      const options =
        Number(accId) === Number(src.social_account_id)
          ? (src.platform_options ?? {})
          : src.platform_options?.[platform]
            ? { [platform]: src.platform_options[platform] }
            : {};
      const { rows: inserted } = await pool.query(
        `INSERT INTO posts (user_id, social_account_id, content, status, platform_options, crosspost_group_id)
         VALUES ($1, $2, $3, 'draft', $4, $5)
         RETURNING *`,
        [req.user.id, accId, src.content, options, groupId]
      );
      await cloneMedia(id, inserted[0].id);
      created.push(inserted[0]);
    }
    await logProductEvent(req.user.id, 'post_created', {
      postId: created[0].id,
      status: 'draft',
      channels: created.length,
      duplicatedFrom: id,
    }).catch((err) => req.log.error({ err }, 'failed to record product event'));
    const full = await attachMedia(created);
    if (groupId) return res.status(201).json({ crosspost_group_id: groupId, posts: full });
    res.status(201).json(full[0]);
  })
);

router.post(
  '/',
  uploadMedia.array('media', MAX_MEDIA_PER_POST),
  validate(createPostSchema),
  asyncHandler(async (req, res) => {
    const {
      social_account_id,
      social_account_ids,
      content,
      scheduled_for,
      repeat_interval,
      repeat_until,
      alt_texts,
      media_urls,
      library_media_ids,
      queue,
      feed_item_id,
    } = req.body;
    const uploaded = req.files || [];
    const reject = async (status, body) => {
      await discardStagedFiles(uploaded);
      return res.status(status).json(body);
    };

    const requestedIds = [...new Set(social_account_ids ?? [social_account_id])];
    const owned = await pool.query(
      'SELECT id, platform, display_name, posting_schedule FROM social_accounts WHERE id = ANY($1)',
      [requestedIds]
    );
    const targetIds = owned.rows.map((r) => r.id);
    const platformById = new Map(owned.rows.map((r) => [r.id, r.platform]));
    if (targetIds.length === 0) {
      return reject(400, { error: 'invalid social_account_id' });
    }

    // Queueing: every channel needs a posting schedule with a free slot, checked before any file
    // is stored. The slot itself is picked again under a lock at insert time.
    let timezone = 'UTC';
    if (queue) {
      timezone = resolveSettings(await readInstanceSettings()).timezone;
      for (const account of owned.rows) {
        if (!account.posting_schedule?.length) {
          return reject(400, {
            error: 'no_posting_schedule',
            message: `${account.display_name} has no posting schedule yet. Add days and times to it on the Accounts page, or pick a time.`,
          });
        }
        if (nextFreeSlot(account.posting_schedule, timezone, await takenSlots(pool, account.id)) === null) {
          return reject(409, { error: 'no_free_slot', message: `${account.display_name} has no free posting slot coming up.` });
        }
      }
    }

    if (uploaded.length + (media_urls?.length ?? 0) + (library_media_ids?.length ?? 0) > MAX_MEDIA_PER_POST) {
      return reject(400, { error: `A post can have up to ${MAX_MEDIA_PER_POST} media files.` });
    }

    const altTextList = parseAltTexts(alt_texts);
    const status = scheduled_for || queue ? 'scheduled' : 'draft';
    const groupId = targetIds.length > 1 ? crypto.randomUUID() : null;
    const accountById = new Map(owned.rows.map((r) => [r.id, r]));

    const insertPost = (db, accId, platformOptions, when) =>
      db.query(
        `INSERT INTO posts
           (user_id, social_account_id, content, status, scheduled_for, repeat_interval, repeat_until, crosspost_group_id,
            platform_options, feed_item_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, (SELECT id FROM feed_items WHERE id = $10))
         RETURNING *`,
        [req.user.id, accId, content, status, when, repeat_interval ?? null, repeat_until ?? null, groupId, platformOptions, feed_item_id ?? null]
      );

    // Take the channel's next free slot. One transaction under a per-channel lock, so two people
    // queueing at the same moment can't end up on the same slot.
    const insertQueued = async (accId, platformOptions) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`queue:${accId}`]);
        const slot = nextFreeSlot(accountById.get(accId).posting_schedule, timezone, await takenSlots(client, accId));
        if (slot === null) throw Object.assign(new Error('no free posting slot'), { status: 409 });
        const { rows } = await insertPost(client, accId, platformOptions, new Date(slot).toISOString());
        await client.query('COMMIT');
        return rows[0];
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    };
    let files = uploaded;
    try {
      files = [...uploaded, ...(await downloadAllMedia(media_urls ?? []))];
    } catch (err) {
      await discardStagedFiles(uploaded);
      throw err;
    }
    await storeUploadedFiles(files);
    // Library items come after the files and links, each as a fresh copy for this post.
    let fromLibrary;
    try {
      fromLibrary = await copyLibraryItems(library_media_ids ?? [], altTextList.slice(files.length).map(cleanAltText));
    } catch (err) {
      await Promise.all(files.map((f) => deleteMedia(f.filename)));
      throw err;
    }
    const baseMedia = [
      ...files.map((file, i) => ({
        url: mediaUrl(file.filename),
        media_type: mediaTypeOf(file),
        alt_text: cleanAltText(altTextList[i]),
      })),
      ...fromLibrary,
    ].map((m, position) => ({ url: m.url, media_type: m.media_type, alt_text: m.alt_text, position }));
    // New uploads are kept in the media library too, for later posts.
    await addFilesToLibrary(req.user.id, files, files.map((_, i) => cleanAltText(altTextList[i])));

    const created = [];
    for (let n = 0; n < targetIds.length; n++) {
      const accId = targetIds[n];
      const platformOptions = platformOptionsFor(platformById.get(accId), req.body);
      const post = queue
        ? await insertQueued(accId, platformOptions)
        : (await insertPost(pool, accId, platformOptions, scheduled_for ?? null)).rows[0];
      for (const m of baseMedia) {
        // The first post keeps the uploaded files; the rest get their own copies so media
        // cleanup on one post can't delete a file another still references.
        const url = n === 0 ? m.url : await copyMediaFile(m.url);
        await pool.query(
          'INSERT INTO post_media (post_id, url, media_type, alt_text, position) VALUES ($1, $2, $3, $4, $5)',
          [post.id, url, m.media_type, m.alt_text, m.position]
        );
      }
      created.push(post);
    }

    await logProductEvent(req.user.id, 'post_created', {
      postId: created[0].id,
      status,
      channels: targetIds.length,
      hasMedia: baseMedia.length > 0,
      repeating: Boolean(repeat_interval),
      queued: Boolean(queue),
    }).catch((err) => req.log.error({ err }, 'failed to record product event'));

    const full = await attachMedia(created);
    if (groupId) {
      return res.status(201).json({ crosspost_group_id: groupId, posts: full });
    }
    res.status(201).json(full[0]);
  })
);

router.patch(
  '/:id',
  validate(updatePostSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const { content, scheduled_for, status, repeat_interval, repeat_until } = req.body;
    const fields = [];
    const values = [];
    let i = 1;
    if (content !== undefined) { fields.push(`content = $${i++}`); values.push(content); }
    if (scheduled_for !== undefined) { fields.push(`scheduled_for = $${i++}`); values.push(scheduled_for); }
    if (status !== undefined) { fields.push(`status = $${i++}`); values.push(status); }
    if (repeat_interval !== undefined) { fields.push(`repeat_interval = $${i++}`); values.push(repeat_interval); }
    if (repeat_until !== undefined) { fields.push(`repeat_until = $${i++}`); values.push(repeat_until); }
    const optionUpdates = Object.assign(
      {},
      ...Object.keys(PLATFORM_OPTION_FIELDS).map((platform) => platformOptionsFor(platform, req.body))
    );
    if (Object.keys(optionUpdates).length > 0) {
      fields.push(`platform_options = platform_options || $${i++}::jsonb`);
      values.push(optionUpdates);
    }
    values.push(id);

    const result = await pool.query(
      `UPDATE posts SET ${fields.join(', ')} WHERE id = $${i} RETURNING *`,
      values
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'not found' });
    const [post] = await attachMedia(result.rows);

    // Only fires when the client explicitly set status to 'scheduled' in this request —
    // not on every edit of an already-scheduled post's content.
    if (status === 'scheduled') {
      await logProductEvent(req.user.id, 'post_scheduled', {
        postId: post.id,
        socialAccountId: post.social_account_id,
      }).catch((err) => req.log.error({ err }, 'failed to record product event'));
    }

    res.json(post);
  })
);

// Loads the team's post for a media change: 404 for a missing one, 409 once
// the scheduler has it. Sends the response itself and returns null when the change can't go ahead.
async function editablePost(req, res, id) {
  const { rows } = await pool.query('SELECT id, status FROM posts WHERE id = $1', [id]);
  if (rows.length === 0) {
    res.status(404).json({ error: 'not found' });
    return null;
  }
  if (MEDIA_LOCKED_STATUSES.includes(rows[0].status)) {
    res.status(409).json({
      error: 'post_not_editable',
      message: "Media can't be changed on a post that's publishing or already published.",
    });
    return null;
  }
  return rows[0];
}

async function fullPost(id) {
  const { rows } = await pool.query('SELECT * FROM posts WHERE id = $1', [id]);
  const [post] = await attachMedia(rows);
  return post;
}

// Adds images/videos to an existing post: uploaded as multipart `media`, and/or named by URL in
// `media_urls`, appended after what the post already has. Answers with the whole post.
router.post(
  '/:id/media',
  uploadMedia.array('media', MAX_MEDIA_PER_POST),
  validate(addMediaSchema),
  asyncHandler(async (req, res) => {
    const uploaded = req.files || [];
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      await discardStagedFiles(uploaded);
      return res.status(400).json({ error: 'invalid id' });
    }
    const post = await editablePost(req, res, id);
    if (!post) return discardStagedFiles(uploaded);

    const urls = req.body.media_urls ?? [];
    const libraryIds = req.body.library_media_ids ?? [];
    const adding = uploaded.length + urls.length + libraryIds.length;
    if (adding === 0) {
      return res.status(400).json({ error: 'Attach a file as `media`, or give `media_urls` or `library_media_ids`.' });
    }
    const { rows: existing } = await pool.query(
      'SELECT count(*)::int AS n, coalesce(max(position), -1)::int AS last FROM post_media WHERE post_id = $1',
      [id]
    );
    if (existing[0].n + adding > MAX_MEDIA_PER_POST) {
      await discardStagedFiles(uploaded);
      return res.status(400).json({
        error: `A post can have up to ${MAX_MEDIA_PER_POST} media files (this one has ${existing[0].n}).`,
      });
    }

    let files = uploaded;
    try {
      files = [...uploaded, ...(await downloadAllMedia(urls))];
    } catch (err) {
      await discardStagedFiles(uploaded);
      throw err;
    }
    await storeUploadedFiles(files);

    const altTextList = parseAltTexts(req.body.alt_texts);
    let fromLibrary;
    try {
      fromLibrary = await copyLibraryItems(libraryIds, altTextList.slice(files.length).map(cleanAltText));
    } catch (err) {
      await Promise.all(files.map((f) => deleteMedia(f.filename)));
      throw err;
    }
    await addFilesToLibrary(req.user.id, files, files.map((_, i) => cleanAltText(altTextList[i])));
    const attach = [
      ...files.map((f, i) => ({ url: mediaUrl(f.filename), media_type: mediaTypeOf(f), alt_text: cleanAltText(altTextList[i]) })),
      ...fromLibrary,
    ];
    for (let i = 0; i < attach.length; i++) {
      await pool.query(
        'INSERT INTO post_media (post_id, url, media_type, alt_text, position) VALUES ($1, $2, $3, $4, $5)',
        [id, attach[i].url, attach[i].media_type, attach[i].alt_text, existing[0].last + 1 + i]
      );
    }
    res.status(201).json(await fullPost(id));
  })
);

// Sets the order of a post's media: media_ids lists every one of its media ids, first to last.
router.put(
  '/:id/media/order',
  validate(reorderMediaSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    if (!(await editablePost(req, res, id))) return;
    const ids = req.body.media_ids;
    const { rows } = await pool.query('SELECT id FROM post_media WHERE post_id = $1', [id]);
    const current = new Set(rows.map((r) => Number(r.id)));
    if (ids.length !== current.size || new Set(ids).size !== ids.length || !ids.every((m) => current.has(m))) {
      return res.status(400).json({ error: "media_ids must list each of this post's media ids exactly once." });
    }
    await pool.query(
      'UPDATE post_media SET position = o.ord - 1 FROM unnest($1::bigint[]) WITH ORDINALITY AS o(id, ord) WHERE post_media.id = o.id AND post_media.post_id = $2',
      [ids, id]
    );
    res.json(await fullPost(id));
  })
);

router.patch(
  '/:id/media/:mediaId',
  validate(updateMediaSchema),
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const mediaId = Number(req.params.mediaId);
    if (!Number.isInteger(mediaId)) return res.status(400).json({ error: 'invalid media id' });
    if (!(await editablePost(req, res, id))) return;
    const result = await pool.query('UPDATE post_media SET alt_text = $1 WHERE id = $2 AND post_id = $3 RETURNING *', [
      req.body.alt_text || null,
      mediaId,
      id,
    ]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'not found' });
    res.json(result.rows[0]);
  })
);

router.delete(
  '/:id/media/:mediaId',
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const mediaId = Number(req.params.mediaId);
    if (!Number.isInteger(mediaId)) return res.status(400).json({ error: 'invalid media id' });
    if (!(await editablePost(req, res, id))) return;
    const result = await pool.query('DELETE FROM post_media WHERE id = $1 AND post_id = $2 RETURNING url', [
      mediaId,
      id,
    ]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'not found' });
    await deleteMedia(path.basename(result.rows[0].url));
    res.status(204).end();
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;

    const mediaRows = await pool.query('SELECT url FROM post_media WHERE post_id = $1', [id]);

    const result = await pool.query('DELETE FROM posts WHERE id = $1 RETURNING id', [id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'not found' });

    await Promise.all(
      mediaRows.rows.map((row) => deleteMedia(path.basename(row.url)))
    );

    await logProductEvent(req.user.id, 'post_deleted', { postId: id }).catch((err) =>
      req.log.error({ err }, 'failed to record product event')
    );

    res.status(204).end();
  })
);

export default router;
