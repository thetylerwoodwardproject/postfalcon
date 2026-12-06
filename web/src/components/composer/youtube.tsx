import type { YouTubeOptions } from '@/lib/posts';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';
import { Hint, PanelField, PanelHeader } from '@/components/composer/fields';

// The composer's YouTube panel: the upload settings YouTube Studio itself asks for. A title,
// a visibility the user picks (no default) and the made-for-kids declaration YouTube requires
// on every video (COPPA). They travel with the post as youtube_options
// (posts.platform_options.youtube). Drafts save as-is; publishing needs all three and a video.
// tests: youtube.test.tsx.

export type YouTubeChoices = { title: string; privacy: string; kids: '' | 'yes' | 'no' };

export const NO_YOUTUBE_CHOICES: YouTubeChoices = { title: '', privacy: '', kids: '' };

export const YOUTUBE_VISIBILITY: Record<string, string> = { public: 'Public', unlisted: 'Unlisted', private: 'Private' };

export function youtubeChoicesFromSaved(saved: YouTubeOptions | null | undefined): YouTubeChoices {
  if (!saved) return NO_YOUTUBE_CHOICES;
  return { title: saved.title ?? '', privacy: saved.privacy_status ?? '', kids: saved.made_for_kids ? 'yes' : 'no' };
}

export function youtubePublishProblem(c: YouTubeChoices, { shown, publishing, hasVideo }: { shown: boolean; publishing: boolean; hasVideo: boolean }) {
  if (!shown || !publishing) return null;
  const title = c.title.trim();
  if (!title) return 'Add a title for the YouTube video.';
  if (/[<>]/.test(title)) return "YouTube titles can't contain < or >.";
  if (!c.privacy) return 'Choose who can see the video on YouTube.';
  if (!c.kids) return 'Tell YouTube whether this video is made for kids.';
  if (!hasVideo) return 'YouTube posts need a video attached.';
  return null;
}

export function youtubePayload(c: YouTubeChoices, shown: boolean): YouTubeOptions | null {
  if (!shown) return null;
  const title = c.title.trim();
  return {
    ...(title ? { title } : {}),
    ...(c.privacy ? { privacy_status: c.privacy } : {}),
    made_for_kids: c.kids === 'yes',
  };
}

const link = 'font-medium text-primary underline underline-offset-4';

export function YouTubePanel({ choices, onChange }: { choices: YouTubeChoices; onChange: (c: YouTubeChoices) => void }) {
  const set = (patch: Partial<YouTubeChoices>) => onChange({ ...choices, ...patch });
  return (
    <section className="grid gap-4 rounded-lg border p-4" aria-label="YouTube settings" data-testid="youtube-panel">
      <PanelHeader title="YouTube settings" />
      <PanelField label="Title" htmlFor="youtube-title">
        <Input id="youtube-title" maxLength={100} placeholder="Video title (required)" value={choices.title} onChange={(e) => set({ title: e.target.value })} />
      </PanelField>
      <PanelField label="Visibility" htmlFor="youtube-privacy">
        <NativeSelect id="youtube-privacy" value={choices.privacy} onChange={(e) => set({ privacy: e.target.value })}>
          <option value="">Select visibility</option>
          {Object.entries(YOUTUBE_VISIBILITY).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </PanelField>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Is this video made for kids?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ['no', "No, it's not made for kids"],
              ['yes', "Yes, it's made for kids"],
            ] as const
          ).map(([value, label]) => (
            <label
              key={value}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm transition-colors hover:bg-accent',
                choices.kids === value && 'border-primary bg-accent'
              )}
            >
              <input
                type="radio"
                name="youtube-kids"
                value={value}
                className="size-4 accent-primary"
                checked={choices.kids === value}
                onChange={() => set({ kids: value })}
              />
              {label}
            </label>
          ))}
        </div>
        <Hint>Required by YouTube for every video (Children's Online Privacy Protection Act).</Hint>
      </fieldset>
      <Hint>The post text becomes the video description.</Hint>
      <p className="text-sm">
        By uploading, you agree to the{' '}
        <a className={link} href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">
          YouTube Terms of Service
        </a>
        .
      </p>
    </section>
  );
}
