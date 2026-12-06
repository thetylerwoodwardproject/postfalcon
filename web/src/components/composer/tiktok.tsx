import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorMessage } from '@/lib/api';
import type { TikTokOptions } from '@/lib/posts';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { Hint, PanelField, PanelHeader } from '@/components/composer/fields';

// The composer's TikTok panel. TikTok's Content Sharing Guidelines (checked in app review)
// require that before posting the user:
//   - sees which account they're posting as,
//   - picks a privacy level themselves (no default),
//   - opts in to comments, duets and stitches (all off by default, greyed out where the creator
//     turned them off in the TikTok app),
//   - can disclose commercial content (Your brand / Branded content), with "Only me" unavailable
//     for branded content,
//   - sees the Music Usage Confirmation (and, for branded content, Branded Content Policy) line.
// The choices travel with the post as tiktok_options (posts.platform_options.tiktok). Drafts save
// whatever has been chosen; only publishing (now or scheduled) is held to the rules above.
// tests: tiktok.test.tsx. Keep this behaviour exactly; it's what TikTok's reviewers check.

export const TIKTOK_PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};
export const TIKTOK_MUSIC_URL = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
export const TIKTOK_BRANDED_URL = 'https://www.tiktok.com/legal/page/global/bc-policy/en';

// GET /api/tiktok/accounts/:id/creator-info
export type TikTokCreator = {
  nickname?: string;
  username?: string;
  avatar_url?: string;
  privacy_level_options: string[];
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  max_video_post_duration_sec?: number;
};

export type TikTokChoices = {
  privacy: string;
  comment: boolean;
  duet: boolean;
  stitch: boolean;
  disclose: boolean;
  brandOrganic: boolean;
  brandContent: boolean;
};

export const NO_TIKTOK_CHOICES: TikTokChoices = {
  privacy: '',
  comment: false,
  duet: false,
  stitch: false,
  disclose: false,
  brandOrganic: false,
  brandContent: false,
};

export const isBranded = (c: TikTokChoices) => c.disclose && c.brandContent;
const isOrganic = (c: TikTokChoices) => c.disclose && c.brandOrganic;

// "Only me" can't be kept once the post is marked as branded content.
export function normalizeChoices(c: TikTokChoices): TikTokChoices {
  return isBranded(c) && c.privacy === 'SELF_ONLY' ? { ...c, privacy: '' } : c;
}

// A saved post's choices (editing), within what this creator allows right now.
export function choicesFromSaved(saved: TikTokOptions | null | undefined, info: TikTokCreator): TikTokChoices {
  const p = saved ?? {};
  return normalizeChoices({
    privacy: p.privacy_level && info.privacy_level_options.includes(p.privacy_level) ? p.privacy_level : '',
    comment: !info.comment_disabled && !!p.allow_comment,
    duet: !info.duet_disabled && !!p.allow_duet,
    stitch: !info.stitch_disabled && !!p.allow_stitch,
    disclose: !!(p.brand_organic || p.brand_content),
    brandOrganic: !!p.brand_organic,
    brandContent: !!p.brand_content,
  });
}

export function discloseLabel(c: TikTokChoices): { text: string; warning: boolean } {
  if (c.disclose && !c.brandContent && !c.brandOrganic) {
    return { text: 'You need to indicate if your content promotes yourself, a third party, or both.', warning: true };
  }
  if (isBranded(c)) return { text: "Your video will be labeled as 'Paid partnership'.", warning: false };
  if (isOrganic(c)) return { text: "Your video will be labeled as 'Promotional content'.", warning: false };
  return { text: '', warning: false };
}

export function durationProblem(creator: TikTokCreator | null, durations: (number | null)[]) {
  const maxSec = creator?.max_video_post_duration_sec;
  if (!maxSec) return null;
  const tooLong = durations.find((d) => d && d > maxSec);
  return tooLong ? `This video is ${Math.round(tooLong)}s long — this TikTok account can post videos up to ${maxSec}s.` : null;
}

export type TikTokState = {
  accountCount: number; // TikTok accounts picked for this post
  creator: TikTokCreator | null;
  choices: TikTokChoices;
  durations: (number | null)[]; // of the newly added videos
  hasVideo: boolean;
};

