import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { ACCOUNTS_KEY } from '@/lib/accounts';
import { useBootstrap } from '@/lib/bootstrap';
import type { ScheduleSlot, SocialAccount } from '@/lib/platforms';
import { addProblem, addSlots, DAY_LABELS, formatSlotTime, removeSlot, scheduleSummary } from '@/lib/posting-schedule';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// A channel's weekly posting slots (Buffer-style). Times are read in the team timezone, which an
// admin sets in Admin -> Settings. Saved with PATCH /api/v1/social-accounts/:id/schedule.
export function PostingSchedule({ account }: { account: SocialAccount }) {
  const queryClient = useQueryClient();
  const { data: boot } = useBootstrap();
  const saved = account.posting_schedule ?? [];
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [time, setTime] = useState('09:00');

  const save = useMutation({
    mutationFn: (schedule: ScheduleSlot[]) =>
      api<{ posting_schedule: ScheduleSlot[] }>(`/api/v1/social-accounts/${account.id}/schedule`, { method: 'PATCH', json: { posting_schedule: schedule } }),
    onSuccess: (res) => {
      queryClient.setQueryData<SocialAccount[]>(ACCOUNTS_KEY, (old) => old?.map((a) => (a.id === account.id ? { ...a, posting_schedule: res.posting_schedule } : a)));
      // Open slots on the calendar and the composer's next-slot hint depend on it.
      queryClient.invalidateQueries({ queryKey: ['posts'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const add = () => {
    const problem = addProblem(saved, days, time);
    if (problem) return toast.error(problem);
    save.mutate(addSlots(saved, days, time));
  };

  return (
    <div className="grid gap-2">
      <button
        type="button"
        className="-my-2 w-fit py-2 text-left text-xs text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Posting schedule: <span className="font-medium text-foreground">{scheduleSummary(saved)}</span> · {open ? 'Hide' : 'Edit'}
      </button>
      {open && (
        <div className="grid gap-3 rounded-md border p-3">
          {saved.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No slots yet. Add the days and times you like to post, then use “Add to queue” when you compose and each post takes the next free slot.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {saved.map((s) => (
                <li key={`${s.day} ${s.time}`} className="flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 pr-0.5 pl-2.5 text-xs">
                  {DAY_LABELS[s.day]} {formatSlotTime(s.time)}
                  <button
                    type="button"
                    aria-label={`Remove ${DAY_LABELS[s.day]} ${formatSlotTime(s.time)}`}
                    className="flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                    disabled={save.isPending}
                    onClick={() => save.mutate(removeSlot(saved, s))}
                  >
                    <X className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="grid gap-2">
            <span className="text-xs text-muted-foreground">Days</span>
            <div className="flex flex-wrap gap-1.5">
              {DAY_LABELS.map((label, d) => {
                const on = days.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setDays((cur) => (on ? cur.filter((x) => x !== d) : [...cur, d]))}
                    className={`h-9 min-w-11 rounded-md border px-2 text-xs font-medium transition-colors sm:h-8 ${on ? 'border-primary bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:text-foreground'}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="grid gap-1">
                <Label htmlFor={`slot-time-${account.id}`} className="text-xs text-muted-foreground">
                  Time
                </Label>
                <Input id={`slot-time-${account.id}`} type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-32" />
              </div>
              <Button type="button" size="sm" variant="outline" onClick={add} disabled={save.isPending}>
                Add to selected days
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Times are in {boot?.timezone ?? 'UTC'}{boot?.timezone === 'UTC' ? ', the default. An admin can change it in Admin → Settings.' : '.'}
          </p>
        </div>
      )}
    </div>
  );
}
