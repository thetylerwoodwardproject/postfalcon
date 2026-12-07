import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { RepeatIcon } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { platformName, refreshDashboard, type Post } from '@/lib/posts';
import { moveProblem, scheduleSummary, timeLabel, timeOptions, toDateValue, toTimeValue } from '@/lib/schedule';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

// What clicking a scheduled post on the calendar opens: pick a new day and time without going
// through the whole composer (and the way to move a post when dragging isn't an option).
// Edit and Duplicate hand off to the caller.
export function RescheduleDialog({
  post,
  onClose,
  onMoved,
  onEdit,
  onDuplicate,
}: {
  post: Post;
  onClose: () => void;
  onMoved: () => void;
  onEdit: (post: Post) => void;
  onDuplicate: (post: Post) => void;
}) {
  const qc = useQueryClient();
  const current = new Date(post.scheduled_for!);
  const [date, setDate] = useState(toDateValue(current));
  const [time, setTime] = useState(toTimeValue(current));
  const [busy, setBusy] = useState(false);

  const today = toDateValue(new Date());
  const nowTime = toTimeValue(new Date());
  const when = new Date(`${date}T${time}`);
  const unchanged = date === toDateValue(current) && time === toTimeValue(current);
  const problem = date && time ? moveProblem(when) : 'Pick a date and time.';
  const summary = scheduleSummary(date, time);

  const reschedule = async () => {
    if (problem || unchanged) return;
    setBusy(true);
    try {
      await api<Post>(`/api/v1/posts/${post.id}`, { method: 'PATCH', json: { scheduled_for: when.toISOString() } });
      refreshDashboard(qc);
      toast.success('Post rescheduled.');
      onMoved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <div className="grid gap-1 pr-6">
          <DialogTitle>Reschedule post</DialogTitle>
          <DialogDescription className="line-clamp-3 break-words whitespace-pre-wrap">
            {post.account_display_name || platformName(post.platform)}: {post.content}
          </DialogDescription>
          {post.repeat_interval && (
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <RepeatIcon className="size-3" /> Repeats {post.repeat_interval}. Moving it shifts the dates after it too.
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="grid gap-2">
            <Label htmlFor="reschedule-date">Date</Label>
            <Input id="reschedule-date" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="reschedule-time">Time</Label>
            <NativeSelect id="reschedule-time" value={time} onChange={(e) => setTime(e.target.value)}>
              {timeOptions(toTimeValue(current)).map((v) => (
                <option key={v} value={v} disabled={date === today && v <= nowTime}>
                  {timeLabel(v)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
        {summary && (
          <p className={cn('text-sm', summary.warning ? 'font-medium text-destructive' : 'text-muted-foreground')} aria-live="polite">
            {summary.text}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => onEdit(post)} disabled={busy}>
            Edit post
          </Button>
          <Button type="button" variant="ghost" onClick={() => onDuplicate(post)} disabled={busy}>
            Duplicate
          </Button>
          <Button type="button" className="ml-auto" onClick={reschedule} disabled={busy || !!problem || unchanged}>
            {busy ? 'Moving…' : 'Reschedule'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