// Why the post can't be published to TikTok yet (null if it can). Drafts aren't publishes.
export function tiktokPublishProblem(s: TikTokState, publishing: boolean) {
  if (s.accountCount === 0 || !publishing) return null;
  if (s.accountCount > 1) return 'Pick one TikTok account per post.';
  if (!s.creator || !s.creator.privacy_level_options.length) {
    return "Your TikTok settings haven't loaded — TikTok may not allow this account to post right now.";
  }
  if (!s.choices.privacy) return 'Choose who can view this video on TikTok.';
  if (s.choices.disclose && !s.choices.brandOrganic && !s.choices.brandContent) {
    return 'You need to indicate if your content promotes yourself, a third party, or both.';
  }
  const tooLong = durationProblem(s.creator, s.durations);
  if (tooLong) return tooLong;
  if (!s.hasVideo) return 'TikTok posts need a video attached.';
  return null;
}

export function tiktokPayload(s: TikTokState): TikTokOptions | null {
  if (s.accountCount !== 1 || !s.creator) return null;
  const c = s.choices;
  return {
    ...(c.privacy ? { privacy_level: c.privacy } : {}),
    allow_comment: c.comment,
    allow_duet: c.duet,
    allow_stitch: c.stitch,
    brand_organic: c.disclose && c.brandOrganic,
    brand_content: c.disclose && c.brandContent,
  };
}

