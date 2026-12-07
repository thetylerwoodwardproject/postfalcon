import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { useSocialAccounts } from '@/lib/accounts';
import { platformName } from '@/lib/posts';
import type { Voice, VoiceResponse } from '@/lib/ai-assist';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const VOICE_KEY = ['ai', 'voice'];
const EMPTY: Voice = { brand: '', tone: '', style: '', avoid: '', examples: '' };

const textarea =
  'min-h-20 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30';

const FIELDS: { key: keyof Voice; label: string; hint: string; placeholder: string; rows?: number; max: number }[] = [
  { key: 'brand', label: 'Brand', hint: 'Who you are and who you write for.', placeholder: 'Acme, a small hardware shop for people who fix their own bikes.', max: 600 },
  { key: 'tone', label: 'Tone', hint: 'How it should feel.', placeholder: 'Friendly, a little dry. Never salesy.', max: 600 },
  { key: 'style', label: 'Style', hint: 'Sentence length, punctuation, capitalization, emoji, hashtags.', placeholder: 'Short sentences. Sentence case. No emoji. Hashtags only on Bluesky.', max: 600 },
  { key: 'avoid', label: 'Words and habits to avoid', hint: 'Anything that makes a post sound wrong for you.', placeholder: 'Exclamation points, "excited to announce", jargon.', max: 600 },
  { key: 'examples', label: 'Example posts', hint: 'A few real posts you like. The assistant matches how they read.', placeholder: 'Paste two or three posts, one after another.', rows: 6, max: 1500 },
];

/** Who the AI assistant writes as (lib/ai.js): the team's voice, plus a note per channel. Managers edit it. */
export function BrandVoiceCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const accounts = useSocialAccounts();
  const { data } = useQuery({ queryKey: VOICE_KEY, queryFn: () => api<VoiceResponse>('/api/ai/voice') });
  const [voice, setVoice] = useState<Voice>(EMPTY);
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!data) return;
    setVoice({ ...EMPTY, ...data.voice });
    setNotes(data.notes ?? {});
  }, [data]);

  const save = useMutation({
    mutationFn: () => api<VoiceResponse>('/api/ai/voice', { method: 'PUT', json: { voice, notes } }),
    onSuccess: (r) => {
      qc.setQueryData(VOICE_KEY, r);
      toast.success('Brand voice saved.');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  // Only worth showing once the assistant is on, or to a manager who can set it up.
  if (!data || (!data.enabled && !canEdit)) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Brand voice</CardTitle>
        <CardDescription>
          What the Assist button in the composer writes like. {data.enabled ? '' : 'It is off until an admin adds an Anthropic key in Admin → Settings. '}
          {canEdit ? 'Short and specific works best. Everyone on the team shares it.' : 'Managers can change it.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {FIELDS.map((f) => (
            <div key={f.key} className="grid gap-1.5">
              <Label htmlFor={`voice-${f.key}`}>{f.label}</Label>
              <textarea
                id={`voice-${f.key}`}
                className={textarea}
                rows={f.rows ?? 2}
                maxLength={f.max}
                disabled={!canEdit}
                placeholder={f.placeholder}
                value={voice[f.key]}
                onChange={(e) => setVoice({ ...voice, [f.key]: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">{f.hint}</p>
            </div>
          ))}

          {accounts.data && accounts.data.length > 0 && (
            <div className="grid gap-3 border-t pt-4">
              <div>
                <p className="text-sm font-medium">Per channel</p>
                <p className="text-xs text-muted-foreground">Extra guidance for one channel, used when it is picked in the composer.</p>
              </div>
              {accounts.data.map((a) => (
                <div key={a.id} className="grid gap-1.5">
                  <Label htmlFor={`note-${a.id}`}>
                    {platformName(a.platform)} · {a.display_name}
                  </Label>
                  <Input
                    id={`note-${a.id}`}
                    maxLength={400}
                    disabled={!canEdit}
                    placeholder="e.g. Hashtags are fine here"
                    value={notes[String(a.id)] ?? ''}
                    onChange={(e) => setNotes({ ...notes, [String(a.id)]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          )}

          {canEdit && (
            <Button type="submit" className="w-fit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : 'Save brand voice'}
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
