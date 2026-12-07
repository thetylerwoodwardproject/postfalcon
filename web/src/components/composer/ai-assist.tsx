import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { SparklesIcon } from 'lucide-react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import { ASSIST_MODES, assistProblem, defaultMode, requestAssist, type AssistMode } from '@/lib/ai-assist';
import { useBootstrap, useCan } from '@/lib/bootstrap';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

/**
 * The composer's writing help (lib/ai.js): write, rewrite, polish, shorten or expand the caption in
 * the team's voice. It only ever shows a suggestion; nothing changes until "Use it".
 */
export function AiAssist({
  content,
  setContent,
  accountIds,
  limit,
  disabled,
}: {
  content: string;
  setContent: (v: string) => void;
  accountIds: number[];
  /** Tightest limit among the picked channels, if any. */
  limit: number | undefined;
  disabled?: boolean;
}) {
  const { data } = useBootstrap();
  const canWrite = useCan('editor');
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<AssistMode>(() => defaultMode(content));
  const [instruction, setInstruction] = useState('');
  const [humanize, setHumanize] = useState(true);
  const [fit, setFit] = useState(true);
  const [suggestion, setSuggestion] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: () => requestAssist({ mode, text: content, instruction, humanize, accountIds: fit ? accountIds : [], limit: fit && limit ? limit : null }),
    onSuccess: (r) => setSuggestion(r.text),
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!data?.aiEnabled || !canWrite) return null;
  const problem = assistProblem(mode, content, instruction);

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={disabled}
        onClick={() => {
          setMode(defaultMode(content));
          setOpen(true);
        }}
      >
        <SparklesIcon /> Assist
      </Button>
    );
  }

  return (
    <div className="grid gap-3 rounded-lg border bg-muted/30 p-3" data-testid="ai-assist">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <SparklesIcon className="size-4" /> Writing help
        </p>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); setSuggestion(null); }}>
          Close
        </Button>
      </div>

      <ToggleGroup type="single" value={mode} onValueChange={(v) => v && setMode(v as AssistMode)} className="w-full flex-wrap" aria-label="What to do">
        {ASSIST_MODES.map((m) => (
          <ToggleGroupItem key={m.value} value={m.value} className="min-w-0 px-2">
            {m.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <Input
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        maxLength={500}
        placeholder={mode === 'write' ? 'What is the post about?' : 'Anything to steer it? (optional) e.g. funnier'}
        aria-label="Instruction"
      />

      <div className="grid gap-1.5 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={humanize} onChange={(e) => setHumanize(e.target.checked)} className="size-4 accent-primary" />
          Make it sound human (remove AI-sounding patterns)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} className="size-4 accent-primary" />
          Fit the picked channels{limit ? ` (${limit} characters)` : ''}
        </label>
      </div>

      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      <Button type="button" size="sm" className="w-fit" disabled={!!problem || run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? 'Working…' : suggestion ? 'Try again' : 'Suggest'}
      </Button>

      {suggestion !== null && (
        <div className="grid gap-2 rounded-md border bg-background p-3" aria-live="polite">
          <p className="whitespace-pre-wrap text-sm" data-testid="ai-suggestion">{suggestion}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setContent(suggestion);
                setSuggestion(null);
                toast.success('Caption replaced. Undo with Ctrl+Z in the box.');
              }}
            >
              Use it
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setSuggestion(null)}>
              Discard
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