// The panel's data: creator_info for the one picked TikTok account, and the user's choices,
// reset whenever that account changes. `saved` (an edited post's options) is applied once, to
// the first creator_info that loads.
export function useTikTok(accountIds: number[], saved: TikTokOptions | null | undefined) {
  const id = accountIds.length === 1 ? accountIds[0] : null;
  const query = useQuery({
    queryKey: ['tiktok-creator-info', id],
    queryFn: () => api<TikTokCreator>(`/api/tiktok/accounts/${id}/creator-info`),
    enabled: id !== null,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const [choices, setChoicesRaw] = useState<TikTokChoices>(NO_TIKTOK_CHOICES);
  const pendingSaved = useRef(saved);
  const appliedFor = useRef<number | null>(null);

  useEffect(() => {
    if (id === null || !query.data || appliedFor.current === id) return;
    appliedFor.current = id;
    setChoicesRaw(choicesFromSaved(pendingSaved.current, query.data));
    pendingSaved.current = null;
  }, [id, query.data]);

  useEffect(() => {
    if (id === null) appliedFor.current = null;
    if (id !== appliedFor.current) setChoicesRaw(NO_TIKTOK_CHOICES);
  }, [id]);

  const setChoices = (next: TikTokChoices) => setChoicesRaw(normalizeChoices(next));
  const creator = id !== null && appliedFor.current === id ? (query.data ?? null) : null;
  return { accountCount: accountIds.length, creator, choices, setChoices, loading: query.isFetching, error: query.error };
}

function Check({
  label,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <label className={cn('flex items-start gap-2 text-sm', disabled && 'opacity-50')}>
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children ?? label}</span>
    </label>
  );
}

const link = 'font-medium text-primary underline underline-offset-4';

export function TikTokPanel({
  tiktok,
  displayName,
  durations,
}: {
  tiktok: ReturnType<typeof useTikTok>;
  displayName: string;
  durations: (number | null)[];
}) {
  const { accountCount, creator, choices, setChoices, loading, error } = tiktok;
  const set = (patch: Partial<TikTokChoices>) => setChoices(normalizeChoices({ ...choices, ...patch }));

  let status: string | null = null;
  if (accountCount > 1) status = 'Pick one TikTok account per post — each account has its own privacy and interaction settings.';
  else if (loading && !creator) status = 'Loading your TikTok settings…';
  else if (error) status = `TikTok says this account can't post right now: ${errorMessage(error)}`;
  else if (creator && !creator.privacy_level_options.length) status = "TikTok says this account can't post right now.";

  const branded = isBranded(choices);
  const label = discloseLabel(choices);
  const tooLong = durationProblem(creator, durations);
  const someDisabled = !!creator && (creator.comment_disabled || creator.duet_disabled || creator.stitch_disabled);

  return (
    <section className="grid gap-4 rounded-lg border p-4" aria-label="TikTok settings" data-testid="tiktok-panel">
      <PanelHeader title="TikTok settings">
        {creator && (
          <span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            {creator.avatar_url && <img src={creator.avatar_url} alt="" referrerPolicy="no-referrer" className="size-6 rounded-full" />}
            <span className="min-w-0 truncate">
              Posting as <strong className="text-foreground">{creator.nickname || displayName}</strong>
              {creator.username ? ` (@${creator.username})` : ''}
            </span>
          </span>
        )}
      </PanelHeader>

      {status ? (
        <Hint>{status}</Hint>
      ) : creator ? (
        <>
          <PanelField label="Who can view this video" htmlFor="tiktok-privacy">
            <NativeSelect id="tiktok-privacy" value={choices.privacy} onChange={(e) => set({ privacy: e.target.value })}>
              <option value="">Select privacy level</option>
              {creator.privacy_level_options.map((p) => (
                <option key={p} value={p} disabled={p === 'SELF_ONLY' && branded}>
                  {p === 'SELF_ONLY' && branded ? 'Only me (not available for branded content)' : (TIKTOK_PRIVACY_LABELS[p] ?? p)}
                </option>
              ))}
            </NativeSelect>
          </PanelField>

          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">Allow users to</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Check label="Comment" checked={choices.comment} disabled={creator.comment_disabled} onChange={(v) => set({ comment: v })} />
              <Check label="Duet" checked={choices.duet} disabled={creator.duet_disabled} onChange={(v) => set({ duet: v })} />
              <Check label="Stitch" checked={choices.stitch} disabled={creator.stitch_disabled} onChange={(v) => set({ stitch: v })} />
            </div>
            {someDisabled && <Hint>Greyed-out options are turned off in your TikTok app settings.</Hint>}
          </fieldset>

          <div className="grid gap-2">
            <Check label="Disclose video content" checked={choices.disclose} onChange={(v) => set({ disclose: v })}>
              <span className="font-medium">Disclose video content</span>
            </Check>
            <Hint>
              Turn on to disclose that this video promotes goods or services in exchange for something of value. Your video could promote
              yourself, a third party, or both.
            </Hint>
            {choices.disclose && (
              <div className="grid gap-3 rounded-md bg-muted/50 p-3">
                <Check label="Your brand" checked={choices.brandOrganic} onChange={(v) => set({ brandOrganic: v })}>
                  <strong>Your brand</strong>
                  <br />
                  You are promoting yourself or your own business. This video will be classified as Brand Organic.
                </Check>
                <Check label="Branded content" checked={choices.brandContent} onChange={(v) => set({ brandContent: v })}>
                  <strong>Branded content</strong>
                  <br />
                  You are promoting another brand or a third party. This video will be classified as Branded Content.
                </Check>
                {label.text && (
                  <p className={cn('text-sm', label.warning ? 'font-medium text-destructive' : 'text-muted-foreground')} role={label.warning ? 'alert' : undefined}>
                    {label.text}
                  </p>
                )}
              </div>
            )}
          </div>

          {tooLong && (
            <p className="text-sm font-medium text-destructive" role="alert">
              {tooLong}
            </p>
          )}
          <p className="text-sm" data-testid="tiktok-consent">
            {branded ? (
              <>
                By posting, you agree to TikTok's{' '}
                <a className={link} href={TIKTOK_BRANDED_URL} target="_blank" rel="noopener">
                  Branded Content Policy
                </a>{' '}
                and{' '}
                <a className={link} href={TIKTOK_MUSIC_URL} target="_blank" rel="noopener">
                  Music Usage Confirmation
                </a>
                .
              </>
            ) : (
              <>
                By posting, you agree to TikTok's{' '}
                <a className={link} href={TIKTOK_MUSIC_URL} target="_blank" rel="noopener">
                  Music Usage Confirmation
                </a>
                .
              </>
            )}
          </p>
          <Hint>After publishing, it can take a few minutes for TikTok to process the video before it appears on your profile.</Hint>
        </>
      ) : null}
    </section>
  );
}
