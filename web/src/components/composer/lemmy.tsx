import type { LemmyOptions } from '@/lib/posts';
import { Input } from '@/components/ui/input';
import { Hint, PanelField, PanelHeader } from '@/components/composer/fields';

// The composer's Lemmy panel. Every Lemmy post has a title; left empty, the first line of the
// text becomes it. An optional link makes it a link post, and NSFW marks it. They travel as
// lemmy_options (posts.platform_options.lemmy). The community is fixed per connected account.
// tests: lemmy.test.tsx.

export type LemmyChoices = { title: string; url: string; nsfw: boolean };

export const NO_LEMMY_CHOICES: LemmyChoices = { title: '', url: '', nsfw: false };

export function lemmyChoicesFromSaved(saved: LemmyOptions | null | undefined): LemmyChoices {
  if (!saved) return NO_LEMMY_CHOICES;
  return { title: saved.title ?? '', url: saved.url ?? '', nsfw: Boolean(saved.nsfw) };
}

export function lemmyPublishProblem(c: LemmyChoices, { shown, publishing, content }: { shown: boolean; publishing: boolean; content: string }) {
  if (!shown) return null;
  const url = c.url.trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) return 'The Lemmy link needs to start with http:// or https://.';
  if (!publishing) return null;
  if (!c.title.trim() && !content.trim().split('\n')[0]?.trim()) return 'Add a title for the Lemmy post.';
  return null;
}

export function lemmyPayload(c: LemmyChoices, shown: boolean): LemmyOptions | null {
  if (!shown) return null;
  const title = c.title.trim();
  const url = c.url.trim();
  return { ...(title ? { title } : {}), ...(url ? { url } : {}), nsfw: c.nsfw };
}

export function LemmyPanel({ choices, onChange }: { choices: LemmyChoices; onChange: (c: LemmyChoices) => void }) {
  const set = (patch: Partial<LemmyChoices>) => onChange({ ...choices, ...patch });
  return (
    <section className="grid gap-4 rounded-lg border p-4" aria-label="Lemmy settings" data-testid="lemmy-panel">
      <PanelHeader title="Lemmy settings" />
      <PanelField label="Title" htmlFor="lemmy-title">
        <Input id="lemmy-title" maxLength={200} placeholder="Left empty, the first line of the text is used" value={choices.title} onChange={(e) => set({ title: e.target.value })} />
      </PanelField>
      <PanelField label="Link (optional)" htmlFor="lemmy-url">
        <Input id="lemmy-url" type="url" inputMode="url" placeholder="https://" value={choices.url} onChange={(e) => set({ url: e.target.value })} />
      </PanelField>
      <label className="flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={choices.nsfw} onChange={(e) => set({ nsfw: e.target.checked })} />
        Mark as NSFW
      </label>
      <Hint>The first image you attach is used as the post's picture, unless you add a link.</Hint>
    </section>
  );
}
