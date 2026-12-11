import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { mediaTypeForName } from './mediaTypes.js';

const STATUSES = ['draft', 'scheduled', 'posting', 'posted', 'failed', 'canceled'];

function textResult(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

// Builds a fresh McpServer with all of Postcaster's tools registered, each one just a thin call
// against Postcaster's own public REST API (the same one documented at /api-docs) — that's the
// one place tool behavior actually lives, whether this server ends up reached over stdio
// (mcp/server.js — a local process, run by Claude Desktop/Cursor/any client that spawns a
// command, authenticated with a token from POSTFALCON_API_TOKEN) or over the remote HTTP endpoint
// (routes/mcp.js — no local process needed, for ChatGPT/Claude.ai/any client that speaks
// Streamable HTTP, authenticated with the token straight off the caller's own Authorization
// header: a pf_ API token, or a pfo_ OAuth token from routes/oauth.js). Call sites differ only
// in where `token` comes from.
//
// localFiles: true only for mcp/server.js, which runs on the user's own machine, so a media
// item may name a file_path there. The remote endpoint never gets it: a path would be read off
// the Postcaster server's own disk.
export function createMcpServer({ baseUrl, token, localFiles = false }) {
  const jsonRequest = (path, method, body) =>
    apiRequest(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  async function apiRequest(path, options = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...options.headers,
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Postcaster API error (${res.status}): ${body}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  // One image or video to attach. A URL is downloaded by the Postcaster server (any public
  // http/https address); file_path (local MCP only) and data are uploaded by this process;
  // library_id names a file already in the media library (list_media_library), which the server copies.
  const mediaItem = z
    .object({
      library_id: z.coerce.number().int().positive().optional().describe('ID of a photo or video already in the media library (list_media_library)'),
      url: z.string().url().optional().describe('Public http(s) URL of the image or video; Postcaster downloads it'),
      ...(localFiles
        ? { file_path: z.string().optional().describe('Absolute path to an image or video file on this computer') }
        : {}),
      data: z
        .string()
        .optional()
        .describe(
          localFiles
            ? 'Base64-encoded file contents (prefer file_path or url for anything large)'
            : 'Base64-encoded file contents, for small images only (under about 70 KB); use url for anything larger'
        ),
      mime_type: z
        .string()
        .optional()
        .describe('e.g. image/png or video/mp4; needed with data, guessed from the file name for file_path'),
      alt_text: z.string().max(1000).optional().describe('Alt text describing the image for screen readers'),
    })
    .refine((m) => [m.library_id, m.url, m.file_path, m.data].filter(Boolean).length === 1, {
      message: localFiles ? 'give exactly one of library_id, url, file_path or data' : 'give exactly one of library_id, url or data',
    });
  const mediaList = z.array(mediaItem).max(10);

  // Turns media items into multipart fields on `form`: uploaded files first, then URLs, then library
  // items, with alt_texts in that same order (which is how the REST API pairs them up).
  async function appendMedia(form, media) {
    const uploads = [];
    const urls = [];
    const library = [];
    for (const item of media) {
      if (item.library_id) {
        library.push(item);
      } else if (item.url) {
        urls.push(item);
      } else if (item.file_path) {
        const type = item.mime_type || mediaTypeForName(item.file_path);
        if (!type) throw new Error(`Can't tell the file type of ${item.file_path}; pass mime_type`);
        const bytes = await fs.readFile(item.file_path);
        uploads.push({ item, blob: new Blob([bytes], { type }), name: path.basename(item.file_path) });
      } else {
        if (!item.mime_type) throw new Error('mime_type is required with data');
        const bytes = Buffer.from(item.data, 'base64');
        const ext = item.mime_type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
        uploads.push({ item, blob: new Blob([bytes], { type: item.mime_type }), name: `upload.${ext}` });
      }
    }
    for (const u of uploads) form.append('media', u.blob, u.name);
    for (const u of urls) form.append('media_urls', u.item.url);
    if (library.length) form.set('library_media_ids', JSON.stringify(library.map((m) => m.library_id)));
    form.set('alt_texts', JSON.stringify([...uploads.map((u) => u.item), ...urls, ...library].map((m) => m.alt_text || '')));
  }

  // Per-post TikTok and YouTube settings (posts.platform_options), the same ones the
  // composer's TikTok/YouTube panels set. Who can see a post is the user's own choice each
  // time (TikTok's Content Sharing Guidelines forbid picking it for them), so the
  // descriptions tell the assistant to use what the user said and to ask when they didn't.
  // Left out, the adapters fall back to private (TikTok SELF_ONLY, YouTube private).
  // Lemmy posts have a title (left out, the first line of the content is used) and can link out.
  const lemmyOptions = z.object({
    title: z.string().max(200).optional().describe('The Lemmy post title (max 200 characters)'),
    url: z.string().url().optional().describe('A link to attach to the post'),
    nsfw: z.boolean().optional().describe('Mark the post NSFW (default false)'),
  });

  const tiktokOptions = z
    .object({
      privacy_level: z
        .enum(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'])
        .optional()
        .describe(
          'Who can view the TikTok video: PUBLIC_TO_EVERYONE (Everyone), MUTUAL_FOLLOW_FRIENDS (Friends), ' +
            'FOLLOWER_OF_CREATOR (Followers) or SELF_ONLY (Only me). Use the audience the user asked for; ' +
            "if they didn't say, ask them. Left out, it posts as Only me."
        ),
      allow_comment: z.boolean().optional().describe('Let viewers comment (default false)'),
      allow_duet: z.boolean().optional().describe('Allow duets (default false)'),
      allow_stitch: z.boolean().optional().describe('Allow stitches (default false)'),
      brand_organic: z.boolean().optional().describe("Promotes the user's own brand or business (default false)"),
      brand_content: z
        .boolean()
        .optional()
        .describe('Paid partnership / branded content for a third party (default false; cannot be Only me)'),
    })
    .describe('TikTok settings; only used for TikTok accounts');
  const youtubeOptions = z
    .object({
      title: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .optional()
        .describe('Video title, up to 100 characters, no < or > (default: taken from the post text)'),
      privacy_status: z
        .enum(['public', 'unlisted', 'private'])
        .optional()
        .describe(
          "Video visibility. Use what the user asked for (e.g. public); if they didn't say, ask them. Left out, it uploads as private."
        ),
      made_for_kids: z.boolean().optional().describe('Made for kids, per YouTube/COPPA rules (default false)'),
    })
    .describe('YouTube settings; only used for YouTube accounts');

  const server = new McpServer({ name: 'postcaster', version: '1.0.0' });

  // Annotations tell a client (and the Claude/ChatGPT connector directories, which require
  // them) which tools only read, which change things, and which can't be undone.
  server.registerTool(
    'list_accounts',
    {
      title: 'List connected accounts',
      description: 'List the connected social media accounts available to post to',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => textResult(await apiRequest('/api/v1/social-accounts'))
  );

  server.registerTool(
    'list_media_library',
    {
      title: 'List media library',
      description:
        'List photos and videos in the media library: everything already used in a post, plus anything uploaded to it. ' +
        'Attach one to a post by passing its `id` as `library_id` in create_post or add_post_media `media`; the post gets its own copy.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        type: z.enum(['image', 'video']).optional().describe('Only photos or only videos'),
        query: z.string().optional().describe('Only items whose name or alt text contains this text'),
        limit: z.coerce.number().int().min(1).max(100).optional().describe('How many to return (default 48, newest first)'),
        offset: z.coerce.number().int().min(0).optional().describe('How many to skip, for the next page'),
      },
    },
    async ({ type, query, limit, offset }) => {
      const params = new URLSearchParams();
      if (type) params.set('type', type);
      if (query) params.set('q', query);
      if (limit) params.set('limit', String(limit));
      if (offset) params.set('offset', String(offset));
      const q = params.toString();
      return textResult(await apiRequest(`/api/v1/media-library${q ? `?${q}` : ''}`));
    }
  );

  server.registerTool(
    'get_analytics_summary',
    {
      title: 'Get analytics summary',
      description:
        "Get engagement totals, a 7-day views chart, and the top-performing post this week, aggregated across connected accounts. Coverage varies by platform — Telegram, TikTok, Pinterest, LinkedIn and Threads don't report post metrics.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => textResult(await apiRequest('/api/v1/analytics/summary'))
  );

  server.registerTool(
    'list_posts',
    {
      title: 'List posts',
      description: 'List posts, optionally filtered by status or connected account',
      inputSchema: {
        status: z.enum(STATUSES).optional().describe('Only return posts in this status'),
        social_account_id: z.coerce.number().optional().describe('Only return posts for this connected account'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ status, social_account_id }) => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (social_account_id) params.set('social_account_id', String(social_account_id));
      const query = params.toString() ? `?${params.toString()}` : '';
      return textResult(await apiRequest(`/api/v1/posts${query}`));
    }
  );

  server.registerTool(
    'create_post',
    {
      title: 'Create post',
      description:
        'Create a new post: saved as a draft, scheduled for a specific time, added to the queue (the account\'s next free ' +
        'posting-schedule slot), or published right away. ' +
        'Attach up to 10 images or videos with `media` (Instagram, Pinterest, TikTok and YouTube need one). ' +
        'For a TikTok or YouTube account, set who can see it with tiktok_options.privacy_level / ' +
        "youtube_options.privacy_status as the user asked (e.g. PUBLIC_TO_EVERYONE / public); if they didn't say, ask.",
      // Publishing reaches a public social network (openWorldHint) and can't be taken back, so it
      // counts as destructive: the connector directories require every tool to be either
      // readOnlyHint or destructiveHint true, and clients then ask before running it.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        social_account_id: z.coerce.number().describe('The connected account to post to (use list_accounts to find one)'),
        content: z.string().min(1).describe('The text content of the post'),
        scheduled_for: z
          .string()
          .datetime()
          .optional()
          .describe('ISO 8601 UTC datetime to schedule the post for; omit to save as a draft instead'),
        publish_now: z
          .boolean()
          .optional()
          .describe('true to publish immediately (within a minute) instead of scheduling; leave out scheduled_for'),
        queue: z
          .boolean()
          .optional()
          .describe(
            "true to schedule it at the account's next free posting-schedule slot (its weekly days and times, " +
              'see list_accounts posting_schedule) instead of picking a time; leave out scheduled_for. ' +
              'Fails if the account has no posting schedule.'
          ),
        media: mediaList.optional().describe('Images or videos to attach, in order'),
        tiktok_options: tiktokOptions.optional(),
        youtube_options: youtubeOptions.optional(),
        lemmy_options: lemmyOptions.optional(),
        feed_item_id: z.coerce
          .number()
          .optional()
          .describe('The feed article this post shares (its id from list_feed_items), so Postcaster marks it as shared'),
      },
    },
    async ({
      social_account_id,
      content,
      scheduled_for,
      publish_now,
      queue,
      media,
      tiktok_options,
      youtube_options,
      lemmy_options,
      feed_item_id,
    }) => {
      if (!media?.length) {
        return textResult(
          await apiRequest('/api/v1/posts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              social_account_id,
              content,
              scheduled_for,
              publish_now,
              queue,
              tiktok_options,
              youtube_options,
              lemmy_options,
              feed_item_id,
            }),
          })
        );
      }
      const form = new FormData();
      form.set('social_account_id', String(social_account_id));
      form.set('content', content);
      if (scheduled_for) form.set('scheduled_for', scheduled_for);
      if (publish_now !== undefined) form.set('publish_now', String(publish_now));
      if (queue !== undefined) form.set('queue', String(queue));
      if (tiktok_options) form.set('tiktok_options', JSON.stringify(tiktok_options));
      if (youtube_options) form.set('youtube_options', JSON.stringify(youtube_options));
      if (lemmy_options) form.set('lemmy_options', JSON.stringify(lemmy_options));
      if (feed_item_id) form.set('feed_item_id', String(feed_item_id));
      await appendMedia(form, media);
      return textResult(await apiRequest('/api/v1/posts', { method: 'POST', body: form }));
    }
  );

  // RSS / Atom / podcast feeds the team follows (lib/feeds.js). list_feed_items is built for polling:
  // remember `last_id` and pass it back as after_id to get only what arrived since.
  server.registerTool(
    'list_feeds',
    {
      title: 'List feeds',
      description:
        'List the RSS/Atom/podcast feeds the team follows: name, site, tags, how often each is checked, its health ' +
        '(last_error is set when the last check failed), how many articles it holds and how many were shared.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => textResult(await apiRequest('/api/v1/feeds'))
  );

  server.registerTool(
    'list_feed_items',
    {
      title: 'List feed articles',
      description:
        'List articles (stories, blog posts, podcast episodes) from the followed feeds: title, link, a short plain-text ' +
        'summary, thumbnail, author, categories, publish time and post_count (how many posts already share it). ' +
        'To poll for new ones, pass the `last_id` from your previous call as `after_id`: you get only articles that ' +
        'arrived since, oldest first, and a new `last_id` to keep for next time (it is null when nothing is new). ' +
        'Without after_id the newest come first. To share one, call create_post with its text and link and pass ' +
        'feed_item_id.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: {
        feed_id: z.coerce.number().optional().describe('Only this feed (from list_feeds)'),
        after_id: z.coerce
          .number()
          .optional()
          .describe('Only articles that arrived after this article id (the last_id of your previous call); 0 starts from the oldest'),
        since: z.string().datetime().optional().describe('Only articles published at or after this ISO 8601 time'),
        query: z.string().optional().describe('Only articles whose title or summary contains this text'),
        tag: z.string().optional().describe("Only articles with this category, or from feeds with this tag"),
        unshared: z.boolean().optional().describe('true to leave out articles that already have a post'),
        limit: z.coerce.number().int().min(1).max(100).optional().describe('How many to return (default 30)'),
      },
    },
    async ({ feed_id, after_id, since, query, tag, unshared, limit }) => {
      const params = new URLSearchParams();
      if (feed_id) params.set('feed', String(feed_id));
      if (after_id !== undefined) params.set('after_id', String(after_id));
      if (since) params.set('since', since);
      if (query) params.set('q', query);
      if (tag) params.set('tag', tag);
      if (unshared) params.set('shared', 'no');
      if (limit) params.set('limit', String(limit));
      const q = params.toString();
      return textResult(await apiRequest(`/api/v1/feeds/items${q ? `?${q}` : ''}`));
    }
  );

  server.registerTool(
    'follow_feed',
    {
      title: 'Follow a feed',
      description:
        'Start following an RSS/Atom/JSON/podcast feed. Give the feed address or just a site address; the feed is ' +
        'discovered from the page. The first check runs right away and stores the current articles (they are never ' +
        'auto-shared). Fails with already_following if the team has it. Add auto-share rules with save_feed_rule.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        url: z.string().min(1).describe('A feed address or a website address'),
        tags: z.array(z.string()).optional().describe('Tags to group the feed by'),
        check_every_minutes: z.coerce
          .number()
          .int()
          .min(15)
          .max(10080)
          .optional()
          .describe('How often to check, in minutes (15 to 10080, default 60)'),
      },
    },
    async ({ url, tags, check_every_minutes }) =>
      textResult(
        await jsonRequest('/api/v1/feeds', 'POST', { url, tags, check_every_minutes })
      )
  );

  server.registerTool(
    'list_feed_rules',
    {
      title: 'List auto-share rules',
      description:
        "List a feed's auto-share rules: keywords, exclude words, channels (social account ids), action " +
        '(draft, queue or now), text template, whether it is active, when it last fired and how many times.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: { feed_id: z.coerce.number().describe('The feed (from list_feeds)') },
    },
    async ({ feed_id }) => textResult(await apiRequest(`/api/v1/feeds/${feed_id}/rules`))
  );

  server.registerTool(
    'save_feed_rule',
    {
      title: 'Create or update an auto-share rule',
      description:
        'Create an auto-share rule on a feed, or update one by passing rule_id (only the fields you send change). ' +
        'A rule acts on articles that ARRIVE after it exists and were published in the last 3 days, never the back ' +
        'catalogue. Keywords match title, summary, author and categories (any one matches; empty = every new article); ' +
        'exclude_keywords veto a match. action: "draft" saves a draft, "queue" takes the channel\'s next free ' +
        'posting slot (a draft if it has no schedule), "now" PUBLISHES IMMEDIATELY with nobody reviewing. Set ' +
        'active:false to pause a rule. Needs the manager role. social_account_ids come from list_accounts.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        feed_id: z.coerce.number().optional().describe('The feed, when creating a rule'),
        rule_id: z.coerce.number().optional().describe('The rule to update (from list_feed_rules); omit to create'),
        name: z.string().optional().describe('A label for the rule'),
        keywords: z.array(z.string()).optional().describe('Share articles matching any of these; empty = all'),
        exclude_keywords: z.array(z.string()).optional().describe('Never share articles matching any of these'),
        social_account_ids: z
          .array(z.coerce.number())
          .optional()
          .describe('Channels to post to (ids from list_accounts); required when creating'),
        action: z.enum(['draft', 'queue', 'now']).optional().describe('What to do with a match (default draft)'),
        template: z
          .string()
          .optional()
          .describe('Post text with {title} {url} {summary} {author} {site} {tags}; trimmed to 280 characters'),
        active: z.boolean().optional().describe('false pauses the rule'),
      },
    },
    async ({ feed_id, rule_id, ...fields }) => {
      const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      if (rule_id) {
        return textResult(await jsonRequest(`/api/v1/feeds/rules/${rule_id}`, 'PATCH', body));
      }
      if (!feed_id) throw new Error('feed_id is required to create a rule (or pass rule_id to update one)');
      return textResult(await jsonRequest(`/api/v1/feeds/${feed_id}/rules`, 'POST', body));
    }
  );

  server.registerTool(
    'refresh_feed',
    {
      title: 'Check a feed now',
      description:
        'Fetch a feed right now instead of waiting for its next scheduled check. New articles are stored and the ' +
        "feed's auto-share rules run on them, which can create drafts, queued posts or posts published right away. " +
        'Returns how many articles were new.',
      // Auto-share rules can publish, so this is not read-only.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: { feed_id: z.coerce.number().describe('The feed to check (from list_feeds)') },
    },
    async ({ feed_id }) => textResult(await apiRequest(`/api/v1/feeds/${feed_id}/refresh`, { method: 'POST' }))
  );

  server.registerTool(
    'add_post_media',
    {
      title: 'Add media to post',
      description:
        'Attach images or videos to an existing draft, scheduled or failed post (not one that is publishing or published). ' +
        'They go after any media the post already has; a post holds up to 10.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        post_id: z.coerce.number().describe('The ID of the post to add media to'),
        media: mediaList.min(1).describe('Images or videos to attach, in order'),
      },
    },
    async ({ post_id, media }) => {
      const form = new FormData();
      await appendMedia(form, media);
      return textResult(await apiRequest(`/api/v1/posts/${post_id}/media`, { method: 'POST', body: form }));
    }
  );

  server.registerTool(
    'remove_post_media',
    {
      title: 'Remove media from post',
      description:
        "Remove one image or video from a post that hasn't been published yet. The media id is in the post's `media` list (list_posts).",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        post_id: z.coerce.number().describe('The ID of the post'),
        media_id: z.coerce.number().describe("The id of the media item, from the post's media list"),
      },
    },
    async ({ post_id, media_id }) => {
      await apiRequest(`/api/v1/posts/${post_id}/media/${media_id}`, { method: 'DELETE' });
      return textResult(`Media ${media_id} removed from post ${post_id}.`);
    }
  );

  server.registerTool(
    'update_post',
    {
      title: 'Update post',
      description:
        "Update an existing draft or scheduled post's content, status, schedule time, or TikTok/YouTube settings " +
        '(tiktok_options / youtube_options replace that platform\'s settings whole, so pass every field you want kept). ' +
        'Use add_post_media / remove_post_media to change its images or videos.',
      // Overwrites the post's previous text/schedule; scheduling it means it will be published.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        post_id: z.coerce.number().describe('The ID of the post to update'),
        content: z.string().min(1).optional(),
        status: z.enum(STATUSES).optional(),
        scheduled_for: z
          .string()
          .datetime()
          .nullable()
          .optional()
          .describe('ISO 8601 UTC datetime, or null to unschedule and revert to a draft'),
        tiktok_options: tiktokOptions.optional(),
        youtube_options: youtubeOptions.optional(),
      },
    },
    async ({ post_id, ...updates }) =>
      textResult(
        await apiRequest(`/api/v1/posts/${post_id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        })
      )
  );

  server.registerTool(
    'duplicate_post',
    {
      title: 'Duplicate post',
      description:
        'Copy a post of any status (even a published or failed one) into a new draft, with the same text and its own ' +
        'copies of the media. It lands on the same channel unless you pass social_account_ids: then a draft is made on ' +
        'each of those channels, whatever their platform (TikTok/YouTube/Lemmy settings only carry over to their own ' +
        'platform). The copy has no schedule or repeat settings; use update_post to schedule it. Returns the new ' +
        'draft, or { crosspost_group_id, posts } for several.',
      // Creates a draft only (nothing is published), but every call makes another copy.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        post_id: z.coerce.number().describe('The ID of the post to copy'),
        social_account_ids: z
          .array(z.coerce.number())
          .min(1)
          .max(30)
          .optional()
          .describe('Make a draft on each of these connected accounts (from list_accounts) instead of the original channel'),
      },
    },
    async ({ post_id, social_account_ids }) =>
      textResult(
        await apiRequest(`/api/v1/posts/${post_id}/duplicate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(social_account_ids ? { social_account_ids } : {}),
        })
      )
  );

  server.registerTool(
    'delete_post',
    {
      title: 'Delete post',
      description: 'Permanently delete a post',
      inputSchema: { post_id: z.coerce.number().describe('The ID of the post to delete') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ post_id }) => {
      await apiRequest(`/api/v1/posts/${post_id}`, { method: 'DELETE' });
      return textResult(`Post ${post_id} deleted.`);
    }
  );

  return server;
}
